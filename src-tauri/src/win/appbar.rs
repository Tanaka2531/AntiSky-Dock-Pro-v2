use std::sync::Mutex;

#[derive(Default, PartialEq, Eq)]
struct AppBarState {
    registered: bool,
    hwnd_raw: isize,
    edge_top: bool,
    mon_x: i32,
    mon_y: i32,
    mon_w: i32,
    mon_h: i32,
    height_px: i32,
}

static APPBAR_STATE: Mutex<AppBarState> = Mutex::new(AppBarState {
    registered: false,
    hwnd_raw: 0,
    edge_top: false,
    mon_x: 0,
    mon_y: 0,
    mon_w: 0,
    mon_h: 0,
    height_px: 0,
});

#[cfg(target_os = "windows")]
pub fn set_appbar(
    hwnd_raw: isize,
    edge_top: bool,
    mon_x: i32,
    mon_y: i32,
    mon_w: i32,
    mon_h: i32,
    height_px: i32,
) {
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::UI::Shell::{
        SHAppBarMessage, ABE_BOTTOM, ABE_TOP, ABM_NEW, ABM_QUERYPOS, ABM_SETPOS, APPBARDATA,
    };
    use windows::Win32::UI::WindowsAndMessaging::WM_USER;

    let mut st = APPBAR_STATE.lock().unwrap();
    // Skip redundant SHAppBarMessage calls — calling ABM_SETPOS repeatedly freezes the desktop!
    if st.registered
        && st.hwnd_raw == hwnd_raw
        && st.edge_top == edge_top
        && st.mon_x == mon_x
        && st.mon_y == mon_y
        && st.mon_w == mon_w
        && st.mon_h == mon_h
        && (st.height_px - height_px).abs() <= 2
    {
        return;
    }

    let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);

    let mut abd = APPBARDATA {
        cbSize: std::mem::size_of::<APPBARDATA>() as u32,
        hWnd: hwnd,
        uCallbackMessage: WM_USER + 101,
        uEdge: if edge_top { ABE_TOP } else { ABE_BOTTOM },
        rc: RECT {
            left: mon_x,
            top: if edge_top {
                mon_y
            } else {
                mon_y + mon_h - height_px
            },
            right: mon_x + mon_w,
            bottom: if edge_top {
                mon_y + height_px
            } else {
                mon_y + mon_h
            },
        },
        lParam: windows::Win32::Foundation::LPARAM(0),
    };

    unsafe {
        if !st.registered || st.hwnd_raw != hwnd_raw {
            let _ = SHAppBarMessage(ABM_NEW, &mut abd);
            st.registered = true;
            st.hwnd_raw = hwnd_raw;
        }
        let _ = SHAppBarMessage(ABM_QUERYPOS, &mut abd);
        // Pin directly to monitor edge so we don't stack on top of hidden Shell_TrayWnd
        abd.rc.left = mon_x;
        abd.rc.right = mon_x + mon_w;
        if edge_top {
            abd.rc.top = mon_y;
            abd.rc.bottom = mon_y + height_px;
        } else {
            abd.rc.bottom = mon_y + mon_h;
            abd.rc.top = mon_y + mon_h - height_px;
        }
        let _ = SHAppBarMessage(ABM_SETPOS, &mut abd);
    }

    st.edge_top = edge_top;
    st.mon_x = mon_x;
    st.mon_y = mon_y;
    st.mon_w = mon_w;
    st.mon_h = mon_h;
    st.height_px = height_px;
}

#[cfg(not(target_os = "windows"))]
pub fn set_appbar(
    _hwnd_raw: isize,
    _edge_top: bool,
    _mon_x: i32,
    _mon_y: i32,
    _mon_w: i32,
    _mon_h: i32,
    _height_px: i32,
) {
}

#[cfg(target_os = "windows")]
pub fn remove_appbar() {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::{SHAppBarMessage, ABM_REMOVE, APPBARDATA};

    let mut st = APPBAR_STATE.lock().unwrap();
    if !st.registered || st.hwnd_raw == 0 {
        return;
    }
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
}

#[cfg(not(target_os = "windows"))]
pub fn remove_appbar() {}
