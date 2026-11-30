//! Persist the main window's geometry in the device directory.
use super::MAIN_WINDOW_LABEL;
use crate::errors::AppError;
use crate::services::{platform::session, storage::app_paths::AppPaths};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_window_state::{AppHandleExt, StateFlags, WindowExt};

pub(super) fn setup(app: &AppHandle) -> Result<(), AppError> {
    let path = AppPaths::resolve(app)?
        .device_dir
        .join(".window-state.json");
    // The plugin joins its filename to app_config_dir. An absolute filename
    // keeps the state in AppPaths, including on Windows and in dev instances.
    let Some(filename) = path.to_str() else {
        log::warn!("Window geometry requires a Unicode device directory");
        return Ok(());
    };

    let mut flags = StateFlags::SIZE | StateFlags::MAXIMIZED;
    if !session::current().is_wayland() {
        flags |= StateFlags::POSITION;
    }

    app.plugin(
        tauri_plugin_window_state::Builder::new()
            .with_filename(filename)
            .with_filter(|label| label == MAIN_WINDOW_LABEL)
            .with_state_flags(flags)
            // Restore before startup activation can show the window.
            .skip_initial_state(MAIN_WINDOW_LABEL)
            .build(),
    )?;
    app.manage(flags);
    Ok(())
}

pub(super) fn restore(window: &WebviewWindow) {
    if let Some(flags) = window.try_state::<StateFlags>() {
        if let Err(error) = window.restore_state(*flags) {
            log::warn!("Could not restore main window geometry: {error}");
        }
    }
}

pub(super) fn hide(window: &WebviewWindow) -> tauri::Result<()> {
    if window.label() == MAIN_WINDOW_LABEL && window.is_visible().unwrap_or(false) {
        let app = window.app_handle();
        if let Some(flags) = app.try_state::<StateFlags>() {
            if let Err(error) = app.save_window_state(*flags) {
                log::warn!("Could not save main window geometry: {error}");
            }
        }
    }
    window.hide()
}
