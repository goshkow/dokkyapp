#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backend;
mod geometry;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
mod macos_tray;
mod shell;
#[cfg(windows)]
mod tray;
mod window;
#[cfg(windows)]
mod windows;

fn main() {
    #[cfg(target_os = "linux")]
    linux::prepare_renderer();
    #[cfg(windows)]
    windows::wait_for_elevation();
    if let Err(error) = window::run() {
        eprintln!("Dokky: {error}");
        #[cfg(target_os = "linux")]
        if gtk::init().is_ok() {
            linux::message(
                "Докки",
                &format!("Не удалось открыть приложение. {error}"),
                false,
            );
        }
        #[cfg(not(target_os = "linux"))]
        rfd::MessageDialog::new()
            .set_title("Докки")
            .set_level(rfd::MessageLevel::Error)
            .set_description(format!("Не удалось открыть приложение. {error}"))
            .show();
        std::process::exit(1);
    }
}
