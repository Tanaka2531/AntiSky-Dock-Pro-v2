//! Live DWM Thumbnail (Aero Peek) preview composited directly onto the `preview` popup window.
//! Zero-CPU live 60fps window preview using Win32 `DwmRegisterThumbnail`.

use std::sync::Mutex;

static ACTIVE_THUMBNAIL: Mutex<isize> = Mutex::new(0);

#[cfg(target_os = "windows")]
pub fn unregister_thumbnail() {
    use windows::Win32::Graphics::Dwm::DwmUnregisterThumbnail;

    let mut guard = ACTIVE_THUMBNAIL.lock().unwrap_or_else(|e| e.into_inner());
    if *guard != 0 {
        unsafe {
            let _ = DwmUnregisterThumbnail(*guard);
        }
        *guard = 0;
    }
}

#[cfg(not(target_os = "windows"))]
pub fn unregister_thumbnail() {}

/// Attaches a live DWM thumbnail of `src_hwnd_raw` into `dst_hwnd_raw` inside the given client rect.
#[cfg(target_os = "windows")]
pub fn attach_thumbnail(
    dst_hwnd_raw: isize,
    src_hwnd_raw: isize,
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
) -> bool {
    use windows::Win32::Foundation::{BOOL, HWND, RECT, SIZE};
    use windows::Win32::Graphics::Dwm::{
        DwmQueryThumbnailSourceSize, DwmRegisterThumbnail, DwmUpdateThumbnailProperties,
        DWM_THUMBNAIL_PROPERTIES, DWM_TNP_OPACITY, DWM_TNP_RECTDESTINATION,
        DWM_TNP_SOURCECLIENTAREAONLY, DWM_TNP_VISIBLE,
    };
    use windows::Win32::UI::WindowsAndMessaging::IsWindow;

    unregister_thumbnail();

    let dst = HWND(dst_hwnd_raw as *mut core::ffi::c_void);
    let src = HWND(src_hwnd_raw as *mut core::ffi::c_void);

    unsafe {
        if dst.0.is_null() || src.0.is_null() || !IsWindow(src).as_bool() {
            return false;
        }
        let Ok(thumb) = DwmRegisterThumbnail(dst, src) else {
            return false;
        };

        // Preserve source aspect ratio cleanly inside the target box
        let box_w = (right - left).max(1) as f64;
        let box_h = (bottom - top).max(1) as f64;
        let mut dest_rect = RECT {
            left,
            top,
            right,
            bottom,
        };

        if let Ok(SIZE { cx, cy }) = DwmQueryThumbnailSourceSize(thumb) {
            if cx > 0 && cy > 0 {
                let scale = (box_w / cx as f64).min(box_h / cy as f64);
                let rw = ((cx as f64 * scale).round() as i32).max(1);
                let rh = ((cy as f64 * scale).round() as i32).max(1);
                let dx = left + ((right - left - rw) / 2).max(0);
                let dy = top + ((bottom - top - rh) / 2).max(0);
                dest_rect = RECT {
                    left: dx,
                    top: dy,
                    right: dx + rw,
                    bottom: dy + rh,
                };
            }
        }

        let props = DWM_THUMBNAIL_PROPERTIES {
            dwFlags: DWM_TNP_RECTDESTINATION
                | DWM_TNP_VISIBLE
                | DWM_TNP_OPACITY
                | DWM_TNP_SOURCECLIENTAREAONLY,
            rcDestination: dest_rect,
            rcSource: RECT::default(),
            opacity: 255,
            fVisible: BOOL(1),
            fSourceClientAreaOnly: BOOL(1),
        };

        if DwmUpdateThumbnailProperties(thumb, &props).is_err() {
            let _ = windows::Win32::Graphics::Dwm::DwmUnregisterThumbnail(thumb);
            return false;
        }

        let mut guard = ACTIVE_THUMBNAIL.lock().unwrap_or_else(|e| e.into_inner());
        *guard = thumb;
        true
    }
}

#[cfg(not(target_os = "windows"))]
pub fn attach_thumbnail(
    _dst_hwnd_raw: isize,
    _src_hwnd_raw: isize,
    _left: i32,
    _top: i32,
    _right: i32,
    _bottom: i32,
) -> bool {
    false
}
