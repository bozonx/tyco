use crate::locks::MutexExt;
mod lifecycle;
mod panel_layer;
pub mod screenshot;
pub mod settings_shutdown;
pub mod subtitles_window;
mod target_focus;
mod target_paste;
mod tray;
mod warmup;
mod window_geometry;
mod window_visibility;

pub use lifecycle::{create_windows, manage_state, request_exit, request_restart, setup, shutdown};
pub use panel_layer::{
    reclaim_quick_keyboard, reposition_quick_window, reveal_quick_window, set_quick_input_region,
};
pub use target_focus::{follow_target_window, forget_target_window, wait_until_unfocused};
pub use target_paste::paste_into_target;
pub(crate) use tray::{quiet_run_label, set_tray_quiet_run};
pub use tray::{set_tray_menu_labels, set_tray_recording, QuietRunLabels};
pub use window_visibility::{
    handle_window_event, hide_active_window, hide_quick_window_on_blur, hide_window,
    hide_window_without_refocus, open_main_chat, open_main_editor, show_application,
    show_application_as_is, switch_quick_mode,
};

use self::panel_layer::{is_quick_window_shown, panel_layer, PanelLayerState};
use self::target_focus::has_focused_window;
use self::window_visibility::hide_inactive_window;

use std::sync::Mutex;

use super::activation::coordinator::{ActivationCoordinator, ActivationHost};
pub use super::activation::Activation;
use super::activation::{ActivationMode, WindowProfile, WINDOW_SIZE};
use super::platform::PanelKeyboardMode;

use tauri::{AppHandle, Manager};

use crate::errors::AppError;
use crate::state::AppState;

pub const MAIN_WINDOW_LABEL: &str = "main";
pub const QUIET_WINDOW_LABEL: &str = "quiet";
pub const QUICK_WINDOW_LABEL: &str = "quick";
pub const FOCUS_RELEASE_TIMEOUT: std::time::Duration = std::time::Duration::from_millis(300);

/// Whether the quick window can be dragged: Tauri's `startDragging` moves a
/// regular window (Windows, X11, GNOME on Wayland), not a layer-shell one.
pub(crate) fn can_move_overlay(is_layer_shell: bool) -> bool {
    !is_layer_shell
}

pub fn emit_state(app: &AppHandle, state: &AppState) -> Result<(), AppError> {
    let snapshot = state.snapshot();
    crate::events::emit::<crate::events::StateChanged, _>(app, snapshot)?;

    Ok(())
}

/// A committed state change stays successful even if its notification fails.
pub fn publish_state(app: &AppHandle, state: &AppState) {
    if let Err(error) = emit_state(app, state) {
        log::warn!("Could not publish desktop state: {error}");
    }
}

pub(super) struct RuntimeWindows {
    active_label: Mutex<&'static str>,
}

impl Default for RuntimeWindows {
    fn default() -> Self {
        Self {
            active_label: Mutex::new(MAIN_WINDOW_LABEL),
        }
    }
}

impl RuntimeWindows {
    pub(super) fn active_label(&self) -> &'static str {
        *self.active_label.locked()
    }

    pub(super) fn set_active_label(&self, label: &'static str) {
        *self.active_label.locked() = label;
    }
}

/// Execute window operations serially and return their actual result to the caller.
/// Tauri executes this closure inline when already on the main thread.
pub(super) fn on_main_thread(
    app: &AppHandle,
    action: impl FnOnce(&AppHandle) -> Result<(), AppError> + Send + 'static,
) -> Result<(), AppError> {
    let handle = app.clone();
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    app.run_on_main_thread(move || {
        let _ = sender.send(action(&handle));
    })?;
    receiver
        .recv()
        .map_err(|error| AppError::Failed(error.to_string()))?
}

struct RuntimeActivationHost<'a> {
    app: &'a AppHandle,
    foreground_target: Option<super::platform::ForegroundTarget>,
    monitor_point: Option<(i32, i32)>,
}

impl ActivationHost for RuntimeActivationHost<'_> {
    fn foreground_target(&self) -> Option<super::platform::ForegroundTarget> {
        self.foreground_target.clone()
    }

    fn has_focused_window(&self) -> bool {
        has_focused_window(self.app)
    }

    fn user_config(&self) -> std::sync::Arc<serde_json::Value> {
        self.app.state::<AppState>().user_config()
    }

    fn activate(&self, activation: Activation) -> Result<(), AppError> {
        activate_on_main_thread(self.app, activation, self.monitor_point)
    }
}

pub(super) fn is_mode_available(config: &serde_json::Value, mode: ActivationMode) -> bool {
    use crate::models::user_config::{is_dialog_available, is_in_development};

    match mode {
        ActivationMode::Dialog => is_dialog_available(config),
        ActivationMode::VoiceCommands | ActivationMode::CommandRun => is_in_development(config),
        _ => true,
    }
}

pub fn activate(app: &AppHandle, activation: Activation) -> Result<(), AppError> {
    if app
        .try_state::<super::storage::user_data::UserData>()
        .is_some_and(|data| {
            matches!(
                data.state().status,
                crate::models::UserDataStatus::NotInitialized
                    | crate::models::UserDataStatus::NotConnected
            )
        })
    {
        return show_application(app);
    }
    if !is_mode_available(&app.state::<AppState>().user_config(), activation.mode) {
        return Err(AppError::ServiceUnavailable(format!(
            "The mode {} is disabled",
            activation.mode.as_str()
        )));
    }
    if activation.mode.is_screenshot() {
        let snapshot = app.state::<AppState>().snapshot();
        if !activation
            .finishes_open_voice_input(snapshot.activation.mode, snapshot.window.is_window_shown)
        {
            return screenshot::activate(app, activation);
        }
    }
    let foreground_target = if activation.target_window_id.is_none() {
        super::platform::capture_foreground_target()
    } else {
        None
    };
    let monitor_point = if window_label_for_mode(activation.mode) == QUICK_WINDOW_LABEL {
        super::platform::target_monitor_point(activation.target_window_id.as_deref().or_else(
            || {
                foreground_target
                    .as_ref()
                    .map(|target| target.as_platform_id())
            },
        ))
    } else {
        None
    };
    let handle = app.clone();
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    // Generation allocation and window mutation share the main-thread queue.
    // Never hold the coordinator lock while waiting for that queue.
    app.run_on_main_thread(move || {
        if handle.state::<AppState>().is_quitting() {
            let _ = sender.send(Err(AppError::ServiceUnavailable(
                "Application is stopping".into(),
            )));
            return;
        }
        let snapshot = handle.state::<AppState>().snapshot();
        if activation
            .finishes_open_voice_input(snapshot.activation.mode, snapshot.window.is_window_shown)
        {
            let result = crate::events::emit_to::<crate::events::VoiceFinish, _>(
                &handle,
                QUICK_WINDOW_LABEL,
                snapshot.activation.activation_id,
            )
            .map(|()| None)
            .map_err(AppError::from);
            let _ = sender.send(result);
            return;
        }
        if activation
            .turns_open_action_page(snapshot.activation.mode, snapshot.window.is_window_shown)
        {
            let page_index = activation.action_page_index.unwrap_or(0);
            let capture = handle
                .state::<ActivationCoordinator>()
                .capture_for_current(snapshot.activation.target_window_id.as_deref());
            let result = crate::events::emit_to::<crate::events::ActionPageTurn, _>(
                &handle,
                QUICK_WINDOW_LABEL,
                crate::events::ActionPageTurnEvent {
                    activation_id: snapshot.activation.activation_id,
                    page_index,
                },
            )
            .map(|()| capture)
            .map_err(AppError::from);
            let _ = sender.send(result);
            return;
        }
        let result = handle.state::<ActivationCoordinator>().begin(
            &RuntimeActivationHost {
                app: &handle,
                foreground_target,
                monitor_point,
            },
            activation,
        );
        let _ = sender.send(result);
    })?;
    let request = receiver
        .recv()
        .map_err(|error| AppError::Failed(error.to_string()))??;
    if let Some(request) = request {
        let handle = app.clone();
        let services = app.state::<super::background::BackgroundServices>();
        // the window is shown already: the activation stands without a context
        let spawned = services.spawn_thread("activation-selection", move |stop| {
            if stop.is_stopped() {
                return;
            }
            let selected_text = tauri::async_runtime::block_on(super::platform::capture_selection(
                request.foreground_target.clone(),
            ));
            if stop.is_stopped() {
                return;
            }
            if let Err(error) = on_main_thread(&handle, move |app| {
                app.state::<ActivationCoordinator>().publish(&request, || {
                    let state = app.state::<AppState>();
                    state.update_snapshot(|snapshot| {
                        snapshot.activation.selected_text.clone_from(&selected_text)
                    });
                    emit_state(app, &state)
                })
            }) {
                log::warn!("Could not publish captured foreground context: {error}");
            }
        });
        if let Err(error) = spawned {
            log::warn!("Could not capture the foreground context: {error}");
        }
    }
    Ok(())
}

fn activate_on_main_thread(
    app: &AppHandle,
    activation: Activation,
    monitor_point: Option<(i32, i32)>,
) -> Result<(), AppError> {
    if !activation.mode.is_screenshot() {
        app.state::<super::chat_images::ChatImages>()
            .lock()
            .release_owner(super::screenshot::OWNER);
    }
    let window_label = window_label_for_mode(activation.mode);
    let is_quick_window = window_label == QUICK_WINDOW_LABEL;
    app.state::<RuntimeWindows>().set_active_label(window_label);
    if !is_quick_window {
        hide_inactive_window(app, window_label)?;
    }
    let window = app
        .get_webview_window(window_label)
        .ok_or_else(|| AppError::ServiceUnavailable(format!("Window {window_label} not found")))?;
    let state = app.state::<AppState>();

    if is_quick_window {
        // Keep the quick window transparent until the webview draws the new
        // activation, so the compositor does not flash the previous buffer.
        super::platform::defer_quick_reveal(&window)?;
        let layer = panel_layer(app);
        if layer.is_some() {
            super::platform::remap_unfocused_panel(&window)?;
        }
        super::platform::select_panel_monitor(&window, monitor_point, layer)?;
        // a layer surface takes its size from `apply_panel_surface`
        if layer.is_none() {
            let (width, height) = WINDOW_SIZE;
            window.set_size(tauri::LogicalSize::new(width, height))?;
            window.set_decorations(false)?;
        }
        // a region left by the previous session must not hide the new content
        super::platform::set_panel_input_region(&window, None)?;
        super::platform::apply_panel_surface(&window, activation.mode.profile(), layer)?;
    } else {
        super::platform::set_window_opacity(&window, 1.0)?;
        window.set_decorations(true)?;
        window.set_resizable(true)?;
        if state.snapshot().window.is_window_shown && !has_focused_window(app) {
            let _ = window_geometry::hide(&window);
        }
    }

    let quick_input_text = activation.initial_quick_input_text();
    state.update_snapshot(|snapshot| {
        snapshot.activation.quick_input_text = quick_input_text;
        snapshot.activation.activation_id = snapshot.activation.activation_id.wrapping_add(1);
        snapshot.activation.mode = Some(activation.mode);
        snapshot.activation.target_app_name =
            target_focus::target_app_name(activation.target_window_id.as_deref());
        snapshot.activation.target_window_id = activation.target_window_id;
        snapshot.activation.selected_text = activation.selected_text;
        snapshot.activation.screenshot_profile_id = activation.screenshot_profile_id;
        snapshot.activation.screenshots = activation.screenshots;
        snapshot.activation.screenshot = activation.screenshot;
        snapshot.activation.action_page_index = activation.action_page_index;
        snapshot.activation.custom_action_index = activation.custom_action_index;
        snapshot.activation.history_origin = activation.history_origin;
        snapshot.activation.settings_tab = activation.settings_tab;
        snapshot.activation.command_run = activation.command_run;
        snapshot.activation.action_origin = activation.action_origin;
        snapshot.window.is_window_shown = true;
        snapshot.window.window_profile = activation.mode.profile();
    });
    log::debug!(
        "Activated {:?} from {:?}",
        activation.mode,
        activation.source
    );
    let emitted = emit_state(app, &state);

    window.set_focusable(true)?;
    // Non-GTK windows are shown only after the frontend renders the activation.
    if is_quick_window && !cfg!(target_os = "linux") {
        return emitted;
    }
    window.show()?;
    super::activation::metrics::mark_show(app);
    if let Err(error) = window.unminimize() {
        log::warn!("Could not unminimize window: {error}");
    }
    if let Err(error) = crate::services::platform::focus_window(&window) {
        log::warn!("Could not focus window: {error}");
    }

    emitted
}

fn window_label_for_mode(mode: ActivationMode) -> &'static str {
    match mode {
        ActivationMode::QuickInput
        | ActivationMode::Voice
        | ActivationMode::Listen
        | ActivationMode::SelectionActions
        | ActivationMode::VoiceCommands
        | ActivationMode::Correction
        | ActivationMode::Translation
        | ActivationMode::Styling
        | ActivationMode::Transformation
        | ActivationMode::QuickAiRequest
        | ActivationMode::VoiceQuickAiRequest
        | ActivationMode::ScreenshotQuickAiRequest
        | ActivationMode::VoiceScreenshotQuickAiRequest
        | ActivationMode::ChatPrompts
        | ActivationMode::Favorites
        | ActivationMode::CustomAction
        | ActivationMode::CommandRun => QUICK_WINDOW_LABEL,
        ActivationMode::Editor
        | ActivationMode::Chat
        | ActivationMode::History
        | ActivationMode::Dialog
        | ActivationMode::Config => MAIN_WINDOW_LABEL,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_labels_match_the_webview() {
        let labels = include_str!("../../../packages/shared/src/desktop/windows.ts");
        assert!(labels.contains(&format!("MAIN: '{MAIN_WINDOW_LABEL}'")));
        assert!(labels.contains(&format!("QUICK: '{QUICK_WINDOW_LABEL}'")));
        assert!(labels.contains(&format!("QUIET: '{QUIET_WINDOW_LABEL}'")));
    }

    #[test]
    fn quick_modes_use_the_quick_window_and_main_modes_use_the_main_window() {
        for mode in [
            ActivationMode::QuickInput,
            ActivationMode::Voice,
            ActivationMode::SelectionActions,
            ActivationMode::Correction,
            ActivationMode::Translation,
            ActivationMode::Styling,
            ActivationMode::Transformation,
            ActivationMode::QuickAiRequest,
            ActivationMode::VoiceQuickAiRequest,
            ActivationMode::ChatPrompts,
            ActivationMode::Favorites,
            ActivationMode::CommandRun,
        ] {
            assert_eq!(window_label_for_mode(mode), QUICK_WINDOW_LABEL);
        }
        for mode in [
            ActivationMode::Editor,
            ActivationMode::Chat,
            ActivationMode::History,
            ActivationMode::Config,
        ] {
            assert_eq!(window_label_for_mode(mode), MAIN_WINDOW_LABEL);
        }
    }
}
