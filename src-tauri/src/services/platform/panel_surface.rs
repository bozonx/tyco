use crate::models::user_config::{self, ActionMenuPosition};
use serde::Deserialize;
use tauri::{Manager, PhysicalPosition, Position, WebviewWindow};

#[cfg(target_os = "linux")]
use gtk::prelude::*;

use crate::errors::AppError;
use crate::services::activation::{WindowProfile, WINDOW_SIZE};

/// Part of the window, in logical pixels from its top left corner, that takes
/// pointer input.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize, ts_rs::TS)]
pub struct InputRegion {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl InputRegion {
    /// Whole pixels covering the region: it may grow by a fraction of a
    /// pixel, never shrink, so its edges always stay clickable.
    pub fn to_integer_logical_bounds(self) -> (i32, i32, i32, i32) {
        let left = self.x.floor().max(0.0);
        let top = self.y.floor().max(0.0);
        let right = (self.x + self.width).ceil().max(left);
        let bottom = (self.y + self.height).ceil().max(top);
        (
            left as i32,
            top as i32,
            (right - left) as i32,
            (bottom - top) as i32,
        )
    }
}

const PANEL_KEYBOARD_ENV: &str = "TYCO_PANEL_KEYBOARD";

/// How the layer-shell panel takes the keyboard when it is shown.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PanelKeyboardMode {
    /// The compositor decides whether the mapped panel gets the focus.
    #[default]
    OnDemand,
    /// The panel grabs the keyboard when mapped, as in the input-loss lab, and
    /// returns to on-demand once the focus has arrived, so a click elsewhere
    /// still takes the focus away.
    ExclusiveUntilFocused,
}

impl PanelKeyboardMode {
    pub fn from_env() -> Self {
        let value = std::env::var(PANEL_KEYBOARD_ENV).ok();
        let default = if super::session::current().is_kde_wayland() {
            Self::ExclusiveUntilFocused
        } else {
            Self::OnDemand
        };
        Self::parse(value.as_deref(), default)
    }

    fn parse(value: Option<&str>, default: Self) -> Self {
        match value.map(str::trim) {
            None | Some("") => default,
            Some("on-demand") => Self::OnDemand,
            Some("exclusive-until-focused") => Self::ExclusiveUntilFocused,
            Some(other) => {
                log::warn!("Unknown {PANEL_KEYBOARD_ENV} value `{other}`; using {default:?}");
                default
            }
        }
    }
}

#[cfg(target_os = "linux")]
pub fn attach_panel_surface(
    window: &WebviewWindow,
    should_recover: impl Fn() -> bool + Send + Sync + 'static,
) -> Result<(), AppError> {
    let gtk_window = window.gtk_window()?;
    crate::services::platform::linux::layer_shell::attach(&gtk_window);
    window.with_webview(move |webview| {
        let view = webview.inner();
        let Some(window) = view
            .toplevel()
            .and_then(|widget| widget.downcast::<gtk::ApplicationWindow>().ok())
        else {
            return;
        };
        // WebKitGTK may leave the keyboard focus on the toplevel when the
        // panel gets it back from a click, so the page sees no keys
        let focus_view = view.downgrade();
        window.connect_focus_in_event(move |_, _| {
            if let Some(view) = focus_view.upgrade() {
                if !view.has_focus() {
                    log::info!("The quick window got the focus without its webview");
                    view.grab_focus();
                }
            }
            gtk::glib::Propagation::Proceed
        });
        let weak_window = window.downgrade();
        let weak_view = view.downgrade();
        if let Some(display) = gtk::gdk::Display::default() {
            display.connect_monitor_removed(move |display, removed| {
                if let (Some(window), Some(view)) = (weak_window.upgrade(), weak_view.upgrade()) {
                    if should_recover() {
                        recover_removed_monitor(&window, &view, display, removed);
                    }
                }
            });
        }
    })?;
    gtk_window.connect_focus_in_event(|window, _| {
        log::debug!("The quick window got the keyboard focus");
        if KEYBOARD_RECLAIMING.replace(false) {
            clear_reclaim_timer();
            super::linux::layer_shell::set_keyboard(
                window,
                super::linux::layer_shell::KeyboardMode::OnDemand,
            );
        }
        if PANEL_RELOCATING.replace(false) {
            clear_relocation_timer();
            super::linux::layer_shell::set_keyboard(
                window,
                super::linux::layer_shell::KeyboardMode::OnDemand,
            );
        }
        gtk::glib::Propagation::Proceed
    });
    Ok(())
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
pub fn attach_panel_surface(
    _window: &WebviewWindow,
    _should_recover: impl Fn() -> bool + Send + Sync + 'static,
) -> Result<(), AppError> {
    Ok(())
}

/// How long a click on the panel holds the keyboard grab while waiting for
/// the focus, see `reclaim_panel_keyboard`.
#[cfg(target_os = "linux")]
const KEYBOARD_RECLAIM_TIMEOUT: std::time::Duration = std::time::Duration::from_millis(1500);

/// Takes the keyboard back for the shown panel after a click on it that did
/// not bring the focus along: a layer surface grabs the keyboard until the
/// focus arrives, then lets the compositor move it away again; a regular
/// window asks to be focused. Either way the webview gets the toolkit focus.
#[cfg(target_os = "linux")]
pub fn reclaim_panel_keyboard(window: &WebviewWindow, layer: bool) -> Result<(), AppError> {
    use super::linux::layer_shell::{self, KeyboardMode};

    let gtk_window = window.gtk_window()?;
    log::debug!(
        "Reclaiming the keyboard for the quick window: layer {layer}, window active {}",
        gtk_window.is_active()
    );
    if layer {
        layer_shell::set_keyboard(&gtk_window, KeyboardMode::Exclusive);
        KEYBOARD_RECLAIMING.set(true);
        clear_reclaim_timer();
        let weak_window = gtk_window.downgrade();
        let timer = gtk::glib::timeout_add_local_once(KEYBOARD_RECLAIM_TIMEOUT, move || {
            RECLAIM_TIMER.with_borrow_mut(|timer| *timer = None);
            if !KEYBOARD_RECLAIMING.replace(false) {
                return;
            }
            log::info!("The quick window did not get the focus it reclaimed");
            if let Some(window) = weak_window.upgrade() {
                layer_shell::set_keyboard(&window, KeyboardMode::OnDemand);
            }
        });
        RECLAIM_TIMER.with_borrow_mut(|slot| *slot = Some(timer));
    } else {
        focus_window(window)?;
    }
    window.with_webview(|webview| webview.inner().grab_focus())?;
    Ok(())
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
pub fn reclaim_panel_keyboard(window: &WebviewWindow, _layer: bool) -> Result<(), AppError> {
    log::debug!("Reclaiming the keyboard for the quick window");
    window.set_focus().map_err(Into::into)
}

#[cfg(target_os = "linux")]
fn clear_reclaim_timer() {
    RECLAIM_TIMER.with_borrow_mut(|timer| {
        if let Some(timer) = timer.take() {
            timer.remove();
        }
    });
}

#[cfg(target_os = "linux")]
pub fn disable_panel_keyboard(window: &WebviewWindow) -> Result<(), AppError> {
    KEYBOARD_RECLAIMING.set(false);
    clear_reclaim_timer();
    crate::services::platform::linux::layer_shell::set_keyboard(
        &window.gtk_window()?,
        crate::services::platform::linux::layer_shell::KeyboardMode::None,
    );
    Ok(())
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
pub fn disable_panel_keyboard(_window: &WebviewWindow) -> Result<(), AppError> {
    Ok(())
}

/// Makes the quick window cover one whole output for the screenshot area
/// selector: on the given monitor where window placement works, otherwise
/// on the output the compositor shows it on (Wayland).
pub fn cover_output(
    window: &WebviewWindow,
    monitor: Option<(i32, i32, u32, u32)>,
    layer: bool,
) -> Result<(), AppError> {
    #[cfg(target_os = "linux")]
    {
        set_panel_input_region(window, None)?;
        if layer {
            use super::linux::layer_shell::{self, KeyboardMode};
            let gtk_window = window.gtk_window()?;
            let (width, height) = layer_shell::monitor(&gtk_window)
                .map(|m| (m.geometry().width(), m.geometry().height()))
                .unwrap_or((0, 0));
            window.with_webview(move |webview| {
                webview.inner().set_size_request(width, height);
            })?;
            gtk_window.set_default_size(width.max(1), height.max(1));
            layer_shell::set_cover_profile(&gtk_window);
            layer_shell::set_keyboard(&gtk_window, KeyboardMode::Exclusive);
            gtk_window.queue_resize();
            // The next `apply_panel_surface` restores the panel geometry.
            APPLIED_GEOMETRY.set(None);
            return Ok(());
        }
    }
    let _ = layer;
    match monitor {
        Some((x, y, width, height)) => {
            window.set_position(tauri::PhysicalPosition::new(x, y))?;
            window.set_size(tauri::PhysicalSize::new(width, height))?;
        }
        None => window.set_fullscreen(true)?,
    }
    Ok(())
}

/// Undoes `cover_output`; `apply_panel_surface` then lays out the panel again.
pub fn uncover_output(window: &WebviewWindow, layer: bool) -> Result<(), AppError> {
    #[cfg(target_os = "linux")]
    if layer {
        let (width, height) = (WINDOW_SIZE.0 as i32, WINDOW_SIZE.1 as i32);
        window.with_webview(move |webview| {
            webview.inner().set_size_request(width, height);
        })?;
        let gtk_window = window.gtk_window()?;
        gtk_window.set_default_size(width, height);
        gtk_window.resize(width, height);
        super::linux::layer_shell::set_sheet_profile(&gtk_window, FALLBACK_SHEET_MARGIN_TOP);
        super::linux::layer_shell::set_keyboard(
            &gtk_window,
            super::linux::layer_shell::KeyboardMode::None,
        );
        gtk_window.queue_resize();
        APPLIED_GEOMETRY.set(None);
        return Ok(());
    }
    if !layer && window.is_fullscreen()? {
        window.set_fullscreen(false)?;
    }
    Ok(())
}

/// Whether the quick window can be a layer-shell surface, which takes its
/// size and keyboard mode from `apply_panel_surface`; only Linux has them.
pub fn is_layer_shell_supported() -> bool {
    #[cfg(target_os = "linux")]
    {
        crate::services::platform::linux::layer_shell::is_supported()
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

/// A previously revealed layer surface can stay mapped after its keyboard
/// focus moved elsewhere. Map it again so KWin applies the keyboard request.
pub fn remap_unfocused_panel(window: &WebviewWindow) -> Result<(), AppError> {
    #[cfg(target_os = "linux")]
    if super::session::current().is_kde_wayland() {
        let native = window.gtk_window()?;
        if native.is_visible() && !native.is_active() {
            native.hide();
        }
    }
    let _ = window;
    Ok(())
}

/// Presents on the UI thread without Tao's queued-show/visibility race.
/// Tao skips set_focus while the queued show has not made GTK visible yet.
pub fn focus_window(window: &WebviewWindow) -> Result<(), AppError> {
    #[cfg(target_os = "linux")]
    {
        let native = window.gtk_window()?;
        let is_main = window.label() == "main";
        // On Wayland, a mapped xdg_toplevel stays bound to the virtual desktop
        // it was first mapped on, and `present()` from a background tray event
        // without an activation token only marks the window as demanding
        // attention on that other desktop. Unmapping and remapping an unfocused
        // main window lets the compositor map it fresh on the current desktop.
        let is_focused = {
            let tracker = super::window_tracker::tracker();
            if tracker.is_running() {
                tracker.is_own_window_active() && native.is_active()
            } else {
                native.is_active()
            }
        };
        if is_main && native.is_visible() && !is_focused {
            native.hide();
        }
        native.show_all();
        native.deiconify();
        // GTK hands the token to the compositor through xdg-activation-v1,
        // which then gives the window the focus rather than just marking it
        if let Some(token) = super::linux::activation_token::take() {
            use gtk::prelude::GtkWindowExt;
            native.set_startup_id(&token);
        }
        native.present();
        if is_main {
            let own_class = gtk::glib::prgname()
                .map(|name| name.to_string())
                .unwrap_or_default();
            if super::session::current().is_kde_wayland() {
                if let Err(error) = std::thread::Builder::new()
                    .name("kwin-own-activator".into())
                    .spawn(move || {
                        if let Err(error) = super::linux::kwin::activate_own_window(&own_class) {
                            log::debug!("Could not activate TyCo window via KWin script: {error}");
                        }
                    })
                {
                    log::warn!("Could not spawn KWin activator thread: {error}");
                }
            } else if super::session::current().is_x11() {
                if let Err(error) = std::thread::Builder::new()
                    .name("x11-own-activator".into())
                    .spawn(move || {
                        if let Err(error) = super::linux::x11::activate_own_window(&own_class) {
                            log::debug!("Could not activate TyCo window via X11: {error}");
                        }
                    })
                {
                    log::warn!("Could not spawn X11 activator thread: {error}");
                }
            }
        }
        Ok(())
    }
    #[cfg(not(target_os = "linux"))]
    {
        window.set_focus().map_err(Into::into)
    }
}

/// Keeps stale quick-window content out of view until the frontend acknowledges
/// a rendered activation. GTK can keep a transparent surface mapped; other
/// platforms keep the window hidden until it is ready.
pub fn set_window_opacity(window: &WebviewWindow, opacity: f64) -> Result<(), AppError> {
    #[cfg(target_os = "linux")]
    window.gtk_window()?.set_opacity(opacity);
    #[cfg(not(target_os = "linux"))]
    if window.label() == "quick" {
        if opacity == 0.0 {
            window.hide()?;
        } else {
            window.show()?;
            focus_window(window)?;
        }
    }
    Ok(())
}

/// Never reveal an old buffer on a timer: a slow renderer must acknowledge
/// the new activation before it becomes visible.
pub fn defer_quick_reveal(window: &WebviewWindow) -> Result<(), AppError> {
    set_window_opacity(window, 0.0)
}

/// The shown panel got the focus: an exclusive grab is not needed any more.
#[cfg(not(target_os = "linux"))]
pub fn settle_panel_keyboard(
    _window: &WebviewWindow,
    _keyboard: PanelKeyboardMode,
) -> Result<(), AppError> {
    Ok(())
}

/// The shown panel got the focus: an exclusive grab is not needed any more.
#[cfg(target_os = "linux")]
pub fn settle_panel_keyboard(
    window: &WebviewWindow,
    keyboard: PanelKeyboardMode,
) -> Result<(), AppError> {
    if keyboard == PanelKeyboardMode::ExclusiveUntilFocused {
        crate::services::platform::linux::layer_shell::set_keyboard(
            &window.gtk_window()?,
            crate::services::platform::linux::layer_shell::KeyboardMode::OnDemand,
        );
    }
    Ok(())
}

/// Lets pointer input outside `region` through to the windows below; `None`
/// makes the whole window take input again.
#[cfg(target_os = "linux")]
pub fn set_panel_input_region(
    window: &WebviewWindow,
    region: Option<InputRegion>,
) -> Result<(), AppError> {
    let gtk_window = window.gtk_window()?;
    match region {
        Some(region) => {
            let (x, y, width, height) = region.to_integer_logical_bounds();
            let shape = gtk::cairo::Region::create_rectangle(&gtk::cairo::RectangleInt::new(
                x, y, width, height,
            ));
            gtk_window.input_shape_combine_region(Some(&shape));
        }
        None => gtk_window.input_shape_combine_region(None),
    }
    Ok(())
}

/// The window region clips both input and painting; outside the region the
/// panel is transparent anyway, so clicks there reach the windows below.
#[cfg(target_os = "windows")]
pub fn set_panel_input_region(
    window: &WebviewWindow,
    region: Option<InputRegion>,
) -> Result<(), AppError> {
    use windows_sys::Win32::Graphics::Gdi::{CreateRectRgn, DeleteObject, SetWindowRgn};

    let handle = window.hwnd()?.0 as windows_sys::Win32::Foundation::HWND;
    let Some(region) = region else {
        // a null region gives the whole window back its input
        unsafe { SetWindowRgn(handle, std::ptr::null_mut(), 1) };
        return Ok(());
    };
    let scale = window.scale_factor()?;
    let (x, y, width, height) = region.to_integer_logical_bounds();
    let physical = |value: i32| (f64::from(value) * scale).round() as i32;
    let (left, top) = (physical(x), physical(y));
    let (right, bottom) = (physical(x + width), physical(y + height));
    let shape = unsafe { CreateRectRgn(left, top, right, bottom) };
    if shape.is_null() {
        return Err(AppError::Failed(
            "Could not create the panel input region".into(),
        ));
    }
    // on success the system owns the region; on failure it is still ours
    if unsafe { SetWindowRgn(handle, shape, 1) } == 0 {
        unsafe { DeleteObject(shape) };
        return Err(AppError::Failed(
            "Could not set the panel input region".into(),
        ));
    }
    Ok(())
}

// TODO: macOS (ignoresMouseEvents by the cursor position); until then the
// transparent area dismisses the panel on a click
#[cfg(target_os = "macos")]
pub fn set_panel_input_region(
    _window: &WebviewWindow,
    _region: Option<InputRegion>,
) -> Result<(), AppError> {
    Ok(())
}

#[cfg(target_os = "linux")]
thread_local! {
    /// Geometry last applied to the layer surface. GTK windows live on the main
    /// thread, and so does this value.
    static APPLIED_POSITION: std::cell::Cell<ActionMenuPosition> = const { std::cell::Cell::new(ActionMenuPosition::Center) };
    static APPLIED_GEOMETRY: std::cell::Cell<Option<(WindowProfile, i32, i32, i32)>> =
        const { std::cell::Cell::new(None) };
}

#[cfg(target_os = "linux")]
const PANEL_MARGIN_BOTTOM: i32 = 48;

#[cfg(target_os = "linux")]
thread_local! {
    static SELECTED_PANEL_MONITOR: std::cell::RefCell<Option<gtk::gdk::Monitor>> = const { std::cell::RefCell::new(None) };
    static PANEL_RELOCATING: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    static RELOCATION_TIMER: std::cell::RefCell<Option<gtk::glib::SourceId>> = const { std::cell::RefCell::new(None) };
    /// A click asked for the keyboard, see `reclaim_panel_keyboard`.
    static KEYBOARD_RECLAIMING: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    static RECLAIM_TIMER: std::cell::RefCell<Option<gtk::glib::SourceId>> = const { std::cell::RefCell::new(None) };
}

pub fn is_panel_relocating() -> bool {
    #[cfg(target_os = "linux")]
    {
        PANEL_RELOCATING.get()
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

#[cfg(target_os = "linux")]
fn clear_relocation_timer() {
    RELOCATION_TIMER.with_borrow_mut(|timer| {
        if let Some(timer) = timer.take() {
            timer.remove();
        }
    });
}

#[cfg(target_os = "linux")]
fn recover_removed_monitor(
    window: &gtk::ApplicationWindow,
    view: &impl IsA<gtk::Widget>,
    display: &gtk::gdk::Display,
    removed: &gtk::gdk::Monitor,
) {
    use super::linux::layer_shell::{self, KeyboardMode};
    if !SELECTED_PANEL_MONITOR.with_borrow(|monitor| monitor.as_ref() == Some(removed)) {
        return;
    }
    let Some(monitor) = (0..display.n_monitors())
        .filter_map(|index| display.monitor(index))
        .find(|monitor| monitor != removed)
    else {
        return;
    };
    let Some((profile, _, _, _)) = APPLIED_GEOMETRY.get() else {
        return;
    };
    PANEL_RELOCATING.set(true);
    clear_relocation_timer();
    window.hide();
    layer_shell::set_monitor(window, &monitor);
    SELECTED_PANEL_MONITOR.with_borrow_mut(|selected| *selected = Some(monitor.clone()));
    let geometry = monitor.geometry();
    let (width, height) = fitted_panel_size(geometry.width(), geometry.height());
    let margin = match profile {
        WindowProfile::Panel => PANEL_MARGIN_BOTTOM,
        WindowProfile::Sheet => ((geometry.height() - height) / 2).max(MIN_SHEET_MARGIN_TOP as i32),
    };
    view.set_size_request(width, height);
    window.set_default_size(width, height);
    window.resize(width, height);
    match profile {
        WindowProfile::Panel => layer_shell::set_panel_profile(window, margin),
        WindowProfile::Sheet => {
            layer_shell::set_positioned_sheet_profile(window, margin, APPLIED_POSITION.get())
        }
    }
    APPLIED_GEOMETRY.set(Some((profile, margin, width, height)));
    // The old output's closed event is not a user dismissal. Reacquire the
    // keyboard while remapping, then return to on-demand on native focus.
    layer_shell::set_keyboard(window, KeyboardMode::Exclusive);
    window.show();
    window.present();
    let weak_window = window.downgrade();
    let timer = gtk::glib::timeout_add_local_once(std::time::Duration::from_secs(2), move || {
        RELOCATION_TIMER.with_borrow_mut(|timer| {
            timer.take();
        });
        PANEL_RELOCATING.set(false);
        if let Some(window) = weak_window.upgrade() {
            layer_shell::set_keyboard(&window, KeyboardMode::OnDemand);
        }
    });
    RELOCATION_TIMER.with_borrow_mut(|slot| *slot = Some(timer));
}

/// Capture target geometry off the GTK thread, before hiding or focusing windows.
pub fn target_monitor_point(id: Option<&str>) -> Option<(i32, i32)> {
    #[cfg(target_os = "linux")]
    if super::session::current().is_kde_wayland() {
        return super::linux::kwin::window_center(id?);
    }
    let _ = id;
    None
}

/// Bind a layer panel to the recipient's monitor instead of a previous output.
pub fn select_panel_monitor(
    window: &WebviewWindow,
    point: Option<(i32, i32)>,
    layer: Option<PanelKeyboardMode>,
) -> Result<(), AppError> {
    #[cfg(target_os = "linux")]
    if let (Some((x, y)), Some(_)) = (point, layer) {
        let gtk_window = window.gtk_window()?;
        if let Some(display) = gtk::gdk::Display::default() {
            if let Some(monitor) = display.monitor_at_point(x, y) {
                super::linux::layer_shell::set_monitor(&gtk_window, &monitor);
                SELECTED_PANEL_MONITOR.with_borrow_mut(|selected| *selected = Some(monitor));
            }
        }
    }
    let _ = (window, point, layer);
    Ok(())
}

#[cfg(target_os = "linux")]
fn fitted_panel_size(width: i32, height: i32) -> (i32, i32) {
    let (default_width, default_height) = WINDOW_SIZE;
    (
        (default_width as i32).min((width - 32).max(1)),
        (default_height as i32).min((height - 96).max(1)),
    )
}

/// Places the quick window before it is shown. `layer` is the keyboard mode of
/// the layer-shell surface, or `None` when the window is a regular one.
#[cfg(target_os = "linux")]
pub fn apply_panel_surface(
    window: &WebviewWindow,
    profile: WindowProfile,
    layer: Option<PanelKeyboardMode>,
) -> Result<(), AppError> {
    use crate::services::platform::linux::layer_shell::{self, KeyboardMode};

    let Some(keyboard) = layer else {
        return position_regular_panel(window, profile);
    };
    let gtk_window = window.gtk_window()?;
    let (width, height) = layer_shell::monitor(&gtk_window)
        .map(|monitor| {
            let geometry = monitor.geometry();
            fitted_panel_size(geometry.width(), geometry.height())
        })
        .unwrap_or((WINDOW_SIZE.0 as i32, WINDOW_SIZE.1 as i32));
    let margin = match profile {
        WindowProfile::Panel => PANEL_MARGIN_BOTTOM,
        WindowProfile::Sheet => sheet_margin_top(window, height),
    };
    // Anchors and size only change with the profile; reapplying them on every
    // show costs a relayout and a configure round trip before the first frame
    let position = sheet_position(window, profile);
    if APPLIED_POSITION.get() != position
        || APPLIED_GEOMETRY.get() != Some((profile, margin, width, height))
    {
        // Layer-shell remaps use the default size; resize alone can retain the
        // previous allocation while the surface is hidden.
        // Wry's GtkFixed child retains a minimum size from its previous bounds.
        // Shrink that request as well, otherwise GTK cannot fit a smaller output.
        window.with_webview(move |webview| {
            webview.inner().set_size_request(width, height);
        })?;
        gtk_window.set_default_size(width, height);
        gtk_window.resize(width, height);
        match profile {
            WindowProfile::Panel => layer_shell::set_panel_profile(&gtk_window, margin),
            WindowProfile::Sheet => {
                layer_shell::set_positioned_sheet_profile(&gtk_window, margin, position)
            }
        }
        gtk_window.queue_resize();
        APPLIED_POSITION.set(position);
        APPLIED_GEOMETRY.set(Some((profile, margin, width, height)));
    }
    layer_shell::set_keyboard(
        &gtk_window,
        match keyboard {
            PanelKeyboardMode::OnDemand => KeyboardMode::OnDemand,
            PanelKeyboardMode::ExclusiveUntilFocused => KeyboardMode::Exclusive,
        },
    );
    Ok(())
}

/// The sheet keeps at least this much space above it.
#[cfg(target_os = "linux")]
const MIN_SHEET_MARGIN_TOP: f64 = 40.0;
/// The top margin when the monitor is unknown.
#[cfg(target_os = "linux")]
const FALLBACK_SHEET_MARGIN_TOP: i32 = 200;

/// Top margin that centers the sheet vertically on the current monitor.
#[cfg(target_os = "linux")]
fn sheet_margin_top(window: &WebviewWindow, height: i32) -> i32 {
    if let Ok(gtk_window) = window.gtk_window() {
        if let Some(monitor) = super::linux::layer_shell::monitor(&gtk_window) {
            return ((monitor.geometry().height() - height) / 2).max(MIN_SHEET_MARGIN_TOP as i32);
        }
    }
    window
        .current_monitor()
        .ok()
        .flatten()
        .map(|m| {
            let scale = m.scale_factor();
            let screen_h = m.size().height as f64 / scale;
            ((screen_h - f64::from(height)) / 2.0).max(MIN_SHEET_MARGIN_TOP) as i32
        })
        .unwrap_or(FALLBACK_SHEET_MARGIN_TOP)
}

#[cfg(target_os = "windows")]
pub fn apply_panel_surface(
    window: &WebviewWindow,
    profile: WindowProfile,
    _layer: Option<PanelKeyboardMode>,
) -> Result<(), AppError> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongW, SetWindowLongW, GWL_EXSTYLE, WS_EX_NOACTIVATE, WS_EX_TOPMOST,
    };

    let handle = window.hwnd()?.0 as windows_sys::Win32::Foundation::HWND;
    let mut style = unsafe { GetWindowLongW(handle, GWL_EXSTYLE) } as u32;
    style |= WS_EX_TOPMOST;
    // the panel takes the keyboard like any other window
    style &= !WS_EX_NOACTIVATE;
    unsafe { SetWindowLongW(handle, GWL_EXSTYLE, style as i32) };
    position_regular_panel(window, profile)
}

#[cfg(target_os = "macos")]
pub fn apply_panel_surface(
    window: &WebviewWindow,
    profile: WindowProfile,
    _layer: Option<PanelKeyboardMode>,
) -> Result<(), AppError> {
    window.set_always_on_top(true)?;
    position_regular_panel(window, profile)?;
    Ok(())
}

fn position_regular_panel(window: &WebviewWindow, profile: WindowProfile) -> Result<(), AppError> {
    let Some(monitor) = window.current_monitor()? else {
        window.center()?;
        return Ok(());
    };

    let monitor_position = monitor.position();
    let monitor_size = monitor.size();
    let window_size = window.outer_size()?;
    let scale = monitor.scale_factor();
    let (x, y) = panel_offsets(
        monitor_size.width,
        monitor_size.height,
        window_size.width,
        window_size.height,
        (24.0 * scale).round() as i32,
        profile,
        sheet_position(window, profile),
    );
    let (x, y) = (monitor_position.x + x, monitor_position.y + y);

    window.set_position(Position::Physical(PhysicalPosition::new(x, y)))?;
    Ok(())
}

fn sheet_position(window: &WebviewWindow, profile: WindowProfile) -> ActionMenuPosition {
    if profile != WindowProfile::Sheet {
        return ActionMenuPosition::Center;
    }
    window
        .app_handle()
        .try_state::<crate::state::AppState>()
        .map(|state| user_config::action_menu_position(&state.user_config()))
        .unwrap_or_default()
}

fn panel_offsets(
    screen_width: u32,
    screen_height: u32,
    width: u32,
    height: u32,
    gap: i32,
    profile: WindowProfile,
    position: ActionMenuPosition,
) -> (i32, i32) {
    let available_x = screen_width.saturating_sub(width) as i32;
    let available_y = screen_height.saturating_sub(height) as i32;
    let x = if profile == WindowProfile::Sheet && position != ActionMenuPosition::Center {
        (available_x - gap).max(0)
    } else {
        available_x / 2
    };
    let y = if profile == WindowProfile::Panel || position == ActionMenuPosition::BottomRight {
        (available_y - gap).max(0)
    } else {
        available_y / 2
    };
    (x, y)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn region(x: f64, y: f64, width: f64, height: f64) -> InputRegion {
        InputRegion {
            x,
            y,
            width,
            height,
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn panel_fits_small_high_dpi_outputs() {
        assert_eq!(fitted_panel_size(1920, 1080), (1000, 600));
        assert_eq!(fitted_panel_size(960, 540), (928, 444));
    }

    #[test]
    fn keeps_whole_pixel_regions_as_they_are() {
        assert_eq!(
            region(8.0, 300.0, 784.0, 192.0).to_integer_logical_bounds(),
            (8, 300, 784, 192)
        );
    }

    #[test]
    fn covers_fractional_edges() {
        assert_eq!(
            region(7.5, 300.4, 784.2, 60.1).to_integer_logical_bounds(),
            (7, 300, 785, 61)
        );
    }

    #[test]
    fn clamps_to_the_window_origin_and_never_goes_negative() {
        assert_eq!(
            region(-4.0, -2.5, 10.0, 5.0).to_integer_logical_bounds(),
            (0, 0, 6, 3)
        );
        assert_eq!(
            region(10.0, 10.0, -5.0, 0.0).to_integer_logical_bounds(),
            (10, 10, 0, 0)
        );
    }

    #[test]
    fn panel_keyboard_uses_the_session_default_unless_overridden() {
        let exclusive = PanelKeyboardMode::ExclusiveUntilFocused;
        assert_eq!(PanelKeyboardMode::parse(None, exclusive), exclusive);
        assert_eq!(
            PanelKeyboardMode::parse(Some("on-demand"), exclusive),
            PanelKeyboardMode::OnDemand
        );
        assert_eq!(
            PanelKeyboardMode::parse(None, PanelKeyboardMode::OnDemand),
            PanelKeyboardMode::OnDemand
        );
        assert_eq!(
            PanelKeyboardMode::parse(Some(""), PanelKeyboardMode::OnDemand),
            PanelKeyboardMode::OnDemand
        );
        assert_eq!(
            PanelKeyboardMode::parse(Some("on-demand"), PanelKeyboardMode::OnDemand),
            PanelKeyboardMode::OnDemand
        );
        assert_eq!(
            PanelKeyboardMode::parse(
                Some(" exclusive-until-focused "),
                PanelKeyboardMode::OnDemand
            ),
            PanelKeyboardMode::ExclusiveUntilFocused
        );
        assert_eq!(
            PanelKeyboardMode::parse(Some("grab"), PanelKeyboardMode::OnDemand),
            PanelKeyboardMode::OnDemand
        );
    }

    #[test]
    fn reads_the_region_sent_by_the_webview() {
        let value = serde_json::json!({ "x": 8, "y": 300.5, "width": 784, "height": 60 });
        let parsed: InputRegion = serde_json::from_value(value).unwrap();
        assert_eq!(parsed, region(8.0, 300.5, 784.0, 60.0));
    }
}

#[cfg(test)]
mod placement_tests {
    use super::*;

    #[test]
    fn sheet_presets_and_panel_placement() {
        let offset =
            |profile, position| panel_offsets(1920, 1080, 1000, 600, 24, profile, position);
        assert_eq!(
            offset(WindowProfile::Sheet, ActionMenuPosition::Center),
            (460, 240)
        );
        assert_eq!(
            offset(WindowProfile::Sheet, ActionMenuPosition::Right),
            (896, 240)
        );
        assert_eq!(
            offset(WindowProfile::Sheet, ActionMenuPosition::BottomRight),
            (896, 456)
        );
        assert_eq!(
            offset(WindowProfile::Panel, ActionMenuPosition::Right),
            (460, 456)
        );
        assert_eq!(
            panel_offsets(
                800,
                500,
                1000,
                600,
                48,
                WindowProfile::Sheet,
                ActionMenuPosition::BottomRight
            ),
            (0, 0)
        );
    }
}

/// Makes the subtitles window a strip over every window at the bottom of the
/// screen that never takes the keyboard, where the compositor offers that
/// (layer-shell); returns whether it does. Without it the window stays a
/// regular one, placed and kept on top by the caller. Runs on the main
/// thread, before the window is first shown.
#[cfg(target_os = "linux")]
pub fn attach_subtitles_surface(
    window: &WebviewWindow,
    size: (u32, u32),
    margin_bottom: i32,
) -> Result<bool, AppError> {
    use super::linux::layer_shell;
    if !layer_shell::is_supported() {
        return Ok(false);
    }
    let gtk_window = window.gtk_window()?;
    layer_shell::attach_bottom_overlay(&gtk_window, "tyco-subtitles", margin_bottom);
    let (width, height) = (size.0 as i32, size.1 as i32);
    window.with_webview(move |webview| {
        webview.inner().set_size_request(width, height);
    })?;
    gtk_window.set_default_size(width, height);
    Ok(true)
}

#[cfg(not(target_os = "linux"))]
pub fn attach_subtitles_surface(
    _window: &WebviewWindow,
    _size: (u32, u32),
    _margin_bottom: i32,
) -> Result<bool, AppError> {
    Ok(false)
}
