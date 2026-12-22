#[cfg(windows)]
mod platform {
    use std::cell::Cell;
    use windows_sys::Win32::{
        Foundation::HWND,
        UI::{
            Accessibility::{HWINEVENTHOOK, SetWinEventHook, UnhookWinEvent},
            WindowsAndMessaging::{
                EVENT_SYSTEM_FOREGROUND, GetForegroundWindow, GetWindowThreadProcessId, IsIconic,
                IsWindowVisible, SetForegroundWindow, WINEVENT_OUTOFCONTEXT,
                WINEVENT_SKIPOWNPROCESS,
            },
        },
    };

    thread_local! {
        static LAST: Cell<Option<(isize,u32)>> = const { Cell::new(None) };
        static HOOK: Cell<HWINEVENTHOOK> = const { Cell::new(std::ptr::null_mut()) };
    }

    fn owner(hwnd: HWND) -> u32 {
        let mut pid = 0;
        unsafe {
            GetWindowThreadProcessId(hwnd, &mut pid);
        }
        pid
    }

    fn remember(hwnd: HWND) {
        let pid = owner(hwnd);
        if pid != 0 && pid != std::process::id() {
            LAST.set(Some((hwnd as isize, pid)));
        }
    }

    unsafe extern "system" fn foreground(
        hook: HWINEVENTHOOK,
        _: u32,
        hwnd: HWND,
        _: i32,
        _: i32,
        _: u32,
        _: u32,
    ) {
        if HOOK.get() == hook {
            remember(hwnd);
        }
    }

    pub fn begin() -> tauri::Result<()> {
        // Out-of-context events arrive on the installing UI thread, never inside another app.
        let hook = unsafe {
            SetWinEventHook(
                EVENT_SYSTEM_FOREGROUND,
                EVENT_SYSTEM_FOREGROUND,
                std::ptr::null_mut(),
                Some(foreground),
                0,
                0,
                WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
            )
        };
        if hook.is_null() {
            return Err(std::io::Error::last_os_error().into());
        }
        HOOK.set(hook);
        remember(unsafe { GetForegroundWindow() });
        Ok(())
    }

    pub fn release(w: &tauri::WebviewWindow) -> tauri::Result<()> {
        let hook = HOOK.replace(std::ptr::null_mut());
        if !hook.is_null() {
            unsafe {
                UnhookWinEvent(hook);
            }
        }
        let Some((handle, pid)) = LAST.take() else {
            return Ok(());
        };
        let target = handle as HWND;
        let overlay = w.hwnd()?.0;
        unsafe {
            if owner(target) == pid
                && IsWindowVisible(target) != 0
                && IsIconic(target) == 0
                && GetForegroundWindow() == overlay
            {
                SetForegroundWindow(target);
            }
        }
        Ok(())
    }
}
#[cfg(not(windows))]
mod platform {
    pub fn begin() -> tauri::Result<()> {
        Ok(())
    }
    pub fn release(_: &tauri::WebviewWindow) -> tauri::Result<()> {
        Ok(())
    }
}
pub use platform::*;
