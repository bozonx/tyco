//! Audio capture devices, natively: PipeWire on Linux, WASAPI on Windows,
//! for the microphone and the sound the computer plays. CPAL records the
//! default microphone where the native path is missing. Capture policy and
//! delivery live in the voice service.
use std::any::Any;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use crate::errors::AppError;
use crate::services::voice::dialog_microphone::open_dialog_microphone;
use crate::services::voice::microphone_mix::{self, MixLayout};
use crate::services::voice::session::MicrophoneSwitchSlot;
use crate::services::voice::{
    AudioApp, AudioInputDevice, AudioSource, CaptureSource, OpenedCapture, PendingOpen,
};

mod microphone;
#[cfg(target_os = "linux")]
mod pipewire;
mod process_tree;
#[cfg(target_os = "windows")]
mod wasapi;

/// Whatever keeps a capture running; dropping it ends the capture.
pub(crate) type CaptureStream = Box<dyn Any>;

#[derive(Clone)]
pub(crate) struct SystemAudioSource {
    pub microphone_id: Option<String>,
    pub is_microphone_muted: Arc<AtomicBool>,
    pub want_unprocessed: bool,
    pub microphone_switch: MicrophoneSwitchSlot,
}

impl AudioSource for SystemAudioSource {
    type Stream = CaptureStream;

    fn microphone_switch(&self) -> Option<MicrophoneSwitchSlot> {
        Some(Arc::clone(&self.microphone_switch))
    }

    fn open(
        &self,
        source: &CaptureSource,
        stop_flag: &Arc<AtomicBool>,
    ) -> Result<OpenedCapture<Self::Stream>, AppError> {
        match source {
            CaptureSource::Microphone | CaptureSource::MicrophoneTest => {
                open_microphone(self.microphone_id.as_deref(), stop_flag)
            }
            CaptureSource::MicrophoneAndSystemMix => {
                let microphone = open_microphone(self.microphone_id.as_deref(), stop_flag)?;
                let playback = open_playback(&CaptureSource::SystemMix, stop_flag)?;
                microphone_mix::mix_captures(
                    microphone,
                    playback,
                    stop_flag,
                    MixLayout::Summed,
                    false,
                    false,
                    Arc::clone(&self.is_microphone_muted),
                )
                .map(boxed)
            }
            CaptureSource::Dialog {
                is_microphone_enabled: false,
            } => open_playback(&CaptureSource::SystemMix, stop_flag),
            CaptureSource::Dialog {
                is_microphone_enabled: true,
            } => {
                let playback = open_playback(&CaptureSource::SystemMix, stop_flag)?;
                let microphone_id = self.microphone_id.clone();
                let microphone = open_dialog_microphone(
                    move |stop| open_microphone(microphone_id.as_deref(), stop),
                    playback.output_sample_rate_hz,
                    stop_flag,
                    Arc::clone(&self.is_microphone_muted),
                    &self.microphone_switch,
                )?;
                microphone_mix::mix_captures(
                    microphone,
                    playback,
                    stop_flag,
                    MixLayout::Separate,
                    self.want_unprocessed,
                    true,
                    Arc::clone(&self.is_microphone_muted),
                )
                .map(boxed)
            }
            playback => open_playback(playback, stop_flag),
        }
    }

    /// A playback source opens on a thread of its own: opening one can take
    /// seconds, and the running capture goes on delivering meanwhile.
    fn begin_open(
        &self,
        source: &CaptureSource,
        stop_flag: &Arc<AtomicBool>,
    ) -> PendingOpen<Self::Stream> {
        if *source == CaptureSource::MicrophoneAndSystemMix {
            return self.begin_open_mix();
        }
        if !matches!(
            source,
            CaptureSource::SystemMix | CaptureSource::Application { .. }
        ) {
            let mut opened = Some(self.open(source, stop_flag));
            return Box::new(move || opened.take());
        }
        let (sender, receiver) = std::sync::mpsc::sync_channel(1);
        let source = source.clone();
        let stop_flag = Arc::clone(stop_flag);
        let spawned = std::thread::Builder::new()
            .name("tyco-open-playback".into())
            .spawn(move || {
                // a result nobody waits for any more drops its stream here
                let _ = sender.send(open_playback_stream(&source, &stop_flag));
            });
        let mut failed = spawned
            .err()
            .map(|error| AppError::Failed(format!("cannot start the opening thread: {error}")));
        Box::new(move || {
            if let Some(error) = failed.take() {
                return Some(Err(error));
            }
            match receiver.try_recv() {
                Ok(opened) => Some(opened.map(boxed)),
                Err(std::sync::mpsc::TryRecvError::Empty) => None,
                Err(std::sync::mpsc::TryRecvError::Disconnected) => Some(Err(AppError::Failed(
                    "The playback source failed to open".into(),
                ))),
            }
        })
    }
}

/// CPAL streams stay on their opening thread. Only their context and a
/// handle that releases them cross over to the running capture.
struct MixedSourceWorker {
    release: Option<std::sync::mpsc::Sender<()>>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Drop for MixedSourceWorker {
    fn drop(&mut self) {
        self.release.take();
        if let Some(thread) = self.thread.take() {
            super::super::voice::join_within(
                thread,
                std::time::Duration::from_secs(2),
                "mixed source",
            );
        }
    }
}

impl SystemAudioSource {
    fn begin_open_mix(&self) -> PendingOpen<CaptureStream> {
        use std::sync::mpsc;
        let system = self.clone();
        let stop = Arc::new(AtomicBool::new(false));
        let (send_opened, opened) = mpsc::sync_channel(1);
        let (release, released) = mpsc::channel::<()>();
        let thread = std::thread::Builder::new()
            .name("tyco-open-mixed-source".into())
            .spawn(
                move || match system.open(&CaptureSource::MicrophoneAndSystemMix, &stop) {
                    Ok(capture) => {
                        if send_opened
                            .send(Ok((capture.context, capture.output_sample_rate_hz)))
                            .is_ok()
                        {
                            let _ = released.recv();
                        }
                        drop(capture.stream);
                    }
                    Err(error) => {
                        let _ = send_opened.send(Err(error));
                    }
                },
            );
        let mut thread = match thread {
            Ok(thread) => Some(thread),
            Err(error) => return Box::new(move || Some(Err(AppError::Failed(error.to_string())))),
        };
        let mut release = Some(release);
        Box::new(move || match opened.try_recv() {
            Ok(Ok((context, output_sample_rate_hz))) => Some(Ok(OpenedCapture {
                stream: Box::new(MixedSourceWorker {
                    release: release.take(),
                    thread: thread.take(),
                }),
                context,
                output_sample_rate_hz,
            })),
            Ok(Err(error)) => Some(Err(error)),
            Err(mpsc::TryRecvError::Empty) => None,
            Err(mpsc::TryRecvError::Disconnected) => Some(Err(AppError::Failed(
                "The mixed source failed to open".into(),
            ))),
        })
    }
}

/// The microphones as the system settings show them; their ids are what
/// `SystemAudioSource::microphone_id` takes.
pub(crate) fn list_input_devices() -> Result<Vec<AudioInputDevice>, AppError> {
    #[cfg(target_os = "linux")]
    {
        // Without PipeWire only the default microphone is offered: the ALSA
        // devices CPAL would list bypass the sound server.
        if !pipewire::is_available() {
            return Ok(Vec::new());
        }
        pipewire::list_microphones()
    }
    #[cfg(target_os = "windows")]
    return wasapi::list_microphones();
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    return microphone::list_input_devices();
}

/// Opens the microphone `microphone_id`, or the system default one when it
/// is `None`. A chosen microphone that is missing fails rather than being
/// swapped for another.
fn open_microphone(
    microphone_id: Option<&str>,
    stop_flag: &Arc<AtomicBool>,
) -> Result<OpenedCapture<CaptureStream>, AppError> {
    let microphone_id = microphone_id.map(str::trim).filter(|id| !id.is_empty());
    #[cfg(target_os = "linux")]
    {
        if pipewire::is_available() {
            return pipewire::open_microphone(microphone_id, stop_flag).map(boxed);
        }
        if microphone_id.is_some() {
            return Err(AppError::ServiceUnavailable(
                "The selected microphone requires PipeWire".into(),
            ));
        }
        microphone::open_microphone(None, stop_flag).map(boxed)
    }
    #[cfg(target_os = "windows")]
    {
        wasapi::open_microphone(microphone_id, stop_flag)
            .map(boxed)
            .or_else(|error| {
                // CPAL opens the device in its own mix format, which an odd
                // driver may need; a chosen microphone is never swapped for it
                if microphone_id.is_some() {
                    return Err(error);
                }
                log::warn!("WASAPI microphone failed, using the default through CPAL: {error}");
                microphone::open_microphone(None, stop_flag).map(boxed)
            })
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    microphone::open_microphone(microphone_id, stop_flag).map(boxed)
}

fn boxed<T: 'static>(opened: OpenedCapture<T>) -> OpenedCapture<CaptureStream> {
    OpenedCapture {
        stream: Box::new(opened.stream),
        context: opened.context,
        output_sample_rate_hz: opened.output_sample_rate_hz,
    }
}

/// What keeps a capture of playback running; unlike a microphone's, it can
/// be opened on another thread.
#[cfg(target_os = "linux")]
type PlaybackStream = pipewire::LoopThread;
#[cfg(target_os = "windows")]
type PlaybackStream = wasapi::CaptureThread;
#[cfg(not(any(target_os = "linux", target_os = "windows")))]
type PlaybackStream = ();

fn open_playback(
    source: &CaptureSource,
    stop_flag: &Arc<AtomicBool>,
) -> Result<OpenedCapture<CaptureStream>, AppError> {
    open_playback_stream(source, stop_flag).map(boxed)
}

#[cfg(target_os = "linux")]
fn open_playback_stream(
    source: &CaptureSource,
    stop_flag: &Arc<AtomicBool>,
) -> Result<OpenedCapture<PlaybackStream>, AppError> {
    pipewire::open_playback(source, stop_flag)
}

#[cfg(target_os = "windows")]
fn open_playback_stream(
    source: &CaptureSource,
    stop_flag: &Arc<AtomicBool>,
) -> Result<OpenedCapture<PlaybackStream>, AppError> {
    wasapi::open_playback(source, stop_flag)
}

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
fn open_playback_stream(
    _source: &CaptureSource,
    _stop_flag: &Arc<AtomicBool>,
) -> Result<OpenedCapture<PlaybackStream>, AppError> {
    Err(unsupported())
}

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
fn unsupported() -> AppError {
    AppError::ServiceUnavailable("Recording the computer sound is not supported here".into())
}

/// Whether the sound the computer plays can be recorded: on Linux only with
/// a PipeWire server, see `dev_docs/cross-platform.md`.
pub(crate) fn can_capture_playback() -> bool {
    #[cfg(target_os = "linux")]
    return pipewire::is_available();
    #[cfg(target_os = "windows")]
    return wasapi::has_device_loopback();
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    return false;
}

/// Whether a single application can be recorded: Windows needs process
/// loopback, checked by actual activation and initialization.
pub(crate) fn can_capture_apps() -> bool {
    #[cfg(target_os = "linux")]
    return pipewire::is_available();
    #[cfg(target_os = "windows")]
    return wasapi::has_process_loopback();
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    return false;
}

/// Watches the applications that play sound; dropping it stops watching.
pub(crate) type AudioAppsWatch = Box<dyn Any + Send>;

/// Calls `on_change` with the applications that play sound, now and on each
/// change, until the returned watch is dropped or `on_change` returns `false`.
pub(crate) fn watch_audio_apps(
    on_change: Box<dyn Fn(Vec<AudioApp>) -> bool + Send>,
) -> Result<AudioAppsWatch, AppError> {
    #[cfg(target_os = "linux")]
    return pipewire::watch_apps(on_change).map(|watch| Box::new(watch) as AudioAppsWatch);
    #[cfg(target_os = "windows")]
    return wasapi::watch_apps(on_change).map(|watch| Box::new(watch) as AudioAppsWatch);
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    {
        let _ = on_change;
        Err(unsupported())
    }
}
