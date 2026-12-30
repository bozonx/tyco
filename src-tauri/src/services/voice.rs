//! Audio capture for live transcription: the microphone for dictation, the
//! sound the computer plays for listening.
//!
//! The audio leaves as PCM16 chunks through the channel the webview passed
//! in, which hands it on to the speech provider's socket; nothing is kept
//! but a dialog's call recording, which holds the very samples sent.
//! A dictation can therefore last as long as the user keeps talking. The
//! chunks are mono, but for a dialog with the microphone: two interleaved
//! channels, the microphone and the computer sound.

pub mod apps;
pub(crate) mod audio_processing;
mod debug_dump;
pub(crate) mod dialog_microphone;
mod echo_gate;
mod limiter;
pub(crate) mod microphone_mix;
pub mod mixer;
pub mod recording;
pub mod session;
pub mod source;

#[cfg(target_os = "linux")]
pub use source::AudioAppId;
pub use source::{
    silence_excess, silence_gap, trim_silence, AudioApp, AudioInputDevice, CaptureSource,
    SourceStatus,
};

use audio_processing::{
    compute_audio_level_f32, float_to_pcm16, pcm16_to_le_bytes, sanitize_sample, ChannelDownmix,
    Downsampler, StartupFadeIn,
};

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc as std_mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use cpal::traits::DeviceTrait;
use serde::Serialize;
use tauri::AppHandle;

use crate::errors::AppError;
use crate::locks::MutexExt;
use crate::services::clock::{MonotonicClock, SystemClock};
use crate::services::net::EventSink;
use crate::services::voice::debug_dump::CaptureDump;
use crate::services::voice::recording::{RecordingRequest, RecordingSink};
use crate::services::voice::session::VoiceSessionState;
use crate::services::voice::session::{
    MicrophoneSwitch, MicrophoneSwitchSlot, SourceSwitch, SourceSwitchSlot, VoiceCaptureSession,
};

/// What speech models are trained on; a higher device rate is averaged down.
pub(crate) const TARGET_SAMPLE_RATE_HZ: u32 = 16_000;
/// Suppresses the hardware DC pop / power-up transient when an input device
/// wakes from power-saving mode (~25 ms in practice).
const MICROPHONE_FADE_IN_MS: u32 = 40;
/// Smooths the initial sample when attaching to an active playback stream.
const PLAYBACK_FADE_IN_MS: u32 = 10;
/// Chunks of about 100 ms: what Deepgram recommends, and few enough IPC calls.
const CHUNK_MS: usize = 100;
const POLL_INTERVAL: Duration = Duration::from_millis(20);
const LEVEL_INTERVAL: Duration = Duration::from_millis(40);
const SETUP_TIMEOUT: Duration = Duration::from_secs(15);
/// Generous: a Bluetooth headset switching profiles pauses for seconds.
const CALLBACK_TIMEOUT: Duration = Duration::from_secs(10);
/// After a stream error the samples must go on soon: some backends recover
/// on their own (ALSA retries a failed read), others end the stream with it.
const STREAM_ERROR_GRACE: Duration = Duration::from_secs(1);
/// Must exceed worst-case stream teardown (~2 s) + `RecordingSink::CLOSE_TIMEOUT`
/// (3 s) + final publish margin so normal stops do not expire early.
const STOP_TIMEOUT: Duration = Duration::from_secs(8);
/// How long a switch of the source may take before the request gives up.
const SWITCH_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone, Serialize, Debug, PartialEq, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct VoiceAudioLevelPayload {
    pub session_id: u64,
    pub is_capturing: bool,
    pub level: f32,
    pub peak: f32,
    /// The level of each channel of a capture of several, in their order.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub channels: Option<Vec<f32>>,
}

#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct VoiceCaptureInfo {
    /// Rate of the PCM16 chunks that follow.
    #[serde(rename = "sampleRate")]
    pub sample_rate_hz: u32,
    /// How many interleaved channels the chunks hold: 2 for a dialog with
    /// the microphone (the microphone, then the computer sound), else 1.
    pub channels: u16,
    /// What `stop_capture` takes to stop this capture and no other.
    pub session_id: u64,
    /// The file name of the call recording, when it was asked for; see
    /// `storage::recordings`.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recording_file: Option<String>,
}

/// Control messages on the audio channel; the audio itself goes as raw bytes.
#[derive(Serialize, Debug, PartialEq, ts_rs::TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(rename = "VoiceCaptureEvent")]
pub enum CaptureEvent {
    /// Every captured sample has been sent.
    End,
    /// Every captured sample has been sent, and the microphone went to a
    /// newer capture, possibly of another window.
    Superseded,
    Error {
        message: String,
        /// What failed, so that the user is told the right cause.
        kind: CaptureFailureKind,
    },
    /// The application a playback source records plays nothing yet, or has
    /// started to.
    #[serde(rename_all = "camelCase")]
    SourceStatus {
        is_waiting: bool,
    },
    /// The application quit: capture waits for the same source without
    /// recording other applications.
    SourceLost {
        source: CaptureSource,
    },
    PlaybackPartial,
    /// The recording to a file stopped, e.g. the disk is full; the capture
    /// goes on.
    RecordingFailed {
        message: String,
    },
    /// The file continues, with silence in place of a missed block.
    RecordingGap,
    /// The microphone disconnected while system capture continued.
    MicrophoneFailed {
        message: String,
    },
    /// The microphone that failed records again: it came back by itself.
    MicrophoneRestored,
    /// The microphone delivers nothing but digital silence: it is likely
    /// muted in hardware or blocked by the system's privacy settings.
    InputSilent,
}

/// What ended a capture with an error.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub enum CaptureFailureKind {
    /// The microphone stopped working.
    #[default]
    Microphone,
    /// The sound the computer plays could no longer be recorded.
    Playback,
    /// The receiver did not keep up and the audio buffers filled up.
    Backlog,
}

/// How long a microphone may deliver nothing but digital zeros before the
/// user is told: a working one hears at least its own noise.
const DIGITAL_SILENCE_MS: u64 = 3_000;
/// Below it a sample counts as a digital zero: far under any microphone's
/// noise (-120 dBFS).
const DIGITAL_ZERO: f32 = 1e-6;

/// Watches the microphone for a run of digital silence, see `InputSilent`.
struct DigitalSilenceWatch {
    silent_samples: u64,
    limit_samples: u64,
    is_reported: bool,
}

impl DigitalSilenceWatch {
    fn new(sample_rate_hz: u32) -> Self {
        Self {
            silent_samples: 0,
            limit_samples: u64::from(sample_rate_hz) * DIGITAL_SILENCE_MS / 1_000,
            is_reported: false,
        }
    }

    /// Starts over, e.g. once the microphone is unmuted.
    fn reset(&mut self) {
        self.silent_samples = 0;
        self.is_reported = false;
    }

    /// Feeds samples of the microphone; true once when the silence is long
    /// enough to report.
    fn feed(&mut self, samples: impl Iterator<Item = f32>) -> bool {
        if self.is_reported {
            return false;
        }
        for sample in samples {
            if sanitize_sample(sample).abs() >= DIGITAL_ZERO {
                // a working microphone: nothing to report for this capture
                self.is_reported = true;
                return false;
            }
            self.silent_samples += 1;
        }
        if self.silent_samples >= self.limit_samples {
            self.is_reported = true;
            return true;
        }
        false
    }
}

/// Device setup is separate from the capture lifecycle and its outputs.
pub(crate) trait AudioSource {
    type Stream: 'static;
    fn microphone_switch(&self) -> Option<MicrophoneSwitchSlot> {
        None
    }
    fn open(
        &self,
        source: &CaptureSource,
        stop_flag: &Arc<AtomicBool>,
    ) -> Result<OpenedCapture<Self::Stream>, AppError>;

    /// Starts opening `source` for a switch of the running capture: the
    /// capture keeps delivering audio while the new source opens. The result
    /// is polled; by default the source opens at once.
    fn begin_open(
        &self,
        source: &CaptureSource,
        stop_flag: &Arc<AtomicBool>,
    ) -> PendingOpen<Self::Stream> {
        let mut opened = Some(self.open(source, stop_flag));
        Box::new(move || opened.take())
    }
}

/// Polled until it returns the opened source, see `AudioSource::begin_open`.
pub(crate) type PendingOpen<T> = Box<dyn FnMut() -> Option<Result<OpenedCapture<T>, AppError>>>;

pub(crate) struct OpenedCapture<T> {
    pub stream: T,
    pub context: StreamContext,
    pub output_sample_rate_hz: u32,
}

trait AudioLevelSink {
    fn publish(&self, payload: VoiceAudioLevelPayload);
}

impl AudioLevelSink for AppHandle {
    fn publish(&self, payload: VoiceAudioLevelPayload) {
        let _ = crate::events::emit::<crate::events::VoiceAudioLevel, _>(self, payload);
    }
}

impl<T: AudioLevelSink + ?Sized> AudioLevelSink for Arc<T> {
    fn publish(&self, payload: VoiceAudioLevelPayload) {
        (**self).publish(payload);
    }
}

/// Waits up to `timeout` for a worker thread to end. One that does not is
/// left to finish on its own: a stuck device must not hang its owner.
pub(crate) fn join_within(thread: thread::JoinHandle<()>, timeout: Duration, name: &str) -> bool {
    let deadline = Instant::now() + timeout;
    while !thread.is_finished() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(5));
    }
    if !thread.is_finished() {
        log::warn!("The {name} worker did not stop before its deadline");
        return false;
    }
    if thread.join().is_err() {
        log::warn!("The {name} worker panicked");
    }
    true
}

pub fn list_input_devices() -> Result<Vec<AudioInputDevice>, AppError> {
    super::platform::audio::list_input_devices()
}

#[allow(clippy::too_many_arguments)]
pub async fn start_capture<S: EventSink>(
    app: &AppHandle,
    state: &VoiceSessionState,
    capture_source: CaptureSource,
    microphone_id: Option<String>,
    is_recorded: bool,
    dialog_id: Option<String>,
    is_microphone_muted: Option<bool>,
    sink: S,
) -> Result<VoiceCaptureInfo, AppError> {
    let _operation = state.lock_capture_operation().await;
    let recording = if is_recorded {
        if !capture_source.is_dialog() {
            return Err(AppError::InvalidInput(
                "Only a dialog is recorded to a file".into(),
            ));
        }
        let dialog_id = dialog_id
            .filter(|id| !id.trim().is_empty())
            .ok_or_else(|| AppError::InvalidInput("A recording requires a dialog id".into()))?;
        Some(new_recording(app, &dialog_id)?)
    } else {
        None
    };
    let is_microphone_muted = Arc::new(AtomicBool::new(is_microphone_muted.unwrap_or(false)));
    let want_unprocessed = recording.as_ref().is_some_and(|r| !r.is_processed);
    let recording_dir = recording
        .as_ref()
        .and_then(|recording| recording.target.active_path.parent())
        .map(std::path::Path::to_path_buf);
    let started = start_capture_unlocked(
        super::platform::audio::SystemAudioSource {
            microphone_id,
            is_microphone_muted: Arc::clone(&is_microphone_muted),
            want_unprocessed,
            microphone_switch: Arc::default(),
        },
        capture_source,
        app.clone(),
        state,
        recording,
        is_microphone_muted,
        sink,
    )
    .await;
    if started.is_err() {
        // the folder made for the recording stays only when it holds a file
        if let Some(dir) = recording_dir {
            let _ = std::fs::remove_dir(dir);
        }
    }
    started
}

/// A recording belongs to its dialog history entry: while new dialogs are
/// kept until the app quits, so is it, in the folder of this run.
fn new_recording(app: &AppHandle, dialog_id: &str) -> Result<RecordingRequest, AppError> {
    use tauri::Manager;
    let config = app.state::<crate::state::AppState>().user_config();
    let policy = super::storage::HistorySettings::from_config(&config).dialog;
    let dirs = super::storage::recording_dirs_for_new(app, policy.is_session)?;
    let local_time = chrono::Local::now().format("%Y-%m-%d %H-%M-%S").to_string();
    let options = crate::models::user_config::dialog_recording(&config);
    Ok(RecordingRequest {
        target: super::storage::recordings::new_recording(&dirs, dialog_id, &local_time)?,
        is_mixed_down: options.is_mixed_down,
        is_processed: options.is_processed,
    })
}

/// Records another source in the running capture: the provider goes on
/// receiving one stream. Only a playback source changes to another one.
pub async fn switch_capture_source(
    state: &VoiceSessionState,
    session_id: u64,
    capture_source: CaptureSource,
) -> Result<(), AppError> {
    if !capture_source.is_playback() || capture_source.is_dialog() {
        return Err(AppError::InvalidInput(
            "A capture switches only between playback sources".into(),
        ));
    }
    let _switch = state.source_switch_lock.lock().await;
    let (reply, receiver) = std_mpsc::sync_channel(1);
    state.request_source_switch(
        session_id,
        SourceSwitch {
            deadline: Instant::now() + SWITCH_TIMEOUT,
            source: capture_source,
            reply,
        },
    )?;
    tokio::task::spawn_blocking(move || {
        receiver
            .recv_timeout(SWITCH_TIMEOUT)
            .unwrap_or_else(|_| Err(AppError::Failed("The source did not switch in time".into())))
    })
    .await
    .map_err(|error| AppError::Failed(format!("source switch task failed: {error}")))?
}

#[cfg_attr(not(test), allow(dead_code))]
async fn start_capture_with<A, L, S>(
    source: A,
    capture_source: CaptureSource,
    levels: L,
    state: &VoiceSessionState,
    recording: Option<RecordingRequest>,
    is_microphone_muted: Arc<AtomicBool>,
    sink: S,
) -> Result<VoiceCaptureInfo, AppError>
where
    A: AudioSource + Send + Sync + 'static,
    L: AudioLevelSink + Send + Sync + 'static,
    S: EventSink,
{
    let _operation = state.lock_capture_operation().await;
    start_capture_unlocked(
        source,
        capture_source,
        levels,
        state,
        recording,
        is_microphone_muted,
        sink,
    )
    .await
}

async fn start_capture_unlocked<A, L, S>(
    source: A,
    capture_source: CaptureSource,
    levels: L,
    state: &VoiceSessionState,
    recording: Option<RecordingRequest>,
    is_microphone_muted: Arc<AtomicBool>,
    sink: S,
) -> Result<VoiceCaptureInfo, AppError>
where
    A: AudioSource + Send + Sync + 'static,
    L: AudioLevelSink + Send + Sync + 'static,
    S: EventSink,
{
    if !state.can_start() {
        return Err(AppError::ServiceUnavailable(
            "Voice service is stopping".into(),
        ));
    }
    // The dialog keeps the sound until it is stopped: nothing takes it over
    // but another dialog.
    let is_dialog = capture_source.is_dialog();
    let is_dialog_running = state.is_dialog_running();
    if capture_source == CaptureSource::MicrophoneTest && state.has_session() {
        return Err(AppError::Busy(
            "The microphone is already in use by TyCo".into(),
        ));
    }
    if !is_dialog && is_dialog_running {
        return Err(AppError::CaptureBusy(
            "The sound is taken by the dialog".into(),
        ));
    }
    let session_id = state.allocate_session_id();
    let recording_file = recording
        .as_ref()
        .map(|recording| recording.target.name.clone());
    let setup = CaptureSetup {
        source: Arc::new(source),
        capture_source,
        levels: Arc::new(levels),
        sink: Arc::new(sink),
        session_id,
        recording,
        is_microphone_muted,
    };
    // Set up the replacement before ending the current capture, so that
    // the words spoken meanwhile are recorded. Until activated, the
    // replacement does not publish levels or send audio.
    let prepared = match setup.prepare().await {
        Ok(prepared) => prepared,
        // A device that cannot be opened twice (a bare ALSA device, an
        // exclusive driver) opens once the current capture lets it go.
        Err(error @ AppError::Busy(_)) if state.has_session() => {
            log::info!(
                "Capture setup failed beside the running capture, retrying after it: {error}"
            );
            end_replaced_capture(state).await;
            setup.prepare().await?
        }
        Err(error) => return Err(error),
    };
    end_replaced_capture(state).await;
    let PreparedCapture {
        session,
        format,
        activate,
    } = prepared;
    if let Err(session) = state.install(session) {
        drop(activate);
        let _ =
            tokio::task::spawn_blocking(move || session.stop_until(Instant::now() + STOP_TIMEOUT))
                .await;
        return Err(AppError::ServiceUnavailable(
            "Voice service is stopping".into(),
        ));
    }
    let _ = activate.send(());
    Ok(VoiceCaptureInfo {
        sample_rate_hz: format.sample_rate_hz,
        channels: format.channels,
        session_id,
        recording_file,
    })
}

/// Ends the capture a new one takes over. One that does not stop in time is
/// abandoned rather than failing the new one: its device lets go on its own.
async fn end_replaced_capture(state: &VoiceSessionState) {
    if let Err(error) = stop_capture_unlocked(state, None, true).await {
        log::warn!("The previous voice capture did not stop in time: {error}");
    }
}

/// What a capture is started with; `prepare` may run twice, see
/// `start_capture_with`.
struct CaptureSetup<A, L, S> {
    source: Arc<A>,
    capture_source: CaptureSource,
    levels: Arc<L>,
    sink: Arc<S>,
    session_id: u64,
    recording: Option<RecordingRequest>,
    is_microphone_muted: Arc<AtomicBool>,
}

/// A capture that records and waits for `activate` to deliver.
struct PreparedCapture {
    session: VoiceCaptureSession,
    format: CaptureFormat,
    activate: std_mpsc::Sender<()>,
}

impl<A, L, S> CaptureSetup<A, L, S>
where
    A: AudioSource + Send + Sync + 'static,
    L: AudioLevelSink + Send + Sync + 'static,
    S: EventSink,
{
    async fn prepare(&self) -> Result<PreparedCapture, AppError> {
        let (activate, activation) = std_mpsc::channel::<()>();
        let source = Arc::clone(&self.source);
        let capture_source = self.capture_source.clone();
        let levels = Arc::clone(&self.levels);
        let sink = Arc::clone(&self.sink);
        let options = CaptureSessionOptions {
            id: self.session_id,
            setup_timeout: SETUP_TIMEOUT,
            activation: Some(activation),
            recording: self.recording.clone(),
            is_microphone_muted: Arc::clone(&self.is_microphone_muted),
        };
        let (session, format) = tokio::task::spawn_blocking(move || {
            create_capture_session(source, capture_source, levels, sink, options)
        })
        .await
        .map_err(|error| AppError::Failed(format!("capture setup task failed: {error}")))??;
        Ok(PreparedCapture {
            session,
            format,
            activate,
        })
    }
}

/// Stops the microphone; returns once the last chunk and `end` are sent.
/// With `session_id`, only that capture is stopped: a newer one goes on.
pub async fn stop_capture(
    state: &VoiceSessionState,
    session_id: Option<u64>,
) -> Result<(), AppError> {
    // A named capture can stop while a replacement is being prepared.
    let _operation = if session_id.is_none() {
        Some(state.lock_capture_operation().await)
    } else {
        None
    };
    stop_capture_unlocked(state, session_id, false)
        .await
        .map(|_| ())
}

/// Sets whether the microphone channel is muted in the running capture.
pub async fn set_microphone_muted(
    state: &VoiceSessionState,
    session_id: Option<u64>,
    is_muted: bool,
) -> Result<(), AppError> {
    let _switch = state.microphone_switch_lock.lock().await;
    let Some(sender) = state.microphone_switch(session_id) else {
        return state.set_microphone_muted(session_id, is_muted);
    };
    if is_muted {
        // Gate the PCM immediately even if the backend is still opening or
        // closing the device. Only the worker can acknowledge an active mic.
        state.set_microphone_muted(session_id, true)?;
    }
    let (reply, receiver) = std_mpsc::sync_channel(1);
    let timeout = SETUP_TIMEOUT;
    sender
        .send(MicrophoneSwitch {
            is_muted,
            deadline: Instant::now() + timeout,
            reply,
        })
        .map_err(|_| AppError::Stale("The dialog microphone worker stopped".into()))?;
    tokio::task::spawn_blocking(move || {
        receiver.recv_timeout(timeout).unwrap_or_else(|_| {
            Err(AppError::ServiceUnavailable(
                "The microphone did not switch in time".into(),
            ))
        })
    })
    .await
    .map_err(|error| AppError::Failed(format!("Microphone switch task failed: {error}")))?
}

async fn stop_capture_unlocked(
    state: &VoiceSessionState,
    session_id: Option<u64>,
    superseded: bool,
) -> Result<bool, AppError> {
    let Some(id) = state.request_stop(session_id, superseded) else {
        return Ok(false);
    };
    let deadline = Instant::now() + STOP_TIMEOUT;
    loop {
        if let Some(result) = state.poll_stop(id) {
            return result.map(|()| true);
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            state.abandon(id);
            return Err(AppError::ServiceUnavailable(
                "Voice capture stop deadline expired".into(),
            ));
        }
        tokio::time::sleep(remaining.min(POLL_INTERVAL)).await;
    }
}

/// Shutdown cannot wait indefinitely for a stalled device or event sink.
pub fn stop_capture_on_shutdown(state: &VoiceSessionState, deadline: Instant) {
    if let Some(session) = state.shutdown() {
        if let Err(error) = session.stop_until(deadline) {
            log::warn!("Could not finish voice capture during shutdown: {error}");
        }
    }
    recording::wait_for_background_writers(deadline);
}

/// What a capture delivers, known once it records.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct CaptureFormat {
    sample_rate_hz: u32,
    channels: u16,
}

struct CaptureSessionOptions {
    activation: Option<std_mpsc::Receiver<()>>,
    id: u64,
    setup_timeout: Duration,
    is_microphone_muted: Arc<AtomicBool>,
    /// The file the capture is recorded to, if any.
    recording: Option<RecordingRequest>,
}

fn create_capture_session<A, L, S>(
    source: Arc<A>,
    capture_source: CaptureSource,
    levels: L,
    sink: S,
    options: CaptureSessionOptions,
) -> Result<(VoiceCaptureSession, CaptureFormat), AppError>
where
    A: AudioSource + Send + Sync + 'static,
    L: AudioLevelSink + Send + 'static,
    S: EventSink,
{
    let stop_flag = Arc::new(AtomicBool::new(false));
    let thread_stop_flag = Arc::clone(&stop_flag);
    let setup_cancelled = Arc::new(AtomicBool::new(false));
    let thread_setup_cancelled = Arc::clone(&setup_cancelled);
    let superseded = Arc::new(AtomicBool::new(false));
    let thread_superseded = Arc::clone(&superseded);
    let switch: SourceSwitchSlot = Arc::default();
    let thread_switch = Arc::clone(&switch);
    let is_dialog = capture_source.is_dialog();
    let CaptureSessionOptions {
        activation,
        id,
        setup_timeout,
        is_microphone_muted,
        recording,
    } = options;
    let thread_is_microphone_muted = Arc::clone(&is_microphone_muted);
    let (setup_tx, setup_rx) = std_mpsc::sync_channel::<Result<CaptureFormat, AppError>>(1);
    let microphone_switch = source.microphone_switch();
    let thread = thread::spawn(move || {
        // only setup can fail; later failures go through the channel
        let control = CaptureControl {
            session_id: id,
            activation,
            stop_flag: &thread_stop_flag,
            setup_cancelled: &thread_setup_cancelled,
            superseded: &thread_superseded,
            switch: &thread_switch,
            is_microphone_muted: &thread_is_microphone_muted,
            recording,
        };
        if let Err(error) = run_capture_thread(
            &*source,
            capture_source,
            &levels,
            &SystemClock,
            &sink,
            &control,
            &setup_tx,
        ) {
            log::error!("Voice capture error: {error}");
            let _ = setup_tx.send(Err(error));
        }
    });

    match setup_rx.recv_timeout(setup_timeout) {
        Ok(Ok(format)) => Ok((
            VoiceCaptureSession {
                id,
                stop_flag,
                superseded,
                is_dialog,
                switch,
                is_microphone_muted,
                microphone_switch,
                thread,
            },
            format,
        )),
        Ok(Err(error)) => {
            let _ = thread.join();
            Err(error)
        }
        Err(error) => {
            // the thread is most likely stuck opening the device; joining it
            // would hang this call and every later start behind the capture
            // lock, so it is left to finish on its own
            setup_cancelled.store(true, Ordering::SeqCst);
            stop_flag.store(true, Ordering::SeqCst);
            drop(thread);
            Err(AppError::Failed(format!(
                "The audio capture did not start in time: {error}"
            )))
        }
    }
}

/// What the capture thread is told from outside while it records.
struct CaptureControl<'a> {
    session_id: u64,
    activation: Option<std_mpsc::Receiver<()>>,
    stop_flag: &'a Arc<AtomicBool>,
    setup_cancelled: &'a AtomicBool,
    superseded: &'a AtomicBool,
    switch: &'a SourceSwitchSlot,
    is_microphone_muted: &'a AtomicBool,
    recording: Option<RecordingRequest>,
}

/// A switch of the source whose new source is still opening.
struct PendingSwitch<T> {
    open: PendingOpen<T>,
    deadline: Instant,
    source: CaptureSource,
    reply: std_mpsc::SyncSender<Result<(), AppError>>,
}

/// The shortest run of digital silence a drifting playback source is
/// shortened in, so that words are never glued together.
const TRIM_MIN_RUN_MS: u32 = 40;

fn run_capture_thread<A: AudioSource, L: AudioLevelSink, S: EventSink>(
    source: &A,
    capture_source: CaptureSource,
    levels: &L,
    clock: &impl MonotonicClock,
    sink: &S,
    control: &CaptureControl<'_>,
    setup_tx: &std_mpsc::SyncSender<Result<CaptureFormat, AppError>>,
) -> Result<(), AppError> {
    let stop_flag = control.stop_flag;
    let OpenedCapture {
        mut stream,
        mut context,
        output_sample_rate_hz,
    } = source.open(&capture_source, stop_flag)?;
    if control.setup_cancelled.load(Ordering::SeqCst) {
        // Setup already timed out; drop the stream without creating an orphan recording file.
        drop(stream);
        return Ok(());
    }
    let channel_count = context.channel_count.max(1);
    // the file exists before the capture is reported started: a folder that
    // cannot be written fails the start
    let mut recording = control
        .recording
        .clone()
        .map(|recording| RecordingSink::start(recording, output_sample_rate_hz, channel_count))
        .transpose()?;

    if control.setup_cancelled.load(Ordering::SeqCst) {
        drop(recording);
        drop(stream);
        return Ok(());
    }
    if setup_tx
        .send(Ok(CaptureFormat {
            sample_rate_hz: output_sample_rate_hz,
            channels: channel_count,
        }))
        .is_err()
        || control.setup_cancelled.load(Ordering::SeqCst)
    {
        drop(recording);
        drop(stream);
        return Ok(());
    }

    // What the microphone heard while the capture it replaces stopped is
    // kept: those are the first words meant for this capture.
    if let Some(activation) = &control.activation {
        if activation.recv().is_err() {
            return Ok(());
        }
    }
    let mut dump = CaptureDump::from_env(output_sample_rate_hz, channel_count);
    let mut active_source = capture_source;
    let channels = usize::from(channel_count);
    let chunk_samples = output_sample_rate_hz as usize * CHUNK_MS / 1_000 * channels;
    let trim_min_run = (output_sample_rate_hz * TRIM_MIN_RUN_MS / 1_000) as usize;
    let mut channel_levels = ChannelLevels::new(channels);
    // how much of the pending samples was already measured and watched
    let mut scanned_pending = 0usize;
    let started = clock.now();
    let mut delivered_samples: u64 = 0;
    let mut last_level = started;
    let mut last_callback = last_level;
    let mut recoverable_error_since: Option<Instant> = None;
    let mut callback_count = context.callback_count.load(Ordering::Relaxed);
    let mut reported_status = SourceStatus::default();
    let mut has_reported_status = !active_source.is_playback();
    let mut silence_watch = DigitalSilenceWatch::new(output_sample_rate_hz);
    let mut was_muted = control.is_microphone_muted.load(Ordering::Relaxed);
    let mut pending_switch: Option<PendingSwitch<A::Stream>> = None;
    while !stop_flag.load(Ordering::SeqCst) {
        clock.sleep(POLL_INTERVAL);

        let is_lost = std::mem::take(&mut context.status.locked().is_lost);
        if is_lost {
            // Losing an application must not expand recording to other apps.
            sink.send_event(&CaptureEvent::SourceLost {
                source: active_source.clone(),
            });
        }
        if let Some(request) = control.switch.locked().take() {
            if let Some(previous) = pending_switch.take() {
                let _ = previous.reply.send(Err(AppError::Stale(
                    "A newer source switch replaced this one".into(),
                )));
            }
            if !active_source.is_playback() || active_source.is_dialog() {
                let _ = request.reply.send(Err(AppError::InvalidInput(
                    "Only a playback capture can switch sources".into(),
                )));
            } else if Instant::now() >= request.deadline || stop_flag.load(Ordering::SeqCst) {
                let _ = request
                    .reply
                    .send(Err(AppError::Stale("Source switch expired".into())));
            } else {
                // the new source opens while this one goes on delivering
                pending_switch = Some(PendingSwitch {
                    open: source.begin_open(&request.source, stop_flag),
                    deadline: request.deadline,
                    source: request.source,
                    reply: request.reply,
                });
            }
        }
        if let Some(mut switch) = pending_switch.take() {
            match (switch.open)() {
                None if Instant::now() >= switch.deadline => {
                    let _ = switch
                        .reply
                        .send(Err(AppError::Stale("Source switch expired".into())));
                }
                None => pending_switch = Some(switch),
                Some(Ok(opened))
                    if Instant::now() >= switch.deadline || stop_flag.load(Ordering::SeqCst) =>
                {
                    drop(opened);
                    let _ = switch
                        .reply
                        .send(Err(AppError::Stale("Source switch expired".into())));
                }
                Some(Ok(opened))
                    if opened.output_sample_rate_hz == output_sample_rate_hz
                        && opened.context.channel_count.max(1) == channel_count =>
                {
                    // Finalize the old stream before splicing in the new PCM.
                    drop(std::mem::replace(&mut stream, opened.stream));
                    active_source = switch.source;
                    let old = std::mem::replace(&mut context, opened.context);
                    let (mut tail, old_timestamp) = old.take_timed_input();
                    let mut pending = context.pending_samples.locked();
                    let mut timestamp = context.pending_timestamp_ns.locked();
                    if let Some((old_start, new_start)) = old_timestamp.zip(*timestamp) {
                        splice_capture_tail(
                            &mut tail,
                            &pending,
                            new_start - old_start,
                            output_sample_rate_hz,
                            usize::from(channel_count),
                        );
                    } else {
                        context.missed_input_samples.store(0, Ordering::Relaxed);
                    }
                    *pending = tail;
                    *timestamp = old_timestamp;
                    drop(timestamp);
                    drop(pending);
                    scanned_pending = 0;
                    callback_count = context.callback_count.load(Ordering::Relaxed);
                    last_callback = clock.now();
                    recoverable_error_since = None;
                    reported_status = SourceStatus::default();
                    has_reported_status = false;
                    let _ = switch.reply.send(Ok(()));
                }
                Some(Ok(_)) => {
                    let error = AppError::Failed("The new source records at another rate".into());
                    let _ = switch.reply.send(Err(error));
                }
                Some(Err(error)) => {
                    let _ = switch.reply.send(Err(error));
                }
            }
        }

        let received = context.callback_count.load(Ordering::Relaxed);
        if received != callback_count {
            callback_count = received;
            last_callback = clock.now();
            recoverable_error_since = None;
            if let Some(message) = context.recoverable_error.locked().take() {
                log::info!("Voice capture recovered from: {message}");
            }
        } else if !stop_flag.load(Ordering::SeqCst) {
            let now = clock.now();
            let silent_for = now.saturating_duration_since(last_callback);
            let recoverable_error = context.recoverable_error.locked().clone();
            let is_failed = match recoverable_error {
                Some(_) => {
                    let since = *recoverable_error_since.get_or_insert(now);
                    now.saturating_duration_since(since) >= STREAM_ERROR_GRACE
                }
                // a playback source has no callbacks while nothing plays
                None => {
                    !context.fills_gaps && !context.allows_idle && silent_for >= CALLBACK_TIMEOUT
                }
            };
            if is_failed {
                // Some audio backends cork a disconnected device without
                // invoking CPAL's error callback. Silence still produces
                // callbacks.
                *context.stream_error.locked() = Some(
                    recoverable_error
                        .unwrap_or_else(|| "Audio input stopped delivering samples".into()),
                );
                stop_flag.store(true, Ordering::SeqCst);
                break;
            }
        }
        if context.stream_error.locked().is_some() {
            stop_flag.store(true, Ordering::SeqCst);
            break;
        }

        let status = *context.status.locked();
        if !has_reported_status || status.is_waiting != reported_status.is_waiting {
            sink.send_event(&CaptureEvent::SourceStatus {
                is_waiting: status.is_waiting,
            });
        }
        if status.is_partial && (!has_reported_status || !reported_status.is_partial) {
            sink.send_event(&CaptureEvent::PlaybackPartial);
        }
        reported_status = status;
        has_reported_status = true;

        if context.fills_gaps {
            let elapsed = clock.now().saturating_duration_since(started);
            let expected = elapsed.as_millis() as u64 * u64::from(output_sample_rate_hz) / 1_000;
            let mut pending = context.pending_samples.locked();
            let frames = (delivered_samples
                + pending.len() as u64
                + context.missed_input_samples.load(Ordering::Relaxed))
                / channels as u64;
            let gap = silence_gap(expected, frames, output_sample_rate_hz);
            if gap > 0 {
                pending.extend(std::iter::repeat_n(0.0, gap * channels));
            } else if channels == 1 {
                // Only a mono playback capture fills gaps: a stereo one is a
                // dialog, whose mix keeps its own clock (`DialogClock`).
                // samples that came late, after silence stood in for them,
                // put the stream ahead of real time: its silence is shortened
                let excess = silence_excess(expected, frames, output_sample_rate_hz);
                if trim_silence(&mut pending, excess, trim_min_run) > 0 {
                    scanned_pending = scanned_pending.min(pending.len());
                }
            }
        }

        let is_muted = control.is_microphone_muted.load(Ordering::Relaxed);
        if was_muted && !is_muted {
            silence_watch.reset();
        }
        was_muted = is_muted;
        let can_mute_mono = matches!(active_source, CaptureSource::Microphone);
        // the microphone alone, or the first channel of a dialog
        let watches_microphone = can_mute_mono || (active_source.is_dialog() && channels > 1);
        let is_input_silent = {
            let pending = context.pending_samples.locked();
            let fresh = &pending[scanned_pending.min(pending.len())..];
            if channels > 1 && !fresh.is_empty() {
                channel_levels.measure(fresh);
            }
            let is_silent = watches_microphone
                && !is_muted
                && silence_watch.feed(fresh.iter().step_by(channels).copied());
            scanned_pending = pending.len();
            is_silent
        };
        if is_input_silent {
            log::warn!("The microphone delivers only digital silence");
            sink.send_event(&CaptureEvent::InputSilent);
        }
        if let Some(message) = context.microphone_error.locked().take() {
            sink.send_event(&CaptureEvent::MicrophoneFailed { message });
        }
        if context.microphone_restored.swap(false, Ordering::SeqCst) {
            silence_watch.reset();
            sink.send_event(&CaptureEvent::MicrophoneRestored);
        }
        if let Some(recording) = recording.as_mut() {
            if let Some(message) = recording.take_failure() {
                sink.send_event(&CaptureEvent::RecordingFailed { message });
            } else if recording.take_gap() {
                sink.send_event(&CaptureEvent::RecordingGap);
            }
        }
        match flush_pending(
            &context,
            sink,
            chunk_samples,
            recording.as_mut(),
            Some(&mut dump),
            is_muted && (channels > 1 || can_mute_mono),
            channels,
        ) {
            Some(sent) => {
                if sent > 0 {
                    delivered_samples += sent as u64;
                    scanned_pending = 0;
                }
            }
            None => {
                // nobody is listening any more: the webview went away
                stop_flag.store(true, Ordering::SeqCst);
                break;
            }
        }

        if clock.now().saturating_duration_since(last_level) >= LEVEL_INTERVAL {
            last_level = clock.now();
            // the loudest moment since the last publish, not just the latest
            let (mut level, mut peak) = std::mem::take(&mut *context.current_level.locked());
            if is_muted && can_mute_mono {
                level = 0.0;
                peak = 0.0;
            }
            levels.publish(VoiceAudioLevelPayload {
                session_id: control.session_id,
                is_capturing: true,
                level,
                peak,
                channels: channel_levels.take(),
            });
        }
    }
    // a switch that came too late is answered: the capture is over
    let late_switches = pending_switch
        .take()
        .map(|switch| switch.reply)
        .into_iter()
        .chain(control.switch.locked().take().map(|request| request.reply));
    for reply in late_switches {
        let _ = reply.send(Err(AppError::Stale(
            "The capture stopped before the source switched".into(),
        )));
    }

    // no sample may arrive after the final flush
    drop(stream);
    levels.publish(VoiceAudioLevelPayload {
        session_id: control.session_id,
        is_capturing: false,
        level: 0.0,
        peak: 0.0,
        channels: (channels > 1).then(|| vec![0.0; channels]),
    });

    // what was captured goes out first, whatever ended the capture: the
    // words spoken last are still transcribed
    let is_muted = control.is_microphone_muted.load(Ordering::Relaxed);
    let can_mute_mono = matches!(active_source, CaptureSource::Microphone);
    let is_delivered = loop {
        match flush_pending(
            &context,
            sink,
            1,
            recording.as_mut(),
            Some(&mut dump),
            is_muted && (channels > 1 || can_mute_mono),
            channels,
        ) {
            Some(_) if context.missed_input_samples.load(Ordering::Relaxed) > 0 => {}
            Some(_) => break true,
            None => break false,
        }
    };
    let stream_error = context.stream_error.locked().take();
    let failure_kind = context
        .stream_error_kind
        .locked()
        .take()
        .unwrap_or(context.failure_kind);
    // a recording misses audio only when the buffers overflowed; after any
    // other failure it holds everything up to it
    if recording.is_some()
        && is_delivered
        && stream_error.is_some()
        && failure_kind == CaptureFailureKind::Backlog
    {
        sink.send_event(&CaptureEvent::RecordingFailed {
            message: stream_error.clone().unwrap_or_default(),
        });
    }
    // the file is finalized whether or not anyone still listens
    let late_failure = recording.and_then(|mut recording| {
        if is_delivered && recording.take_gap() {
            sink.send_event(&CaptureEvent::RecordingGap);
        }
        recording.finish()
    });
    if !is_delivered {
        return Ok(());
    }
    // before the end: the listener still knows the session to mark
    if let Some(message) = late_failure {
        sink.send_event(&CaptureEvent::RecordingFailed { message });
    }
    let event = match stream_error {
        Some(message) => CaptureEvent::Error {
            message,
            kind: failure_kind,
        },
        None if control.superseded.load(Ordering::SeqCst) => CaptureEvent::Superseded,
        None => CaptureEvent::End,
    };
    sink.send_event(&event);
    Ok(())
}

/// The loudest level of each channel of interleaved samples since it was
/// last taken. Computed in place without temporary allocations.
struct ChannelLevels {
    levels: Vec<f32>,
}

impl ChannelLevels {
    fn new(channels: usize) -> Self {
        Self {
            levels: vec![0.0; channels],
        }
    }

    fn measure(&mut self, interleaved: &[f32]) {
        let channels = self.levels.len();
        if channels == 0 || interleaved.len() < channels {
            return;
        }
        let frames = interleaved.len() / channels;
        for (channel, level) in self.levels.iter_mut().enumerate() {
            let mut sum_sq = 0.0_f32;
            for frame in 0..frames {
                let sample = sanitize_sample(interleaved[frame * channels + channel]);
                sum_sq += sample * sample;
            }
            let rms = (sum_sq / frames as f32).sqrt().clamp(0.0, 1.0);
            *level = level.max(rms);
        }
    }

    /// `None` for mono: its level is the capture's.
    fn take(&mut self) -> Option<Vec<f32>> {
        if self.levels.len() < 2 {
            return None;
        }
        let channels = self.levels.len();
        Some(std::mem::replace(&mut self.levels, vec![0.0; channels]))
    }
}

/// Sends what has accumulated once it reaches `min_samples`: the number of
/// samples sent, `None` when the receiving side is gone. Quantization from
/// `f32` to PCM16 happens once here at the output boundary.
fn flush_pending<S: EventSink>(
    context: &StreamContext,
    sink: &S,
    min_samples: usize,
    recording: Option<&mut RecordingSink>,
    dump: Option<&mut CaptureDump>,
    is_microphone_muted: bool,
    channels: usize,
) -> Option<usize> {
    let mut raw_samples = {
        let mut pending = context.pending_samples.locked();
        context.append_input_silence(&mut pending);
        if pending.len() < min_samples {
            return Some(0);
        }
        context.pending_timestamp_ns.locked().take();
        std::mem::take(&mut *pending)
    };
    let count = raw_samples.len();
    if is_microphone_muted {
        if channels > 1 {
            for sample in raw_samples.iter_mut().step_by(channels) {
                *sample = 0.0;
            }
        } else {
            raw_samples.fill(0.0);
        }
    }
    let samples: Vec<i16> = raw_samples.into_iter().map(float_to_pcm16).collect();
    // taken whatever the recording, so that it does not pile up
    let unprocessed = context.unprocessed_samples.as_ref().map(|unprocessed| {
        let mut pending = unprocessed.locked();
        let available = pending.len().min(count);
        let mut raw: Vec<_> = pending.drain(..available).collect();
        drop(pending);
        if is_microphone_muted && channels > 1 {
            for sample in raw.iter_mut().step_by(channels) {
                *sample = 0.0;
            }
        }
        raw.into_iter().map(float_to_pcm16).collect::<Vec<i16>>()
    });
    if let Some(recording) = recording {
        match unprocessed {
            Some(unprocessed) if !recording.is_processed() => recording.push(&unprocessed),
            _ => recording.push(&samples),
        }
    }
    let bytes = pcm16_to_le_bytes(&samples);
    if let Some(dump) = dump {
        dump.push(&bytes);
    }
    sink.send_bytes(bytes).then_some(count)
}

/// Keeps frames captured after the outgoing source's final frame.
fn splice_capture_tail(
    tail: &mut Vec<f32>,
    replacement: &[f32],
    delta_ns: i128,
    rate: u32,
    channels: usize,
) {
    let relative_frame = delta_ns * i128::from(rate);
    let first_frame = (relative_frame + relative_frame.signum() * 500_000_000) / 1_000_000_000;
    let old_frames = (tail.len() / channels) as i128;
    let overlap =
        (old_frames - first_frame).clamp(0, (replacement.len() / channels) as i128) as usize;
    let gap = (first_frame - old_frames).clamp(0, i128::from(rate)) as usize;
    tail.extend(std::iter::repeat_n(0.0, gap * channels));
    tail.extend_from_slice(&replacement[overlap * channels..]);
}

pub(crate) struct StreamContext {
    // Accessed while holding pending_samples. Describes the first queued frame.
    pub pending_timestamp_ns: Arc<Mutex<Option<i128>>>,
    pub pending_samples: Arc<Mutex<Vec<f32>>>,
    /// A dropped suffix of the native input, counted under the pending lock.
    pub missed_input_samples: Arc<AtomicU64>,
    /// Ends the capture as soon as the capture loop sees it
    pub stream_error: Arc<Mutex<Option<String>>>,
    /// A stream error the backend may recover from: it ends the capture only
    /// when no samples follow, see `STREAM_ERROR_GRACE`
    pub recoverable_error: Arc<Mutex<Option<String>>>,
    pub microphone_error: Arc<Mutex<Option<String>>>,
    pub current_level: Arc<Mutex<(f32, f32)>>,
    pub callback_count: Arc<AtomicU64>,
    pub stop_flag: Arc<AtomicBool>,
    pub device_sample_rate_hz: u32,
    pub output_sample_rate_hz: u32,
    /// A playback source: silence stands in for the samples it does not
    /// deliver while nothing plays, see `silence_gap`
    pub fills_gaps: bool,
    /// A source whose timing is maintained by its own mixer.
    pub allows_idle: bool,
    /// Interleaved channels of `pending_samples`, 1 for mono
    pub channel_count: u16,
    pub status: Arc<Mutex<SourceStatus>>,
    /// The same samples before the echo gate and the limiter, for a call
    /// recording that is not processed; allocated only when requested.
    pub unprocessed_samples: Option<Arc<Mutex<Vec<f32>>>>,
    /// What an error in `stream_error` means, unless `stream_error_kind`
    /// says otherwise.
    pub failure_kind: CaptureFailureKind,
    /// Set beside `stream_error` by whoever knows better, e.g. a mix that
    /// hands a playback error on.
    pub stream_error_kind: Arc<Mutex<Option<CaptureFailureKind>>>,
    /// Set when a failed microphone records again, see `MicrophoneRestored`.
    pub microphone_restored: Arc<AtomicBool>,
}

/// Turns the interleaved float frames of a native capture, playback or a
/// microphone, into `f32` samples of a `StreamContext`: mixed down and brought
/// to its rate without premature PCM16 quantization.
pub(crate) struct FrameConverter {
    downsampler: Downsampler,
    downmix: ChannelDownmix,
    fade_in: StartupFadeIn,
    channels: usize,
    converted: Vec<f32>,
}

impl FrameConverter {
    /// For a playback source.
    pub(crate) fn new(
        device_sample_rate_hz: u32,
        output_sample_rate_hz: u32,
        channels: usize,
    ) -> Self {
        Self::with_fade_in(
            device_sample_rate_hz,
            output_sample_rate_hz,
            channels,
            PLAYBACK_FADE_IN_MS,
        )
    }

    /// For a microphone: a longer fade-in hides the pop of a waking device.
    pub(crate) fn microphone(
        device_sample_rate_hz: u32,
        output_sample_rate_hz: u32,
        channels: usize,
    ) -> Self {
        Self::with_fade_in(
            device_sample_rate_hz,
            output_sample_rate_hz,
            channels,
            MICROPHONE_FADE_IN_MS,
        )
    }

    fn with_fade_in(
        device_sample_rate_hz: u32,
        output_sample_rate_hz: u32,
        channels: usize,
        fade_in_ms: u32,
    ) -> Self {
        Self {
            downsampler: Downsampler::new(device_sample_rate_hz, output_sample_rate_hz),
            downmix: ChannelDownmix::new(channels.max(1)),
            fade_in: StartupFadeIn::new(device_sample_rate_hz, fade_in_ms),
            channels: channels.max(1),
            converted: Vec::new(),
        }
    }

    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    pub(crate) fn deliver(
        &mut self,
        context: &StreamContext,
        interleaved: &[f32],
        timestamp_ns: Option<i128>,
    ) {
        self.deliver_to(
            &context.pending_samples,
            &context.missed_input_samples,
            &context.current_level,
            &context.callback_count,
            interleaved,
            Some((&context.pending_timestamp_ns, timestamp_ns)),
        );
    }

    /// Delivers `interleaved` frames directly to the shared targets without
    /// requiring a full `StreamContext` on every callback.
    pub(crate) fn deliver_to<T>(
        &mut self,
        pending: &Mutex<Vec<f32>>,
        missed_input_samples: &AtomicU64,
        level_monitor: &Mutex<(f32, f32)>,
        callback_count: &AtomicU64,
        interleaved: &[T],
        timing: Option<(&Mutex<Option<i128>>, Option<i128>)>,
    ) where
        T: Copy,
        f32: cpal::FromSample<T>,
    {
        if interleaved.is_empty() {
            return;
        }
        callback_count.fetch_add(1, Ordering::Relaxed);
        self.converted.clear();
        self.downmix.prepare(interleaved);
        for frame in interleaved.chunks_exact(self.channels) {
            let sample = self.fade_in.apply_f32(self.downmix.next_frame(frame));
            self.downsampler.push_f32(sample, &mut self.converted);
        }
        if self.converted.is_empty() {
            return;
        }
        // Best-effort meter update without stalling the real-time audio callback.
        if let Ok(mut level) = level_monitor.try_lock() {
            let (rms, peak) = compute_audio_level_f32(&self.converted);
            *level = (level.0.max(rms), level.1.max(peak));
        }
        {
            // a panic elsewhere must not silence the microphone for good
            const MAX_PENDING_SAMPLES: usize = TARGET_SAMPLE_RATE_HZ as usize * 30 * 2;
            let mut pending = pending.locked();
            let missed = missed_input_samples.load(Ordering::Relaxed);
            if missed == 0 && pending.len() + self.converted.len() <= MAX_PENDING_SAMPLES {
                if let Some((timestamp, value)) = timing {
                    if pending.is_empty() {
                        *timestamp.locked() = value;
                    }
                }
                pending.extend_from_slice(&self.converted);
            } else {
                missed_input_samples.store(
                    missed.saturating_add(self.converted.len() as u64),
                    Ordering::Relaxed,
                );
            }
        }
    }
}

impl StreamContext {
    fn append_input_silence(&self, pending: &mut Vec<f32>) {
        let missed = self.missed_input_samples.load(Ordering::Relaxed);
        let step = missed.min(u64::from(self.output_sample_rate_hz) * 5);
        if step > 0 {
            let mut stream_error = self.stream_error.locked();
            if stream_error.is_none() {
                *stream_error = Some("The native audio buffer overflowed".into());
                *self.stream_error_kind.locked() = Some(CaptureFailureKind::Backlog);
            }
            drop(stream_error);
            log::warn!("Audio capture lost {step} input samples to a full buffer");
            pending.extend(std::iter::repeat_n(0.0, step as usize));
            self.missed_input_samples
                .store(missed - step, Ordering::Relaxed);
        }
    }

    pub(crate) fn take_timed_input(&self) -> (Vec<f32>, Option<i128>) {
        let mut pending = self.pending_samples.locked();
        self.append_input_silence(&mut pending);
        let timestamp = self.pending_timestamp_ns.locked().take();
        (std::mem::take(&mut *pending), timestamp)
    }

    pub(crate) fn new(
        stop_flag: &Arc<AtomicBool>,
        device_sample_rate_hz: u32,
        output_sample_rate_hz: u32,
    ) -> Self {
        Self {
            pending_samples: Arc::default(),
            pending_timestamp_ns: Arc::default(),
            missed_input_samples: Arc::default(),
            stream_error: Arc::default(),
            recoverable_error: Arc::default(),
            microphone_error: Arc::default(),
            current_level: Arc::default(),
            callback_count: Arc::default(),
            stop_flag: Arc::clone(stop_flag),
            device_sample_rate_hz,
            output_sample_rate_hz,
            fills_gaps: false,
            allows_idle: false,
            channel_count: 1,
            status: Arc::default(),
            unprocessed_samples: None,
            failure_kind: CaptureFailureKind::Microphone,
            stream_error_kind: Arc::default(),
            microphone_restored: Arc::default(),
        }
    }
}

/// A device that is gone does not come back; other errors may pass, see
/// `STREAM_ERROR_GRACE`.
fn is_fatal_stream_error(error: &cpal::StreamError) -> bool {
    matches!(error, cpal::StreamError::DeviceNotAvailable)
}

pub(crate) fn build_input_stream<T>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    context: &StreamContext,
) -> Result<cpal::Stream, AppError>
where
    T: cpal::SizedSample,
    f32: cpal::FromSample<T>,
{
    let channels = usize::from(config.channels);
    if channels == 0 {
        return Err(AppError::ServiceUnavailable(
            "The input device reports no channels".into(),
        ));
    }
    let callback_count = Arc::clone(&context.callback_count);
    let pending_samples = Arc::clone(&context.pending_samples);
    let missed_input_samples = Arc::clone(&context.missed_input_samples);
    let level_monitor = Arc::clone(&context.current_level);
    let stream_error = Arc::clone(&context.stream_error);
    let recoverable_error = Arc::clone(&context.recoverable_error);
    let error_stop_flag = Arc::clone(&context.stop_flag);
    let mut converter = FrameConverter::microphone(
        context.device_sample_rate_hz,
        context.output_sample_rate_hz,
        channels,
    );
    let error_callback = move |error: cpal::StreamError| {
        let message = format!("Audio input stream failed: {error}");
        if is_fatal_stream_error(&error) {
            log::error!("Voice capture audio input stream error: {error}");
            *stream_error.locked() = Some(message);
            error_stop_flag.store(true, Ordering::SeqCst);
        } else {
            log::warn!("Voice capture audio input stream error: {error}");
            *recoverable_error.locked() = Some(message);
        }
    };
    device
        .build_input_stream(
            config,
            move |data: &[T], _| {
                converter.deliver_to(
                    &pending_samples,
                    &missed_input_samples,
                    &level_monitor,
                    &callback_count,
                    data,
                    None,
                );
            },
            error_callback,
            None,
        )
        .map_err(|error| {
            let message = error.to_string();
            if message
                .to_ascii_lowercase()
                .contains("device or resource busy")
            {
                AppError::Busy(message)
            } else {
                AppError::ServiceUnavailable(message)
            }
        })
}

#[cfg(test)]
mod tests;
