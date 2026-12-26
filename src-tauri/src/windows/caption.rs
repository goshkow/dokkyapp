//! Expose the existing CSS maximize button to Windows 11 Snap Layouts.
//! Other controls remain in WebView2. Keep Tauri's native resize edges.
use std::cell::Cell;
use tauri::WebviewWindow;
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
    Graphics::Gdi::ScreenToClient,
    UI::{
        HiDpi::GetDpiForWindow,
        Input::KeyboardAndMouse::{TrackMouseEvent, TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT},
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::*,
    },
};

struct Caption {
    view: WebviewWindow,
    hover: Cell<bool>,
    pressed: Cell<bool>,
}

// Coordinates relative to the right-hand client edge, in physical pixels.
// The three buttons in desktop-window.css are 46 by 42 CSS pixels each.
fn maximize_at(right: i32, y: i32, dpi: u32) -> bool {
    let scale = f64::from(dpi) / 96.;
    (46. * scale < f64::from(right) && f64::from(right) <= 92. * scale)
        && y >= 0
        && f64::from(y) < 42. * scale
}

unsafe fn hit(hwnd: HWND, packed: LPARAM) -> bool {
    let mut point = POINT {
        x: packed as i16 as i32,
        y: (packed >> 16) as i16 as i32,
    };
    let mut rect = RECT::default();
    ScreenToClient(hwnd, &mut point) != 0
        && GetClientRect(hwnd, &mut rect) != 0
        && GetWindowLongW(hwnd, GWL_STYLE) as u32 & WS_MAXIMIZEBOX != 0
        && maximize_at(rect.right - point.x, point.y, GetDpiForWindow(hwnd))
}

unsafe extern "system" fn procedure(
    hwnd: HWND,
    msg: u32,
    wp: WPARAM,
    lp: LPARAM,
    id: usize,
    data: usize,
) -> LRESULT {
    if msg == WM_NCDESTROY {
        RemoveWindowSubclass(hwnd, Some(procedure), id);
        drop(Box::from_raw(data as *mut Caption));
        return DefSubclassProc(hwnd, msg, wp, lp);
    }
    if msg == WM_NCHITTEST {
        let native = DefSubclassProc(hwnd, msg, wp, lp);
        return if native == HTCLIENT as LRESULT && hit(hwnd, lp) {
            HTMAXBUTTON as LRESULT
        } else {
            native
        };
    }
    // The subclass and its data belong to this window's UI thread. Never
    // dispatch to the browser on every mouse move, only on enter or leave.
    let caption = &*(data as *const Caption);
    let over = wp == HTMAXBUTTON as WPARAM;
    match msg {
        WM_NCMOUSEMOVE | WM_NCMOUSELEAVE => {
            let hover = msg == WM_NCMOUSEMOVE && over;
            if caption.hover.replace(hover) != hover {
                if hover {
                    TrackMouseEvent(&mut TRACKMOUSEEVENT {
                        cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                        dwFlags: TME_NONCLIENT | TME_LEAVE,
                        hwndTrack: hwnd,
                        dwHoverTime: 0,
                    });
                } else {
                    caption.pressed.set(false);
                }
                let view = caption.view.clone();
                let _ = view.eval(format!(
                    "document.querySelector('[data-window-action=maximize]')?.classList.toggle('native-hover',{hover})"
                ));
            }
        }
        WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK if over => {
            caption.pressed.set(true);
            return 0;
        }
        WM_NCLBUTTONUP if over => {
            if caption.pressed.replace(false) {
                let action = if IsZoomed(hwnd) != 0 {
                    SC_RESTORE
                } else {
                    SC_MAXIMIZE
                };
                PostMessageW(hwnd, WM_SYSCOMMAND, action as WPARAM, 0);
            }
            return 0;
        }
        WM_CANCELMODE | WM_CAPTURECHANGED => caption.pressed.set(false),
        _ => {}
    }
    DefSubclassProc(hwnd, msg, wp, lp)
}

pub fn install(view: &WebviewWindow) -> tauri::Result<()> {
    let hwnd = view.hwnd()?.0;
    let caption = Box::new(Caption {
        view: view.clone(),
        hover: Cell::new(false),
        pressed: Cell::new(false),
    });
    // Installed once in setup, on the HWND's thread. On failure retain the
    // ordinary HTML click handler. WM_NCDESTROY owns the box on success.
    unsafe {
        let data = Box::into_raw(caption);
        if SetWindowSubclass(hwnd, Some(procedure), 1, data as usize) == 0 {
            drop(Box::from_raw(data));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_middle_button_at_various_scale_factors() {
        for dpi in [96, 120, 144, 192] {
            let px = |value| value * dpi as i32 / 96;
            assert!(maximize_at(px(69), px(21), dpi));
            for (right, y) in [(23, 21), (115, 21), (69, 43), (69, -1)] {
                assert!(!maximize_at(px(right), px(y), dpi));
            }
        }
    }
}
