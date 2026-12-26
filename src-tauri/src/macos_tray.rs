//! Native status menu. Tauri owns the commands, AppKit draws the two usage bars.
use objc2::MainThreadMarker;
use objc2_app_kit::{
    NSColor, NSControlSize, NSFont, NSProgressIndicator, NSProgressIndicatorStyle, NSTextField,
    NSView,
};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
use serde_json::Value;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{
    menu::{MenuBuilder, MenuItem, SubmenuBuilder},
    AppHandle,
};

struct Limit {
    title: String,
    detail: String,
    remaining: f64,
}

fn count(value: u64, forms: [&str; 3]) -> String {
    let index = match (value % 100, value % 10) {
        (11..=14, _) => 2,
        (_, 1) => 0,
        (_, 2..=4) => 1,
        _ => 2,
    };
    format!("{} {}", value, forms[index])
}

fn limit(data: &Value, window: bool) -> Option<Limit> {
    let remaining = data["remaining"].as_f64()?.clamp(0., 100.);
    let title = if window {
        let hours = count(
            data["hours"].as_u64().unwrap_or(5),
            ["час", "часа", "часов"],
        );
        format!("Лимит на {hours}")
    } else {
        "Подписка · все модели".into()
    };
    let mut detail = format!("осталось {remaining:.0} %");
    if let Some(at) = data["resets_at"].as_u64() {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        if at > now {
            let left = at - now;
            let period = if left < 3600 {
                format!("{} мин", left.div_ceil(60))
            } else if left < 86400 {
                format!("{:.0} ч", left as f64 / 3600.)
            } else {
                format!("{:.0} д.", left as f64 / 86400.)
            };
            detail += if window {
                " · сброс через "
            } else {
                " · ещё "
            };
            detail += &period;
        }
    }
    Some(Limit {
        title,
        detail,
        remaining,
    })
}

fn rect(x: f64, y: f64, w: f64, h: f64) -> NSRect {
    NSRect::new(NSPoint::new(x, y), NSSize::new(w, h))
}

fn row(data: &Limit, mtm: MainThreadMarker) -> objc2::rc::Retained<NSView> {
    let view = NSView::new(mtm);
    let title = NSTextField::labelWithString(&NSString::from_str(&data.title), mtm);
    title.setFont(Some(&NSFont::systemFontOfSize(13.)));
    title.sizeToFit();
    let detail = NSTextField::labelWithString(&NSString::from_str(&data.detail), mtm);
    detail.setFont(Some(&NSFont::systemFontOfSize(12.)));
    detail.setTextColor(Some(&NSColor::secondaryLabelColor()));
    detail.sizeToFit();
    let w = (title.frame().size.width + detail.frame().size.width + 38.).max(320.);
    view.setFrame(rect(0., 0., w, 44.));
    title.setFrameOrigin(NSPoint::new(14., 23.));
    detail.setFrameOrigin(NSPoint::new(w - 14. - detail.frame().size.width, 23.));
    view.addSubview(&title);
    view.addSubview(&detail);
    let bar = NSProgressIndicator::new(mtm);
    bar.setFrame(rect(14., 8., w - 28., 10.));
    bar.setStyle(NSProgressIndicatorStyle::Bar);
    bar.setControlSize(NSControlSize::Small);
    bar.setIndeterminate(false);
    bar.setMinValue(0.);
    bar.setMaxValue(100.);
    bar.setDoubleValue(data.remaining);
    view.addSubview(&bar);
    view
}

pub fn update(app: &AppHandle, info: &Value) -> tauri::Result<()> {
    let Some(icon) = app.tray_by_id("dokky") else {
        return Ok(());
    };
    let label = |id, text| MenuItem::with_id(app, id, text, false, None::<&str>);
    let mut menu = MenuBuilder::new(app)
        .text(
            "open",
            format!(
                "Докки  ·  {}     Нажмите, чтобы открыть",
                env!("CARGO_PKG_VERSION")
            ),
        )
        .separator()
        .item(&label("chats", "Чаты")?);
    let chats = info["chats"]
        .as_array()
        .into_iter()
        .flatten()
        .take(12)
        .filter_map(|chat| {
            let mark = match chat["mark"].as_str()? {
                "working" => "◌  Работает",
                "question" => "●  Ждёт ответа",
                "done" => "✓  Готово",
                _ => return None,
            };
            let title = chat["title"].as_str()?.chars().take(42).collect::<String>();
            Some((
                format!("open-chat:{}", chat["id"].as_u64()?),
                format!("{mark} — {title}"),
            ))
        })
        .collect::<Vec<_>>();
    if chats.is_empty() {
        menu = menu.item(&label("empty", "Сейчас задач нет")?);
    }
    let shown = if chats.len() > 4 { 3 } else { chats.len() };
    for (id, title) in &chats[..shown] {
        menu = menu.text(id.as_str(), title);
    }
    if shown < chats.len() {
        let extra = count((chats.len() - shown) as u64, ["чат", "чата", "чатов"]);
        let mut more = SubmenuBuilder::new(app, format!("Ещё {extra}"));
        for (id, title) in &chats[shown..] {
            more = more.text(id.as_str(), title);
        }
        menu = menu.item(&more.build()?);
    }
    let rows = [limit(&info["window"], true), limit(&info["total"], false)]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();
    menu = menu.separator();
    if !rows.is_empty() {
        let mut title = "Лимиты использования плана".to_string();
        if let Some(name) = info["plan"].as_str() {
            title += &format!(" · {name}");
        }
        menu = menu.item(&label("limits", &title)?);
        for (idx, item) in rows.iter().enumerate() {
            let line = format!("{}   {}", item.title, item.detail);
            menu = menu.item(&MenuItem::with_id(
                app,
                format!("limit-{idx}"),
                line,
                false,
                None::<&str>,
            )?);
        }
        menu = menu.separator();
    }
    let menu = menu
        .text("usage", "Настройки использования…")
        .separator()
        .text("exit", "Завершить Докки")
        .build()?;
    icon.set_menu(Some(menu))?;
    if !rows.is_empty() {
        icon.with_inner_tray_icon(move |tray| {
            let Some(mtm) = MainThreadMarker::new() else {
                return;
            };
            let Some(menu) = tray.ns_status_item().and_then(|item| item.menu(mtm)) else {
                return;
            };
            // Leave the text fallback in place if the toolkit changed the item layout.
            for (offset, limit) in rows.iter().rev().enumerate() {
                let idx = menu.numberOfItems() - 5 - offset as isize;
                if idx < 0 {
                    break;
                }
                if let Some(item) = menu.itemAtIndex(idx) {
                    if item.title().to_string().starts_with(&limit.title) {
                        item.setView(Some(&row(limit, mtm)));
                    }
                }
            }
        })?;
    }
    Ok(())
}
