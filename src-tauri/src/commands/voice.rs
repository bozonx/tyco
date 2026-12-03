use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;

use crate::errors::AppError;
use crate::services::voice;
use crate::services::voice::apps::AudioAppsWatches;
use crate::services::voice::session::VoiceSessionState;
use crate::services::voice::{AudioInputDevice, CaptureSource, VoiceCaptureInfo};

/// Lists the microphones available on this machine.
#[tauri::command]
pub async fn list_input_devices() -> Result<Vec<AudioInputDevice>, AppError> {
    crate::services::background::run_blocking(voice::list_input_devices).await?
}

/// Starts recording `source`, the microphone by default; PCM16 chunks, then
/// `end` or `error`, arrive through `on_audio`. A dialog with `is_recorded`
/// is also recorded to a new file under `dialogs/recordings/<dialog_id>/`, see
/// `VoiceCaptureInfo::recording_file`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn start_voice_capture(
    app: tauri::AppHandle,
    state: State<'_, VoiceSessionState>,
    on_audio: Channel<InvokeResponseBody>,
    source: Option<CaptureSource>,
    microphone_id: Option<String>,
    is_recorded: Option<bool>,
    dialog_id: Option<String>,
    is_microphone_muted: Option<bool>,
) -> Result<VoiceCaptureInfo, AppError> {
    voice::start_capture(
        &app,
        &state,
        source.unwrap_or_default(),
        microphone_id,
        is_recorded.unwrap_or(false),
        dialog_id,
        is_microphone_muted,
        on_audio,
    )
    .await
}

#[tauri::command]
pub async fn stop_voice_capture(
    state: State<'_, VoiceSessionState>,
    session_id: Option<u64>,
) -> Result<(), AppError> {
    voice::stop_capture(&state, session_id).await
}

/// Sets whether the microphone channel is muted in the running capture.
#[tauri::command]
pub async fn set_capture_microphone_muted(
    state: State<'_, VoiceSessionState>,
    session_id: Option<u64>,
    is_muted: bool,
) -> Result<(), AppError> {
    voice::set_microphone_muted(&state, session_id, is_muted).await
}

/// Records another playback source in the running capture `session_id`.
#[tauri::command]
pub async fn switch_capture_source(
    state: State<'_, VoiceSessionState>,
    session_id: u64,
    source: CaptureSource,
) -> Result<(), AppError> {
    voice::switch_capture_source(&state, session_id, source).await
}

/// Sends the applications that play sound through `on_apps` until
/// `unwatch_audio_apps`; returns the watch id.
#[tauri::command]
pub async fn watch_audio_apps(
    watches: State<'_, AudioAppsWatches>,
    on_apps: Channel<InvokeResponseBody>,
) -> Result<u64, AppError> {
    let watches = watches.inner().clone();
    crate::services::background::run_blocking(move || voice::apps::watch(&watches, on_apps)).await?
}

#[tauri::command]
pub async fn unwatch_audio_apps(
    watches: State<'_, AudioAppsWatches>,
    watch_id: u64,
) -> Result<(), AppError> {
    let watches = watches.inner().clone();
    crate::services::background::run_blocking(move || voice::apps::unwatch(&watches, watch_id))
        .await
}

/// Opens the folder of the call recordings in the data folder (or of one
/// dialog), creating it.
#[tauri::command]
pub async fn open_recordings_folder(
    app: tauri::AppHandle,
    dialog_id: Option<String>,
) -> Result<(), AppError> {
    crate::services::background::run_blocking(move || {
        crate::services::storage::recordings::open_folder(&app, dialog_id.as_deref())
    })
    .await?
}

/// Which of the recordings `files` of `dialog_id` are there.
#[tauri::command]
pub async fn check_dialog_recordings(
    app: tauri::AppHandle,
    dialog_id: String,
    files: Vec<String>,
) -> Result<Vec<bool>, AppError> {
    crate::services::background::run_blocking(move || {
        crate::services::storage::recordings::check(&app, &dialog_id, &files)
    })
    .await?
}

/// Opens the folder of the recording `(dialog_id, file)` in the file manager.
#[tauri::command]
pub async fn show_dialog_recording(
    app: tauri::AppHandle,
    dialog_id: String,
    file: String,
) -> Result<(), AppError> {
    crate::services::background::run_blocking(move || {
        crate::services::storage::recordings::show(&app, &dialog_id, &file)
    })
    .await?
}

/// A seekable media URL for a finished recording on Linux.
#[tauri::command]
pub async fn dialog_recording_stream_url(
    app: tauri::AppHandle,
    dialog_id: String,
    file: String,
) -> Result<String, AppError> {
    #[cfg(target_os = "linux")]
    return crate::services::media_protocol::recording_url(app, &dialog_id, &file).await;
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, dialog_id, file);
        Err(AppError::ServiceUnavailable(
            "The Linux recording stream is not available here".into(),
        ))
    }
}

/// The bytes of a finished call recording `(dialog_id, file)`.
#[tauri::command]
pub async fn read_dialog_recording(
    app: tauri::AppHandle,
    dialog_id: String,
    file: String,
) -> Result<tauri::ipc::Response, AppError> {
    crate::services::background::run_blocking(move || {
        crate::services::storage::recordings::read_file(&app, &dialog_id, &file)
            .map(tauri::ipc::Response::new)
    })
    .await?
}

/// Removes an unlinked recording `(dialog_id, file)` unless the saved dialog
/// still names it.
#[tauri::command]
pub async fn discard_dialog_recording(
    app: tauri::AppHandle,
    dialog_id: String,
    file: String,
) -> Result<(), AppError> {
    crate::services::background::run_blocking(move || {
        crate::services::storage::discard_dialog_recording(&app, dialog_id, file)
    })
    .await?
}
