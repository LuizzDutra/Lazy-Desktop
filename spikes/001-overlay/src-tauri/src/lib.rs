mod mode;
use mode::Mode;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

#[cfg(windows)]
mod focus {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, IsWindow, SetForegroundWindow,
    };
    pub fn current() -> isize {
        unsafe { GetForegroundWindow() as isize }
    }
    pub fn restore(w: &tauri::WebviewWindow, previous: isize) -> tauri::Result<()> {
        let target = previous as *mut _;
        if previous != 0 && current() == w.hwnd()?.0 as isize {
            unsafe {
                if IsWindow(target) != 0 {
                    SetForegroundWindow(target);
                }
            }
        }
        Ok(())
    }
}

struct Overlay {
    mode: Mode,
    #[cfg(windows)]
    previous: isize,
}
impl Overlay {
    fn apply(&mut self, w: &WebviewWindow, next: Mode) -> tauri::Result<()> {
        let active = next == Mode::Interactive;
        #[cfg(windows)]
        if active {
            self.previous = focus::current()
        } else if self.mode == Mode::Interactive {
            focus::restore(w, self.previous)?;
        }
        w.set_ignore_cursor_events(!active)?;
        w.set_focusable(active)?;
        if next == Mode::Hidden {
            w.hide()?;
        } else {
            if self.mode == Mode::Hidden {
                w.show()?;
            }
            if active {
                w.set_focus()?;
            }
        }
        self.mode = next;
        w.emit("interaction", active)
    }
}

fn change(app: &AppHandle, key: Option<bool>) {
    let Some(w) = app.get_webview_window("main") else {
        return;
    };
    let state = app.state::<Mutex<Overlay>>();
    let mut overlay = state.lock().unwrap();
    let next = key.map_or(Mode::Passive, |k| overlay.mode.next(k));
    if let Err(err) = overlay.apply(&w, next) {
        eprintln!("Overlay failed: {err}");
        app.exit(1)
    }
}
#[tauri::command]
fn passive(app: AppHandle) -> tauri::Result<()> {
    let handle = app.clone();
    app.run_on_main_thread(move || change(&handle, None))
}
#[tauri::command]
fn interactive(state: tauri::State<'_, Mutex<Overlay>>) -> bool {
    state.lock().unwrap().mode == Mode::Interactive
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(Mutex::new(Overlay {
            mode: Mode::Hidden,
            #[cfg(windows)]
            previous: 0,
        }))
        .setup(|app| {
            for (shortcut, key) in [("Ctrl+Shift+F9", true), ("Ctrl+Shift+F10", false)] {
                app.global_shortcut()
                    .on_shortcut(shortcut, move |app, _, event| {
                        if event.state() == ShortcutState::Pressed {
                            let handle = app.clone();
                            let _ = app.run_on_main_thread(move || change(&handle, Some(key)));
                        }
                    })?;
            }
            let w = app.get_webview_window("main").unwrap();
            w.set_position(tauri::LogicalPosition::new(32, 48))?;
            change(app.handle(), None);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![passive, interactive])
        .run(tauri::generate_context!())
        .expect("Could not start overlay or register shortcuts");
}
