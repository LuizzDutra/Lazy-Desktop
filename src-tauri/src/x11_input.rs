//! Opt-in input shaping for the bounded Linux window. Synchronous Tauri
//! commands run on the GTK thread; never move GTK objects into async tasks.
use gtk::cairo::{RectangleInt, Region};
use gtk::prelude::*;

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
) -> Result<(), String> {
    let top = window.gtk_window().map_err(|e| e.to_string())?;
    let make_region = || -> Result<Option<Region>, String> {
        if !enabled() {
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
    let region = make_region();
    // None restores the default full input shape on Edit or computation failure.
    top.input_shape_combine_region(region.as_ref().ok().and_then(Option::as_ref));
    region.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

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
