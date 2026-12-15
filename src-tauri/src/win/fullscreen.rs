#[cfg(target_os = "windows")]
pub fn is_fullscreen_active_on_monitor(
    mon_x: i32,
    mon_y: i32,
    mon_w: i32,
    mon_h: i32,
    dock_hwnd_raw: isize,
) -> bool {
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::UI::Shell::{SHQueryUserNotificationState, QUNS_RUNNING_D3D_FULL_SCREEN};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetForegroundWindow, GetWindowLongW, GetWindowRect,
        GetWindowThreadProcessId, IsWindowVisible, GWL_STYLE, WS_CAPTION, WS_THICKFRAME,
    };

    unsafe {
        // Check D3D exclusive fullscreen only (avoid QUNS_BUSY false positives)
        if let Ok(state) = SHQueryUserNotificationState() {
            if state == QUNS_RUNNING_D3D_FULL_SCREEN {
                return true;
            }
        }

        let fg: HWND = GetForegroundWindow();
        if fg.0.is_null() || fg.0 as isize == dock_hwnd_raw {
            return false;
        }
        // Ignore all of antiSky Dock's own windows (settings, calendar, etc.)
        let mut fg_pid: u32 = 0;
        GetWindowThreadProcessId(fg, Some(&mut fg_pid));
        if fg_pid == std::process::id() {
            return false;
        }
        if !IsWindowVisible(fg).as_bool() {
            return false;
        }

        // Ignore normal maximized desktop windows (IDE, Chrome, Explorer) that have a window frame/caption.
        // When Windows Taskbar is hidden, maximized windows cover the full monitor rect,
        // so checking WS_CAPTION / WS_THICKFRAME prevents hiding the dock on normal apps!
        let style = GetWindowLongW(fg, GWL_STYLE) as u32;
        if (style & WS_CAPTION.0) == WS_CAPTION.0 || (style & WS_THICKFRAME.0) != 0 {
            return false;
        }

        // Ignore Windows Desktop & Taskbar shell classes
        let mut class_buf = [0u16; 128];
        let len = GetClassNameW(fg, &mut class_buf);
        if len > 0 {
            let cls = String::from_utf16_lossy(&class_buf[..len as usize]);
            if matches!(
                cls.as_str(),
                "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd" | "Windows.UI.Core.CoreWindow"
            ) {
                return false;
            }
        }

        let mut rc = RECT::default();
        if GetWindowRect(fg, &mut rc).is_err() {
            return false;
        }

        // True if foreground window covers the entire target monitor (borderless fullscreen video/game)
        rc.left <= mon_x + 2
            && rc.top <= mon_y + 2
            && rc.right >= mon_x + mon_w - 2
            && rc.bottom >= mon_y + mon_h - 2
    }
}

#[cfg(not(target_os = "windows"))]
pub fn is_fullscreen_active_on_monitor(
    _mon_x: i32,
    _mon_y: i32,
    _mon_w: i32,
    _mon_h: i32,
    _dock_hwnd_raw: isize,
) -> bool {
    false
}
