//! The events the backend sends to the webviews. Each names its payload type,
//! so what is emitted cannot drift from the generated bindings the webview
//! listens with.

use serde::Serialize;
use tauri::{Emitter, EventTarget, Runtime};
use ts_rs::TS;

use crate::models::{
    ChatsChangedEvent, DesktopSnapshot, DialogsChangedEvent, OpenMainChatEvent,
    SettingsConflictEvent, StorageChangedEvent,
};
use crate::services::selection_replace::SelectionRunEvent;
use crate::services::voice::VoiceAudioLevelPayload;

pub trait DesktopEvent {
    const NAME: &'static str;
    type Payload: Serialize + Clone + TS;
}

/// Emits `E` to every webview.
pub fn emit<E: DesktopEvent, R: Runtime>(
    emitter: &impl Emitter<R>,
    payload: E::Payload,
) -> tauri::Result<()> {
    emitter.emit(E::NAME, payload)
}

/// Emits `E` to the webview `target` only, e.g. a window label.
pub fn emit_to<E: DesktopEvent, R: Runtime>(
    emitter: &impl Emitter<R>,
    target: impl Into<EventTarget>,
    payload: E::Payload,
) -> tauri::Result<()> {
    emitter.emit_to(target, E::NAME, payload)
}

macro_rules! desktop_events {
    ($($(#[$doc:meta])* $event:ident = $name:literal => $payload:ty;)*) => {
        $(
            $(#[$doc])*
            pub struct $event;
            impl DesktopEvent for $event {
                const NAME: &'static str = $name;
                type Payload = $payload;
            }
        )*

        /// Every event with the TypeScript type of its payload, for the bindings.
        #[cfg(test)]
        pub fn typescript_payloads(cfg: &ts_rs::Config) -> Vec<(&'static str, String)> {
            vec![$(($name, <$payload as TS>::name(cfg))),*]
        }

        /// The payload types the bindings declare.
        #[cfg(test)]
        pub fn visit_payloads(visitor: &mut impl ts_rs::TypeVisitor) {
            $(visitor.visit::<$payload>();)*
        }
    };
}

desktop_events! {
    /// The app is about to quit; carries the id the settings acknowledge with.
    QuitRequested = "app://quit-requested" => u64;
    QuitCancelled = "app://quit-cancelled" => ();
    /// Relative paths changed by synchronization, or local workspace writes.
    StorageChanged = "app://storage-changed" => StorageChangedEvent;
    PluginsChanged = "app://plugins-changed" => ();
    SecretsChanged = "app://secrets-changed" => ();
    StateChanged = "app://state-changed" => DesktopSnapshot;
    HotkeysChanged = "app://hotkeys-changed" => ();
    OpenTransferredChat = "app://open-transferred-chat" => crate::models::ChatTransfer;
    ScreenshotFailed = "app://screenshot-failed" => crate::errors::ErrorCode;
    ScreenshotSelectArea = "app://screenshot-select-area" => crate::models::ScreenshotAreaSelection;
    /// The area selector closed: answered, cancelled or no longer current.
    ScreenshotSelectAreaClosed = "app://screenshot-select-area-closed" => ();
    OpenMainChat = "app://open-main-chat" => OpenMainChatEvent;
    OpenMainEditor = "app://open-main-editor" => EditorTransfer;
    /// A chat history changed in storage.
    ChatsChanged = "app://chats-changed" => ChatsChangedEvent;
    /// The dialog history changed in storage.
    DialogsChanged = "app://dialogs-changed" => DialogsChangedEvent;
    /// The editor history changed in storage.
    EditorHistoryChanged = "app://editor-history-changed" => ();
    /// A settings save merged a change another device synced into the same
    /// fields; the change of this device won.
    SettingsConflict = "app://settings-conflict" => SettingsConflictEvent;
    /// The user closed the main window rather than hid it.
    MainWindowClosed = "app://main-window-closed" => ();
    #[cfg_attr(not(feature = "activation-bench"), allow(dead_code))]
    ActivationMetricsStart = "app://activation-metrics-start" => ActivationMetricsRequest;
    #[cfg_attr(not(feature = "activation-bench"), allow(dead_code))]
    ActivationMetricsCollect = "app://activation-metrics-collect" => ActivationMetricsRequest;
    /// A repeated activation confirms the open voice input; carries its
    /// activation id.
    VoiceFinish = "app://voice-finish" => u64;
    /// A repeated action-menu activation turns its page; carries the
    /// activation id and the requested 0-based page index.
    ActionPageTurn = "app://action-page-turn" => ActionPageTurnEvent;
    /// The held voice hotkey was released (Push-to-Talk); carries the
    /// activation id. It ends a recording, never starts one.
    VoiceRelease = "app://voice-release" => u64;
    VoiceAudioLevel = "app://voice-audio-level" => VoiceAudioLevelPayload;
    SelectionRun = "app://selection-run" => SelectionRunEvent;
    SelectionCancel = "app://selection-cancel" => SelectionCancelEvent;
    /// A run was refused while another command runs; to the quick window,
    /// which tells it in the running overlay.
    CommandRunRejected = "app://command-run-rejected" => CommandRunRejectedEvent;
    /// Lifecycle of the quiet command run.
    QuietRunChanged = "app://quiet-run-changed" => QuietRunEvent;
    /// Carries the id of the job to stop.
    ExternalJobCancel = "app://external-job-cancel" => String;
    /// Asks every window to end what it shows gracefully before an external
    /// request; carries the request id to answer with `visible_work_ended`.
    EndVisibleWork = "app://end-visible-work" => u64;
    /// What the subtitles of the dialog show; to the subtitles window.
    SubtitlesChanged = "app://subtitles-changed" =>
        crate::services::runtime::subtitles_window::SubtitlesView;
    /// A button of the subtitles; to the main window, where the dialog runs.
    SubtitlesActionRequested = "app://subtitles-action-requested" =>
        crate::services::runtime::subtitles_window::SubtitlesAction;
    /// The strip was hidden without the main window asking, e.g. the window
    /// shown from the tray; carries where it was, to be remembered. To the
    /// main window.
    SubtitlesHidden = "app://subtitles-hidden" =>
        Option<crate::services::runtime::subtitles_window::WindowGeometry>;
    /// The Billing OAuth sign-in state changed.
    BillingAuthChanged = "app://billing-auth-changed" =>
        crate::services::billing_auth::BillingAuthStatus;
}

/// A text handed over to the editor of the main window.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields = nullable)]
pub struct EditorTransfer {
    pub text: Option<String>,
    /// The text before an AI transformation, for the editor history.
    pub source_text: Option<String>,
}

/// Asks the quick window to start or collect the activation metrics `id`.
#[derive(Debug, Clone, Serialize, TS)]
#[cfg_attr(not(feature = "activation-bench"), allow(dead_code))]
pub struct ActivationMetricsRequest {
    pub id: u64,
}

/// Asks the open action menu of `activation_id` to turn to `page_index`, or to
/// advance to the next page when `page_index` repeats the last requested page.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ActionPageTurnEvent {
    pub activation_id: u64,
    pub page_index: usize,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SelectionCancelEvent {
    pub run_id: u64,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct CommandRunRejectedEvent {
    /// The command that was not started.
    pub command_name: String,
    /// The command that runs.
    pub running_command_name: String,
}

#[derive(Clone, Debug, serde::Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct QuietRunEvent {
    pub job_id: String,
    pub command_name: String,
    pub state: tyco_activation_protocol::JobState,
    #[ts(type = "number | null")]
    pub started_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub history_id: Option<String>,
}
