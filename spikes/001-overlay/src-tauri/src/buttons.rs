use crate::mode::Mode;
use tauri::{Manager, WebviewWindow};
type Target = (f64, f64, f64, f64, bool);
#[tauri::command]
pub fn passive_buttons(window: WebviewWindow, buttons: Vec<Target>) -> Result<(), String> {
    let w = window.clone();
    window
        .run_on_main_thread(move || {
            if *w.state::<std::sync::Mutex<Mode>>().lock().unwrap() != Mode::Passive {
                return;
            }
            clear();
            #[cfg(windows)]
            if let Err(err) = platform::install(&w, &buttons) {
                clear();
                eprintln!("Passive controls: {err}");
            }
        })
        .map_err(|e| e.to_string())
}
pub fn clear() {
    #[cfg(windows)]
    platform::clear();
}
#[cfg(windows)]
mod platform {
    use super::*;
    use crate::mode::Action;
    use std::{cell::RefCell, ptr::null_mut};
    use windows_sys::{
        Win32::{
            Foundation::{HWND, LPARAM, LRESULT, WPARAM},
            UI::WindowsAndMessaging::*,
        },
        core::w,
    };
    // Keep the visual canvas click-through. Owned windows intercept just the
    // exposed button fragments without activating before focus is recorded.
    thread_local! {static HANDLES:RefCell<Vec<(HWND,tauri::AppHandle,Action)>>=const{RefCell::new(Vec::new())};}
    pub fn clear() {
        for (hwnd, _, _) in HANDLES.take() {
            unsafe {
                DestroyWindow(hwnd);
            }
        }
    }
    unsafe extern "system" fn input(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
        match msg {
            WM_MOUSEACTIVATE => MA_NOACTIVATE as LRESULT,
            WM_LBUTTONUP => {
                let entry =
                    HANDLES.with_borrow(|list| list.iter().find(|(h, _, _)| *h == hwnd).cloned());
                if let Some((_, app, action)) = entry {
                    crate::dispatch(&app, action);
                }
                0
            }
            _ => unsafe { DefWindowProcW(hwnd, msg, wp, lp) },
        }
    }
    pub fn install(window: &WebviewWindow, buttons: &[Target]) -> tauri::Result<()> {
        if buttons.is_empty() {
            return Ok(());
        }
        let owner = window.hwnd()?.0 as HWND;
        let pos = window.inner_position()?;
        let size = window.inner_size()?;
        let scale = window.scale_factor()?;
        let px = |n: f64, max: u32| (n * scale).round().clamp(0., max as f64) as i32;
        for &(x, y, w, h, hide) in buttons.iter().take(256) {
            let (l, t) = (px(x, size.width), px(y, size.height));
            let (width, height) = (px(x + w, size.width) - l, px(y + h, size.height) - t);
            if width <= 0 || height <= 0 {
                continue;
            }
            let action = if hide {
                Action::Visibility
            } else {
                Action::Toggle
            };
            unsafe {
                let hwnd = CreateWindowExW(
                    WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_LAYERED | WS_EX_TOPMOST,
                    w!("STATIC"),
                    w!("Lazy Desktop control"),
                    WS_POPUP,
                    pos.x + l,
                    pos.y + t,
                    width,
                    height,
                    owner,
                    null_mut(),
                    null_mut(),
                    null_mut(),
                );
                if hwnd.is_null() {
                    return Err(std::io::Error::last_os_error().into());
                }
                HANDLES.with_borrow_mut(|v| v.push((hwnd, window.app_handle().clone(), action)));
                if SetWindowLongPtrW(hwnd, GWLP_WNDPROC, input as *const () as isize) == 0
                    || SetLayeredWindowAttributes(hwnd, 0, 1, LWA_ALPHA) == 0
                {
                    return Err(std::io::Error::last_os_error().into());
                }
                ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            }
        }
        Ok(())
    }
}
