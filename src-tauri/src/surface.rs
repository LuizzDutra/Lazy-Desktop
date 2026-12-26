//! Canvas bounds and click routing for the overlay window.
//!
//! Placement uses full physical monitor bounds, including the taskbar strip and
//! monitors with negative origins. Hit regions are supplied by the canvas in CSS
//! pixels. Windows uses physical pixels; GTK input shapes use logical units.

use tauri::{PhysicalPosition, PhysicalSize, WebviewWindow};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Area {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

fn target(area: Area) -> (PhysicalPosition<i32>, PhysicalSize<u32>) {
    (
        PhysicalPosition::new(area.x, area.y),
        PhysicalSize::new(area.width, area.height),
    )
}

/// Returns `(resize, reposition)` for the current window state. Calls that
/// would not change anything are skipped, so `place` issues no redundant
/// native writes.
fn planned_writes(
    area: Area,
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
) -> (bool, bool) {
    let (target_pos, target_size) = target(area);
    (size != target_size, position != target_pos)
}

fn clamp_i32(value: f64) -> i32 {
    value.round().clamp(i32::MIN as f64, i32::MAX as f64) as i32
}

/// Converts CSS-pixel rectangles (`x, y, width, height`) into physical
/// `[left, top, right, bottom]` rectangles. Edges are rounded after scaling so
/// adjacent rectangles keep sharing an edge. Degenerate or non-finite
/// rectangles are dropped.
pub(crate) fn scale_rects(rects: &[[f64; 4]], scale: f64) -> Vec<[i32; 4]> {
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    rects
        .iter()
        .filter_map(|&[x, y, width, height]| {
            if ![x, y, width, height].iter().all(|v| v.is_finite()) || width <= 0.0 || height <= 0.0
            {
                return None;
            }
            let left = clamp_i32(x * scale);
            let top = clamp_i32(y * scale);
            let right = clamp_i32((x + width) * scale).max(left.saturating_add(1));
            let bottom = clamp_i32((y + height) * scale).max(top.saturating_add(1));
            Some([left, top, right, bottom])
        })
        .collect()
}

fn area_of(position: &PhysicalPosition<i32>, size: &PhysicalSize<u32>) -> Area {
    Area {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    }
}

/// Fits the overlay to the full physical bounds of the primary monitor (when
/// `primary`) or the monitor it is currently on. Does nothing when no monitor
/// is available.
pub fn place(w: &WebviewWindow, primary: bool) -> tauri::Result<()> {
    let monitor = if primary {
        w.primary_monitor()?
    } else {
        match w.current_monitor()? {
            Some(monitor) => Some(monitor),
            None => w.primary_monitor()?,
        }
    };
    let Some(monitor) = monitor else {
        return Ok(());
    };
    let area = area_of(monitor.position(), monitor.size());
    let (target_pos, target_size) = target(area);
    let (resize, reposition) = planned_writes(area, w.outer_position()?, w.outer_size()?);
    if resize {
        w.set_size(target_size)?;
    }
    // Resizing can move the window on some platforms, so re-check the position
    // whenever a resize happened even if it matched before.
    if reposition || (resize && w.outer_position()? != target_pos) {
        w.set_position(target_pos)?;
    }
    Ok(())
}

#[cfg(target_os = "linux")]
pub fn x11_requested() -> bool {
    std::env::var_os("LAZY_X11_INPUT").as_deref() == Some(std::ffi::OsStr::new("1"))
}

/// None means ordinary window. Layer surfaces have no desktop title bar,
/// even when bounded, so the toolbar must provide a close control.
#[derive(Clone, serde::Serialize)]
pub struct OverlayState {
    pub pinned: bool,
    pub layer: bool,
}

#[tauri::command]
pub fn overlay_state(window: WebviewWindow) -> Option<OverlayState> {
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::GtkWindowExt;
        use tauri::Manager;
        if let Some(layer) = window.try_state::<crate::wayland::Layer>() {
            return Some(layer.state());
        }
        if platform::enabled() {
            let top = window.gtk_window().ok()?;
            return Some(OverlayState {
                pinned: !top.is_decorated(),
                layer: false,
            });
        }
    }
    let _ = window;
    None
}

#[tauri::command]
pub fn set_overlay_pinned(window: WebviewWindow, pinned: bool) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        use tauri::Manager;
        if let Some(layer) = window.try_state::<crate::wayland::Layer>() {
            return layer.set_pinned(&window, pinned).map_err(|e| e.to_string());
        }
        if x11_requested() && (!pinned || platform::enabled()) {
            return platform::set_pinned(&window, pinned);
        }
    }
    let _ = (window, pinned);
    Err("Overlay unavailable".into())
}

/// Restricts mouse input to the given CSS-pixel rectangles (`x, y, width,
/// height`) or restores the full window when `rects` is `None`.
#[tauri::command]
pub fn hit_regions(
    window: WebviewWindow,
    rects: Option<Vec<[f64; 4]>>,
    corner_radius: Option<f64>,
    viewport_width: Option<f64>,
    passive_targets: Option<bool>,
) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        let _ = corner_radius;
        platform::apply(
            &window,
            rects.as_deref(),
            viewport_width,
            passive_targets.unwrap_or(false),
        )
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (viewport_width, passive_targets);
        platform::apply(&window, rects.as_deref(), corner_radius)
    }
}

#[cfg(windows)]
mod platform {
    use super::scale_rects;
    use windows_sys::Win32::{
        Foundation::HWND,
        Graphics::Gdi::{
            CombineRgn, CreateRectRgn, CreateRoundRectRgn, DeleteObject, HRGN, RGN_OR, SetWindowRgn,
        },
    };

    fn error(action: &str) -> String {
        format!("{action} failed: {}", std::io::Error::last_os_error())
    }

    fn create_part([left, top, right, bottom]: [i32; 4], diameter: i32) -> HRGN {
        // Chromium can treat a simple rectangular region as occluding the whole
        // monitor-sized HWND. A rounded toolbar produces a complex region instead.
        if diameter > 0 {
            // GDI's rounded rectangle otherwise ends one pixel short of CreateRectRgn.
            unsafe {
                CreateRoundRectRgn(
                    left,
                    top,
                    right.saturating_add(1),
                    bottom.saturating_add(1),
                    diameter,
                    diameter,
                )
            }
        } else {
            unsafe { CreateRectRgn(left, top, right, bottom) }
        }
    }

    #[test]
    fn toolbar_region_is_complex_and_keeps_controls_clickable() {
        use windows_sys::Win32::Graphics::Gdi::{COMPLEXREGION, GetRgnBox, PtInRegion};
        for scale in [1.0, 1.25, 2.0] {
            let bounds = scale_rects(&[[20.0, 12.0, 480.0, 44.0]], scale)[0];
            let region = create_part(bounds, (24.0 * scale).round() as i32);
            assert!(!region.is_null());
            let mut rect = Default::default();
            unsafe {
                assert_eq!(GetRgnBox(region, &mut rect), COMPLEXREGION);
                let [l, t, r, b] = bounds;
                assert_eq!([rect.left, rect.top, rect.right, rect.bottom], bounds);
                assert_eq!(PtInRegion(region, l, t), 0);
                for x in [l + 6, (l + r) / 2, r - 6] {
                    assert_ne!(PtInRegion(region, x, (t + b) / 2), 0);
                }
                DeleteObject(region);
            }
        }
    }

    pub fn apply(
        w: &tauri::WebviewWindow,
        rects: Option<&[[f64; 4]]>,
        corner_radius: Option<f64>,
    ) -> Result<(), String> {
        let hwnd = w.hwnd().map_err(|e| e.to_string())?.0 as HWND;
        let Some(rects) = rects else {
            // No region: the whole window intercepts mouse input again.
            if unsafe { SetWindowRgn(hwnd, std::ptr::null_mut(), 1) } == 0 {
                return Err(error("SetWindowRgn"));
            }
            return Ok(());
        };
        let scale = w.scale_factor().map_err(|e| e.to_string())?;
        let scaled = scale_rects(rects, scale);
        let mut region: HRGN = std::ptr::null_mut();
        let diameter = (corner_radius.unwrap_or_default() * scale * 2.0).round() as i32;
        for bounds in scaled {
            let part = create_part(bounds, diameter);
            if part.is_null() {
                if !region.is_null() {
                    unsafe { DeleteObject(region) };
                }
                return Err(error(if diameter > 0 {
                    "CreateRoundRectRgn"
                } else {
                    "CreateRectRgn"
                }));
            }
            if region.is_null() {
                region = part;
            } else {
                let result = unsafe { CombineRgn(region, region, part, RGN_OR) };
                unsafe { DeleteObject(part) };
                if result == 0 {
                    unsafe { DeleteObject(region) };
                    return Err(error("CombineRgn"));
                }
            }
        }
        if region.is_null() {
            // Empty rectangle list: empty region, nothing intercepts the mouse.
            region = unsafe { CreateRectRgn(0, 0, 0, 0) };
            if region.is_null() {
                return Err(error("CreateRectRgn"));
            }
        }
        if unsafe { SetWindowRgn(hwnd, region, 1) } == 0 {
            // On success the system owns the region; on failure we still do.
            unsafe { DeleteObject(region) };
            return Err(error("SetWindowRgn"));
        }
        Ok(())
    }
}

#[cfg(target_os = "linux")]
#[path = "linux_input.rs"]
mod platform;
#[cfg(target_os = "linux")]
pub(crate) use platform::{StartupPin, apply_pinned, install_x11};

#[cfg(not(any(windows, target_os = "linux")))]
mod platform {
    pub fn apply(
        _: &tauri::WebviewWindow,
        _: Option<&[[f64; 4]]>,
        _: Option<f64>,
    ) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn writes(area: Area, pos: PhysicalPosition<i32>, size: PhysicalSize<u32>) -> (bool, bool) {
        planned_writes(area, pos, size)
    }

    #[test]
    fn area_of_uses_full_monitor_bounds_for_negative_origin() {
        let position = PhysicalPosition::new(-1920, -200);
        let size = PhysicalSize::new(1920, 1080);
        assert_eq!(
            area_of(&position, &size),
            Area {
                x: -1920,
                y: -200,
                width: 1920,
                height: 1080,
            }
        );
    }

    #[test]
    fn target_uses_full_physical_monitor_bounds() {
        let area = Area {
            x: -1920,
            y: -200,
            width: 1920,
            height: 1080,
        };
        assert_eq!(
            target(area),
            (
                PhysicalPosition::new(-1920, -200),
                PhysicalSize::new(1920, 1080)
            )
        );
    }

    #[test]
    fn planned_writes_skip_redundant_calls() {
        let area = Area {
            x: 0,
            y: 0,
            width: 2560,
            height: 1380,
        };
        let aligned_pos = PhysicalPosition::new(0, 0);
        let aligned_size = PhysicalSize::new(2560, 1380);
        assert_eq!(writes(area, aligned_pos, aligned_size), (false, false));
        assert_eq!(
            writes(area, aligned_pos, PhysicalSize::new(1280, 720)),
            (true, false)
        );
        assert_eq!(
            writes(area, PhysicalPosition::new(100, 0), aligned_size),
            (false, true)
        );
        // Both differ: resize is planned and position is re-checked afterwards.
        assert_eq!(
            writes(
                area,
                PhysicalPosition::new(100, 20),
                PhysicalSize::new(1280, 720)
            ),
            (true, true)
        );
    }

    #[test]
    fn scales_css_rects_to_physical_pixels() {
        assert_eq!(
            scale_rects(&[[10.0, 20.0, 300.0, 120.0]], 1.0),
            vec![[10, 20, 310, 140]]
        );
        assert_eq!(
            scale_rects(&[[10.0, 20.0, 300.0, 120.0]], 1.5),
            vec![[15, 30, 465, 210]]
        );
        assert_eq!(
            scale_rects(&[[-20.0, 4.0, 100.0, 40.0]], 2.0),
            vec![[-40, 8, 160, 88]]
        );
    }

    #[test]
    fn scaled_rects_round_shared_edges_consistently() {
        let rects = [[0.0, 0.0, 100.0, 100.0], [100.0, 0.0, 100.0, 100.0]];
        assert_eq!(
            scale_rects(&rects, 1.25),
            vec![[0, 0, 125, 125], [125, 0, 250, 125]]
        );
        assert_eq!(
            scale_rects(&[[1.0, 3.0, 10.0, 10.0]], 1.25),
            vec![[1, 4, 14, 16]]
        );
    }

    #[test]
    fn degenerate_and_invalid_rects_are_dropped() {
        let rects = [
            [0.0, 0.0, 0.0, 10.0],
            [0.0, 0.0, 10.0, -1.0],
            [f64::NAN, 0.0, 10.0, 10.0],
            [0.0, f64::INFINITY, 10.0, 10.0],
            [0.0, 0.0, 0.1, 0.1],
            [5.0, 6.0, 7.0, 8.0],
        ];
        assert_eq!(scale_rects(&rects, 1.0), vec![[0, 0, 1, 1], [5, 6, 12, 14]]);
        assert!(scale_rects(&[], 1.5).is_empty());
    }

    #[test]
    fn invalid_scale_falls_back_to_identity_and_clamps() {
        assert_eq!(
            scale_rects(&[[2.0, 3.0, 4.0, 5.0]], 0.0),
            vec![[2, 3, 6, 8]]
        );
        assert_eq!(
            scale_rects(&[[2.0, 3.0, 4.0, 5.0]], f64::NAN),
            vec![[2, 3, 6, 8]]
        );
        let huge = scale_rects(&[[1e20, -1e20, 1e20, 1e20]], 1.0);
        assert_eq!(huge, vec![[i32::MAX, i32::MIN, i32::MAX, 0]]);
        assert_eq!(
            scale_rects(&[[1e20, 1e20, 1e20, 1e20]], 1.0),
            vec![[i32::MAX, i32::MAX, i32::MAX, i32::MAX]]
        );
    }
}
