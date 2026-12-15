use std::sync::atomic::{AtomicBool, Ordering};

static TASKBAR_HIDDEN: AtomicBool = AtomicBool::new(false);

pub fn is_taskbar_hidden() -> bool {
    TASKBAR_HIDDEN.load(Ordering::SeqCst)
}

#[cfg(target_os = "windows")]
pub fn hide_windows_taskbar() {
    use windows::core::w;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        FindWindowExW, FindWindowW, ShowWindow, SW_HIDE,
    };

    unsafe {
        if let Ok(hwnd) = FindWindowW(w!("Shell_TrayWnd"), None) {
            if !hwnd.0.is_null() {
                let _ = ShowWindow(hwnd, SW_HIDE);
            }
        }
        // Hide secondary monitor taskbars as well
        let mut prev = HWND(std::ptr::null_mut());
        loop {
            match FindWindowExW(None, prev, w!("Shell_SecondaryTrayWnd"), None) {
                Ok(hwnd) if !hwnd.0.is_null() => {
                    let _ = ShowWindow(hwnd, SW_HIDE);
                    prev = hwnd;
                }
                _ => break,
            }
        }
    }
    TASKBAR_HIDDEN.store(true, Ordering::SeqCst);
}

#[cfg(not(target_os = "windows"))]
pub fn hide_windows_taskbar() {
    TASKBAR_HIDDEN.store(true, Ordering::SeqCst);
}

#[cfg(target_os = "windows")]
pub fn restore_windows_taskbar() {
    use windows::core::w;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        FindWindowExW, FindWindowW, ShowWindow, SW_SHOW,
    };

    unsafe {
        if let Ok(hwnd) = FindWindowW(w!("Shell_TrayWnd"), None) {
            if !hwnd.0.is_null() {
                let _ = ShowWindow(hwnd, SW_SHOW);
            }
        }
        let mut prev = HWND(std::ptr::null_mut());
        loop {
            match FindWindowExW(None, prev, w!("Shell_SecondaryTrayWnd"), None) {
                Ok(hwnd) if !hwnd.0.is_null() => {
                    let _ = ShowWindow(hwnd, SW_SHOW);
                    prev = hwnd;
                }
                _ => break,
            }
        }
    }
    TASKBAR_HIDDEN.store(false, Ordering::SeqCst);
}

#[cfg(not(target_os = "windows"))]
pub fn restore_windows_taskbar() {
    TASKBAR_HIDDEN.store(false, Ordering::SeqCst);
}
