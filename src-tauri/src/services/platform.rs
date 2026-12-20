//! Platform boundary for global activation and interaction with foreign windows.
//! Code outside this module asks it rather than checking the OS or the session
//! itself; backends for a single platform live in its submodule.

pub(crate) mod audio;
pub(crate) mod clipboard;
mod file_manager;
pub(crate) mod filesystem;
mod foreground_context;
pub(crate) mod hotkeys;
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
pub mod keychain;
#[cfg(any(target_os = "linux", target_os = "windows", test))]
mod line_copy;
pub mod machine;
#[cfg(any(target_os = "windows", test))]
mod native_selection;
pub mod notifications;
mod panel_surface;
pub(crate) mod process;
pub(crate) mod screenshot;
pub(crate) mod selection;
pub mod session;
pub mod session_files;
pub mod shell;
mod shortcut_settings;
pub mod system_info;
pub(crate) mod terminals;
mod text_injector;
mod titlebar;
mod webview;
pub mod window_tracker;

#[cfg(target_os = "linux")]
pub mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
pub mod windows;

pub(crate) use clipboard::ClipboardSnapshot;
pub use file_manager::{open_dir, open_file, open_web_page};
pub use foreground_context::{
    capture_foreground_target, capture_selection, focus_paste_target, offer_activation_token,
    restore_foreground_target, ForegroundTarget, RESTORES_FOCUS_BEFORE_HIDING,
};
pub use panel_surface::{
    apply_panel_surface, attach_panel_surface, attach_subtitles_surface, cover_output,
    defer_quick_reveal, disable_panel_keyboard, focus_window, is_layer_shell_supported,
    is_panel_relocating, reclaim_panel_keyboard, remap_unfocused_panel, select_panel_monitor,
    set_panel_input_region, set_window_opacity, settle_panel_keyboard, target_monitor_point,
    uncover_output, InputRegion, PanelKeyboardMode,
};
pub use shortcut_settings::{has_shortcut_settings, open_shortcut_settings};
pub use text_injector::{
    request_text_insertion_permission, text_insertion_status, TextInsertionStatus,
};
pub(crate) use text_injector::{SystemTextInjector, TextInjector};
pub use titlebar::enable_titlebar_buttons;
pub use webview::allow_clipboard_read;

/// Shows the status bubble as `request` says, or hides it for `None`; only
/// Linux has one so far. Runs on the main thread.
pub fn update_status_overlay(
    request: Option<crate::services::status_overlay::StatusOverlayRequest>,
) {
    #[cfg(target_os = "linux")]
    linux::status_overlay::update(request);
    #[cfg(not(target_os = "linux"))]
    let _ = request;
}

/// The directory of this user's runtime files that only they can reach,
/// `XDG_RUNTIME_DIR`; `None` where the session has none.
#[cfg(all(unix, feature = "activation-bench"))]
pub fn user_runtime_dir() -> Option<std::path::PathBuf> {
    std::env::var_os("XDG_RUNTIME_DIR").map(std::path::PathBuf::from)
}

/// Starts what follows the desktop session: the window tracker, plus the
/// D-Bus API and the primary selection watcher on Linux, and waits briefly
/// for the tracker to report the window Tyco was started from.
/// `on_window_change` hears of each window the user turns to or closes.
pub fn start_session_services(
    app: &tauri::AppHandle,
    on_window_change: fn(&tauri::AppHandle, window_tracker::TrackerChange),
) -> Result<(), crate::errors::AppError> {
    #[cfg(target_os = "linux")]
    return linux::start_session_services(app, on_window_change);
    #[cfg(target_os = "windows")]
    {
        use tauri::Manager;
        let handle = app.clone();
        windows::foreground_tracker::spawn_tracker(
            &app.state::<crate::services::background::BackgroundServices>(),
            move |change| on_window_change(&handle, change),
        )?;
        window_tracker::wait_for_startup(std::time::Duration::from_millis(800));
        Ok(())
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    {
        let _ = (app, on_window_change);
        Ok(())
    }
}

/// Releases session-scoped platform workers that are not tied to `BackgroundServices`.
pub fn shutdown_session_services() {
    #[cfg(target_os = "linux")]
    linux::remote_desktop::shutdown();
}
