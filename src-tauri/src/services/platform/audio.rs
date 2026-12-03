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
    AudioApp, AudioInputDevice, AudioSource, CaptureSource, OpenedCapture,
};

mod microphone;
#[cfg(target_os = "linux")]
mod pipewire;
mod process_tree;
#[cfg(target_os = "windows")]
mod wasapi;

/// Whatever keeps a capture running; dropping it ends the capture.
pub(crate) type CaptureStream = Box<dyn Any>;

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
            CaptureSource::Microphone => open_microphone(self.microphone_id.as_deref(), stop_flag),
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
/// swapped for another; only Linux without PipeWire, which lists none, opens
/// the default for a stale choice.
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
        microphone::open_microphone(None, stop_flag).map(boxed)
    }
    #[cfg(target_os = "windows")]
    {
        wasapi::open_microphone(microphone_id, stop_flag).or_else(|error| {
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

#[cfg(target_os = "linux")]
fn open_playback(
    source: &CaptureSource,
    stop_flag: &Arc<AtomicBool>,
) -> Result<OpenedCapture<CaptureStream>, AppError> {
    pipewire::open_playback(source, stop_flag).map(boxed)
}

#[cfg(target_os = "windows")]
fn open_playback(
    source: &CaptureSource,
    stop_flag: &Arc<AtomicBool>,
) -> Result<OpenedCapture<CaptureStream>, AppError> {
    wasapi::open_playback(source, stop_flag)
}

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
fn open_playback(
    _source: &CaptureSource,
    _stop_flag: &Arc<AtomicBool>,
) -> Result<OpenedCapture<CaptureStream>, AppError> {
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
