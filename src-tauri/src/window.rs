use crate::{
    backend::{Backend, Connection, Event, Session},
    geometry, shell,
};
use serde_json::{json, Value};
use std::{
    error::Error,
    fs,
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};
use tauri::{
    ipc::CapabilityBuilder,
    webview::{
        cookie::{Cookie, SameSite},
        DownloadEvent, NewWindowResponse,
    },
    AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use url::Url;

pub struct Desktop {
    pub server: Backend,
    origin: String,
    pub profile: PathBuf,
    pub popup: geometry::Popup,
    pub notices: shell::Notices,
    #[cfg(windows)]
    pub panel: crate::tray::Panel,
    pub appearance: std::sync::Mutex<Value>,
    #[cfg(target_os = "macos")]
    pub glass_look: std::sync::Mutex<Value>,
    closing: AtomicBool,
    pub tray: bool,
}

#[cfg(debug_assertions)]
fn probing(profile: &std::path::Path) -> bool {
    std::env::var("DOKKY_TAURI_PROBE").as_deref() == Ok("1")
        && std::env::var("KODDI_INTERNAL_TEST").as_deref() == Ok("1")
        && std::env::var_os("KODDI_DATA_DIR").is_some_and(|p| std::path::Path::new(&p) == profile)
}

fn external(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.host().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.as_str().len() <= 4096
}

fn trusted(url: &Url, origin: &str) -> bool {
    url.scheme() == "http"
        && url.origin().ascii_serialization() == origin
        && url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/ui/"
}

// WebKit also passes iframe navigations to the policy handler. This
// exception grants navigation only. IPC still requires the local UI.
fn site_frame(url: &Url) -> bool {
    url.scheme() == "https"
        && url.origin().ascii_serialization() == "https://dokky.dev"
        && url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/app-surface"
}

fn startup(url: &Url) -> bool {
    matches!(
        url.as_str(),
        "http://tauri.localhost/"
            | "tauri://localhost/"
            | "http://tauri.localhost/index.html"
            | "tauri://localhost/index.html"
    )
}

pub fn open_link(url: &Url) {
    if external(url) {
        let _ = open::that_detached(url.as_str());
    }
}

fn build_view(
    app: &AppHandle,
    session: &Session,
    role: &'static str,
) -> Result<WebviewWindow, Box<dyn Error>> {
    let origin = session.origin();
    let popup = role == "popup";
    let mode = session.renderer.as_str();
    #[cfg(target_os = "macos")]
    let glass = !popup && crate::macos::supported();
    #[cfg(not(target_os = "macos"))]
    let glass = false;
    let look = fs::read(session.profile.join("startup.json"))
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .unwrap_or_default();
    let platform = match std::env::consts::OS {
        "linux" => "linux",
        "macos" => "mac",
        _ => "win",
    };
    let params = json!({
        "origin": origin, "platform": platform,
        "timings": cfg!(target_os = "linux") && std::env::var("KODDI_INTERNAL_TEST").as_deref() == Ok("1"),
        "role": role, "render": mode, "glass": glass, "off": look["glass_off"],
        "theme":look["theme"], "color":look["color"]
    });
    let script = include_str!("bridge.js").replace("__DOKKY_CONFIG__", &params.to_string());
    #[cfg(target_os = "macos")]
    let script = if glass {
        script + "\n" + include_str!("tuner.js")
    } else {
        script
    };
    #[cfg(windows)]
    let script = if popup {
        script + "\n" + &crate::tray::script()
    } else {
        script
    };
    #[cfg(debug_assertions)]
    let script = if probing(&session.profile) {
        script + "\n" + include_str!("probe.js")
    } else {
        script
    };
    let download_origin = origin.clone();
    let mut builder = WebviewWindowBuilder::new(app, role, WebviewUrl::App("index.html".into()))
        .visible(false)
        .title("Докки")
        .focused(false)
        .disable_drag_drop_handler()
        .initialization_script(script)
        .on_download(move |_, event| {
            if let DownloadEvent::Requested {
                url, destination, ..
            } = event
            {
                let source = url.origin().ascii_serialization();
                if source != download_origin && source != "https://dokky.dev" {
                    return false;
                }
                let name = destination
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("file");
                let title = "Сохранить файл";
                #[cfg(target_os = "linux")]
                let path = crate::linux::choose(title, Some(name));
                #[cfg(not(target_os = "linux"))]
                let path = rfd::FileDialog::new()
                    .set_title(title)
                    .set_file_name(name)
                    .save_file();
                let Some(path) = path else {
                    return false;
                };
                *destination = path;
            }
            true
        })
        .on_navigation(move |url| {
            startup(url)
                || trusted(url, &origin)
                || (cfg!(any(target_os = "macos", target_os = "linux")) && site_frame(url))
        })
        .on_new_window(|url, _| {
            open_link(&url);
            NewWindowResponse::Deny
        });
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .profile_identifier(session.store)
            .accept_first_mouse(true);
    }
    if popup {
        builder = builder
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .skip_taskbar(true)
            .resizable(false)
            .inner_size(360., 420.);
    } else {
        builder = builder
            .min_inner_size(960., 640.)
            .inner_size(1500., 900.)
            .center();
        #[cfg(windows)]
        {
            builder = builder.decorations(false);
        }
        #[cfg(target_os = "macos")]
        {
            builder = builder
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .transparent(glass);
        }
    }
    #[cfg(windows)]
    {
        builder = builder.data_directory(session.profile.join("WebView2"));
        let args = match mode {
            "software" => "--use-angle=d3d11-warp",
            "safe" => "--disable-gpu --disable-gpu-compositing",
            _ => "",
        };
        if !args.is_empty() {
            builder = builder.additional_browser_args(args);
        }
    }
    #[cfg(target_os = "linux")]
    let builder = builder.data_directory(session.profile.join("WebKitGTK"));
    let view = builder.build()?;
    #[cfg(target_os = "linux")]
    crate::linux::install(&view)?;
    #[cfg(windows)]
    crate::windows::install(&view)?;
    if !popup {
        #[cfg(target_os = "macos")]
        crate::macos::prepare_frame(&view, &app.state::<Desktop>().glass_look.lock().unwrap())?;
        geometry::restore(&view, &session.profile);
    }
    let cookie = Cookie::build(("koddi_desktop_session", session.key.clone()))
        .http_only(true)
        .domain("127.0.0.1")
        .path("/")
        .same_site(SameSite::Strict)
        .build();
    view.set_cookie(cookie)?;
    if !popup {
        view.show()?;
        #[cfg(all(debug_assertions, target_os = "macos"))]
        if probing(&session.profile) {
            crate::macos::probe_frame(&view, session.profile.join("probe-frame.json"))?;
        }
    }
    Ok(view)
}

// Hiding just the HWND leaves WebView2's document visible and its animation
// callbacks running. Keep the controller in sync without suspending the API.
pub fn page_visible(win: &WebviewWindow, visible: bool) {
    #[cfg(windows)]
    {
        let window = win.clone();
        let _ = win.with_webview(move |platform| unsafe {
            let controller = platform.controller();
            if controller.SetIsVisible(visible).is_ok() {
                let mut actual = Default::default();
                if controller.IsVisible(&mut actual).is_ok() {
                    let _ = window.eval(format!("window.koddiPageVisible?.({})", actual.as_bool()));
                }
            }
        });
    }
    #[cfg(not(windows))]
    let _ = (win, visible);
}

pub fn activate(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        page_visible(&win, true);
        let _ = win.show();
        let _ = win.set_focus();
    }
}

pub fn request_close(app: &AppHandle, user: bool) {
    let Some(state) = app.try_state::<Desktop>() else {
        return;
    };
    if state.closing.swap(true, Ordering::AcqRel) {
        return;
    }
    let hide = user && state.tray;
    #[cfg(target_os = "linux")]
    let hide = hide && crate::linux::tray_visible(app);
    if state.server.request_close(hide).is_err() {
        app.exit(1);
    }
}

fn failed(app: &AppHandle, message: &str) {
    app.state::<Desktop>()
        .closing
        .store(true, Ordering::Release);
    #[cfg(target_os = "linux")]
    crate::linux::message("Докки", message, false);
    #[cfg(not(target_os = "linux"))]
    rfd::MessageDialog::new()
        .set_title("Докки")
        .set_level(rfd::MessageLevel::Error)
        .set_description(message)
        .show();
    app.exit(1);
}

// Do not reload on every GPU event or repeat a WebKit crash indefinitely.
// Each document gets one automatic recovery per minute, independently of
// the other. The agent and local API stay alive throughout.
#[derive(Default)]
struct Recovery {
    last: Option<Instant>,
    prompting: bool,
}

#[derive(Debug, PartialEq)]
enum Retry {
    Automatic,
    Confirm,
}

impl Recovery {
    fn begin(&mut self, now: Instant) -> Option<Retry> {
        if self.prompting {
            return None;
        }
        self.prompting = self
            .last
            .is_some_and(|last| now.duration_since(last) < Duration::from_secs(60));
        self.last = Some(now);
        Some(if self.prompting {
            Retry::Confirm
        } else {
            Retry::Automatic
        })
    }
}

#[derive(Default)]
struct PageRecovery {
    main: std::sync::Mutex<Recovery>,
    popup: std::sync::Mutex<Recovery>,
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    bridge_started: std::sync::OnceLock<std::sync::mpsc::Sender<()>>,
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    first_screen: AtomicBool,
}

impl PageRecovery {
    fn slot(&self, role: &str) -> Option<&std::sync::Mutex<Recovery>> {
        match role {
            "main" => Some(&self.main),
            "popup" => Some(&self.popup),
            _ => None,
        }
    }
}

fn page_url(origin: &str, role: &str) -> Url {
    let query = if role == "popup" { "?role=popup" } else { "" };
    format!("{origin}/ui/{query}").parse().unwrap()
}

// Check the first document from outside WebKit. It may have window controls
// but no React root at all, so browser timers cannot drive recovery reliably.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn watch_first_navigation(app: &AppHandle) {
    let (tx, rx) = std::sync::mpsc::channel();
    if app.state::<PageRecovery>().bridge_started.set(tx).is_err() {
        return;
    }
    let app = app.clone();
    thread::spawn(move || {
        if rx.recv_timeout(Duration::from_secs(20)).is_ok() {
            thread::sleep(Duration::from_millis(1500));
        }
        let pages = app.state::<PageRecovery>();
        if pages.first_screen.load(Ordering::Acquire)
            || app.state::<Desktop>().closing.load(Ordering::Acquire)
            || pages.main.lock().unwrap().last.is_some()
        {
            return;
        }
        if let Some(view) = app.get_webview_window("main") {
            let Ok(current) = view.url() else { return };
            let state = app.state::<Desktop>();
            if startup(&current) {
                let _ = view.navigate(page_url(&state.origin, "main"));
            } else if trusted(&current, &state.origin) {
                let _ = view.eval(include_str!("recover-startup.js"));
            }
        }
    });
}

pub fn page_terminated(app: &AppHandle, role: &str) {
    // The first navigation is already pending if the API has yet to start.
    let Some(pages) = app.try_state::<PageRecovery>() else {
        return;
    };
    let Some(slot) = pages.slot(role) else { return };
    let Some(retry) = slot.lock().unwrap().begin(Instant::now()) else {
        return;
    };
    let app = app.clone();
    let label = role.to_owned();
    // Leave the native delegate before navigating. The failed page may have
    // lost its URL. Only rebuild a known local route, never replay a site URL.
    tauri::async_runtime::spawn(async move {
        let state = app.state::<Desktop>();
        if retry == Retry::Confirm {
            let message = "Страница Докки снова остановилась. Попробовать открыть её ещё раз?";
            #[cfg(target_os = "linux")]
            let retry = crate::linux::message("Докки", message, true);
            #[cfg(not(target_os = "linux"))]
            let retry = rfd::AsyncMessageDialog::new()
                .set_title("Докки")
                .set_level(rfd::MessageLevel::Warning)
                .set_description(message)
                .set_buttons(rfd::MessageButtons::YesNo)
                .show()
                .await
                == rfd::MessageDialogResult::Yes;
            let pages = app.state::<PageRecovery>();
            let Some(slot) = pages.slot(&label) else {
                return;
            };
            *slot.lock().unwrap() = Recovery {
                last: Some(Instant::now()),
                prompting: false,
            };
            if !retry {
                return;
            }
        }
        if !state.closing.load(Ordering::Acquire) {
            if let Some(view) = app.get_webview_window(&label) {
                if view.navigate(page_url(&state.origin, &label)).is_err() {
                    let message =
                        "Не удалось восстановить страницу Докки. Перезапустите приложение.";
                    #[cfg(target_os = "linux")]
                    crate::linux::message("Докки", message, false);
                    #[cfg(not(target_os = "linux"))]
                    rfd::AsyncMessageDialog::new()
                        .set_title("Докки")
                        .set_level(rfd::MessageLevel::Error)
                        .set_description(message)
                        .show()
                        .await;
                }
            }
        }
    });
}

fn backend_event(app: &AppHandle, event: Event) {
    let Some(view) = app.get_webview_window("main") else {
        return;
    };
    let state = app.state::<Desktop>();
    match event {
        Event::Ready => {
            app.manage(PageRecovery::default());
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            watch_first_navigation(app);
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            if std::env::var_os("KODDI_INTERNAL_TEST").is_some() {
                eprintln!("Dokky startup: API ready");
            }
            for label in ["main", "popup"] {
                if let Some(window) = app.get_webview_window(label) {
                    if window.navigate(page_url(&state.origin, label)).is_err() {
                        return failed(app, "Не удалось открыть интерфейс Докки.");
                    }
                }
            }
            return;
        }
        Event::Activate => {
            activate(app);
            return;
        }
        Event::Hide => {
            geometry::cancel_motion();
            geometry::save(&view, &state.profile);
            if let Some(popup) = app.get_webview_window("popup") {
                #[cfg(windows)]
                state.panel.dismiss(&popup);
                page_visible(&popup, false);
                let _ = popup.hide();
            }
            page_visible(&view, false);
            let _ = view.hide();
        }
        Event::Confirm | Event::Quit => {
            if matches!(event, Event::Quit) || shell::confirm_quit() {
                geometry::save(&view, &state.profile);
                app.exit(0);
                return;
            }
        }
    }
    state.closing.store(false, Ordering::Release);
}

#[tauri::command]
async fn desktop(window: WebviewWindow, action: String, data: Value) -> Result<Value, String> {
    let state = window.state::<Desktop>();
    let url = window.url().map_err(|e| e.to_string())?;
    if !(trusted(&url, &state.origin)
        || startup(&url) && matches!(action.as_str(), "command" | "frame"))
    {
        return Err("Недоступно".into());
    }
    #[cfg(debug_assertions)]
    if action == "probeLoss" && probing(&state.profile) {
        page_terminated(window.app_handle(), window.label());
        return Ok(Value::Null);
    }
    #[cfg(debug_assertions)]
    if action == "probe" && probing(&state.profile) {
        let report = |role: &str| state.profile.join(format!("probe-{role}.json"));
        fs::write(report(window.label()), data.to_string()).map_err(|e| e.to_string())?;
        if report("main").exists() && (cfg!(target_os = "linux") || report("popup").exists()) {
            request_close(window.app_handle(), false);
        }
        return Ok(Value::Null);
    }
    if window.label() == "popup"
        && !matches!(
            action.as_str(),
            "frame" | "popupResize" | "relay" | "ready" | "trayPanel"
        )
    {
        return Err("Недоступно в меню".into());
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    if window.label() == "main" {
        if let Some(pages) = window.try_state::<PageRecovery>() {
            if action == "interactive" {
                pages.first_screen.store(true, Ordering::Release);
            } else if action == "ready" {
                if let Some(tx) = pages.bridge_started.get() {
                    let _ = tx.send(());
                }
            }
        }
        if std::env::var_os("KODDI_INTERNAL_TEST").is_some() {
            if matches!(action.as_str(), "ready" | "interactive") {
                eprintln!("Dokky startup: main {action}");
                if let Ok(times) = serde_json::from_value::<[u64; 8]>(data.clone()) {
                    eprintln!("Dokky startup ms [first byte, HTML, DOM, DCL, CSS, JS, controls, ready] {times:?}");
                }
            } else if action == "frame" {
                if let Some(flags) = data["startupFlags"].as_u64() {
                    eprintln!("Dokky startup: WebKit state {flags}");
                }
            }
        }
    }
    shell::dispatch(&window, &state, &action, data).map_err(|e| e.to_string())
}

fn setup(app: &mut tauri::App, connection: Connection) -> Result<(), Box<dyn Error>> {
    let (server, session, events) = connection;
    app.add_capability(
        CapabilityBuilder::new("desktop-ui")
            .local(true)
            .remote(format!("{}/*", session.origin()))
            .windows(["main", "popup"])
            .permission("allow-desktop"),
    )?;
    #[cfg(target_os = "macos")]
    crate::macos::install(app.handle())?;
    #[cfg(target_os = "linux")]
    let tray = shell::install(app.handle()).unwrap_or(false);
    #[cfg(not(target_os = "linux"))]
    let tray = shell::install(app.handle())?;
    app.manage(Desktop {
        server,
        origin: session.origin(),
        appearance: std::sync::Mutex::new(
            fs::read(session.profile.join("startup.json"))
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                .filter(Value::is_object)
                .unwrap_or_else(|| json!({})),
        ),
        notices: Default::default(),
        #[cfg(windows)]
        panel: Default::default(),
        #[cfg(target_os = "macos")]
        glass_look: std::sync::Mutex::new(
            fs::read(session.profile.join("glass-look.json"))
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                .unwrap_or_default(),
        ),
        profile: session.profile.clone(),
        popup: Default::default(),
        closing: AtomicBool::new(false),
        tray,
    });
    let main = build_view(app.handle(), &session, "main")?;
    #[cfg(not(target_os = "linux"))]
    let popup = build_view(app.handle(), &session, "popup")?;
    let handle = app.handle().clone();
    thread::spawn(move || {
        for event in events {
            backend_event(&handle, event);
        }
        if !handle.state::<Desktop>().closing.load(Ordering::Acquire) {
            failed(
                &handle,
                "Локальный сервер Докки остановился. Перезапустите приложение.",
            );
        }
    });
    let app = app.handle().clone();
    let maximized = AtomicBool::new(main.is_maximized().unwrap_or(false));
    let minimized = AtomicBool::new(false);
    main.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            request_close(&app, true);
        }
        WindowEvent::Resized(_) => {
            if let Some(win) = app.get_webview_window("main") {
                let hidden = win.is_minimized().unwrap_or(false);
                if minimized.swap(hidden, Ordering::Relaxed) != hidden {
                    if hidden {
                        geometry::cancel_motion();
                    }
                    page_visible(&win, !hidden && win.is_visible().unwrap_or(true));
                }
                let value = win.is_maximized().unwrap_or(false);
                if maximized.swap(value, Ordering::Relaxed) != value {
                    let _ = win.eval(format!("window.koddiWindowState?.({value})"));
                }
            }
        }
        WindowEvent::Focused(focus) => {
            if let Some(win) = app.get_webview_window("main") {
                #[cfg(target_os = "macos")]
                if *focus {
                    app.state::<Desktop>().notices.clear(&win);
                }
                let _ = win.eval(format!("window.koddiWindowActive?.({focus})"));
            }
        }
        _ => {}
    });
    #[cfg(not(target_os = "linux"))]
    let menu = popup.clone();
    #[cfg(not(target_os = "linux"))]
    popup.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            page_visible(&menu, false);
            let _ = menu.hide();
        }
        WindowEvent::Focused(false) => {
            #[cfg(windows)]
            if menu.state::<Desktop>().panel.dismiss(&menu) {
                return;
            }
            let _ = menu.eval("window.koddiPopupBlur?.()");
        }
        _ => {}
    });
    Ok(())
}

pub fn run() -> Result<(), Box<dyn Error>> {
    // The existing profile endpoint also covers older Qt sessions. A second
    // launch must not initialize a WebView, or activate a different profile.
    let Some(connection) = Backend::start()? else {
        return Ok(());
    };
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(|view| {
        page_terminated(view.app_handle(), view.label());
    });
    let app = builder
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![desktop])
        .setup(move |app| setup(app, connection))
        .build(tauri::generate_context!())?;
    app.run(|app, event| match event {
        RunEvent::ExitRequested {
            code: None, api, ..
        } => {
            api.prevent_exit();
            request_close(app, false);
        }
        RunEvent::Exit => {
            if let Some(state) = app.try_state::<Desktop>() {
                state.closing.store(true, Ordering::Release);
                state.server.shutdown();
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => activate(app),
        _ => {}
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recovery_is_bounded_and_independent_for_each_window() {
        let pages = PageRecovery::default();
        let now = Instant::now();
        let mut main = pages.slot("main").unwrap().lock().unwrap();
        assert_eq!(main.begin(now), Some(Retry::Automatic));
        assert_eq!(
            main.begin(now + Duration::from_secs(60)),
            Some(Retry::Automatic)
        );
        assert_eq!(
            main.begin(now + Duration::from_secs(61)),
            Some(Retry::Confirm)
        );
        assert_eq!(main.begin(now + Duration::from_secs(62)), None);
        assert_eq!(
            pages.slot("popup").unwrap().lock().unwrap().begin(now),
            Some(Retry::Automatic)
        );
        assert!(pages.slot("iframe").is_none());
    }

    #[test]
    fn recovery_keeps_the_local_origin_and_role() {
        let origin = "http://127.0.0.1:3838";
        assert_eq!(
            page_url(origin, "main").as_str(),
            "http://127.0.0.1:3838/ui/"
        );
        assert_eq!(
            page_url(origin, "popup").as_str(),
            "http://127.0.0.1:3838/ui/?role=popup"
        );
    }

    #[test]
    fn only_exact_ui_may_issue_commands() {
        let origin = "http://127.0.0.1:3838";
        assert!(trusted(
            &format!("{origin}/ui/?role=popup").parse().unwrap(),
            origin
        ));
        for other in [
            "http://localhost:3838/ui/",
            "http://127.0.0.1:3839/ui/",
            "http://127.0.0.1:3838/api/",
            "https://dokky.dev/app-surface",
            "http://user@127.0.0.1:3838/ui/",
            "blob:http://127.0.0.1:3838/ui/",
        ] {
            assert!(!trusted(&other.parse().unwrap(), origin));
        }
    }
    #[test]
    fn only_dokky_site_frame_may_navigate_without_ipc() {
        let frame = Url::parse("https://dokky.dev/app-surface?mode=chat").unwrap();
        assert!(site_frame(&frame));
        assert!(!trusted(&frame, "http://127.0.0.1:3838"));
        for bad in [
            "http://dokky.dev/app-surface",
            "https://dokky.dev:8443/app-surface",
            "https://user@dokky.dev/app-surface",
            "https://dokky.dev.example.org/app-surface",
            "https://dokky.dev/app-surface/other",
        ] {
            assert!(!site_frame(&bad.parse().unwrap()));
        }
    }

    #[test]
    fn external_links_are_web_only() {
        for bad in [
            "file:///etc/passwd",
            "koddi://open-folder",
            "javascript:alert(1)",
            "https://me:pw@dokky.dev",
        ] {
            assert!(!external(&bad.parse().unwrap()));
        }
        assert!(external(&"https://dokky.dev/".parse().unwrap()));
    }
}
