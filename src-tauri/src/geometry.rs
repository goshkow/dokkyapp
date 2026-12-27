use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fs, path::Path, sync::Mutex};
use tauri::{LogicalPosition, LogicalSize, Manager, WebviewWindow};

#[derive(Serialize, Deserialize)]
struct Frame {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    maximized: bool,
}

fn work(view: &WebviewWindow) -> Option<Frame> {
    let active = view.current_monitor().ok().flatten();
    // A hidden Wayland window has no output yet and a compositor does not
    // have to designate a primary display.
    #[cfg(target_os = "linux")]
    let active = active.or_else(|| view.available_monitors().ok()?.into_iter().next());
    let m = active?;
    let scale = m.scale_factor();
    let pos = m.work_area().position.to_logical::<f64>(scale);
    let size = m.work_area().size.to_logical::<f64>(scale);
    Some(Frame {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        maximized: false,
    })
}

fn frame(view: &WebviewWindow) -> tauri::Result<Frame> {
    let scale = view.scale_factor()?;
    let pos = view.inner_position()?.to_logical::<f64>(scale);
    #[cfg(target_os = "linux")]
    let size = crate::linux::content_size(view)?;
    #[cfg(not(target_os = "linux"))]
    let size = view.inner_size()?.to_logical::<f64>(scale);
    Ok(Frame {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        maximized: view.is_maximized()?,
    })
}

pub fn restore(view: &WebviewWindow, profile: &Path) {
    let Some(area) = work(view) else { return };
    let width = (area.width * 0.8).max(1500.).min(area.width).floor();
    let height = (area.height * 0.85).max(900.).min(area.height).floor();
    let saved = fs::read(profile.join("window.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Frame>(&bytes).ok());
    let f = saved
        .filter(|v| {
            v.width >= 960.
                && v.height >= 640.
                && v.width <= area.width
                && v.height <= area.height
                && (v.x + v.width).min(area.x + area.width) - v.x.max(area.x) >= 400.
                && (v.y + v.height).min(area.y + area.height) - v.y.max(area.y) >= 300.
        })
        .unwrap_or(Frame {
            x: area.x + (area.width - width) / 2.,
            y: area.y + (area.height - height) / 2.,
            width,
            height,
            maximized: false,
        });
    let _ = view.set_size(LogicalSize::new(f.width, f.height));
    let _ = view.set_position(LogicalPosition::new(f.x, f.y));
    if f.maximized {
        let _ = view.maximize();
    }
}

pub fn save(view: &WebviewWindow, profile: &Path) {
    if view.is_fullscreen().unwrap_or(true) || view.is_minimized().unwrap_or(true) {
        return;
    }
    if let Ok(f) = frame(view) {
        let path = profile.join("window.json");
        let mut v = json!({"x":f.x.round() as i32,"y":f.y.round() as i32,"width":f.width.round() as i32,
            "height":f.height.round() as i32, "maximized":f.maximized});
        if f.maximized {
            if let Some(mut old) = fs::read(&path)
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                .filter(Value::is_object)
            {
                old["maximized"] = true.into();
                v = old;
            }
        }
        let _ = fs::write(path, v.to_string());
    }
}

fn edges(left: bool, delta: f64, f: &Frame, area: &Frame) -> (f64, f64) {
    if delta < 0. {
        let shrink = delta.max(-(f.width - 960.).max(0.));
        return if left { (shrink, 0.) } else { (0., shrink) };
    }
    let l = (f.x - area.x).max(0.);
    let r = (area.x + area.width - f.x - f.width).max(0.);
    if left {
        let d = l.min(delta);
        (d, r.min(delta - d))
    } else {
        let d = r.min(delta);
        (l.min(delta - d), d)
    }
}

// Match the CSS curve of the panels in shellMotion.ts. The x and y axes of
// a cubic Bezier are both parametrized, so solve for x before evaluating y.
fn progress(x: f64) -> f64 {
    if x <= 0. || x >= 1. {
        return x.clamp(0., 1.);
    }
    let (mut lo, mut hi) = (0., 1.);
    for _ in 0..15 {
        let t = (lo + hi) * 0.5;
        if t * (0.66 + t * (-0.24 + t * 0.58)) < x {
            lo = t;
        } else {
            hi = t;
        }
    }
    1. - (1. - (lo + hi) * 0.5_f64).powi(3)
}

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
// Only the main window can request growth. A subsequent motion cancels the previous one.
static MOTION: AtomicU64 = AtomicU64::new(0);

pub fn cancel_motion() {
    MOTION.fetch_add(1, Ordering::Relaxed);
}

pub fn adjust(view: &WebviewWindow, data: &Value) -> tauri::Result<Value> {
    let f = frame(view)?;
    let delta = data["delta"].as_f64().unwrap_or(0.);
    let side = data["side"].as_str().unwrap_or("");
    if !matches!(side, "left" | "right")
        || delta.abs() > 1200.
        || f.maximized
        || view.is_minimized()?
        || view.is_fullscreen()?
    {
        return Ok(json!({}));
    }
    let Some(area) = work(view) else {
        return Ok(json!({}));
    };
    let (left, right) = edges(side == "left", delta, &f, &area);
    let id = MOTION.fetch_add(1, Ordering::Relaxed) + 1;
    let duration = Duration::from_millis(data["ms"].as_u64().unwrap_or(0).min(800));
    let apply = move |view: &WebviewWindow, p: f64| -> tauri::Result<()> {
        if left != 0. {
            view.set_position(LogicalPosition::new(f.x - left * p, f.y))?;
        }
        view.set_size(LogicalSize::new(f.width + (left + right) * p, f.height))
    };
    if left + right != 0. {
        if duration.is_zero() {
            apply(view, 1.)?;
        } else {
            let view = view.clone();
            let start = Instant::now();
            std::thread::spawn(move || {
                let mut previous = 0.;
                loop {
                    let frame = Instant::now();
                    if MOTION.load(Ordering::Relaxed) != id {
                        break;
                    }
                    let p = progress(start.elapsed().as_secs_f64() / duration.as_secs_f64());
                    // Skip sub-pixel updates at the end of the animation. Do not
                    // queue more window resizes while the OS is still laying out.
                    if p >= 1. || ((left + right) * (p - previous)).abs() >= 0.5 {
                        if apply(&view, p).is_err() || p >= 1. {
                            break;
                        }
                        previous = p;
                    }
                    std::thread::sleep(Duration::from_millis(16).saturating_sub(frame.elapsed()));
                }
            });
        }
    }
    Ok(json!({"left":left,"right":right}))
}

#[derive(Default)]
pub struct Popup(Mutex<Option<Anchor>>);
#[derive(Deserialize)]
struct Anchor {
    id: u64,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    vw: f64,
    vh: f64,
    side: String,
    align: String,
}

impl Popup {
    pub fn update(
        &self,
        view: &WebviewWindow,
        op: &str,
        data: Value,
    ) -> Result<(), Box<dyn std::error::Error>> {
        let Some(win) = view.get_webview_window("popup") else {
            return Ok(());
        };
        let Some(main) = view.get_webview_window("main") else {
            return Ok(());
        };
        if op == "popupOpen" {
            let anchor: Anchor = serde_json::from_value(data)?;
            if anchor.vw >= 1. && anchor.vh >= 1. {
                *self.0.lock().unwrap() = Some(anchor);
            }
            return Ok(());
        }
        let id = data["id"].as_u64();
        let mut current = self.0.lock().unwrap();
        let Some(a) = current.as_ref().filter(|v| Some(v.id) == id) else {
            return Ok(());
        };
        if op == "popupClose" {
            *current = None;
            drop(current);
            crate::window::page_visible(&win, false);
            win.hide()?;
            return Ok(());
        }
        let Some(area) = work(&main) else {
            return Ok(());
        };
        let f = frame(&main)?;
        let w = data["w"].as_f64().unwrap_or(0.);
        let h = data["h"].as_f64().unwrap_or(0.);
        if !(1.0..=4000.).contains(&w) || !(1.0..=4000.).contains(&h) {
            return Ok(());
        }
        let mut x = f.x + a.x * f.width / a.vw;
        if a.align == "end" {
            x += a.w * f.width / a.vw - w;
        }
        let y = f.y + a.y * f.height / a.vh;
        let gap = if a.h > 0. { 6. } else { 0. };
        let below = y + a.h * f.height / a.vh + gap;
        let above = y - gap - h;
        let fits = below + h <= area.y + area.height - 8.;
        let good = above >= area.y + 8.;
        let y = if a.side == "above" && (good || !fits) || !fits && good {
            above
        } else {
            below
        };
        let x = x.min(area.x + area.width - w - 8.).max(area.x + 8.);
        let y = y.min(area.y + area.height - h - 8.).max(area.y + 8.);
        win.set_size(LogicalSize::new(w + 48., h + 48.))?;
        win.set_position(LogicalPosition::new(x - 24., y - 24.))?;
        if !win.is_visible()? {
            crate::window::page_visible(&win, true);
            win.show()?;
            win.set_focus()?;
            win.eval("window.koddiPopupShown?.()")?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn motion_matches_css_panel_curve() {
        assert_eq!(progress(0.), 0.);
        assert_eq!(progress(1.), 1.);
        // At t = 0.5 the same control points give x = 0.3425, y = 0.875.
        assert!((progress(0.3425) - 0.875).abs() < 0.0001);
    }
    #[test]
    fn growth_consumes_space_at_preferred_edge_first() {
        let area = Frame {
            x: -1600.,
            y: 0.,
            width: 1600.,
            height: 900.,
            maximized: false,
        };
        let f = Frame {
            x: -1550.,
            width: 1100.,
            ..area
        };
        assert_eq!(edges(true, 300., &f, &area), (50., 250.));
        assert_eq!(edges(false, 600., &f, &area), (50., 450.));
        assert_eq!(edges(false, -300., &f, &area), (0., -140.));
    }
}
