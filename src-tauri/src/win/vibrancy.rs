use serde::Deserialize;
use tauri::WebviewWindow;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HitRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub r: i32,
}

#[cfg(target_os = "windows")]
pub(crate) fn is_windows_11() -> bool {
    // Check build number via RtlGetVersion (accurate, never lied to by manifest)
    #[repr(C)]
    struct OsVersionInfoExW {
        dw_os_version_info_size: u32,
        dw_major_version: u32,
        dw_minor_version: u32,
        dw_build_number: u32,
        dw_platform_id: u32,
        sz_csd_version: [u16; 128],
        w_service_pack_major: u16,
        w_service_pack_minor: u16,
        w_suite_mask: u16,
        w_product_type: u8,
        w_reserved: u8,
    }

    type FnRtlGetVersion = unsafe extern "system" fn(*mut OsVersionInfoExW) -> i32;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleA(lp_module_name: *const u8) -> *mut core::ffi::c_void;
        fn GetProcAddress(
            h_module: *mut core::ffi::c_void,
            lp_proc_name: *const u8,
        ) -> *mut core::ffi::c_void;
    }

    unsafe {
        let hmod = GetModuleHandleA(b"ntdll.dll\0".as_ptr());
        if !hmod.is_null() {
            let proc = GetProcAddress(hmod, b"RtlGetVersion\0".as_ptr());
            if !proc.is_null() {
                let rtl_get_version: FnRtlGetVersion = std::mem::transmute(proc);
                let mut info: OsVersionInfoExW = std::mem::zeroed();
                info.dw_os_version_info_size = std::mem::size_of::<OsVersionInfoExW>() as u32;
                if rtl_get_version(&mut info) == 0 {
                    return info.dw_major_version >= 10 && info.dw_build_number >= 22000;
                }
            }
        }
    }
    false
}

#[cfg(target_os = "windows")]
fn install_frameless_subclass(hwnd: windows::Win32::Foundation::HWND) {
    use std::collections::HashSet;
    use std::sync::{Mutex, OnceLock};
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};

    const SUBCLASS_ID: usize = 0x4153_4B01;
    const WM_NCDESTROY: u32 = 0x0082;
    const WM_NCCALCSIZE: u32 = 0x0083;
    const WM_NCPAINT: u32 = 0x0085;
    const WM_NCACTIVATE: u32 = 0x0086;
    const WM_SYSCOMMAND: u32 = 0x0112;
    const SC_KEYMENU: usize = 0xF100;

    static INSTALLED: OnceLock<Mutex<HashSet<isize>>> = OnceLock::new();
    fn registry() -> &'static Mutex<HashSet<isize>> {
        INSTALLED.get_or_init(|| Mutex::new(HashSet::new()))
    }

    unsafe extern "system" fn proc_fn(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        uid: usize,
        _ref_data: usize,
    ) -> LRESULT {
        match msg {
            WM_NCPAINT => LRESULT(0),
            WM_NCACTIVATE => LRESULT(1),
            WM_NCCALCSIZE if wparam.0 != 0 => LRESULT(0),
            // Prevent Alt key release from activating a hidden menu bar on frameless windows
            WM_SYSCOMMAND if (wparam.0 & 0xFFF0) == SC_KEYMENU => LRESULT(0),
            WM_NCDESTROY => {
                if let Ok(mut set) = registry().lock() {
                    set.remove(&(hwnd.0 as isize));
                }
                let _ = RemoveWindowSubclass(hwnd, Some(proc_fn), uid);
                DefSubclassProc(hwnd, msg, wparam, lparam)
            }
            _ => DefSubclassProc(hwnd, msg, wparam, lparam),
        }
    }

    let key = hwnd.0 as isize;
    if let Ok(mut set) = registry().lock() {
        if !set.insert(key) {
            return;
        }
    }
    unsafe {
        if !SetWindowSubclass(hwnd, Some(proc_fn), SUBCLASS_ID, 0).as_bool() {
            if let Ok(mut set) = registry().lock() {
                set.remove(&key);
            }
        }
    }
}

#[cfg(target_os = "windows")]
pub fn strip_native_caption_buttons(window: &WebviewWindow, keep_thickframe: bool) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_TRANSITIONS_FORCEDISABLED,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongW, SetWindowLongW, SetWindowPos, GWL_EXSTYLE, GWL_STYLE, SWP_FRAMECHANGED,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WS_BORDER, WS_CAPTION,
        WS_DLGFRAME, WS_EX_CLIENTEDGE, WS_EX_DLGMODALFRAME, WS_EX_WINDOWEDGE, WS_MAXIMIZEBOX,
        WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
    };

    if let Ok(raw_hwnd) = window.hwnd() {
        let hwnd = HWND(raw_hwnd.0);
        install_frameless_subclass(hwnd);
        unsafe {
            let style = GetWindowLongW(hwnd, GWL_STYLE);
            let mut mask = (WS_CAPTION.0
                | WS_SYSMENU.0
                | WS_MINIMIZEBOX.0
                | WS_MAXIMIZEBOX.0
                | WS_BORDER.0
                | WS_DLGFRAME.0) as i32;
            if !keep_thickframe {
                mask |= WS_THICKFRAME.0 as i32;
            }
            // Setting WS_POPUP prevents Windows 10/11 DWM from treating a frameless window as
            // WS_OVERLAPPED with a 24px non-client caption strip at y=0.
            let next = (style & !mask) | (WS_POPUP.0 as i32);
            if next != style {
                SetWindowLongW(hwnd, GWL_STYLE, next);
            }

            let ex = GetWindowLongW(hwnd, GWL_EXSTYLE);
            let ex_mask =
                (WS_EX_DLGMODALFRAME.0 | WS_EX_WINDOWEDGE.0 | WS_EX_CLIENTEDGE.0) as i32;
            let next_ex = ex & !ex_mask;
            if next_ex != ex {
                SetWindowLongW(hwnd, GWL_EXSTYLE, next_ex);
            }

            if next != style || next_ex != ex {
                let _ = SetWindowPos(
                    hwnd,
                    None,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
                );
            }
            let disable: i32 = 1;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_TRANSITIONS_FORCEDISABLED,
                &disable as *const i32 as *const _,
                std::mem::size_of::<i32>() as u32,
            );
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn strip_native_caption_buttons(_window: &WebviewWindow, _keep_thickframe: bool) {}

#[cfg(target_os = "windows")]
pub fn configure_overlay_window(window: &WebviewWindow, no_activate: bool) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_TRANSITIONS_FORCEDISABLED,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongW, SetWindowLongW, SetWindowPos, GWL_EXSTYLE, SWP_FRAMECHANGED,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WS_EX_APPWINDOW, WS_EX_NOACTIVATE,
        WS_EX_TOOLWINDOW,
    };

    if let Ok(raw_hwnd) = window.hwnd() {
        let hwnd = HWND(raw_hwnd.0);
        install_frameless_subclass(hwnd);
        unsafe {
            let ex = GetWindowLongW(hwnd, GWL_EXSTYLE);
            let mut next = (ex | WS_EX_TOOLWINDOW.0 as i32) & !(WS_EX_APPWINDOW.0 as i32);
            if no_activate {
                next |= WS_EX_NOACTIVATE.0 as i32;
            } else {
                next &= !(WS_EX_NOACTIVATE.0 as i32);
            }
            SetWindowLongW(hwnd, GWL_EXSTYLE, next);
            let _ = SetWindowPos(
                hwnd,
                None,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );

            // Disable slow OS popup open/close fade transitions
            let disable: i32 = 1;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_TRANSITIONS_FORCEDISABLED,
                &disable as *const i32 as *const _,
                std::mem::size_of::<i32>() as u32,
            );
        }
    }
    strip_native_caption_buttons(window, false);
}

#[cfg(not(target_os = "windows"))]
pub fn configure_overlay_window(_window: &WebviewWindow, _no_activate: bool) {}

#[cfg(target_os = "windows")]
pub fn apply_dwm_theme(window: &WebviewWindow, is_light: bool) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWINDOWATTRIBUTE,
    };

    if let Ok(raw_hwnd) = window.hwnd() {
        let hwnd = HWND(raw_hwnd.0);
        let dark: i32 = if is_light { 0 } else { 1 };
        unsafe {
            // Win10 20H1+ / Win11 uses attribute 20; fallback to 19 for older Win10 1809–1909
            if DwmSetWindowAttribute(
                hwnd,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                &dark as *const i32 as *const _,
                std::mem::size_of::<i32>() as u32,
            )
            .is_err()
            {
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWINDOWATTRIBUTE(19),
                    &dark as *const i32 as *const _,
                    std::mem::size_of::<i32>() as u32,
                );
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn apply_dwm_theme(_window: &WebviewWindow, _is_light: bool) {}

/// Applies genuine Windows 10 (1803+) & Windows 11 Acrylic glass blur behind popup windows
/// using `SetWindowCompositionAttribute(ACCENT_ENABLE_ACRYLICBLURBEHIND)` + Win11 `DWMWCP_ROUND`.
/// Intentionally avoids `DwmExtendFrameIntoClientArea(-1)` / `DWMWA_SYSTEMBACKDROP_TYPE` so
/// Windows 11 24H2 NEVER draws ghost native `— □ ×` caption buttons over frameless popups!
#[cfg(target_os = "windows")]
pub fn apply_acrylic_backdrop(window: &WebviewWindow, enabled: bool, is_light: bool) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWCP_ROUND, DWMWA_WINDOW_CORNER_PREFERENCE,
    };

    #[repr(C)]
    struct AccentPolicy {
        accent_state: u32,
        accent_flags: u32,
        gradient_color: u32,
        animation_id: u32,
    }

    #[repr(C)]
    struct WindowCompositionAttribData {
        attrib: u32,
        pv_data: *mut core::ffi::c_void,
        cb_data: usize,
    }

    type FnSetWca = unsafe extern "system" fn(HWND, *mut WindowCompositionAttribData) -> i32;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleA(lp_module_name: *const u8) -> *mut core::ffi::c_void;
        fn GetProcAddress(
            h_module: *mut core::ffi::c_void,
            lp_proc_name: *const u8,
        ) -> *mut core::ffi::c_void;
    }

    const WCA_ACCENT_POLICY: u32 = 19;
    const ACCENT_DISABLED: u32 = 0;
    const ACCENT_ENABLE_BLURBEHIND: u32 = 3;
    const ACCENT_ENABLE_ACRYLICBLURBEHIND: u32 = 4;

    let Ok(raw_hwnd) = window.hwnd() else {
        return;
    };
    strip_native_caption_buttons(window, false);
    let hwnd = HWND(raw_hwnd.0);
    // Light translucent tint (0x26 = ~15% opacity) so live blurred desktop wallpaper shines clearly.
    // On Windows 10, use smooth ACCENT_ENABLE_BLURBEHIND (state 3) to avoid Win10 DWM Acrylic resize/move stutter.
    let tint_abgr: u32 = if is_light { 0x38_F4_F7_FC } else { 0x26_12_16_1E };
    let win11 = is_windows_11();
    let mut policy = if enabled {
        AccentPolicy {
            accent_state: if win11 {
                ACCENT_ENABLE_ACRYLICBLURBEHIND
            } else {
                ACCENT_ENABLE_BLURBEHIND
            },
            accent_flags: 2,
            gradient_color: tint_abgr,
            animation_id: 0,
        }
    } else {
        AccentPolicy {
            accent_state: ACCENT_DISABLED,
            accent_flags: 0,
            gradient_color: 0,
            animation_id: 0,
        }
    };

    let mut data = WindowCompositionAttribData {
        attrib: WCA_ACCENT_POLICY,
        pv_data: &mut policy as *mut AccentPolicy as *mut core::ffi::c_void,
        cb_data: std::mem::size_of::<AccentPolicy>(),
    };

    unsafe {
        let hmod = GetModuleHandleA(b"user32.dll\0".as_ptr());
        if !hmod.is_null() {
            let proc = GetProcAddress(hmod, b"SetWindowCompositionAttribute\0".as_ptr());
            if !proc.is_null() {
                let func: FnSetWca = std::mem::transmute(proc);
                let _ = func(hwnd, &mut data);
            }
        }
        if enabled && is_windows_11() {
            let corner = DWMWCP_ROUND;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &corner as *const _ as *const _,
                std::mem::size_of_val(&corner) as u32,
            );
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn apply_acrylic_backdrop(_window: &WebviewWindow, _enabled: bool, _is_light: bool) {}

/// Applies real Windows 10/11 OS Acrylic Blur directly behind the Dock pills (clipped cleanly
/// to the exact rounded pills / maximized bar by `SetWindowRgn`, without setting `DWMWCP_ROUND`).
#[cfg(target_os = "windows")]
pub fn apply_acrylic_backdrop_dock(window: &WebviewWindow, enabled: bool, is_light: bool) {
    use windows::Win32::Foundation::HWND;

    #[repr(C)]
    struct AccentPolicy {
        accent_state: u32,
        accent_flags: u32,
        gradient_color: u32,
        animation_id: u32,
    }

    #[repr(C)]
    struct WindowCompositionAttribData {
        attrib: u32,
        pv_data: *mut core::ffi::c_void,
        cb_data: usize,
    }

    type FnSetWca = unsafe extern "system" fn(HWND, *mut WindowCompositionAttribData) -> i32;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleA(lp_module_name: *const u8) -> *mut core::ffi::c_void;
        fn GetProcAddress(
            h_module: *mut core::ffi::c_void,
            lp_proc_name: *const u8,
        ) -> *mut core::ffi::c_void;
    }

    const WCA_ACCENT_POLICY: u32 = 19;
    const ACCENT_DISABLED: u32 = 0;
    const ACCENT_ENABLE_ACRYLICBLURBEHIND: u32 = 4;

    let Ok(raw_hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = HWND(raw_hwnd.0);
    // Ultra-light base tint (0x08 ~3% opacity) so CSS `--p2-bg-rgb` & `--p2-alpha` control exact color & transparency
    let tint_abgr: u32 = if is_light { 0x10_F4_F7_FC } else { 0x08_12_16_1E };
    let mut policy = if enabled {
        AccentPolicy {
            accent_state: ACCENT_ENABLE_ACRYLICBLURBEHIND,
            accent_flags: 2,
            gradient_color: tint_abgr,
            animation_id: 0,
        }
    } else {
        AccentPolicy {
            accent_state: ACCENT_DISABLED,
            accent_flags: 0,
            gradient_color: 0,
            animation_id: 0,
        }
    };

    let mut data = WindowCompositionAttribData {
        attrib: WCA_ACCENT_POLICY,
        pv_data: &mut policy as *mut AccentPolicy as *mut core::ffi::c_void,
        cb_data: std::mem::size_of::<AccentPolicy>(),
    };

    unsafe {
        let hmod = GetModuleHandleA(b"user32.dll\0".as_ptr());
        if !hmod.is_null() {
            let proc = GetProcAddress(hmod, b"SetWindowCompositionAttribute\0".as_ptr());
            if !proc.is_null() {
                let func: FnSetWca = std::mem::transmute(proc);
                let _ = func(hwnd, &mut data);
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn apply_acrylic_backdrop_dock(_window: &WebviewWindow, _enabled: bool, _is_light: bool) {}

/// On Windows 10 (which lacks `DWMWA_WINDOW_CORNER_PREFERENCE`), clips popup HWNDs to a crisp
/// rounded rectangle so Acrylic blur never shows sharp square corner artifacts.
/// On Windows 11, native `DWMWCP_ROUND` handles anti-aliased rounding automatically.
#[cfg(target_os = "windows")]
pub fn apply_rounded_rgn_win10(window: &WebviewWindow, phys_w: u32, phys_h: u32, radius_px: i32) {
    if is_windows_11() {
        return;
    }
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Gdi::{CreateRoundRectRgn, SetWindowRgn};

    let Ok(raw_hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = HWND(raw_hwnd.0);
    unsafe {
        let rgn = CreateRoundRectRgn(0, 0, phys_w as i32 + 1, phys_h as i32 + 1, radius_px * 2, radius_px * 2);
        if !rgn.is_invalid() {
            // SetWindowRgn takes ownership of rgn on success; pass bRedraw=false to avoid Win10 GDI grey flash
            let _ = SetWindowRgn(hwnd, rgn, false);
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn apply_rounded_rgn_win10(_window: &WebviewWindow, _phys_w: u32, _phys_h: u32, _radius_px: i32) {}

/// Shapes the Dock HWND to the exact union of its floating pill rects using standard Win32 GDI
/// `SetWindowRgn` + `CombineRgn(RGN_OR)`. Empty gaps between the 3 pills become 100% OS-level
/// click-through on BOTH Windows 10 and Windows 11 — zero hooks, zero polling, Anti-Cheat safe.
#[cfg(target_os = "windows")]
pub fn set_window_hit_regions(window: &WebviewWindow, rects: &[HitRect]) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Gdi::{
        CombineRgn, CreateRectRgn, CreateRoundRectRgn, DeleteObject, SetWindowRgn, HRGN, RGN_OR,
    };

    let Ok(raw_hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = HWND(raw_hwnd.0);

    unsafe {
        if rects.is_empty() {
            let _ = SetWindowRgn(hwnd, HRGN::default(), false);
            return;
        }
        let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
        let combined = CreateRectRgn(0, 0, 0, 0);
        if combined.is_invalid() {
            return;
        }
        for rc in rects {
            let x1 = (rc.x as f64 * scale).floor() as i32;
            let y1 = (rc.y as f64 * scale).floor() as i32;
            let x2 = ((rc.x + rc.w) as f64 * scale).ceil() as i32;
            let y2 = ((rc.y + rc.h) as f64 * scale).ceil() as i32;
            let rad = (rc.r as f64 * scale).round() as i32;
            let part = if rad > 0 {
                CreateRoundRectRgn(x1, y1, x2 + 1, y2 + 1, rad * 2, rad * 2)
            } else {
                CreateRectRgn(x1, y1, x2, y2)
            };
            if !part.is_invalid() {
                let _ = CombineRgn(combined, combined, part, RGN_OR);
                let _ = DeleteObject(part);
            }
        }
        let _ = SetWindowRgn(hwnd, combined, false);
    }
}

#[cfg(not(target_os = "windows"))]
pub fn set_window_hit_regions(_window: &WebviewWindow, _rects: &[HitRect]) {}
