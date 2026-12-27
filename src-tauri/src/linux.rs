use gtk::{gio, prelude::*, ButtonsType, FileChooserAction, MessageType, ResponseType};
use std::path::PathBuf;
use tauri::{Manager, WebviewWindow};
use webkit2gtk::{HardwareAccelerationPolicy, SettingsExt, WebViewExt};

pub fn install(view: &WebviewWindow, software: bool) -> tauri::Result<()> {
    let app = view.app_handle().clone();
    view.with_webview(move |platform| {
        let web = platform.inner();
        if software {
            if let Some(settings) = WebViewExt::settings(&web) {
                settings.set_hardware_acceleration_policy(HardwareAccelerationPolicy::Never);
            }
        }
        web.connect_web_process_terminated(move |_, _| {
            crate::window::page_terminated(&app, "main");
        });
    })
}

// An AppIndicator can be created even without a panel (e.g. stock GNOME).
// Watch its host asynchronously so a missing tray never strands a hidden app.
pub fn watch_tray(app: &tauri::AppHandle) {
    let app = app.clone();
    gio::DBusProxy::for_bus(
        gio::BusType::Session,
        gio::DBusProxyFlags::DO_NOT_AUTO_START,
        None,
        "org.kde.StatusNotifierWatcher",
        "/StatusNotifierWatcher",
        "org.kde.StatusNotifierWatcher",
        None::<&gio::Cancellable>,
        move |proxy| {
            if let Ok(proxy) = proxy {
                app.manage(proxy);
            }
        },
    );
}

pub fn tray_visible(app: &tauri::AppHandle) -> bool {
    app.try_state::<gio::DBusProxy>()
        .and_then(|watcher| watcher.cached_property("IsStatusNotifierHostRegistered"))
        .and_then(|registered| registered.get::<bool>())
        .unwrap_or(false)
}

// GTK already belongs to Tauri. Use its main context for both IPC workers
// and synchronous WebKit download callbacks, never a second GTK event thread.
fn on_gtk<T: Send + Default + 'static>(task: impl FnOnce() -> T + Send + 'static) -> T {
    if gtk::is_initialized_main_thread() {
        return task();
    }
    let (tx, rx) = std::sync::mpsc::channel();
    gtk::glib::MainContext::default().invoke(move || {
        let _ = tx.send(task());
    });
    rx.recv().unwrap_or_default()
}

pub fn message(title: &'static str, text: &str, question: bool) -> bool {
    let text = text.to_owned();
    on_gtk(move || {
        let (level, buttons) = if question {
            (MessageType::Warning, ButtonsType::YesNo)
        } else {
            (MessageType::Error, ButtonsType::Ok)
        };
        let dialog = gtk::MessageDialog::new(
            None::<&gtk::Window>,
            gtk::DialogFlags::MODAL,
            level,
            buttons,
            &text,
        );
        dialog.set_title(title);
        let response = dialog.run();
        dialog.close();
        response == ResponseType::Yes
    })
}

pub fn choose(title: &'static str, save_as: Option<&str>) -> Option<PathBuf> {
    let name = save_as.map(str::to_owned);
    on_gtk(move || {
        let action = if name.is_some() {
            FileChooserAction::Save
        } else {
            FileChooserAction::SelectFolder
        };
        let dialog =
            gtk::FileChooserNative::new(Some(title), None::<&gtk::Window>, action, None, None);
        if let Some(name) = name {
            dialog.set_current_name(&name);
            dialog.set_do_overwrite_confirmation(true);
        }
        if dialog.run() == ResponseType::Accept {
            dialog.filename()
        } else {
            None
        }
    })
}

pub fn copy_text(text: String) -> bool {
    on_gtk(move || {
        let clipboard = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
        clipboard.set_text(&text);
        true
    })
}
