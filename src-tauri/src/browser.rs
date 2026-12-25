use std::{cell::RefCell, collections::HashMap};
use tauri::{Emitter, Manager, WebviewWindow};
use windows_sys::Win32::Graphics::Gdi::{
    CombineRgn, CreateRectRgn, DeleteObject, RGN_DIFF, SetWindowRgn,
};
use wry::{WebView, WebViewBuilder, WebViewBuilderExtWindows, WebViewExtWindows};

struct Page {
    view: WebView,
    start: String,
    revision: u32,
}
thread_local! {
    static PAGES: RefCell<HashMap<String,Page>> = RefCell::default();
}

type Placement = (String, u32, f64, Vec<[f64; 4]>);
type Outcome = Result<(), String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn create(w: &WebviewWindow, id: &str, bounds: wry::Rect) -> Result<WebView, String> {
    let dir = w
        .path()
        .app_local_data_dir()
        .map_err(err)?
        .join("ReferenceProfile");
    let mut context = wry::WebContext::new(Some(dir));
    let host = w.clone();
    let event = format!("page-title-{id}");
    let view = WebViewBuilder::new_with_web_context(&mut context)
        .with_visible(false)
        .with_focused(false)
        .with_bounds(bounds)
        .with_browser_accelerator_keys(false)
        .with_default_context_menus(false)
        .with_general_autofill_enabled(false)
        .with_autoplay(false)
        .with_devtools(false)
        .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
        .with_permission_handler(|_| wry::PermissionResponse::Deny)
        .with_download_started_handler(|_, _| false)
        .with_navigation_handler(|url| allowed(&url))
        .with_document_title_changed_handler(move |title| {
            let _ = host.emit(&event, title.chars().take(160).collect::<String>());
        })
        .build_as_child(w)
        .map_err(err)?;
    unsafe {
        let core = view.webview();
        let settings = core.Settings().map_err(err)?;
        let mut token = 0;
        let host = w.clone();
        let card = id.to_owned();
        view.controller()
            .add_GotFocus(
                &webview2_com::FocusChangedEventHandler::create(Box::new(move |_, _| {
                    let _ = host.emit("page-focused", &card);
                    Ok(())
                })),
                &mut token,
            )
            .map_err(err)?;
        let host = w.clone();
        let event = format!("page-url-{id}");
        core.add_SourceChanged(
            &webview2_com::SourceChangedEventHandler::create(Box::new(move |sender, _| {
                if let Some(core) = sender {
                    let mut source = Default::default();
                    core.Source(&mut source)?;
                    let url = webview2_com::take_pwstr(source);
                    if allowed(&url) {
                        let _ = host.emit(&event, url);
                    }
                }
                Ok(())
            })),
            &mut token,
        )
        .map_err(err)?;
        let host = w.clone();
        let event = format!("page-back-{id}");
        core.add_HistoryChanged(
            &webview2_com::HistoryChangedEventHandler::create(Box::new(move |sender, _| {
                if let Some(core) = sender {
                    let mut can = Default::default();
                    core.CanGoBack(&mut can)?;
                    let _ = host.emit(&event, can.as_bool());
                }
                Ok(())
            })),
            &mut token,
        )
        .map_err(err)?;
        settings.SetIsWebMessageEnabled(false).map_err(err)?;
        settings.SetAreHostObjectsAllowed(false).map_err(err)?;
        settings
            .SetAreDefaultScriptDialogsEnabled(false)
            .map_err(err)?;
    }
    Ok(view)
}

fn clip(view: &WebView, rects: &[[i32; 4]]) -> Outcome {
    let [x, y, r, b] = rects[0];
    unsafe {
        let region = CreateRectRgn(0, 0, r - x, b - y);
        if region.is_null() {
            return Err(err(std::io::Error::last_os_error()));
        }
        for &[l, t, right, bottom] in &rects[1..] {
            let cut = CreateRectRgn(
                l.saturating_sub(x),
                t.saturating_sub(y),
                right.saturating_sub(x),
                bottom.saturating_sub(y),
            );
            let ok = !cut.is_null() && CombineRgn(region, region, cut, RGN_DIFF) != 0;
            if !cut.is_null() {
                DeleteObject(cut);
            }
            if !ok {
                DeleteObject(region);
                return Err("Cannot clip WebView".into());
            }
        }
        if SetWindowRgn(view.hwnd().0, region, 1) == 0 {
            DeleteObject(region);
            return Err(err(std::io::Error::last_os_error()));
        }
    }
    Ok(())
}

fn enable(view: &WebView, active: bool) {
    unsafe {
        windows_sys::Win32::UI::Input::KeyboardAndMouse::EnableWindow(view.hwnd().0, active.into());
    }
}

pub fn interactive(active: bool) {
    PAGES.with_borrow(|pages| {
        for page in pages.values() {
            enable(&page.view, active);
        }
    });
}

fn sync(w: &WebviewWindow, id: String, placement: Option<Placement>) -> Outcome {
    let Some((url, revision, zoom, boxes)) = placement else {
        let removed = PAGES.with_borrow_mut(|pages| pages.remove(&id));
        drop(removed);
        return Ok(());
    };
    if !allowed(&url) {
        return Err("Use an HTTPS domain without credentials or a local file:/// URL".into());
    }
    let rects = crate::surface::scale_rects(&boxes, w.scale_factor().map_err(err)?);
    let Some(&[x, y, r, b]) = rects.first() else {
        return PAGES.with_borrow(|pages| match pages.get(&id) {
            Some(p) => p.view.set_visible(false).map_err(err),
            None => Ok(()),
        });
    };
    let width = r.saturating_sub(x);
    let height = b.saturating_sub(y);
    if !(1..=16384).contains(&width) || !(1..=16384).contains(&height) {
        return Err("Invalid page size".into());
    }
    let bounds = wry::Rect {
        position: wry::dpi::PhysicalPosition::new(x, y).into(),
        size: wry::dpi::PhysicalSize::new(width as u32, height as u32).into(),
    };
    let prior = PAGES.with_borrow_mut(|pages| pages.remove(&id));
    let mut page = match prior {
        Some(p) => p,
        None => Page {
            view: create(w, &id, bounds)?,
            start: String::new(),
            revision: 0,
        },
    };
    let v = &page.view;
    v.set_bounds(bounds).map_err(err)?;
    v.zoom(zoom.clamp(0.25, 2.)).map_err(err)?;
    clip(v, &rects)?;
    if url != page.start || revision != page.revision {
        v.load_url(&url).map_err(err)?;
        page.start = url;
        page.revision = revision;
    }
    let active =
        *w.state::<std::sync::Mutex<crate::Mode>>().lock().unwrap() == crate::Mode::Interactive;
    enable(v, active);
    v.set_visible(true).map_err(err)?;
    PAGES.with_borrow_mut(|pages| pages.insert(id, page));
    Ok(())
}

#[tauri::command]
pub async fn web_sync(window: WebviewWindow, id: String, placement: Option<Placement>) -> Outcome {
    if window.label() != "main"
        || id.is_empty()
        || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err("Invalid host or card".into());
    }
    let (tx, rx) = futures_channel::oneshot::channel();
    let w = window.clone();
    window
        .run_on_main_thread(move || {
            let _ = tx.send(sync(&w, id, placement));
        })
        .map_err(err)?;
    rx.await.map_err(err)?
}

#[tauri::command]
pub async fn web_focus(window: WebviewWindow, id: String) -> Outcome {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, IsWindowVisible};
    if window.label() != "main" {
        return Err("Invalid host".into());
    }
    let w = window.clone();
    let (tx, rx) = futures_channel::oneshot::channel();
    window
        .run_on_main_thread(move || {
            // Never reactivate an overlay the user has already left.
            let result = PAGES.with_borrow(|pages| {
                let Some(page) = pages.get(&id) else {
                    return Ok(());
                };
                if *w.state::<std::sync::Mutex<crate::Mode>>().lock().unwrap()
                    == crate::Mode::Interactive
                    && unsafe { GetForegroundWindow() } == w.hwnd().map_err(err)?.0
                    && unsafe { IsWindowVisible(page.view.hwnd().0) } != 0
                {
                    page.view.focus().map_err(err)?;
                }
                Ok(())
            });
            let _ = tx.send(result);
        })
        .map_err(err)?;
    rx.await.map_err(err)?
}

#[tauri::command]
pub async fn web_back(window: WebviewWindow, id: String) -> Outcome {
    if window.label() != "main" {
        return Err("Invalid host".into());
    }
    let (tx, rx) = futures_channel::oneshot::channel();
    window
        .run_on_main_thread(move || {
            let core = PAGES.with_borrow(|pages| pages.get(&id).map(|page| page.view.webview()));
            let result = core
                .ok_or_else(|| "Page closed".to_string())
                .and_then(|core| unsafe {
                    let mut can = Default::default();
                    core.CanGoBack(&mut can).map_err(err)?;
                    if can.as_bool() {
                        core.GoBack().map_err(err)?;
                    }
                    Ok(())
                });
            let _ = tx.send(result);
        })
        .map_err(err)?;
    rx.await.map_err(err)?
}

fn allowed(raw: &str) -> bool {
    let Ok(url) = tauri::Url::parse(raw) else {
        return false;
    };
    if url.scheme() == "file" {
        return raw
            .get(..8)
            .is_some_and(|s| s.eq_ignore_ascii_case("file:///"))
            && url.host().is_none()
            && matches!(url.path().as_bytes(), [b'/', drive, b':', b'/', ..] if drive.is_ascii_alphabetic());
    }
    let Some(domain) = url.domain() else {
        return false;
    };
    let host = domain.trim_end_matches('.');
    url.scheme() == "https"
        && host.contains('.')
        && !host.ends_with(".localhost")
        && url.username().is_empty()
        && url.password().is_none()
}

#[test]
fn allows_https_and_local_files() {
    assert!(allowed("file:///C:/My%20Docs/index.html?q=1#intro"));
    assert!(allowed("https://www.poe2wiki.net/wiki/Skill"));
    for url in [
        "javascript:alert(1)",
        "file:///x",
        "file://server/share/index.html",
        "file:////server/share/index.html",
        "file:relative.html",
        "https://ipc.localhost/",
        "https://tauri.localhost./",
        "http://example.org/",
        "https://user:pass@example.org/",
        "https://127.0.0.1/",
        "https://[::1]/",
    ] {
        assert!(!allowed(url), "{url}");
    }
}
