use std::path::PathBuf;
use std::sync::Mutex;

fn appbar_lock_path() -> PathBuf {
    let base = std::env::var("APPDATA").unwrap_or_else(|_| ".".to_string());
    PathBuf::from(base).join("antiSky_dock").join("appbar.lock")
}

fn write_appbar_lock(hwnd_raw: isize) {
    let path = appbar_lock_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(path, hwnd_raw.to_string());
}

fn clear_appbar_lock() {
    let _ = std::fs::remove_file(appbar_lock_path());
}

/// Cleans up any leftover AppBar reservation from a previous hard crash/Task Manager kill.
#[cfg(target_os = "windows")]
pub fn cleanup_stale_appbar_on_startup() {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::{SHAppBarMessage, ABM_REMOVE, APPBARDATA};

    let path = appbar_lock_path();
    if let Ok(content) = std::fs::read_to_string(&path) {
        if let Ok(stale_hwnd) = content.trim().parse::<isize>() {
            if stale_hwnd != 0 {
                let mut abd = APPBARDATA {
                    cbSize: std::mem::size_of::<APPBARDATA>() as u32,
                    hWnd: HWND(stale_hwnd as *mut core::ffi::c_void),
                    ..Default::default()
                };
                unsafe {
                    let _ = SHAppBarMessage(ABM_REMOVE, &mut abd);
                }
            }
        }
        let _ = std::fs::remove_file(&path);
    }
}

#[cfg(not(target_os = "windows"))]
pub fn cleanup_stale_appbar_on_startup() {}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AppBarEdge {
    Top,
    Bottom,
    Left,
    Right,
}

impl AppBarEdge {
    pub fn from_str(s: &str) -> Self {
        match s {
            "top" => Self::Top,
            "left" => Self::Left,
            "right" => Self::Right,
            _ => Self::Bottom,
        }
    }
}

#[derive(PartialEq, Eq)]
struct AppBarState {
    registered: bool,
    hwnd_raw: isize,
    edge: AppBarEdge,
    mon_x: i32,
    mon_y: i32,
    mon_w: i32,
    mon_h: i32,
    thickness_px: i32,
}

static APPBAR_STATE: Mutex<AppBarState> = Mutex::new(AppBarState {
    registered: false,
    hwnd_raw: 0,
    edge: AppBarEdge::Bottom,
    mon_x: 0,
    mon_y: 0,
    mon_w: 0,
    mon_h: 0,
    thickness_px: 0,
});

/// Returns true if an AppBar is currently registered.
pub fn is_registered() -> bool {
    APPBAR_STATE.lock().unwrap_or_else(|e| e.into_inner()).registered
}

/// Returns true if an AppBar is currently registered on a DIFFERENT edge.
pub fn needs_edge_change(edge: AppBarEdge) -> bool {
    let st = APPBAR_STATE.lock().unwrap_or_else(|e| e.into_inner());
    st.registered && st.edge != edge
}

/// Returns true if an AppBar is currently registered on a different edge or with a different thickness (> 8px).
pub fn needs_reposition(edge: AppBarEdge, thickness_px: i32) -> bool {
    let st = APPBAR_STATE.lock().unwrap_or_else(|e| e.into_inner());
    st.registered && (st.edge != edge || (st.thickness_px - thickness_px).abs() > 8)
}

#[cfg(target_os = "windows")]
pub fn set_appbar(
    hwnd_raw: isize,
    edge: AppBarEdge,
    mon_x: i32,
    mon_y: i32,
    mon_w: i32,
    mon_h: i32,
    thickness_px: i32,
) {
    use windows::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows::Win32::UI::Shell::{
        SHAppBarMessage, ABE_BOTTOM, ABE_LEFT, ABE_RIGHT, ABE_TOP, ABM_NEW, ABM_QUERYPOS,
        ABM_REMOVE, ABM_SETPOS, APPBARDATA,
    };
    use windows::Win32::UI::WindowsAndMessaging::WM_USER;

    let mut st = APPBAR_STATE.lock().unwrap_or_else(|e| e.into_inner());
    if st.registered
        && st.hwnd_raw == hwnd_raw
        && st.edge == edge
        && st.mon_x == mon_x
        && st.mon_y == mon_y
        && st.mon_w == mon_w
        && st.mon_h == mon_h
        && (st.thickness_px - thickness_px).abs() <= 2
    {
        return;
    }

    let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
    let was_taskbar_hidden = crate::win::taskbar::is_os_taskbar_actually_hidden();

    // Edge-case protection: if edge, monitor, hwnd, OR thickness changed significantly (e.g. Mini 76px <-> Full 310px),
    // cleanly ABM_REMOVE and re-register so Windows 10/11 ALWAYS reflows maximized apps immediately!
    let thickness_jumped = (st.thickness_px - thickness_px).abs() > 8;
    if st.registered
        && (st.edge != edge
            || st.mon_x != mon_x
            || st.mon_y != mon_y
            || st.hwnd_raw != hwnd_raw
            || thickness_jumped)
    {
        let mut old_abd = APPBARDATA {
            cbSize: std::mem::size_of::<APPBARDATA>() as u32,
            hWnd: HWND(st.hwnd_raw as *mut core::ffi::c_void),
            ..Default::default()
        };
        unsafe {
            let _ = SHAppBarMessage(ABM_REMOVE, &mut old_abd);
        }
        st.registered = false;
    }

    let u_edge = match edge {
        AppBarEdge::Top => ABE_TOP,
        AppBarEdge::Bottom => ABE_BOTTOM,
        AppBarEdge::Left => ABE_LEFT,
        AppBarEdge::Right => ABE_RIGHT,
    };

    let build_rect = || match edge {
        AppBarEdge::Top => RECT {
            left: mon_x,
            top: mon_y,
            right: mon_x + mon_w,
            bottom: mon_y + thickness_px,
        },
        AppBarEdge::Bottom => RECT {
            left: mon_x,
            top: mon_y + mon_h - thickness_px,
            right: mon_x + mon_w,
            bottom: mon_y + mon_h,
        },
        AppBarEdge::Left => RECT {
            left: mon_x,
            top: mon_y,
            right: mon_x + thickness_px,
            bottom: mon_y + mon_h,
        },
        AppBarEdge::Right => RECT {
            left: mon_x + mon_w - thickness_px,
            top: mon_y,
            right: mon_x + mon_w,
            bottom: mon_y + mon_h,
        },
    };

    let mut abd = APPBARDATA {
        cbSize: std::mem::size_of::<APPBARDATA>() as u32,
        hWnd: hwnd,
        uCallbackMessage: WM_USER + 101,
        uEdge: u_edge,
        rc: build_rect(),
        lParam: LPARAM(0),
    };

    unsafe {
        if !st.registered {
            let _ = SHAppBarMessage(ABM_NEW, &mut abd);
            st.registered = true;
            st.hwnd_raw = hwnd_raw;
        }
        let _ = SHAppBarMessage(ABM_QUERYPOS, &mut abd);
        // Preserve requested thickness on the target edge while letting Windows negotiate around Taskbar
        match edge {
            AppBarEdge::Top => {
                abd.rc.left = mon_x;
                abd.rc.right = mon_x + mon_w;
                abd.rc.bottom = abd.rc.top + thickness_px;
            }
            AppBarEdge::Bottom => {
                abd.rc.left = mon_x;
                abd.rc.right = mon_x + mon_w;
                abd.rc.top = abd.rc.bottom - thickness_px;
            }
            AppBarEdge::Left => {
                abd.rc.left = mon_x;
                abd.rc.right = mon_x + thickness_px;
            }
            AppBarEdge::Right => {
                abd.rc.right = mon_x + mon_w;
                abd.rc.left = mon_x + mon_w - thickness_px;
            }
        }
        let _ = SHAppBarMessage(ABM_SETPOS, &mut abd);
    }

    st.edge = edge;
    st.mon_x = mon_x;
    st.mon_y = mon_y;
    st.mon_w = mon_w;
    st.mon_h = mon_h;
    st.thickness_px = thickness_px;
    write_appbar_lock(hwnd_raw);

    let should_hide_tb = was_taskbar_hidden
        || crate::core::state::PINNED_BAR_ON.load(std::sync::atomic::Ordering::SeqCst)
        || crate::core::state::HIDE_TASKBAR_ONLY.load(std::sync::atomic::Ordering::SeqCst);
    if should_hide_tb {
        crate::win::taskbar::preserve_hidden_taskbar_now();
        std::thread::spawn(|| {
            std::thread::sleep(std::time::Duration::from_millis(90));
            crate::win::taskbar::preserve_hidden_taskbar_now();
            std::thread::sleep(std::time::Duration::from_millis(160));
            crate::win::taskbar::preserve_hidden_taskbar_now();
        });
    }
}

#[cfg(not(target_os = "windows"))]
pub fn set_appbar(
    _hwnd_raw: isize,
    _edge: AppBarEdge,
    _mon_x: i32,
    _mon_y: i32,
    _mon_w: i32,
    _mon_h: i32,
    _thickness_px: i32,
) {
}

#[cfg(target_os = "windows")]
pub fn remove_appbar() {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::{SHAppBarMessage, ABM_REMOVE, APPBARDATA};

    let mut st = APPBAR_STATE.lock().unwrap_or_else(|e| e.into_inner());
    if !st.registered || st.hwnd_raw == 0 {
        return;
    }
    let was_taskbar_hidden = crate::win::taskbar::is_os_taskbar_actually_hidden();
    let mut abd = APPBARDATA {
        cbSize: std::mem::size_of::<APPBARDATA>() as u32,
        hWnd: HWND(st.hwnd_raw as *mut core::ffi::c_void),
        ..Default::default()
    };
    unsafe {
        let _ = SHAppBarMessage(ABM_REMOVE, &mut abd);
    }
    st.registered = false;
    st.hwnd_raw = 0;
    clear_appbar_lock();

    let should_hide_tb = was_taskbar_hidden
        || crate::core::state::PINNED_BAR_ON.load(std::sync::atomic::Ordering::SeqCst)
        || crate::core::state::HIDE_TASKBAR_ONLY.load(std::sync::atomic::Ordering::SeqCst);
    if should_hide_tb {
        crate::win::taskbar::preserve_hidden_taskbar_now();
        std::thread::spawn(|| {
            std::thread::sleep(std::time::Duration::from_millis(90));
            crate::win::taskbar::preserve_hidden_taskbar_now();
            std::thread::sleep(std::time::Duration::from_millis(160));
            crate::win::taskbar::preserve_hidden_taskbar_now();
        });
    }
}

#[cfg(not(target_os = "windows"))]
pub fn remove_appbar() {}
