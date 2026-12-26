#[cfg(windows)]
mod browser;
#[cfg(not(windows))]
mod browser {
    pub fn interactive(_: bool) {}

    #[tauri::command]
    pub fn web_sync() -> Result<(), String> {
        Err("Web widgets require Windows".into())
    }

    #[tauri::command]
    pub fn web_focus() -> Result<(), String> {
        web_sync()
    }

    #[tauri::command]
    pub fn web_back() -> Result<(), String> {
        web_sync()
    }
}
mod buttons;
mod controls;
mod displays;
mod focus;
mod mode;
mod storage;
mod surface;
mod terminal;
#[cfg(target_os = "linux")]
mod wayland;
use mode::{Action, Mode};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

const WINDOWED: bool = cfg!(target_os = "linux");

// A minimized window remains reachable even without a tray host or hotkeys.
fn apply_windowed(w: &WebviewWindow, mode: &mut Mode, action: Action) -> tauri::Result<()> {
    let minimized = w.is_minimized().unwrap_or(false);
    if action == Action::Release || (action == Action::Visibility && !minimized) {
        return w.minimize();
    }
    let next = mode.windowed_next(action);
    if *mode == Mode::Hidden {
        w.show()?;
    } else if matches!(
        action,
        Action::Recover | Action::Present | Action::Toggle | Action::Visibility
    ) || minimized
    {
        // Activation is a request; the compositor can decline it.
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
    if action == Action::Recover {
        w.emit("fit-workspace", ())?;
    }
    *mode = next;
    w.emit("mode", format!("{next:?}"))
}

fn apply(w: &WebviewWindow, mode: &mut Mode, action: Action) -> tauri::Result<()> {
    #[cfg(target_os = "linux")]
    if let Some(layer) = w.try_state::<wayland::Layer>() {
        return layer.transition(w, mode, action);
    } else if surface::x11_requested() && surface::apply_pinned(w, mode, action)? {
        return Ok(());
    }
    if WINDOWED {
        return apply_windowed(w, mode, action);
    }
    let next = mode.next(action);
    if next != Mode::Passive {
        buttons::clear();
    }
    if next.active() && !mode.active() {
        focus::begin()?;
    }
    if !next.active() && mode.active() {
        focus::release(w)?;
    }
    browser::interactive(next == Mode::Interactive);
    w.set_ignore_cursor_events(!next.active())?;
    w.set_focusable(next.active())?;
    let recovering = matches!(action, Action::Recover | Action::Present);
    if next == Mode::Hidden {
        w.hide()?;
    } else {
        if recovering {
            displays::recover(w)?;
        } else {
            displays::ensure_visible(w)?;
        }
        surface::place(w, recovering)?;
        if action == Action::Recover {
            w.emit("fit-workspace", ())?;
        }
        if *mode == Mode::Hidden {
            w.show()?;
        }
        if next.active() {
            w.set_focus()?;
        }
    }
    *mode = next;
    w.emit("mode", format!("{next:?}"))
}
fn dispatch(app: &AppHandle, action: Action) {
    let handle = app.clone();
    if let Err(e) = app.run_on_main_thread(move || {
        let Some(w) = handle.get_webview_window("main") else {
            return;
        };
        let state = handle.state::<Mutex<Mode>>();
        let mut mode = state.lock().unwrap();
        // User actions (especially recovery) supersede a delayed first frame.
        #[cfg(target_os = "linux")]
        if action != Action::Present || *mode != Mode::Hidden {
            handle.state::<surface::StartupPin>().take();
        }
        if let Err(e) = apply(&w, &mut mode, action) {
            eprintln!("Overlay failed: {e}");
            if !WINDOWED || *mode == Mode::Hidden {
                handle.exit(1);
            }
        }
    }) {
        eprintln!("Dispatch failed: {e}");
    }
}
#[tauri::command]
fn toggle_visibility(app: AppHandle) {
    dispatch(&app, Action::Visibility)
}
#[tauri::command]
fn passive(app: AppHandle) {
    dispatch(&app, Action::Release)
}
#[tauri::command]
fn interact(app: AppHandle) {
    dispatch(&app, Action::InteractButton)
}
#[tauri::command]
fn edit(app: AppHandle) {
    dispatch(&app, Action::Edit)
}
#[tauri::command]
fn request_layer_keyboard(window: WebviewWindow) -> tauri::Result<()> {
    #[cfg(target_os = "linux")]
    if let Some(layer) = window.try_state::<wayland::Layer>() {
        return layer.request_keyboard(&window);
    }
    let _ = window;
    Ok(())
}
#[tauri::command]
fn current_mode(state: tauri::State<'_, Mutex<Mode>>) -> String {
    format!("{:?}", *state.lock().unwrap())
}
pub fn run() {
    let context = tauri::generate_context!();
    #[cfg(target_os = "linux")]
    let context = {
        let mut context = context;
        // GTK needs an RGBA visual at creation time. The canvas stays opaque
        // until the live GDK display confirms compositing and input support.
        if (surface::x11_requested() || wayland::requested())
            && let Some(main) = context
                .config_mut()
                .app
                .windows
                .iter_mut()
                .find(|w| w.label == "main")
        {
            main.transparent = true;
        }
        context
    };
    let builder =
        tauri::Builder::default().plugin(tauri_plugin_single_instance::init(|app, _, _| {
            dispatch(app, Action::Present)
        }));
    let builder = if WINDOWED {
        builder
    } else {
        builder.plugin(tauri_plugin_global_shortcut::Builder::new().build())
    };
    builder
        .manage(terminal::Sessions::default())
        .manage(Mutex::new(Mode::Hidden))
        .setup(|app| {
            #[cfg(target_os = "linux")]
            {
                app.manage(surface::StartupPin::default());
                if wayland::requested()
                    && let Err(error) = wayland::install(app)
                {
                    eprintln!("[wayland] Using ordinary window: {error}");
                }
                if surface::x11_requested() && app.try_state::<wayland::Layer>().is_none() {
                    surface::install_x11(app)?;
                }
            }
            if WINDOWED {
                let controls = app
                    .handle()
                    .plugin(tauri_plugin_global_shortcut::Builder::new().build())
                    .and_then(|_| controls::install(app));
                if let Err(error) = controls {
                    eprintln!("Optional desktop controls unavailable: {error}");
                }
                dispatch(app.handle(), Action::Present);
            } else {
                controls::install(app)?;
                dispatch(app.handle(), Action::Visibility);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if !WINDOWED
                && matches!(event, tauri::WindowEvent::ScaleFactorChanged { .. })
                && let Some(w) = window.get_webview_window("main")
            {
                let _ = surface::place(&w, false);
            }
        })
        .invoke_handler(tauri::generate_handler![
            toggle_visibility,
            passive,
            interact,
            edit,
            current_mode,
            request_layer_keyboard,
            storage::load_layout,
            storage::save_layout,
            surface::overlay_state,
            surface::set_overlay_pinned,
            surface::hit_regions,
            buttons::passive_buttons,
            browser::web_sync,
            browser::web_back,
            browser::web_focus,
            terminal::term_shells,
            terminal::term_start,
            terminal::term_input,
            terminal::term_stop,
            terminal::term_resize,
            controls::shortcuts,
            controls::shortcut_keys,
            controls::set_shortcuts
        ])
        .build(context)
        .expect("Could not start overlay")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<terminal::Sessions>().shutdown();
            }
        });
}
