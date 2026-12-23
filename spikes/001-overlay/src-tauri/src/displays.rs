//! Multi-monitor placement helpers for the overlay window.
//!
//! Every coordinate handled here is a physical pixel in the virtual desktop
//! space, so monitors with negative origins and mixed DPI scales need no
//! logical-pixel conversion. Placement and recovery use full physical monitor
//! bounds rather than the work area, so the overlay covers the taskbar strip.

use tauri::{PhysicalPosition, PhysicalSize, WebviewWindow};

/// Minimum physical width/height of the window that must overlap a monitor's
/// full physical bounds for the window to count as reachable.
const MIN_VISIBLE_WIDTH: i64 = 96;
const MIN_VISIBLE_HEIGHT: i64 = 48;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Rect {
    x: i64,
    y: i64,
    width: i64,
    height: i64,
}

impl Rect {
    fn new(x: i64, y: i64, width: i64, height: i64) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    fn right(self) -> i64 {
        self.x + self.width
    }

    fn bottom(self) -> i64 {
        self.y + self.height
    }
}

fn monitor_rect(position: &PhysicalPosition<i32>, size: &PhysicalSize<u32>) -> Rect {
    Rect::new(
        position.x as i64,
        position.y as i64,
        size.width as i64,
        size.height as i64,
    )
}

fn window_rect(position: PhysicalPosition<i32>, size: PhysicalSize<u32>) -> Rect {
    Rect::new(
        position.x as i64,
        position.y as i64,
        size.width as i64,
        size.height as i64,
    )
}

fn to_position(x: i64, y: i64) -> (i32, i32) {
    let clamp = |v: i64| v.clamp(i32::MIN as i64, i32::MAX as i64) as i32;
    (clamp(x), clamp(y))
}

fn overlap(window: Rect, area: Rect) -> (i64, i64) {
    let width = window.right().min(area.right()) - window.x.max(area.x);
    let height = window.bottom().min(area.bottom()) - window.y.max(area.y);
    (width, height)
}

fn is_visible(window: Rect, areas: &[Rect]) -> bool {
    areas.iter().any(|area| {
        let (width, height) = overlap(window, *area);
        let needed_width = window.width.min(MIN_VISIBLE_WIDTH);
        let needed_height = window.height.min(MIN_VISIBLE_HEIGHT);
        width > 0 && height > 0 && width >= needed_width && height >= needed_height
    })
}

fn gap_sq(a: Rect, b: Rect) -> i128 {
    let dx = (a.x - b.right()).max(b.x - a.right()).max(0) as i128;
    let dy = (a.y - b.bottom()).max(b.y - a.bottom()).max(0) as i128;
    dx * dx + dy * dy
}

fn choose_area(window: Rect, areas: &[Rect]) -> Rect {
    *areas
        .iter()
        .max_by_key(|area| {
            let (width, height) = overlap(window, **area);
            let overlap_area = width.max(0) as i128 * height.max(0) as i128;
            (
                overlap_area,
                -gap_sq(window, **area),
                -(area.y as i128),
                -(area.x as i128),
            )
        })
        .expect("choose_area requires at least one monitor")
}

fn clamp_to(area: Rect, window: Rect) -> (i64, i64) {
    let max_x = area.x + (area.width - window.width).max(0);
    let max_y = area.y + (area.height - window.height).max(0);
    (window.x.clamp(area.x, max_x), window.y.clamp(area.y, max_y))
}

/// Centers a window of the given physical size inside a monitor's full bounds.
/// Oversized windows are pinned to the bounds' top-left corner.
fn primary_position(area: Rect, window_width: i64, window_height: i64) -> (i32, i32) {
    let x = area.x + (area.width - window_width).max(0) / 2;
    let y = area.y + (area.height - window_height).max(0) / 2;
    to_position(x, y)
}

/// Returns the physical position that brings the window into a monitor's full
/// bounds, or `None` when it is already visible or there are no monitors.
fn visible_position(window: Rect, areas: &[Rect]) -> Option<(i32, i32)> {
    if areas.is_empty() || is_visible(window, areas) {
        return None;
    }
    let area = choose_area(window, areas);
    let (x, y) = clamp_to(area, window);
    let next = to_position(x, y);
    if next.0 as i64 == window.x && next.1 as i64 == window.y {
        None
    } else {
        Some(next)
    }
}

/// Places the window centered in the primary monitor's full physical bounds.
/// Falls back to the first available monitor when no primary monitor is
/// reported, and does nothing when no monitor exists.
pub fn recover(w: &WebviewWindow) -> tauri::Result<()> {
    let monitor = match w.primary_monitor()? {
        Some(monitor) => monitor,
        None => match w.available_monitors()?.into_iter().next() {
            Some(monitor) => monitor,
            None => return Ok(()),
        },
    };
    let size = w.outer_size()?;
    let (x, y) = primary_position(
        monitor_rect(monitor.position(), monitor.size()),
        size.width as i64,
        size.height as i64,
    );
    w.set_position(PhysicalPosition::new(x, y))
}

/// Moves the window back into the nearest monitor's full bounds when too
/// little of it overlaps any monitor. Windows already reachable on any
/// monitor, including monitors at negative coordinates, are left untouched.
pub fn ensure_visible(w: &WebviewWindow) -> tauri::Result<()> {
    let monitors = w.available_monitors()?;
    let areas: Vec<Rect> = monitors
        .iter()
        .map(|monitor| monitor_rect(monitor.position(), monitor.size()))
        .collect();
    if areas.is_empty() {
        return Ok(());
    }
    let window = window_rect(w.outer_position()?, w.outer_size()?);
    match visible_position(window, &areas) {
        Some((x, y)) => w.set_position(PhysicalPosition::new(x, y)),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn area(x: i64, y: i64, width: i64, height: i64) -> Rect {
        Rect::new(x, y, width, height)
    }

    fn window(x: i64, y: i64, width: i64, height: i64) -> Rect {
        Rect::new(x, y, width, height)
    }

    const W: i64 = 368;
    const H: i64 = 270;

    #[test]
    fn monitor_rect_uses_full_physical_bounds() {
        assert_eq!(
            monitor_rect(
                &PhysicalPosition::new(-1920, -200),
                &PhysicalSize::new(1920, 1080)
            ),
            area(-1920, -200, 1920, 1080)
        );
        assert_eq!(
            monitor_rect(&PhysicalPosition::new(0, 0), &PhysicalSize::new(1920, 1080)),
            area(0, 0, 1920, 1080)
        );
    }

    #[test]
    fn recover_centers_on_full_monitor_bounds() {
        // Probed geometry: 1920x1080 full monitor with a 60 px left taskbar
        // work area (x=60, width 1860). Recovery must ignore the inset.
        assert_eq!(primary_position(area(0, 0, 1920, 1080), W, H), (776, 405));
    }

    #[test]
    fn recover_respects_monitor_origin_and_size() {
        assert_eq!(
            primary_position(area(1920, 0, 2560, 1440), W, H),
            (3016, 585)
        );
    }

    #[test]
    fn recover_centers_within_negative_origin_monitor_bounds() {
        assert_eq!(
            primary_position(area(-1920, -200, 1920, 1080), W, H),
            (-1144, 205)
        );
    }

    #[test]
    fn recover_pins_oversized_window_to_monitor_bounds_origin() {
        assert_eq!(primary_position(area(0, 0, 300, 200), W, H), (0, 0));
        assert_eq!(
            primary_position(area(-1920, -300, 300, 200), W, H),
            (-1920, -300)
        );
    }

    #[test]
    fn recover_uses_physical_geometry_of_scaled_monitor() {
        // 150% monitor: 2560x1440 physical full bounds.
        assert_eq!(primary_position(area(0, 0, 2560, 1440), W, H), (1096, 585));
    }

    #[test]
    fn keeps_window_on_negative_coordinate_monitor() {
        let areas = [area(0, 0, 1920, 1080), area(-1920, 0, 1920, 1080)];
        let w = window(-1600, 100, W, H);
        assert!(is_visible(w, &areas));
        assert_eq!(visible_position(w, &areas), None);
    }

    #[test]
    fn keeps_window_on_monitor_above_primary() {
        let areas = [area(0, 0, 1920, 1080), area(0, -1080, 1920, 1080)];
        let w = window(100, -1000, W, H);
        assert_eq!(visible_position(w, &areas), None);
    }

    #[test]
    fn moves_window_off_right_edge_into_nearest_monitor() {
        let areas = [area(0, 0, 1920, 1080), area(1920, 0, 2560, 1440)];
        let w = window(4600, 1275, W, H);
        assert_eq!(visible_position(w, &areas), Some((4112, 1170)));
    }

    #[test]
    fn moves_window_after_monitor_removal_on_either_side() {
        let areas = [area(0, 0, 1920, 1080)];
        assert_eq!(
            visible_position(window(2400, 200, W, H), &areas),
            Some((1552, 200))
        );
        assert_eq!(
            visible_position(window(-1500, 200, W, H), &areas),
            Some((0, 200))
        );
        assert_eq!(
            visible_position(window(2400, 2000, W, H), &areas),
            Some((1552, 810))
        );
    }

    #[test]
    fn pushes_window_below_monitor_bounds_up() {
        let areas = [area(0, 0, 1920, 1080)];
        assert_eq!(
            visible_position(window(100, 1050, W, H), &areas),
            Some((100, 810))
        );
    }

    #[test]
    fn keeps_partial_overhang_with_enough_visible_area() {
        let areas = [area(0, 0, 1920, 1080)];
        // 180 px of height remain inside the monitor bounds (>= 48).
        assert_eq!(visible_position(window(100, 900, W, H), &areas), None);
        // Exactly 96 px of width remain visible: still reachable.
        assert_eq!(visible_position(window(1824, 100, W, H), &areas), None);
        // One pixel less is too little, so the window snaps back inside.
        assert_eq!(
            visible_position(window(1825, 100, W, H), &areas),
            Some((1552, 100))
        );
    }

    #[test]
    fn counts_taskbar_strip_toward_visibility() {
        // Full monitor bounds start at x=0; a work area inset by a 60 px left
        // taskbar would leave only 58 px visible and force a move.
        let areas = [area(0, 0, 1920, 1080)];
        assert_eq!(visible_position(window(-250, 100, W, H), &areas), None);
    }

    #[test]
    fn moves_window_with_too_little_visible_area_back_inside() {
        let areas = [area(0, 0, 1920, 1080)];
        // Only 38 px overlap on the left.
        assert_eq!(
            visible_position(window(-330, 100, W, H), &areas),
            Some((0, 100))
        );
        // Only 30 px overlap at the top.
        assert_eq!(
            visible_position(window(100, -240, W, H), &areas),
            Some((100, 0))
        );
    }

    #[test]
    fn window_straddling_monitors_is_kept_when_reachable() {
        let areas = [area(0, 0, 1920, 1080), area(1920, 0, 2560, 1440)];
        let w = window(1840, 100, W, H);
        assert_eq!(visible_position(w, &areas), None);
    }

    #[test]
    fn chooses_nearest_monitor_across_virtual_desktop_gap() {
        let areas = [area(-3840, 0, 1920, 1080), area(0, 0, 1920, 1080)];
        // x in (-1920..0): closer to the monitor starting at 0.
        assert_eq!(
            visible_position(window(-1000, 100, W, H), &areas),
            Some((0, 100))
        );
        // x inside the left monitor but below both: snaps up inside the left.
        assert_eq!(
            visible_position(window(-3000, 1500, W, H), &areas),
            Some((-3000, 810))
        );
    }

    #[test]
    fn handles_window_larger_than_remaining_monitor_bounds() {
        let areas = [area(0, 0, 1920, 1080)];
        // 50x50 sliver visible -> too small; oversized window pins to origin.
        assert_eq!(
            visible_position(window(-1950, -1150, 2000, 1200), &areas),
            Some((0, 0))
        );
        // 1500x700 visible -> plenty, leave it alone.
        assert_eq!(
            visible_position(window(-500, -500, 2000, 1200), &areas),
            None
        );
    }

    #[test]
    fn no_monitors_is_noop() {
        assert_eq!(visible_position(window(0, 0, W, H), &[]), None);
    }
}
