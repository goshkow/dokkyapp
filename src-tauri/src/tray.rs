//! Windows shares the popup controller between the tray and dropdown menus.
use crate::window::{self, Desktop};
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

#[derive(Default)]
pub struct Panel {
    anchor: Mutex<Option<PhysicalPosition<f64>>>,
    info: Mutex<Value>,
}

pub fn script() -> String {
    include_str!("tray.js").replace(
        "__TRAY_STYLE__",
        &json!(include_str!("tray.css")).to_string(),
    )
}

impl Panel {
    fn render(&self, win: &WebviewWindow) -> tauri::Result<()> {
        let info = self.info.lock().unwrap().clone();
        let data = json!({"version":env!("CARGO_PKG_VERSION"),"info":info});
        win.eval(format!("window.koddiTray?.({data})"))
    }

    pub fn refresh(&self, app: &AppHandle, data: Value) -> tauri::Result<()> {
        if !data.is_object() || data.to_string().len() > 32768 {
            return Ok(());
        }
        *self.info.lock().unwrap() = data;
        if self.anchor.lock().unwrap().is_some() {
            if let Some(win) = app.get_webview_window("popup") {
                self.render(&win)?;
            }
        }
        Ok(())
    }

    pub fn open(&self, app: &AppHandle, at: PhysicalPosition<f64>) -> tauri::Result<()> {
        if let Some(win) = app.get_webview_window("popup") {
            if self.dismiss(&win) {
                return Ok(());
            }
            *self.anchor.lock().unwrap() = Some(at);
            self.render(&win)?;
        }
        Ok(())
    }

    pub fn dismiss(&self, win: &WebviewWindow) -> bool {
        if self.anchor.lock().unwrap().take().is_none() {
            return false;
        }
        let _ = win.eval("window.koddiTray?.(null)");
        window::page_visible(win, false);
        let _ = win.hide();
        true
    }

    // The popup cannot initiate a tray session. It can select only an item
    // currently offered by the main window while the native menu is open.
    pub fn action(&self, win: &WebviewWindow, data: &Value) -> tauri::Result<()> {
        let Some(at) = *self.anchor.lock().unwrap() else {
            return Ok(());
        };
        let command = data["action"].as_str().unwrap_or("");
        if command == "size" {
            let Some(monitor) = win.app_handle().monitor_from_point(at.x, at.y)? else {
                return Ok(());
            };
            let scale = monitor.scale_factor();
            let work = monitor.work_area();
            let width = (332. * scale).round().min(work.size.width.into());
            let height = (data["height"].as_f64().unwrap_or(0.).clamp(128., 864.) * scale)
                .round()
                .min(work.size.height.into());
            let left = f64::from(work.position.x);
            let top = f64::from(work.position.y);
            let x = (at.x - width / 2.).clamp(left, left + f64::from(work.size.width) - width);
            let y =
                (at.y - height - 8. * scale).clamp(top, top + f64::from(work.size.height) - height);
            win.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32))?;
            win.set_size(PhysicalSize::new(width as u32, height as u32))?;
            window::page_visible(win, true);
            win.show()?;
            win.set_focus()?;
        } else {
            let chat = command
                .strip_prefix("open-chat:")
                .and_then(|v| v.parse::<u64>().ok())
                .is_some_and(|id| {
                    self.info.lock().unwrap()["chats"]
                        .as_array()
                        .is_some_and(|rows| {
                            rows.iter()
                                .take(12)
                                .any(|row| row["id"].as_u64() == Some(id))
                        })
                });
            if self.dismiss(win) && (matches!(command, "usage" | "open" | "exit") || chat) {
                crate::shell::menu_action(win.app_handle(), command);
            }
        }
        Ok(())
    }
}

pub fn toggle(app: &AppHandle, at: PhysicalPosition<f64>) {
    if let Some(state) = app.try_state::<Desktop>() {
        let _ = state.panel.open(app, at);
    }
}
