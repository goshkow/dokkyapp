//! AppKit lives on the main thread. The existing React tree provides geometry
//! for the glass behind the transparent WKWebView without a second copy of state.
use objc2::{rc::Retained, runtime::AnyClass, MainThreadMarker};
use objc2_app_kit::{
    NSAppearance, NSAppearanceCustomization, NSAppearanceNameAqua, NSAppearanceNameDarkAqua,
    NSAutoresizingMaskOptions, NSColor, NSGlassEffectView, NSGlassEffectViewStyle, NSView,
    NSWindowOrderingMode,
};
use objc2_foundation::{NSPoint, NSRect, NSSize};
use serde::Deserialize;
use std::{cell::RefCell, collections::HashMap};
use tauri::{
    menu::{MenuBuilder, MenuItem, SubmenuBuilder},
    AppHandle, WebviewWindow,
};

pub fn supported() -> bool {
    AnyClass::get(c"NSGlassEffectView").is_some()
}

thread_local! {
    static REGIONS: RefCell<HashMap<String, Retained<NSGlassEffectView>>> = RefCell::new(HashMap::new());
    static BASE: RefCell<Option<Retained<NSView>>> = const {RefCell::new(None)};
}

#[derive(Deserialize)]
pub struct Surface {
    enabled: bool,
    theme: String,
    color: Option<[f64; 3]>,
    vw: f64,
    vh: f64,
    regions: Vec<Region>,
}
#[derive(Deserialize)]
struct Region {
    id: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    r: f64,
    o: Option<f64>,
}

pub fn update(
    view: &WebviewWindow,
    state: Surface,
    settings: &serde_json::Value,
) -> tauri::Result<()> {
    if !supported() || state.vw < 1. || state.vh < 1. {
        return Ok(());
    }
    let dark = state.theme != "light";
    let radius = settings["radius"].as_f64().unwrap_or(30.).clamp(8., 64.);
    let look = &settings[if dark { "dark" } else { "light" }];
    let factor = look["base"]
        .as_f64()
        .unwrap_or(if dark { 0.8 } else { 1.0 })
        .clamp(0.3, 1.5);
    let regular = look["style"].as_i64().map(|n| n != 1).unwrap_or(dark);
    let [red, green, blue, alpha] = serde_json::from_value::<[f64; 4]>(look["tint"].clone())
        .unwrap_or(if dark {
            [0.1961, 0.1961, 0.1961, 0.64]
        } else {
            [1., 1., 1., 0.8]
        })
        .map(|c| c.clamp(0., 1.));
    view.with_webview(move |platform| {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        // Wry supplies a borrowed WKWebView (an NSView subclass) for this closure.
        let web = unsafe { &*platform.inner().cast::<NSView>() };
        let Some(parent) = (unsafe { web.superview() }) else {
            return;
        };
        let Some(window) = web.window() else { return };
        let frame = web.frame();
        let sx = frame.size.width / state.vw;
        let sy = frame.size.height / state.vh;
        let appearance = NSAppearance::appearanceNamed(unsafe {
            if dark {
                NSAppearanceNameDarkAqua
            } else {
                NSAppearanceNameAqua
            }
        });
        let [r, g, b] = state
            .color
            .unwrap_or([0.078; 3])
            .map(|v| (v * factor).clamp(0., 1.));
        let color = NSColor::colorWithSRGBRed_green_blue_alpha(r, g, b, 1.);
        window.setOpaque(!state.enabled);
        window.setAppearance(if state.enabled {
            appearance.as_deref()
        } else {
            None
        });
        BASE.with(|store| {
            let mut base = store.borrow_mut();
            if !state.enabled {
                if let Some(view) = base.as_ref() {
                    view.setHidden(true);
                }
                window.setBackgroundColor(Some(&color));
                return;
            }
            window.setBackgroundColor(Some(&NSColor::clearColor()));
            let view = base.get_or_insert_with(|| {
                let view = NSView::new(mtm);
                view.setAutoresizingMask(
                    NSAutoresizingMaskOptions::ViewWidthSizable
                        | NSAutoresizingMaskOptions::ViewHeightSizable,
                );
                view.setWantsLayer(true);
                parent.addSubview_positioned_relativeTo(
                    &view,
                    NSWindowOrderingMode::Below,
                    Some(web),
                );
                view
            });
            view.setFrame(frame);
            view.setHidden(false);
            if let Some(layer) = view.layer() {
                layer.setMasksToBounds(true);
                layer.setCornerRadius(radius);
                layer.setBackgroundColor(Some(&color.CGColor()));
            }
        });
        let tint = NSColor::colorWithSRGBRed_green_blue_alpha(red, green, blue, alpha);
        REGIONS.with(|store| {
            let mut active = store.borrow_mut();
            let mut old = std::mem::take(&mut *active);
            if state.enabled {
                for region in state.regions.into_iter().take(32) {
                    if region.w <= 0.
                        || region.h <= 0.
                        || region.id.len() > 128
                        || active.contains_key(&region.id)
                    {
                        continue;
                    }
                    let glass = old.remove(&region.id).unwrap_or_else(|| {
                        let pane = NSGlassEffectView::new(mtm);
                        parent.addSubview_positioned_relativeTo(
                            &pane,
                            NSWindowOrderingMode::Below,
                            Some(web),
                        );
                        pane
                    });
                    let y = if parent.isFlipped() {
                        region.y
                    } else {
                        state.vh - region.y - region.h
                    };
                    glass.setFrame(NSRect::new(
                        NSPoint::new(frame.origin.x + region.x * sx, frame.origin.y + y * sy),
                        NSSize::new(region.w * sx, region.h * sy),
                    ));
                    glass.setCornerRadius(region.r.max(0.) * sx);
                    glass.setStyle(if regular {
                        NSGlassEffectViewStyle::Regular
                    } else {
                        NSGlassEffectViewStyle::Clear
                    });
                    glass.setTintColor(Some(&tint));
                    glass.setAlphaValue(region.o.unwrap_or(1.).clamp(0., 1.));
                    active.insert(region.id, glass);
                }
            }
            for glass in old.into_values() {
                glass.removeFromSuperview();
            }
        });
    })
}

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    use tauri_plugin_notification::NotificationExt;
    let owner = app.clone();
    let _ = app.notification().on_action(move |event| {
        if event.action_id() != "tap" {
            return;
        }
        let id = event
            .notification()
            .and_then(|n| n.extra().get("chat_id"))
            .and_then(|value| value.as_u64())
            .filter(|id| *id > 0);
        if let Some(id) = id {
            crate::shell::menu_action(&owner, &format!("open-chat:{id}"));
        } else {
            crate::window::activate(&owner);
        }
    });
    let item = |id, title, key| MenuItem::with_id(app, id, title, true, Some(key));
    let main = SubmenuBuilder::new(app, "Докки")
        .text("about", "О программе Докки")
        .item(&item("settings", "Настройки…", "Cmd+,")?)
        .text("billing", "Тариф и оплата…")
        .text("sign-out", "Выход из аккаунта…")
        .separator()
        .services()
        .separator()
        .hide_with_text("Скрыть Докки")
        .hide_others_with_text("Скрыть остальные")
        .show_all_with_text("Показать все")
        .separator()
        .item(&item("exit", "Завершить Докки", "Cmd+Q")?)
        .build()?;
    let file = SubmenuBuilder::new(app, "Файл")
        .item(&item("new-chat", "Новый чат", "Cmd+N")?)
        .item(&item("folder", "Открыть проект…", "Cmd+O")?)
        .separator()
        .item(&item("close", "Закрыть окно", "Cmd+W")?)
        .build()?;
    let edit = SubmenuBuilder::new(app, "Правка")
        .undo_with_text("Отменить")
        .redo_with_text("Повторить")
        .separator()
        .cut_with_text("Вырезать")
        .copy_with_text("Копировать")
        .paste_with_text("Вставить")
        .select_all_with_text("Выделить всё")
        .separator()
        .item(&item("chat-search", "Найти в чате", "Cmd+F")?)
        .build()?;
    let view = SubmenuBuilder::new(app, "Вид")
        .item(&item("toggle-left", "Главное меню", "Cmd+Alt+S")?)
        .item(&item("toggle-right", "Изменения и файлы", "Cmd+Alt+I")?)
        .separator()
        .item(&item("fullscreen", "Во весь экран", "Cmd+Ctrl+F")?);
    let view = if supported() {
        view.separator()
            .item(&item("tune", "Настройка стекла…", "Cmd+Alt+G")?)
    } else {
        view
    }
    .build()?;
    let go = SubmenuBuilder::new(app, "Переход")
        .item(&item("palette", "Быстрый переход…", "Cmd+K")?)
        .separator()
        .item(&item("back", "Назад", "Cmd+[")?)
        .item(&item("forward", "Вперёд", "Cmd+]")?)
        .separator()
        .item(&item("scope-chat", "Чат", "Cmd+1")?)
        .item(&item("scope-search", "Поиск", "Cmd+2")?)
        .item(&item("scope-development", "Докки Code", "Cmd+3")?)
        .separator()
        .text("page-library", "Библиотека")
        .text("page-projects", "Проекты")
        .text("page-mission", "Задачи")
        .text("page-automations", "Автоматизации")
        .text("page-review", "Проверка изменений")
        .text("page-skills", "Навыки")
        .text("page-sources", "Источники")
        .text("page-logs", "Журнал событий")
        .build()?;
    let window = SubmenuBuilder::new(app, "Окно")
        .minimize_with_text("Свернуть")
        .maximize_with_text("Увеличить")
        .build()?;
    let help = SubmenuBuilder::new(app, "Справка")
        .text("website", "Сайт Докки")
        .text("about", "Лицензии и сведения о программе")
        .build()?;
    app.set_menu(
        MenuBuilder::new(app)
            .items(&[&main, &file, &edit, &view, &go, &window, &help])
            .build()?,
    )?;
    Ok(())
}
