#[cfg(target_os = "windows")]
unsafe fn is_desktop_shell_window(hwnd: windows::Win32::Foundation::HWND, cls: &str) -> bool {
    use windows::core::w;
    use windows::Win32::UI::WindowsAndMessaging::FindWindowExW;
    if cls != "WorkerW" && cls != "Progman" {
        return false;
    }
    FindWindowExW(hwnd, None, w!("SHELLDLL_DefView"), None)
        .map(|dv| !dv.0.is_null())
        .unwrap_or(false)
}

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
        GetWindowThreadProcessId, IsWindowVisible, IsZoomed, GWL_STYLE, WS_CAPTION,
    };

    unsafe {
        // 1. Direct3D exclusive fullscreen (DX9/DX11/DX12/Vulkan)
        if let Ok(state) = SHQueryUserNotificationState() {
            if state == QUNS_RUNNING_D3D_FULL_SCREEN {
                return true;
            }
        }

        let fg: HWND = GetForegroundWindow();
        if fg.0.is_null() || fg.0 as isize == dock_hwnd_raw {
            return false;
        }
        // Ignore all of antiSky Dock's own windows (settings, calendar, video, launcher, etc.)
        let mut fg_pid: u32 = 0;
        GetWindowThreadProcessId(fg, Some(&mut fg_pid));
        if fg_pid == std::process::id() {
            return false;
        }
        if !IsWindowVisible(fg).as_bool() {
            return false;
        }

        // Ignore Windows Desktop & Taskbar shell classes
        let mut class_buf = [0u16; 128];
        let len = GetClassNameW(fg, &mut class_buf);
        if len > 0 {
            let cls = String::from_utf16_lossy(&class_buf[..len as usize]);
            if matches!(
                cls.as_str(),
                "Progman"
                    | "WorkerW"
                    | "Shell_TrayWnd"
                    | "Shell_SecondaryTrayWnd"
                    | "Windows.UI.Core.CoreWindow"
            ) {
                return false;
            }
        }

        // 2. Normal maximized desktop apps (Chrome, Edge, VS Code, Explorer) are ALWAYS `IsZoomed`
        //    with `WS_CAPTION`. Borderless Windowed games (Unity, Unreal, Valorant, LoL, CS2, Genshin, etc.)
        //    are NOT `IsZoomed` — even when they keep `WS_THICKFRAME` or `WS_CAPTION` bits set!
        let style = GetWindowLongW(fg, GWL_STYLE) as u32;
        if IsZoomed(fg).as_bool() && (style & WS_CAPTION.0) == WS_CAPTION.0 {
            return false;
        }

        let mut rc = RECT::default();
        if GetWindowRect(fg, &mut rc).is_err() {
            return false;
        }

        // 3. True if foreground window covers the entire target monitor (Borderless Fullscreen Game / Video)
        rc.left <= mon_x + 4
            && rc.top <= mon_y + 4
            && rc.right >= mon_x + mon_w - 4
            && rc.bottom >= mon_y + mon_h - 4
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
            if is_desktop_shell_window(hwnd, &cls) {
                return BOOL(0);
            }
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
        EnumWindows, GetClassNameW, GetWindowLongW, GetWindowRect, GetWindowThreadProcessId,
        IsIconic, IsWindowVisible, IsZoomed, GWL_EXSTYLE, WS_EX_TOOLWINDOW,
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
        let mut cls_buf = [0u16; 96];
        let clen = GetClassNameW(hwnd, &mut cls_buf);
        if clen > 0 {
            let cls = String::from_utf16_lossy(&cls_buf[..clen as usize]);
            if is_desktop_shell_window(hwnd, &cls) {
                return BOOL(0);
            }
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
            let cx = (rc.left + rc.right) / 2;
            let cy = (rc.top + rc.bottom) / 2;
            let on_monitor = cx >= ctx.mx && cx < ctx.mx + ctx.mw && cy >= ctx.my && cy < ctx.my + ctx.mh;
            if on_monitor {
                let w = rc.right - rc.left;
                let h = rc.bottom - rc.top;
                let covers_workarea = w >= (ctx.mw as f64 * 0.94) as i32 && h >= (ctx.mh as f64 * 0.88) as i32;
                if IsZoomed(hwnd).as_bool() || covers_workarea {
                    ctx.found = true;
                    return BOOL(0);
                }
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
