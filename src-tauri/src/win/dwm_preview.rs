//! Live DWM Thumbnail (Aero Peek) preview composited directly onto the `preview` popup window.
//! Supports single AND side-by-side multi-window live 60fps DWM thumbnails (Win10 & Win11, Anti-Cheat safe).

use std::sync::{Mutex, OnceLock};

static ACTIVE_THUMBNAILS: OnceLock<Mutex<Vec<isize>>> = OnceLock::new();

fn thumbs() -> &'static Mutex<Vec<isize>> {
    ACTIVE_THUMBNAILS.get_or_init(|| Mutex::new(Vec::new()))
}

#[cfg(target_os = "windows")]
pub fn unregister_thumbnail() {
    use windows::Win32::Graphics::Dwm::DwmUnregisterThumbnail;

    let mut guard = thumbs().lock().unwrap_or_else(|e| e.into_inner());
    for handle in guard.drain(..) {
        if handle != 0 {
            unsafe {
                let _ = DwmUnregisterThumbnail(handle);
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn unregister_thumbnail() {}

#[cfg(target_os = "windows")]
fn register_one(
    dst_hwnd_raw: isize,
    src_hwnd_raw: isize,
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
) -> Option<isize> {
    use windows::Win32::Foundation::{BOOL, HWND, RECT, SIZE};
    use windows::Win32::Graphics::Dwm::{
        DwmQueryThumbnailSourceSize, DwmRegisterThumbnail, DwmUpdateThumbnailProperties,
        DWM_THUMBNAIL_PROPERTIES, DWM_TNP_OPACITY, DWM_TNP_RECTDESTINATION,
        DWM_TNP_SOURCECLIENTAREAONLY, DWM_TNP_VISIBLE,
    };
    use windows::Win32::UI::WindowsAndMessaging::IsWindow;

    let dst = HWND(dst_hwnd_raw as *mut core::ffi::c_void);
    let src = HWND(src_hwnd_raw as *mut core::ffi::c_void);

    unsafe {
        if dst.0.is_null() || src.0.is_null() || !IsWindow(src).as_bool() {
            return None;
        }
        let Ok(thumb) = DwmRegisterThumbnail(dst, src) else {
            return None;
        };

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
            return None;
        }
        Some(thumb)
    }
}

/// Attaches a single live DWM thumbnail into `dst_hwnd_raw`.
#[cfg(target_os = "windows")]
pub fn attach_thumbnail(
    dst_hwnd_raw: isize,
    src_hwnd_raw: isize,
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
) -> bool {
    unregister_thumbnail();
    if let Some(t) = register_one(dst_hwnd_raw, src_hwnd_raw, left, top, right, bottom) {
        let mut guard = thumbs().lock().unwrap_or_else(|e| e.into_inner());
        guard.push(t);
        return true;
    }
    false
}

/// Attaches multiple side-by-side live DWM thumbnails simultaneously into `dst_hwnd_raw`.
#[cfg(target_os = "windows")]
pub fn attach_thumbnails(dst_hwnd_raw: isize, slots: &[(isize, i32, i32, i32, i32)]) -> usize {
    unregister_thumbnail();
    let mut created = Vec::with_capacity(slots.len());
    for &(src, l, t, r, b) in slots {
        if let Some(handle) = register_one(dst_hwnd_raw, src, l, t, r, b) {
            created.push(handle);
        }
    }
    let count = created.len();
    let mut guard = thumbs().lock().unwrap_or_else(|e| e.into_inner());
    *guard = created;
    count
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

#[cfg(not(target_os = "windows"))]
pub fn attach_thumbnails(_dst_hwnd_raw: isize, _slots: &[(isize, i32, i32, i32, i32)]) -> usize {
    0
}
