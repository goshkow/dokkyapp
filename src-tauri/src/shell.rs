use crate::{
    geometry,
    window::{self, Desktop},
};
use serde_json::{json, Value};
use std::{error::Error, fs};
use tauri::{
    menu::{Menu, MenuBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, WebviewWindow, Wry,
};
use tauri_plugin_notification::NotificationExt;

type Result<T> = std::result::Result<T, Box<dyn Error>>;

pub fn confirm_quit() -> bool {
    let title = "Докки ещё работает";
    let message = "Если закрыть приложение сейчас, работа агента остановится. Правки, которые он уже сделал, останутся.";
    #[cfg(target_os = "linux")]
    return crate::linux::message(title, message, true);
    #[cfg(not(target_os = "linux"))]
    {
        use rfd::{MessageButtons, MessageDialog, MessageDialogResult, MessageLevel};
        MessageDialog::new()
            .set_title(title)
            .set_description(message)
            .set_level(MessageLevel::Warning)
            .set_buttons(MessageButtons::YesNo)
            .show()
            == MessageDialogResult::Yes
    }
}

fn menu(app: &AppHandle, info: &Value) -> tauri::Result<Menu<Wry>> {
    let mut m = MenuBuilder::new(app).text("open", "Открыть Докки");
    if let Some(chats) = info["chats"].as_array() {
        for chat in chats.iter().take(30) {
            if let (Some(id), Some(title)) = (chat["id"].as_u64(), chat["title"].as_str()) {
                let mark = match chat["mark"].as_str() {
                    Some("working") => "●",
                    Some("question") => "?",
                    _ => "✓",
                };
                m = m.text(
                    format!("open-chat:{id}"),
                    format!("{} {}", mark, title.chars().take(64).collect::<String>()),
                );
            }
        }
    }
    let mut usage = info["plan"]
        .as_str()
        .unwrap_or("Тариф и лимиты")
        .to_string();
    for field in ["window", "total"] {
        if let Some(n) = info[field]["remaining"].as_f64() {
            usage += &format!("  {n:.0}%");
        }
    }
    m.separator()
        .text("usage", usage)
        .separator()
        .text("exit", "Выйти из Докки")
        .build()
}

pub fn menu_action(app: &AppHandle, action: &str) {
    #[cfg(target_os = "macos")]
    if action == "tune" {
        window::activate(app);
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.eval("window.koddiTuneGlass?.()");
        }
        return;
    }
    if !matches!(
        action,
        "open"
            | "exit"
            | "website"
            | "folder"
            | "close"
            | "fullscreen"
            | "usage"
            | "about"
            | "settings"
            | "billing"
            | "sign-out"
            | "new-chat"
            | "chat-search"
            | "toggle-left"
            | "toggle-right"
            | "palette"
            | "back"
            | "forward"
    ) && !["scope-", "page-", "open-chat:"]
        .iter()
        .any(|p| action.starts_with(p))
    {
        return;
    }
    if action == "exit" {
        window::request_close(app, false);
        return;
    }
    if action == "website" {
        let _ = open::that_detached("https://dokky.dev/");
        return;
    }
    window::activate(app);
    if action == "open" {
        return;
    }
    if let Some(w) = app.get_webview_window("main") {
        match action {
            "folder" => {
                let _ = w.eval("window.koddiDesktopLink?.('koddi://open-folder')");
            }
            "close" => window::request_close(app, true),
            "fullscreen" => {
                let _ = w.set_fullscreen(!w.is_fullscreen().unwrap_or(false));
            }
            _ => {
                let _ = w.eval(format!("window.koddiMenu?.({})", json!(action)));
            }
        }
    }
}

pub fn install(app: &AppHandle) -> Result<bool> {
    let Some(icon) = app.default_window_icon().cloned() else {
        return Ok(false);
    };
    let items = menu(app, &Value::Null)?;
    let builder = TrayIconBuilder::with_id("dokky").icon(icon);
    #[cfg(target_os = "macos")]
    let builder = match tauri::image::Image::from_bytes(include_bytes!(
        "../../backend/koddi/desktop/web-next/assets/mark.png"
    )) {
        Ok(mark) => builder.icon_templated(mark),
        Err(_) => builder,
    };
    builder
        .tooltip("Докки")
        .menu(&items)
        .show_menu_on_left_click(!cfg!(windows))
        .on_menu_event(|app, event| menu_action(app, event.id().as_ref()))
        .on_tray_icon_event(|icon, event| {
            #[cfg(windows)]
            if let TrayIconEvent::Click {
                button: MouseButton::Right,
                button_state: MouseButtonState::Up,
                position,
                ..
            } = &event
            {
                crate::tray::toggle(icon.app_handle(), *position);
            }
            if cfg!(windows)
                && matches!(
                    event,
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    }
                )
            {
                window::activate(icon.app_handle());
            }
        })
        .build(app)?;
    #[cfg(target_os = "linux")]
    crate::linux::watch_tray(app);
    Ok(true)
}

#[derive(Default)]
pub struct Notices {
    recent: std::sync::Mutex<std::collections::HashMap<(u64, String), std::time::Instant>>,
    #[cfg(target_os = "macos")]
    unseen: std::sync::atomic::AtomicI64,
}

impl Notices {
    fn accept(&self, id: u64, kind: &str, now: std::time::Instant) -> bool {
        let mut recent = self.recent.lock().unwrap();
        recent.retain(|_, t| now.saturating_duration_since(*t).as_secs() < 5);
        let key = (id, kind.to_owned());
        if recent.contains_key(&key) {
            return false;
        }
        recent.insert(key, now);
        true
    }

    #[cfg(target_os = "macos")]
    pub fn clear(&self, view: &WebviewWindow) {
        if self.unseen.swap(0, std::sync::atomic::Ordering::Relaxed) > 0 {
            let _ = view.set_badge_count(None);
        }
    }
}

fn notice(view: &WebviewWindow, notices: &Notices, data: &Value) -> Result<()> {
    if view.is_focused()?
        || view
            .app_handle()
            .get_webview_window("popup")
            .is_some_and(|p| p.is_focused().unwrap_or(false))
    {
        return Ok(());
    }
    let Some(id) = data["chat_id"].as_u64().filter(|v| *v > 0) else {
        return Ok(());
    };
    let body = match data["kind"].as_str() {
        Some("done") => "Агент закончил работу",
        Some("question") => "Докки задал вопрос",
        Some("approval") => "Нужно подтвердить действие",
        Some("stalled") => "Докки временно не отвечает - работа на паузе",
        Some("limit") => "Лимит восстановился - можно продолжить работу",
        _ => return Ok(()),
    };
    let kind = data["kind"].as_str().unwrap_or_default();
    if !notices.accept(id, kind, std::time::Instant::now()) {
        return Ok(());
    }
    let title = data["title"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or("Докки");
    if cfg!(windows) || matches!(kind, "approval" | "question") {
        let _ = view.request_user_attention(Some(tauri::UserAttentionType::Informational));
    }
    #[cfg(target_os = "macos")]
    {
        let count = notices
            .unseen
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            + 1;
        let _ = view.set_badge_count(Some(count));
    }
    #[cfg(windows)]
    {
        use tauri_winrt_notification::Toast;
        let app = view.app_handle().clone();
        let toast = Toast::new(&app.config().identifier)
            .title(&title.chars().take(120).collect::<String>())
            .text1(body)
            .on_activated(move |_| {
                menu_action(&app, &format!("open-chat:{id}"));
                Ok(())
            });
        if toast.show().is_ok() {
            return Ok(());
        }
    }
    let message = view.app_handle().notification().builder();
    #[cfg(target_os = "macos")]
    let message = message.extra("chat_id", id);
    message
        .title(title.chars().take(120).collect::<String>())
        .body(body)
        .show()?;
    Ok(())
}

fn save_appearance(state: &Desktop, data: &Value) -> Result<()> {
    let mut look = state.appearance.lock().unwrap();
    let mut updated = look.clone();
    if let Some(enabled) = data["enabled"].as_bool() {
        updated["glass"] = enabled.into();
        updated["glass_off"] = (!enabled).into();
    }
    if matches!(data["theme"].as_str(), Some("light" | "dark")) {
        updated["theme"] = data["theme"].clone();
    }
    if let Ok(color) = serde_json::from_value::<[f64; 3]>(data["color"].clone()) {
        updated["color"] = json!(color.map(|c| c.clamp(0., 1.)));
    }
    if updated != *look {
        fs::write(state.profile.join("startup.json"), updated.to_string())?;
        *look = updated;
    }
    Ok(())
}

pub fn dispatch(view: &WebviewWindow, state: &Desktop, action: &str, data: Value) -> Result<Value> {
    let app = view.app_handle();
    let value = data.as_str().unwrap_or_default();
    if action == "command" {
        geometry::cancel_motion();
    }
    match action {
        #[cfg(target_os = "macos")]
        "glass" => {
            let _ = save_appearance(state, &data);
            let settings = state.glass_look.lock().unwrap().clone();
            crate::macos::update(view, serde_json::from_value(data)?, &settings)?;
        }
        #[cfg(target_os = "macos")]
        "glassLook" => {
            let mut settings = state.glass_look.lock().unwrap();
            if data.is_null() {
                return Ok(settings.clone());
            }
            if !data["look"].is_object() || data.to_string().len() > 1024 {
                return Err("Некорректный вид окна".into());
            }
            let path = state.profile.join("glass-look.json");
            if data["save"] == true {
                fs::write(path, serde_json::to_string_pretty(&data["look"])?)?;
            } else if data["reset"] == true && path.exists() {
                fs::remove_file(path)?;
            }
            *settings = data["look"].clone();
        }
        "interactive" if view.label() == "main" => state.server.interactive()?,
        "ready" => {
            if view.label() == "main" {
                if view.is_visible()? && !view.is_minimized()? {
                    window::activate(app);
                }
            } else if !view.is_visible()? {
                window::page_visible(view, false);
                #[cfg(windows)]
                if let Some(tray) = app.tray_by_id("dokky") {
                    tray.set_menu(None::<Menu<Wry>>)?;
                }
            }
        }
        "frame" => {
            let mode = match std::env::consts::OS {
                "linux" => "linux-native",
                "windows" => "windows-caption-glyph",
                _ => "macos-native",
            };
            return Ok(json!({
                "mode":mode,
                "maximized":view.is_maximized()?, "hover":"", "visible":view.is_visible()?
            }));
        }
        "command" => match value {
            "minimize" => view.minimize()?,
            "maximize" => {
                if view.is_maximized()? {
                    view.unmaximize()?
                } else {
                    view.maximize()?
                }
            }
            "move" => view.start_dragging()?,
            "close" => window::request_close(app, true),
            "fullscreen" => view.set_fullscreen(!view.is_fullscreen()?)?,
            _ => return Err("Неизвестная команда".into()),
        },
        "adjustWidth" => return Ok(geometry::adjust(view, &data)?),
        "product" => view.set_title(if value == "development" {
            "Докки Code"
        } else {
            "Докки"
        })?,
        "external" => window::open_link(&value.parse()?),
        "privacy" if cfg!(target_os = "macos") => {
            let pane = match value {
                "accessibility" => "Accessibility",
                "screen_recording" => "ScreenCapture",
                _ => return Err("Нет раздела".into()),
            };
            open::that_detached(format!(
                "x-apple.systempreferences:com.apple.preference.security?Privacy_{pane}"
            ))?;
        }
        "copyText" if value.len() <= 16 * 1024 * 1024 => {
            #[cfg(target_os = "linux")]
            return Ok(crate::linux::copy_text(value.to_owned()).into());
            #[cfg(not(target_os = "linux"))]
            {
                arboard::Clipboard::new()?.set_text(value.to_string())?;
                return Ok(true.into());
            }
        }
        "folder" => {
            let title = if data == true {
                "Где теперь папка проекта?"
            } else {
                "Выберите папку проекта"
            };
            #[cfg(target_os = "linux")]
            let folder = crate::linux::choose(title, None);
            #[cfg(not(target_os = "linux"))]
            let folder = rfd::FileDialog::new().set_title(title).pick_folder();
            return Ok(json!(folder));
        }
        "appearance" => save_appearance(state, &data)?,
        "tray" => {
            #[cfg(windows)]
            state.panel.refresh(app, data)?;
            #[cfg(target_os = "macos")]
            crate::macos_tray::update(app, &data)?;
            #[cfg(target_os = "linux")]
            if let Some(tray) = app.tray_by_id("dokky") {
                tray.set_menu(Some(menu(app, &data)?))?;
            }
        }
        #[cfg(windows)]
        "trayPanel" if view.label() == "popup" => state.panel.action(view, &data)?,
        #[cfg(all(windows, debug_assertions))]
        "testTray" if std::env::var("KODDI_INTERNAL_TEST").as_deref() == Ok("1") => {
            let at = view.outer_position()?;
            crate::tray::toggle(
                app,
                tauri::PhysicalPosition::new(f64::from(at.x) + 350., f64::from(at.y) + 620.),
            );
        }
        "notice" => notice(view, &state.notices, &data)?,
        "relay" if value.len() <= 16 * 1024 * 1024 => {
            let target = if view.label() == "popup" {
                "main"
            } else {
                "popup"
            };
            if let Some(other) = app.get_webview_window(target) {
                other.eval(format!("window.koddiRelayIn?.({})", json!(value)))?;
            }
        }
        "focus" if value == "main" => view.set_focus()?,
        "popupOpen" | "popupClose" | "popupResize" => state.popup.update(view, action, data)?,
        _ => return Err("Неизвестная команда окна".into()),
    }
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn notice_cooldown_is_per_chat_and_kind() {
        use std::time::{Duration, Instant};
        let now = Instant::now();
        let notices = Notices::default();
        assert!(notices.accept(1, "done", now));
        assert!(!notices.accept(1, "done", now + Duration::from_secs(4)));
        assert!(notices.accept(1, "approval", now + Duration::from_secs(4)));
        assert!(notices.accept(2, "done", now + Duration::from_secs(4)));
        assert!(notices.accept(1, "done", now + Duration::from_secs(5)));
    }
}
