//! Windows: a system backdrop behind the page, which shows through wherever
//! the page leaves its background transparent (the navigator, the agent
//! panel, the title bar), like vibrancy on macOS. Which one is the
//! `windowBackdrop` setting:
//!
//! - Mica: tinted by the desktop wallpaper, sampled once; costs next to nothing.
//! - Acrylic: the windows behind, blurred live on every change. It looks most
//!   like macOS's vibrancy, but keeps the GPU busy (games feel it).
//! - None: a solid colour.
//!
//! macOS gets its vibrancy from `tauri.macos.conf.json`. Here it is applied in
//! code rather than through `windowEffects`, because Tauri ignores failure:
//! on a Windows without system backdrops (before 11 22H2) a transparent page
//! would leave the window see-through, so the page goes transparent only when
//! [`set_window_backdrop`] says a backdrop is on.

use crate::settings::WindowBackdrop;

/// Put `kind` behind `window` (the main window, made `transparent` and
/// frameless in `tauri.windows.conf.json`). True if a backdrop now shows.
#[cfg(windows)]
pub fn apply<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>, kind: WindowBackdrop) -> bool {
    use windows::Win32::Graphics::Dwm::{
        DWMSBT_MAINWINDOW, DWMSBT_NONE, DWMSBT_TRANSIENTWINDOW, DWMWA_SYSTEMBACKDROP_TYPE,
        DwmExtendFrameIntoClientArea, DwmSetWindowAttribute,
    };
    use windows::Win32::UI::Controls::MARGINS;

    let Ok(hwnd) = window.hwnd() else {
        return false;
    };
    let value = match kind {
        WindowBackdrop::Mica => DWMSBT_MAINWINDOW,
        WindowBackdrop::Acrylic => DWMSBT_TRANSIENTWINDOW,
        WindowBackdrop::None => DWMSBT_NONE,
    };
    // SAFETY: a live window handle, and a pointer to a value of the size given.
    let set = unsafe {
        // Unknown before Windows 11 22H2: an error, and then nothing changes.
        DwmSetWindowAttribute(
            hwnd,
            DWMWA_SYSTEMBACKDROP_TYPE,
            (&raw const value).cast(),
            size_of_val(&value) as u32,
        )
        .is_ok()
            // The window has no frame: the backdrop is drawn only where the
            // frame is, so extend it over the whole window.
            && DwmExtendFrameIntoClientArea(
                hwnd,
                &MARGINS {
                    cxLeftWidth: -1,
                    cxRightWidth: -1,
                    cyTopHeight: -1,
                    cyBottomHeight: -1,
                },
            )
            .is_ok()
    };
    set && kind != WindowBackdrop::None
}

/// Switch the main window's backdrop (the setting changed, or the page
/// loaded). True if one shows, so the page may go transparent over it.
#[tauri::command]
pub fn set_window_backdrop<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    kind: WindowBackdrop,
) -> bool {
    #[cfg(windows)]
    {
        use tauri::Manager;
        app.get_webview_window("main")
            .is_some_and(|window| apply(&window, kind))
    }
    #[cfg(not(windows))]
    {
        let _ = (app, kind);
        false
    }
}
