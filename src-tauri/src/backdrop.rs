//! Windows: a translucent system backdrop (acrylic) behind the page, which
//! shows through wherever the page leaves its background transparent (the
//! navigator, the agent panel, the title bar), like vibrancy on macOS.
//!
//! macOS gets its vibrancy from `tauri.macos.conf.json`. Here it is applied in
//! code rather than through `windowEffects`, because Tauri ignores failure:
//! on a Windows without system backdrops (before 11 22H2) a transparent page
//! would leave the window see-through, so the page goes transparent only when
//! [`window_backdrop`] says the backdrop is on.

use std::sync::atomic::{AtomicBool, Ordering};

static APPLIED: AtomicBool = AtomicBool::new(false);

/// Put the backdrop behind `window` (the main window, made `transparent` and
/// frameless in `tauri.windows.conf.json`). Remembers whether it worked.
#[cfg(windows)]
pub fn apply<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    use windows::Win32::Graphics::Dwm::{
        DWMSBT_TRANSIENTWINDOW, DWMWA_SYSTEMBACKDROP_TYPE, DwmExtendFrameIntoClientArea,
        DwmSetWindowAttribute,
    };
    use windows::Win32::UI::Controls::MARGINS;

    let Ok(hwnd) = window.hwnd() else { return };
    let kind = DWMSBT_TRANSIENTWINDOW; // acrylic: blurs what's behind the window
    // SAFETY: a live window handle, and a pointer to a value of the size given.
    let applied = unsafe {
        // Unknown before Windows 11 22H2: an error, and then nothing changes.
        DwmSetWindowAttribute(
            hwnd,
            DWMWA_SYSTEMBACKDROP_TYPE,
            (&raw const kind).cast(),
            size_of_val(&kind) as u32,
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
    APPLIED.store(applied, Ordering::Relaxed);
}

/// Whether the window has a translucent backdrop the page may show through.
#[tauri::command]
pub fn window_backdrop() -> bool {
    APPLIED.load(Ordering::Relaxed)
}
