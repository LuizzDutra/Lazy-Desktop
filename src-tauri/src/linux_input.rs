//! X11 window management and shared GTK input shaping. Synchronous Tauri
//! commands run on the GTK thread; never move GTK objects into async tasks.
use crate::mode::{Action, Mode};
use gtk::cairo::{RectangleInt, Region};
use gtk::prelude::*;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Emitter, Manager};

// Per process, not per frontend mount: resizing, recovery and reloading the
// webview must never undo an explicit unpin.
#[derive(Default)]
pub(crate) struct StartupPin {
    handled: AtomicBool,
}

impl StartupPin {
    pub(crate) fn take(&self) -> bool {
        !self.handled.swap(true, Ordering::Relaxed)
    }
}

fn pin_after_input(window: &tauri::WebviewWindow) {
    if window.state::<StartupPin>().take()
        && let Err(error) = super::set_overlay_pinned(window.clone(), true)
    {
        eprintln!("Could not pin on startup: {error}");
    }
}

pub fn enabled() -> bool {
    super::x11_requested()
        && gtk::is_initialized_main_thread()
        && gtk::gdk::Display::default().is_some_and(|display| {
            let screen = display.default_screen();
            display.type_().name() == "GdkX11Display"
                && display.supports_input_shapes()
                && screen.is_composited()
                && screen.rgba_visual().is_some()
        })
}

struct WindowedGeometry {
    position: (i32, i32),
    size: (i32, i32),
    minimum: (i32, i32),
    maximized: bool,
}

type Restore = std::sync::Mutex<Option<WindowedGeometry>>;

pub fn install_x11(app: &tauri::App) -> tauri::Result<()> {
    app.manage(Restore::default());
    if let Some(window) = app.get_webview_window("main") {
        let top = window.gtk_window()?;
        if std::env::var_os("LAZY_X11_TRACE").is_some() {
            top.connect_has_toplevel_focus_notify(|top| {
                eprintln!("[x11] keyboard focus: {}", top.has_toplevel_focus());
            });
        }
        if enabled() {
            let weak = top.downgrade();
            top.display()
                .default_screen()
                .connect_monitors_changed(move |_| {
                    if let Some(top) = weak.upgrade()
                        && !top.is_decorated()
                    {
                        let _ = cover_monitor(&top);
                    }
                });
        }
    }
    Ok(())
}

fn cover_monitor(top: &gtk::ApplicationWindow) -> Result<(), String> {
    let native = top.window().ok_or("Window is not realized")?;
    let monitor = native
        .display()
        .monitor_at_window(&native)
        .ok_or("No current monitor")?;
    // GDK reports logical units, including negative origins. Geometry (not
    // workarea) includes panels. KWin clamps resize alone to the workarea.
    let bounds = monitor.geometry();
    let (width, height) = (bounds.width(), bounds.height());
    if width <= 0 || height <= 0 {
        return Err("Invalid monitor bounds".into());
    }
    top.set_decorated(false);
    top.set_keep_above(true);
    top.set_size_request(width, height);
    top.move_(bounds.x(), bounds.y());
    top.resize(width, height);
    Ok(())
}

pub fn set_pinned(window: &tauri::WebviewWindow, pinned: bool) -> Result<(), String> {
    let top = window.gtk_window().map_err(|e| e.to_string())?;
    let restore = window.state::<Restore>();
    if pinned && top.is_decorated() {
        let saved = WindowedGeometry {
            position: top.position(),
            size: top.size(),
            minimum: top.size_request(),
            maximized: top.is_maximized(),
        };
        cover_monitor(&top)?;
        *restore.lock().unwrap() = Some(saved);
    } else if !pinned && !top.is_decorated() {
        let saved = restore
            .lock()
            .unwrap()
            .take()
            .ok_or("Missing window geometry")?;
        top.set_accept_focus(true);
        top.set_focus_on_map(true);
        top.set_skip_taskbar_hint(false);
        top.deiconify();
        top.set_size_request(saved.minimum.0, saved.minimum.1);
        top.set_keep_above(false);
        top.set_decorated(true);
        if saved.maximized {
            top.maximize();
        } else {
            top.resize(saved.size.0, saved.size.1);
            top.move_(saved.position.0, saved.position.1);
        }
    }
    window
        .emit(
            "overlay-state",
            super::OverlayState {
                pinned,
                layer: false,
            },
        )
        .map_err(|e| e.to_string())
}

// Changing WM_HINTS prevents future focus but does not release an existing
// keyboard focus on KWin. Wait for the WM to acknowledge iconification before
// restoring without activation. Withdrawing the window loses its pin geometry.
fn release_focus(top: &gtk::ApplicationWindow, window: &tauri::WebviewWindow) {
    use gtk::{gdk::WindowState, glib::Propagation};
    use std::{cell::Cell, rc::Rc};
    let id = Rc::new(Cell::new(None));
    let handler = id.clone();
    let app = window.app_handle().clone();
    id.set(Some(top.connect_window_state_event(move |top, event| {
        if event.changed_mask().contains(WindowState::ICONIFIED) {
            if let Some(id) = handler.take() {
                top.disconnect(id);
            }
            if event.new_window_state().contains(WindowState::ICONIFIED) {
                let top = top.clone();
                let app = app.clone();
                gtk::glib::idle_add_local_once(move || {
                    let mode = *app.state::<std::sync::Mutex<Mode>>().lock().unwrap();
                    if mode != Mode::Hidden {
                        top.deiconify();
                    }
                });
            }
        }
        Propagation::Proceed
    })));
    top.iconify();
}

/// Called on the GTK thread with the mode lock held. The windowed fallback
/// handles startup and recovery; only pinned overlays use the full mode cycle.
pub fn apply_pinned(
    window: &tauri::WebviewWindow,
    mode: &mut Mode,
    action: Action,
) -> tauri::Result<bool> {
    let top = window.gtk_window()?;
    if top.is_decorated() {
        return Ok(false);
    }
    if matches!(action, Action::Recover | Action::Present) || !enabled() {
        if let Err(error) = set_pinned(window, false) {
            eprintln!("Could not restore window frame: {error}");
        }
        return Ok(false);
    }
    let next = mode.next(action);
    if std::env::var_os("LAZY_X11_TRACE").is_some() {
        eprintln!(
            "[x11] {action:?}: {mode:?} -> {next:?}; GTK active: {}, keyboard focus: {}",
            top.is_active(),
            top.has_toplevel_focus()
        );
    }
    if action == Action::InteractButton && *mode != Mode::Passive {
        return Ok(true);
    }
    // Empty is click-through. None resets GTK to full input and is for Edit only.
    // Keep input empty until React supplies the new mode's rectangles.
    if next == Mode::Editing {
        top.input_shape_combine_region(None);
    } else if next != *mode {
        top.input_shape_combine_region(Some(&Region::create()));
    }
    top.set_accept_focus(next.active());
    top.set_focus_on_map(false);
    top.set_skip_taskbar_hint(next == Mode::Hidden);
    if next == Mode::Hidden {
        top.iconify();
    } else if *mode == Mode::Hidden {
        top.deiconify();
    } else if action == Action::InteractButton {
        // Keyboard/accessibility activation may not include a pointer press.
        if !top.has_toplevel_focus() {
            top.present();
        }
    } else if next == Mode::Passive && mode.active() && top.is_active() {
        release_focus(&top, window);
    }
    *mode = next;
    window.emit("mode", format!("{next:?}"))?;
    Ok(true)
}

fn accepts_update(mode: Mode, passive: bool, has_rects: bool) -> bool {
    match mode {
        Mode::Hidden => false,
        Mode::Passive => passive && has_rects,
        Mode::Interactive => !passive && has_rects,
        Mode::Editing => !passive && !has_rects,
    }
}

fn shape(
    rects: &[[f64; 4]],
    viewport_width: f64,
    window_size: (i32, i32),
    content: RectangleInt,
) -> Result<Option<Region>, gtk::cairo::Error> {
    let (width, height) = (content.width(), content.height());
    if width <= 0 || height <= 0 || !viewport_width.is_finite() || viewport_width <= 0.0 {
        return Ok(None);
    }
    // GTK applies its own device scale. Only account for WebKit zoom here.
    let scale = f64::from(width) / viewport_width;
    let region = Region::create();
    for [l, t, r, b] in super::scale_rects(rects, scale) {
        let (l, t) = (l.max(0), t.max(0));
        let (r, b) = (r.min(width), b.min(height));
        if r > l && b > t {
            region.union_rectangle(&RectangleInt::new(
                content.x() + l,
                content.y() + t,
                r - l,
                b - t,
            ))?;
        }
    }
    // A missing toolbar during startup must not lock the user out.
    if region.is_empty() {
        return Ok(None);
    }
    // Keep client-side title bars and resize handles reachable.
    let frame = Region::create_rectangle(&RectangleInt::new(0, 0, window_size.0, window_size.1));
    frame.subtract_rectangle(&content)?;
    region.union(&frame)?;
    Ok(Some(region))
}

pub fn apply(
    window: &tauri::WebviewWindow,
    rects: Option<&[[f64; 4]]>,
    viewport_width: Option<f64>,
    passive: bool,
) -> Result<(), String> {
    // Discard delayed IPC from a previous mode, especially Edit's full mask.
    let mode = *window.state::<std::sync::Mutex<Mode>>().lock().unwrap();
    if !accepts_update(mode, passive, rects.is_some()) {
        return Ok(());
    }
    let top = window.gtk_window().map_err(|e| e.to_string())?;
    let layer = window.try_state::<crate::wayland::Layer>();
    let make_region = || -> Result<Option<Region>, String> {
        if layer.is_none() && !enabled() {
            return Err("X11 selective input unavailable".into());
        }
        let Some(rects) = rects else { return Ok(None) };
        let content = window.default_vbox().map_err(|e| e.to_string())?;
        let (x, y) = content
            .translate_coordinates(&top, 0, 0)
            .ok_or("No GTK content origin")?;
        shape(
            rects,
            viewport_width.unwrap_or_default(),
            (top.allocated_width(), top.allocated_height()),
            RectangleInt::new(x, y, content.allocated_width(), content.allocated_height()),
        )
        .map_err(|e| e.to_string())
    };
    let region = make_region().and_then(|region| {
        if passive {
            return Ok(Some(region.unwrap_or_else(Region::create)));
        }
        if rects.is_some() && region.is_none() && !top.is_decorated() {
            return Err("Missing input targets on pinned canvas".into());
        }
        Ok(region)
    });
    if let Some(layer) = layer {
        match &region {
            Ok(mask) => {
                top.input_shape_combine_region(mask.as_ref());
                if !passive && mask.is_some() {
                    layer.input_ready(true);
                    pin_after_input(window);
                }
            }
            Err(error) => {
                eprintln!("[wayland] Releasing input: {error}");
                top.input_shape_combine_region(Some(&Region::create()));
                layer.input_ready(false);
                if layer.state().pinned {
                    let _ = layer.set_pinned(window, false);
                }
            }
        }
        // Wayland applies the new input region on the next surface commit.
        top.queue_draw();
        return region.map(|_| ());
    }
    if region.is_err() && !top.is_decorated() {
        // Never turn an invalid shape into a full-monitor input blocker.
        // Keep the previous targets until the WM has restored the window.
        let _ = set_pinned(window, false);
        return region.map(|_| ());
    }
    if passive {
        // KWin decides keyboard routing on the press, before WebKit sends
        // Interact on click. Only exposed action buttons can receive a press.
        // Allow that press to focus us without activating on show or release.
        top.set_accept_focus(matches!(&region, Ok(Some(mask)) if !mask.is_empty()));
    }
    top.input_shape_combine_region(region.as_ref().ok().and_then(Option::as_ref));
    if !passive && matches!(&region, Ok(Some(_))) {
        pin_after_input(window);
    }
    region.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_updates_never_expand_passive_or_hidden_input() {
        for mode in [
            Mode::Hidden,
            Mode::Passive,
            Mode::Interactive,
            Mode::Editing,
        ] {
            assert_eq!(accepts_update(mode, false, false), mode == Mode::Editing);
            assert_eq!(accepts_update(mode, false, true), mode == Mode::Interactive);
            assert_eq!(accepts_update(mode, true, true), mode == Mode::Passive);
            assert!(!accepts_update(mode, true, false));
        }
    }

    #[test]
    fn keeps_chrome_and_scaled_widgets_but_not_canvas_gaps() {
        let content = RectangleInt::new(5, 30, 400, 200);
        let region = shape(
            &[[10., 5., 30., 10.], [-5., 50., 20., 20.]],
            200.,
            (410, 235),
            content,
        )
        .unwrap()
        .unwrap();
        assert!(region.contains_point(200, 15));
        assert!(region.contains_point(25, 40));
        assert!(!region.contains_point(85, 40));
        assert!(region.contains_point(5, 130));
        assert!(!region.contains_point(100, 150));
    }

    #[test]
    fn unusable_geometry_reverts_to_full_window() {
        for width in [0., f64::NAN, 100.] {
            assert!(
                shape(
                    &[[120., 10., 20., 20.]],
                    width,
                    (100, 100),
                    RectangleInt::new(0, 0, 100, 100)
                )
                .unwrap()
                .is_none()
            );
        }
    }
}
