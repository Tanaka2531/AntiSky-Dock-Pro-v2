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

/// Smart Intellihide overlap detector: returns `true` if ANY visible, non-minimized normal app window
/// intersects the given Dock rectangle (`left, top, right, bottom` in physical screen coordinates).
#[cfg(target_os = "windows")]
pub fn is_any_window_overlapping_rect(
    dock_left: i32,
    dock_top: i32,
    dock_right: i32,
    dock_bottom: i32,
    dock_hwnd_raw: isize,
) -> bool {
    use windows::Win32::Foundation::{BOOL, HWND, LPARAM, RECT};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetClassNameW, GetWindowLongW, GetWindowRect, GetWindowThreadProcessId,
        IsIconic, IsWindowVisible, GWL_EXSTYLE, WS_EX_TOOLWINDOW,
    };

    struct Ctx {
        self_pid: u32,
        dock_hwnd: isize,
        l: i32,
        t: i32,
        r: i32,
        b: i32,
        overlapped: bool,
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut Ctx);
        if hwnd.0 as isize == ctx.dock_hwnd || !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return BOOL(1);
        }

        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 || pid == ctx.self_pid {
            return BOOL(1);
        }

        let ex = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        if (ex & WS_EX_TOOLWINDOW.0) != 0 {
            return BOOL(1);
        }

        let mut cloaked: u32 = 0;
        let _ = DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            &mut cloaked as *mut u32 as *mut _,
            std::mem::size_of::<u32>() as u32,
        );
        if cloaked != 0 {
            return BOOL(1);
        }

        let mut cls_buf = [0u16; 128];
        let len = GetClassNameW(hwnd, &mut cls_buf);
        if len > 0 {
            let cls = String::from_utf16_lossy(&cls_buf[..len as usize]);
            if matches!(
                cls.as_str(),
                "Progman"
                    | "WorkerW"
                    | "Shell_TrayWnd"
                    | "Shell_SecondaryTrayWnd"
                    | "Windows.UI.Core.CoreWindow"
            ) {
                return BOOL(1);
            }
        }

        let mut rc = RECT::default();
        if GetWindowRect(hwnd, &mut rc).is_ok() {
            if rc.right - rc.left > 40
                && rc.bottom - rc.top > 40
                && rc.left < ctx.r
                && rc.right > ctx.l
                && rc.top < ctx.b
                && rc.bottom > ctx.t
            {
                ctx.overlapped = true;
                return BOOL(0); // stop early!
            }
        }
        BOOL(1)
    }

    if dock_right <= dock_left || dock_bottom <= dock_top {
        return false;
    }

    let mut ctx = Ctx {
        self_pid: std::process::id(),
        dock_hwnd: dock_hwnd_raw,
        l: dock_left,
        t: dock_top,
        r: dock_right,
        b: dock_bottom,
        overlapped: false,
    };

    unsafe {
        let _ = EnumWindows(Some(enum_proc), LPARAM(&mut ctx as *mut Ctx as isize));
    }
    ctx.overlapped
}

#[cfg(not(target_os = "windows"))]
pub fn is_any_window_overlapping_rect(
    _dock_left: i32,
    _dock_top: i32,
    _dock_right: i32,
    _dock_bottom: i32,
    _dock_hwnd_raw: isize,
) -> bool {
    false
}

/// Adaptive Background detector (TranslucentTB-style): returns `true` if any visible normal app
/// window is currently maximized on the target monitor.
#[cfg(target_os = "windows")]
pub fn is_any_window_maximized_on_monitor(
    mon_x: i32,
    mon_y: i32,
    mon_w: i32,
    mon_h: i32,
    dock_hwnd_raw: isize,
) -> bool {
    use windows::Win32::Foundation::{BOOL, HWND, LPARAM, RECT};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowLongW, GetWindowRect, GetWindowThreadProcessId, IsIconic,
        IsWindowVisible, IsZoomed, GWL_EXSTYLE, WS_EX_TOOLWINDOW,
    };

    struct Ctx {
        self_pid: u32,
        dock_hwnd: isize,
        mx: i32,
        my: i32,
        mw: i32,
        mh: i32,
        found: bool,
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut Ctx);
        if hwnd.0 as isize == ctx.dock_hwnd
            || !IsWindowVisible(hwnd).as_bool()
            || IsIconic(hwnd).as_bool()
            || !IsZoomed(hwnd).as_bool()
        {
            return BOOL(1);
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 || pid == ctx.self_pid {
            return BOOL(1);
        }
        let ex = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        if (ex & WS_EX_TOOLWINDOW.0) != 0 {
            return BOOL(1);
        }
        let mut cloaked: u32 = 0;
        let _ = DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            &mut cloaked as *mut u32 as *mut _,
            std::mem::size_of::<u32>() as u32,
        );
        if cloaked != 0 {
            return BOOL(1);
        }
        let mut rc = RECT::default();
        if GetWindowRect(hwnd, &mut rc).is_ok() {
            let cx = (rc.left + rc.right) / 2;
            let cy = (rc.top + rc.bottom) / 2;
            if cx >= ctx.mx && cx < ctx.mx + ctx.mw && cy >= ctx.my && cy < ctx.my + ctx.mh {
                ctx.found = true;
                return BOOL(0);
            }
        }
        BOOL(1)
    }

    let mut ctx = Ctx {
        self_pid: std::process::id(),
        dock_hwnd: dock_hwnd_raw,
        mx: mon_x,
        my: mon_y,
        mw: mon_w,
        mh: mon_h,
        found: false,
    };
    unsafe {
        let _ = EnumWindows(Some(enum_proc), LPARAM(&mut ctx as *mut Ctx as isize));
    }
    ctx.found
}

#[cfg(not(target_os = "windows"))]
pub fn is_any_window_maximized_on_monitor(
    _mon_x: i32,
    _mon_y: i32,
    _mon_w: i32,
    _mon_h: i32,
    _dock_hwnd_raw: isize,
) -> bool {
    false
}
