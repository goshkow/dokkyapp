use crate::shell;
use tauri::{Manager, WebviewWindow};
use webview2_com::{
    AcceleratorKeyPressedEventHandler, Microsoft::Web::WebView2::Win32::*,
    ProcessFailedEventHandler,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_MENU, VK_SHIFT};

mod caption;

pub fn wait_for_elevation() {
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE},
    };
    let mut args = std::env::args_os().skip(1);
    if !args.next().is_some_and(|s| s == "--after-elevation") {
        return;
    }
    let Some(pid) = args.next().and_then(|s| s.to_str()?.parse::<u32>().ok()) else {
        return;
    };
    // Let the old backend flush its data and release the profile endpoint.
    unsafe {
        let process = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        if !process.is_null() {
            WaitForSingleObject(process, 25_000);
            CloseHandle(process);
        }
    }
}

fn shortcut(key: u32, ctrl: bool, alt: bool) -> Option<&'static str> {
    match (ctrl, alt, key) {
        (true, false, 0x4e) => Some("new-chat"),
        (true, false, 0x4f) => Some("folder"),
        (true, false, 0x46) => Some("chat-search"),
        (true, false, 0x4b) => Some("palette"),
        (true, false, 0xbc) => Some("settings"),
        (true, true, 0x53) => Some("toggle-left"),
        (true, true, 0x49) => Some("toggle-right"),
        (false, true, 0x25) => Some("back"),
        (false, true, 0x27) => Some("forward"),
        (true, false, 0x31) => Some("scope-chat"),
        (true, false, 0x32) => Some("scope-search"),
        (true, false, 0x33) => Some("scope-development"),
        (false, false, 0x7a) => Some("fullscreen"),
        _ => None,
    }
}

pub fn install(view: &WebviewWindow) -> tauri::Result<()> {
    let app = view.app_handle().clone();
    let role = view.label().to_owned();
    if role == "main" {
        caption::install(view)?;
    }
    view.with_webview(move |platform| {
        // COM event handlers belong to the controller's apartment. Do not retain the
        // controller or call back into WebView2 while an accelerator is being handled.
        let controller = platform.controller();
        let mut token = 0;
        unsafe {
            if role == "main" {
                let owner = app.clone();
                let result = controller.add_AcceleratorKeyPressed(
                    &AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
                        let Some(args) = args else { return Ok(()) };
                        let mut kind = COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN;
                        args.KeyEventKind(&mut kind)?;
                        if !matches!(
                            kind,
                            COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                                | COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN
                        ) || GetKeyState(VK_SHIFT.into()) < 0
                        {
                            return Ok(());
                        }
                        let mut key = 0;
                        args.VirtualKey(&mut key)?;
                        if let Some(action) = shortcut(
                            key,
                            GetKeyState(VK_CONTROL.into()) < 0,
                            GetKeyState(VK_MENU.into()) < 0,
                        ) {
                            args.SetHandled(true)?;
                            let app = owner.clone();
                            tauri::async_runtime::spawn(async move {
                                shell::menu_action(&app, action);
                            });
                        }
                        Ok(())
                    })),
                    &mut token,
                );
                if result.is_err() {
                    eprintln!("WebView2: не удалось настроить горячие клавиши");
                }
            }
            if let Ok(core) = controller.CoreWebView2() {
                let result = core.add_ProcessFailed(
                    &ProcessFailedEventHandler::create(Box::new(move |_, args| {
                        let Some(args) = args else { return Ok(()) };
                        let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED;
                        args.ProcessFailedKind(&mut kind)?;
                        if matches!(
                            kind,
                            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                                | COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED
                                | COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
                        ) {
                            if let Some(state) = app.try_state::<crate::window::Desktop>() {
                                state.server.renderer_failed();
                            }
                        }
                        // A GPU subprocess is automatically restarted by WebView2. Do not
                        // discard the user's draft on a transient GPU or subframe failure.
                        if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                            crate::window::page_terminated(&app, &role);
                        } else {
                            eprintln!("WebView2: {role} process failure {}", kind.0);
                        }
                        Ok(())
                    })),
                    &mut token,
                );
                if result.is_err() {
                    eprintln!("WebView2: не удалось настроить восстановление страницы");
                }
            }
        }
    })
}
