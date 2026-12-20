use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

fn taskbar_lock_path() -> PathBuf {
    let base = std::env::var("APPDATA").unwrap_or_else(|_| ".".to_string());
    PathBuf::from(base).join("antiSky_dock").join("taskbar.lock")
}

fn write_taskbar_lock(prev_state: u32) {
    let path = taskbar_lock_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(path, prev_state.to_string());
}

fn clear_taskbar_lock() {
    let _ = std::fs::remove_file(taskbar_lock_path());
}

static TASKBAR_HIDDEN: AtomicBool = AtomicBool::new(false);
// Stores the user's original Windows Taskbar ABM_GETSTATE before antiSky Dock hid it
// (u32::MAX = not yet captured)
static ORIGINAL_TASKBAR_STATE: AtomicU32 = AtomicU32::new(u32::MAX);

pub fn is_taskbar_hidden() -> bool {
    TASKBAR_HIDDEN.load(Ordering::SeqCst) || taskbar_lock_path().exists()
}

/// Returns true if EITHER antiSky Dock hid the taskbar OR an external tool (e.g. Taskbar Eliminator.exe) hid it.
#[cfg(target_os = "windows")]
pub fn is_os_taskbar_actually_hidden() -> bool {
    if TASKBAR_HIDDEN.load(Ordering::SeqCst) {
        return true;
    }
    use windows::core::w;
    use windows::Win32::UI::WindowsAndMessaging::{FindWindowW, IsWindowVisible};
    unsafe {
        if let Ok(hwnd) = FindWindowW(w!("Shell_TrayWnd"), None) {
            if !hwnd.0.is_null() {
                return !IsWindowVisible(hwnd).as_bool();
            }
        }
    }
    false
}

#[cfg(not(target_os = "windows"))]
pub fn is_os_taskbar_actually_hidden() -> bool {
    TASKBAR_HIDDEN.load(Ordering::SeqCst)
}

/// Re-hides Shell_TrayWnd + Shell_SecondaryTrayWnd silently without modifying TASKBAR_HIDDEN.
/// Used both by our built-in Taskbar Eliminator Guard and to protect external tools after SHAppBarMessage.
#[cfg(target_os = "windows")]
pub fn preserve_hidden_taskbar_now() {
    use windows::core::w;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        FindWindowExW, FindWindowW, IsWindowVisible, ShowWindow, SW_HIDE,
    };

    unsafe {
        if let Ok(hwnd) = FindWindowW(w!("Shell_TrayWnd"), None) {
            if !hwnd.0.is_null() && IsWindowVisible(hwnd).as_bool() {
                let _ = ShowWindow(hwnd, SW_HIDE);
            }
        }
        // Also hide legacy Start button window if present
        if let Ok(btn) = FindWindowW(w!("Button"), w!("Start")) {
            if !btn.0.is_null() && IsWindowVisible(btn).as_bool() {
                let _ = ShowWindow(btn, SW_HIDE);
            }
        }
        let mut prev = HWND(std::ptr::null_mut());
        loop {
            match FindWindowExW(None, prev, w!("Shell_SecondaryTrayWnd"), None) {
                Ok(hwnd) if !hwnd.0.is_null() => {
                    if IsWindowVisible(hwnd).as_bool() {
                        let _ = ShowWindow(hwnd, SW_HIDE);
                    }
                    prev = hwnd;
                }
                _ => break,
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn preserve_hidden_taskbar_now() {}

/// Built-in Taskbar Eliminator mechanism:
/// 1) Captures original Taskbar state via ABM_GETSTATE (once).
/// 2) Sets ABS_AUTOHIDE via ABM_SETSTATE so Windows Explorer cleanly reclaims the 48px bottom work area.
/// 3) Hides Shell_TrayWnd + Shell_SecondaryTrayWnd via SW_HIDE so hovering the bottom edge never pops it up.
/// 4) Continuous background Guard keeps it hidden even if Explorer tries to re-show it.
#[cfg(target_os = "windows")]
pub fn hide_windows_taskbar() {
    use windows::core::w;
    use windows::Win32::Foundation::LPARAM;
    use windows::Win32::UI::Shell::{
        SHAppBarMessage, ABM_GETSTATE, ABM_SETSTATE, ABS_AUTOHIDE, APPBARDATA,
    };
    use windows::Win32::UI::WindowsAndMessaging::FindWindowW;

    unsafe {
        if let Ok(hwnd) = FindWindowW(w!("Shell_TrayWnd"), None) {
            if !hwnd.0.is_null() {
                let mut abd = APPBARDATA {
                    cbSize: std::mem::size_of::<APPBARDATA>() as u32,
                    hWnd: hwnd,
                    ..Default::default()
                };
                if ORIGINAL_TASKBAR_STATE.load(Ordering::SeqCst) == u32::MAX {
                    let prev = SHAppBarMessage(ABM_GETSTATE, &mut abd) as u32;
                    ORIGINAL_TASKBAR_STATE.store(prev, Ordering::SeqCst);
                }
                // Enable ABS_AUTOHIDE so maximized apps cleanly expand into the reclaimed bottom work area
                abd.lParam = LPARAM(ABS_AUTOHIDE as isize);
                let _ = SHAppBarMessage(ABM_SETSTATE, &mut abd);
            }
        }
    }

    TASKBAR_HIDDEN.store(true, Ordering::SeqCst);
    let saved_prev = ORIGINAL_TASKBAR_STATE.load(Ordering::SeqCst);
    write_taskbar_lock(if saved_prev == u32::MAX { 0 } else { saved_prev });
    preserve_hidden_taskbar_now();
    // Counteract Windows 11's async ABM_SETSTATE reveal animation (~150ms later)
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_millis(160));
        if TASKBAR_HIDDEN.load(Ordering::SeqCst) {
            preserve_hidden_taskbar_now();
        }
    });
}

#[cfg(not(target_os = "windows"))]
pub fn hide_windows_taskbar() {
    TASKBAR_HIDDEN.store(true, Ordering::SeqCst);
}

#[cfg(target_os = "windows")]
pub fn restore_windows_taskbar() {
    use windows::core::w;
    use windows::Win32::Foundation::{HWND, LPARAM};
    use windows::Win32::UI::Shell::{SHAppBarMessage, ABM_SETSTATE, APPBARDATA};
    use windows::Win32::UI::WindowsAndMessaging::{
        FindWindowExW, FindWindowW, ShowWindow, SW_SHOW,
    };

    TASKBAR_HIDDEN.store(false, Ordering::SeqCst);
    clear_taskbar_lock();

    unsafe {
        if let Ok(hwnd) = FindWindowW(w!("Shell_TrayWnd"), None) {
            if !hwnd.0.is_null() {
                // Restore original ABM_SETSTATE (e.g. non-autohide) if we modified it
                let prev = ORIGINAL_TASKBAR_STATE.swap(u32::MAX, Ordering::SeqCst);
                if prev != u32::MAX {
                    let mut abd = APPBARDATA {
                        cbSize: std::mem::size_of::<APPBARDATA>() as u32,
                        hWnd: hwnd,
                        lParam: LPARAM(prev as isize),
                        ..Default::default()
                    };
                    let _ = SHAppBarMessage(ABM_SETSTATE, &mut abd);
                }
                let _ = ShowWindow(hwnd, SW_SHOW);
            }
        }
        if let Ok(btn) = FindWindowW(w!("Button"), w!("Start")) {
            if !btn.0.is_null() {
                let _ = ShowWindow(btn, SW_SHOW);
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
}

#[cfg(not(target_os = "windows"))]
pub fn restore_windows_taskbar() {
    TASKBAR_HIDDEN.store(false, Ordering::SeqCst);
    clear_taskbar_lock();
}
