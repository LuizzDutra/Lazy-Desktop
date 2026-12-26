//! Opt-in GTK3 layer-shell backend. A layer role must be chosen before the
//! first map; Pin changes anchors, never the role of a live Wayland surface.
use crate::{
    mode::{Action, Mode},
    surface::OverlayState,
};
use gtk::{cairo::Region, prelude::*};
use libloading::Library;
use std::sync::{
    OnceLock,
    atomic::{AtomicBool, Ordering},
};
use tauri::{Emitter, Manager, WebviewWindow};

pub fn requested() -> bool {
    std::env::var_os("LAZY_WAYLAND_LAYER").as_deref() == Some(std::ffi::OsStr::new("1"))
}

type Window = *mut gtk::ffi::GtkWindow;
type SetInt = unsafe extern "C" fn(Window, i32);

// GTK Layer Shell's Rust bindings use a different GTK version. Resolve the
// GTK3 C ABI only on request so X11 and ordinary windows need no extra library.
struct Api {
    init: unsafe extern "C" fn(Window),
    is_layer: unsafe extern "C" fn(Window) -> i32,
    layer: SetInt,
    exclusive_zone: SetInt,
    anchor: unsafe extern "C" fn(Window, i32, i32),
    keyboard: SetInt,
}

impl Api {
    fn load() -> Result<Self, String> {
        // GTK registers callbacks into this library for the process lifetime.
        static LIB: OnceLock<Library> = OnceLock::new();
        // SAFETY: use the system GTK3 SONAME and signatures from gtk-layer-shell.h.
        // All calls run on GTK's main thread with a live GtkWindow.
        unsafe {
            let lib = Library::new("libgtk-layer-shell.so.0").map_err(|e| e.to_string())?;
            let lib = LIB.get_or_init(|| lib);
            macro_rules! symbol {
                ($name:literal, $ty:ty) => {
                    *lib.get::<$ty>($name).map_err(|e| e.to_string())?
                };
            }
            let supported = symbol!("gtk_layer_is_supported", unsafe extern "C" fn() -> i32);
            let version = symbol!(
                "gtk_layer_get_protocol_version",
                unsafe extern "C" fn() -> u32
            );
            if supported() == 0 || version() < 4 {
                return Err("layer-shell v4 with on-demand keyboard support required".into());
            }
            Ok(Self {
                init: symbol!("gtk_layer_init_for_window", unsafe extern "C" fn(Window)),
                is_layer: symbol!(
                    "gtk_layer_is_layer_window",
                    unsafe extern "C" fn(Window) -> i32
                ),
                layer: symbol!("gtk_layer_set_layer", SetInt),
                exclusive_zone: symbol!("gtk_layer_set_exclusive_zone", SetInt),
                anchor: symbol!(
                    "gtk_layer_set_anchor",
                    unsafe extern "C" fn(Window, i32, i32)
                ),
                keyboard: symbol!("gtk_layer_set_keyboard_mode", SetInt),
            })
        }
    }
}

pub struct Layer {
    api: Api,
    pinned: AtomicBool,
    ready: AtomicBool,
}

pub fn install(app: &tauri::App) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or("no main window")?;
    let top = window.gtk_window().map_err(|e| e.to_string())?;
    if top.display().type_().name() != "GdkWaylandDisplay" {
        return Err("not a native Wayland display".into());
    }
    if top.is_realized() {
        return Err("GTK window was already realized".into());
    }
    let api = Api::load()?;
    let ptr = top.upcast_ref::<gtk::Window>().as_ptr();
    // SAFETY: the hidden main window is still unrealized, and every required
    // symbol and protocol capability was checked before changing its role.
    unsafe {
        (api.init)(ptr);
        if (api.is_layer)(ptr) == 0 {
            return Err("could not initialize layer surface".into());
        }
        (api.layer)(ptr, 3); // GTK_LAYER_SHELL_LAYER_OVERLAY
        (api.exclusive_zone)(ptr, -1); // Do not reserve desktop space.
    }
    top.set_decorated(false);
    top.set_size_request(960, 600);
    top.input_shape_combine_region(Some(&Region::create()));
    app.manage(Layer {
        api,
        pinned: AtomicBool::new(false),
        ready: AtomicBool::new(false),
    });
    eprintln!("[wayland] Layer shell enabled; waiting for input regions before pinning");
    Ok(())
}

impl Layer {
    pub fn state(&self) -> OverlayState {
        OverlayState {
            layer: true,
            pinned: self.pinned.load(Ordering::Relaxed),
        }
    }

    pub fn input_ready(&self, ready: bool) {
        self.ready.store(ready, Ordering::Relaxed);
    }

    fn keyboard(&self, top: &gtk::ApplicationWindow, requested: bool) {
        // SAFETY: our initialized window supports NONE (0) and ON_DEMAND (2).
        // KWin may activate a surface as soon as ON_DEMAND is set. Wait for
        // an explicit pointer gesture, not a global shortcut or initial show.
        unsafe {
            (self.api.keyboard)(
                top.upcast_ref::<gtk::Window>().as_ptr(),
                if requested { 2 } else { 0 },
            );
        }
        top.queue_draw();
    }

    pub fn request_keyboard(&self, window: &WebviewWindow) -> tauri::Result<()> {
        if window
            .state::<std::sync::Mutex<Mode>>()
            .lock()
            .unwrap()
            .active()
        {
            self.keyboard(&window.gtk_window()?, true);
        }
        Ok(())
    }

    pub fn set_pinned(&self, window: &WebviewWindow, pinned: bool) -> tauri::Result<()> {
        if pinned && !self.ready.load(Ordering::Relaxed) {
            return Err(std::io::Error::other("Waiting for workspace input regions").into());
        }
        let top = window.gtk_window()?;
        let ptr = top.upcast_ref::<gtk::Window>().as_ptr();
        if pinned {
            top.set_size_request(-1, -1);
        }
        for edge in 0..4 {
            // SAFETY: all four GtkLayerShellEdge values on our initialized window.
            unsafe { (self.api.anchor)(ptr, edge, i32::from(pinned)) };
        }
        if !pinned {
            top.set_size_request(960, 600);
        }
        top.resize(1, 1);
        top.queue_draw();
        self.pinned.store(pinned, Ordering::Relaxed);
        window.emit("overlay-state", self.state())
    }

    pub fn transition(
        &self,
        window: &WebviewWindow,
        mode: &mut Mode,
        action: Action,
    ) -> tauri::Result<()> {
        let top = window.gtk_window()?;
        let recovering = matches!(action, Action::Present | Action::Recover);
        let next = if recovering {
            Mode::Interactive
        } else {
            mode.next(action)
        };
        if next != *mode {
            // Never default to full input while waiting for a renderer update.
            if next == Mode::Editing {
                top.input_shape_combine_region(None);
            } else {
                top.input_shape_combine_region(Some(&Region::create()));
            }
        }
        if recovering {
            self.set_pinned(window, false)?;
        }
        if !next.active() || !mode.active() {
            self.keyboard(&top, action == Action::InteractButton && next.active());
        }
        // KWin may retain the old keyboard focus after switching to NONE.
        // Remap only if we own focus; never activate a previous application.
        let release = next == Mode::Passive && mode.active() && top.has_toplevel_focus();
        if next == Mode::Hidden || release {
            top.hide();
        }
        if next != Mode::Hidden && (*mode == Mode::Hidden || release) {
            top.show_all();
        }
        top.queue_draw();
        *mode = next;
        window.emit("mode", format!("{next:?}"))?;
        if action == Action::Recover {
            window.emit("fit-workspace", ())?;
        }
        Ok(())
    }
}
