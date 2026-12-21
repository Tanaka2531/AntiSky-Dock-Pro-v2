//! Pure user-mode, Anti-Cheat safe Windows System Tray host (inspired by glzr-io/zebar & ManagedShell).
//! Zero DLL injection, zero kernel drivers, zero process memory reading:
//! - Creates a hidden `Shell_TrayWnd` message window to receive standard `WM_COPYDATA` (`Shell_NotifyIcon`) updates.
//! - Forwards every `WM_COPYDATA` message intact to the real `explorer.exe` `Shell_TrayWnd` so Windows Taskbar stays 100% intact.
//! - Extracts `HICON` -> PNG Data URL (with `.exe` icon cache fallback) and sends standard Win32 callback messages on left/right click.

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayIconEntry {
    pub id: String,
    pub hwnd: isize,
    pub uid: u32,
    pub callback_msg: u32,
    pub version: u32,
    pub tooltip: String,
    pub process_name: String,
    pub icon_data_url: Option<String>,
}

static TRAY_STARTED: AtomicBool = AtomicBool::new(false);
static REAL_EXPLORER_TRAY: AtomicIsize = AtomicIsize::new(0);
static OUR_TRAY_HOST: AtomicIsize = AtomicIsize::new(0);
static TRAY_ICONS: OnceLock<Mutex<Vec<TrayIconEntry>>> = OnceLock::new();
static TRAY_APP: OnceLock<tauri::AppHandle> = OnceLock::new();
static LAST_TRAY_EMIT_MS: AtomicU64 = AtomicU64::new(0);

fn notify_tray_changed() {
    use tauri::Emitter;
    let Some(app) = TRAY_APP.get() else {
        return;
    };
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let prev = LAST_TRAY_EMIT_MS.load(Ordering::Relaxed);
    if now_ms.saturating_sub(prev) < 250 {
        return;
    }
    if LAST_TRAY_EMIT_MS
        .compare_exchange(prev, now_ms, Ordering::SeqCst, Ordering::Relaxed)
        .is_ok()
    {
        let _ = app.emit("systray:changed", ());
    }
}

fn tray_icons() -> &'static Mutex<Vec<TrayIconEntry>> {
    TRAY_ICONS.get_or_init(|| Mutex::new(Vec::new()))
}

#[cfg(target_os = "windows")]
mod imp {
    use super::*;
    use crate::win::windows_tracker::{extract_icon_data_url, hicon_to_png_data_url};
    use windows::core::{w, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, LRESULT, POINT, WPARAM};
    use windows::Win32::System::DataExchange::COPYDATASTRUCT;
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        AllowSetForegroundWindow, ChangeWindowMessageFilterEx, CreateWindowExW, DefWindowProcW,
        DispatchMessageW, FindWindowExW, FindWindowW, GetCursorPos, GetMessageW,
        GetWindowThreadProcessId, IsWindow, PostMessageW, RegisterClassW, RegisterWindowMessageW,
        SendMessageTimeoutW, SendNotifyMessageW, SetForegroundWindow, SetWindowPos,
        TranslateMessage, ASFW_ANY, HICON, HWND_BROADCAST, HWND_TOPMOST, MSG, MSGFLT_ALLOW,
        SMTO_ABORTIFHUNG, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, WM_CONTEXTMENU, WM_COPYDATA,
        WM_LBUTTONDBLCLK, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_NULL, WM_RBUTTONDOWN, WM_RBUTTONUP,
        WNDCLASSW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
    };

    const SH_TRAY_SIGNATURE: u32 = 0x34753423;
    const NIM_ADD: u32 = 0;
    const NIM_MODIFY: u32 = 1;
    const NIM_DELETE: u32 = 2;
    const NIM_SETVERSION: u32 = 4;

    const NIF_MESSAGE: u32 = 0x00000001;
    const NIF_ICON: u32 = 0x00000002;
    const NIF_TIP: u32 = 0x00000004;
    const NIF_STATE: u32 = 0x00000008;
    const NIS_HIDDEN: u32 = 0x00000001;

    /// Wire layout of `NOTIFYICONDATA` inside `WM_COPYDATA` (always 32-bit handle slots on both x86 & x64 Windows!).
    #[repr(C, packed)]
    #[derive(Clone, Copy)]
    struct WireNotifyIconData {
        cb_size: u32,
        hwnd: u32,
        uid: u32,
        u_flags: u32,
        u_callback_message: u32,
        h_icon: u32,
        sz_tip: [u16; 128],
        dw_state: u32,
        dw_state_mask: u32,
        sz_info: [u16; 256],
        u_version: u32,
        sz_info_title: [u16; 64],
        dw_info_flags: u32,
        guid_item: [u8; 16],
        h_balloon_icon: u32,
    }

    #[repr(C, packed)]
    #[derive(Clone, Copy)]
    struct ShellTrayDataHeader {
        signature: u32,
        message: u32,
    }

    fn process_path_for_hwnd(hwnd: HWND) -> Option<String> {
        unsafe {
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid == 0 {
                return None;
            }
            let hproc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut buf = [0u16; 520];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(
                hproc,
                PROCESS_NAME_WIN32,
                PWSTR(buf.as_mut_ptr()),
                &mut len,
            )
            .is_ok();
            let _ = CloseHandle(hproc);
            if ok && len > 0 {
                Some(String::from_utf16_lossy(&buf[..len as usize]))
            } else {
                None
            }
        }
    }

    fn find_real_explorer_tray() -> isize {
        unsafe {
            let mut cur = HWND(std::ptr::null_mut());
            let self_pid = std::process::id();
            for _ in 0..16 {
                let Ok(next) = FindWindowExW(None, cur, w!("Shell_TrayWnd"), None) else {
                    break;
                };
                if next.0.is_null() {
                    break;
                }
                let mut pid: u32 = 0;
                GetWindowThreadProcessId(next, Some(&mut pid));
                if pid != 0 && pid != self_pid {
                    if let Some(p) = process_path_for_hwnd(next) {
                        if p.to_ascii_lowercase().ends_with("\\explorer.exe") {
                            return next.0 as isize;
                        }
                    }
                }
                cur = next;
            }
        }
        0
    }

    fn utf16_cstr(slice: &[u16]) -> String {
        let len = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
        String::from_utf16_lossy(&slice[..len]).trim().to_string()
    }

    fn handle_tray_copydata(cds: &COPYDATASTRUCT) {
        if cds.dwData != 1 || cds.lpData.is_null() {
            return;
        }
        let min_needed = std::mem::size_of::<ShellTrayDataHeader>() + 24;
        if (cds.cbData as usize) < min_needed {
            return;
        }

        let header = unsafe { *(cds.lpData as *const ShellTrayDataHeader) };
        if header.signature != SH_TRAY_SIGNATURE {
            return;
        }

        let nid_ptr = unsafe { (cds.lpData as *const u8).add(std::mem::size_of::<ShellTrayDataHeader>()) };
        let avail = (cds.cbData as usize).saturating_sub(std::mem::size_of::<ShellTrayDataHeader>());

        // Copy available bytes into a zero-initialized WireNotifyIconData so older smaller structs are 100% safe
        let mut nid = unsafe { std::mem::zeroed::<WireNotifyIconData>() };
        let copy_len = avail.min(std::mem::size_of::<WireNotifyIconData>());
        unsafe {
            std::ptr::copy_nonoverlapping(
                nid_ptr,
                &mut nid as *mut WireNotifyIconData as *mut u8,
                copy_len,
            );
        }

        let target_hwnd = nid.hwnd as u32 as usize as isize;
        if target_hwnd == 0 {
            return;
        }
        let uid = nid.uid;
        let flags = nid.u_flags;
        let cb_msg = nid.u_callback_message;
        let h_icon_raw = nid.h_icon as u32 as usize as isize;
        let key = format!("{target_hwnd}:{uid}");

        // Skip our own dock tray icon so it doesn't duplicate inside itself
        unsafe {
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(HWND(target_hwnd as *mut _), Some(&mut pid));
            if pid == std::process::id() {
                return;
            }
        }

        if header.message == NIM_DELETE {
            let mut removed = false;
            if let Ok(mut list) = tray_icons().lock() {
                let before = list.len();
                list.retain(|it| it.id != key);
                removed = list.len() != before;
            }
            if removed {
                notify_tray_changed();
            }
            return;
        }

        if header.message == NIM_SETVERSION {
            let ver = nid.u_version;
            if let Ok(mut list) = tray_icons().lock() {
                if let Some(existing) = list.iter_mut().find(|it| it.id == key) {
                    existing.version = ver;
                }
            }
            return;
        }

        if header.message != NIM_ADD && header.message != NIM_MODIFY {
            return;
        }

        if (flags & NIF_STATE) != 0 && (nid.dw_state_mask & NIS_HIDDEN) != 0 && (nid.dw_state & NIS_HIDDEN) != 0 {
            let mut removed = false;
            if let Ok(mut list) = tray_icons().lock() {
                let before = list.len();
                list.retain(|it| it.id != key);
                removed = list.len() != before;
            }
            if removed {
                notify_tray_changed();
            }
            return;
        }

        let tip_text = if (flags & NIF_TIP) != 0 {
            let tip_copy = nid.sz_tip;
            utf16_cstr(&tip_copy)
        } else {
            String::new()
        };

        let proc_path = process_path_for_hwnd(HWND(target_hwnd as *mut _));
        let proc_name = proc_path
            .as_deref()
            .and_then(|p| std::path::Path::new(p).file_stem())
            .and_then(|s| s.to_str())
            .unwrap_or("App")
            .to_string();

        // Keep real live HICON for:
        // 1) Dynamic status tray apps (IME V/E indicators, hardware monitors)
        // 2) Windows host processes (explorer, rundll32, svchost, securityhealthsystray, etc.)
        //    so they NEVER get replaced by a generic Windows Explorer folder icon!
        // For standalone third-party apps (Google Drive, Discord, Steam, Zalo, FxSound, etc.),
        // prefer the crisp 128x128 HD .exe icon so tray icons stay razor-sharp at any DPI!
        let proc_lower = proc_name.to_ascii_lowercase();
        let must_use_live_hicon = matches!(
            proc_lower.as_str(),
            "evkey64"
                | "evkey32"
                | "evkey"
                | "unikeynt"
                | "unikey"
                | "openkey64"
                | "openkey"
                | "hwinfo64"
                | "hwinfo32"
                | "msiafterburner"
                | "rtss"
                | "coretemp"
                | "explorer"
                | "rundll32"
                | "svchost"
                | "dllhost"
                | "sihost"
                | "shellexperiencehost"
                | "securityhealthsystray"
                | "applicationframehost"
                | "taskhostw"
                | "searchhost"
        );

        let extracted_icon = if must_use_live_hicon {
            if (flags & NIF_ICON) != 0 && h_icon_raw != 0 {
                hicon_to_png_data_url(HICON(h_icon_raw as *mut _))
                    .or_else(|| proc_path.as_deref().and_then(extract_icon_data_url))
            } else {
                None
            }
        } else {
            proc_path
                .as_deref()
                .and_then(extract_icon_data_url)
                .or_else(|| {
                    if (flags & NIF_ICON) != 0 && h_icon_raw != 0 {
                        hicon_to_png_data_url(HICON(h_icon_raw as *mut _))
                    } else {
                        None
                    }
                })
        };

        if let Ok(mut list) = tray_icons().lock() {
            if let Some(existing) = list.iter_mut().find(|it| it.id == key) {
                if (flags & NIF_MESSAGE) != 0 && cb_msg != 0 {
                    existing.callback_msg = cb_msg;
                }
                if !tip_text.is_empty() {
                    existing.tooltip = tip_text;
                }
                if extracted_icon.is_some() {
                    existing.icon_data_url = extracted_icon;
                } else if existing.icon_data_url.is_none() {
                    existing.icon_data_url = proc_path.as_deref().and_then(extract_icon_data_url);
                }
            } else {
                let final_icon = extracted_icon
                    .or_else(|| proc_path.as_deref().and_then(extract_icon_data_url));
                let final_tip = if tip_text.is_empty() {
                    proc_name.clone()
                } else {
                    tip_text
                };
                list.push(TrayIconEntry {
                    id: key,
                    hwnd: target_hwnd,
                    uid,
                    callback_msg: cb_msg,
                    version: 0,
                    tooltip: final_tip,
                    process_name: proc_name,
                    icon_data_url: final_icon,
                });
            }
        }
        notify_tray_changed();
    }

    pub fn find_real_explorer_tray_hwnd() -> Option<HWND> {
        let mut raw = REAL_EXPLORER_TRAY.load(Ordering::Relaxed);
        if raw == 0 || unsafe { !IsWindow(HWND(raw as *mut _)).as_bool() } {
            raw = find_real_explorer_tray();
            if raw != 0 {
                REAL_EXPLORER_TRAY.store(raw, Ordering::SeqCst);
            }
        }
        (raw != 0).then(|| HWND(raw as *mut _))
    }

    unsafe extern "system" fn tray_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if msg == WM_COPYDATA && lparam.0 != 0 {
            let cds = &*(lparam.0 as *const COPYDATASTRUCT);
            if cds.dwData == 1 {
                handle_tray_copydata(cds);
            }

            // Forward intact to real Windows Explorer Shell_TrayWnd so native taskbar &
            // Shell_NotifyIconGetRect (dwData == 3, used by Electron/Zalo) return Explorer's real result!
            let mut real_hwnd = REAL_EXPLORER_TRAY.load(Ordering::Relaxed);
            if real_hwnd == 0 || !IsWindow(HWND(real_hwnd as *mut _)).as_bool() {
                real_hwnd = find_real_explorer_tray();
                REAL_EXPLORER_TRAY.store(real_hwnd, Ordering::SeqCst);
            }
            if real_hwnd != 0 && real_hwnd != hwnd.0 as isize {
                let mut res: usize = 0;
                if SendMessageTimeoutW(
                    HWND(real_hwnd as *mut _),
                    WM_COPYDATA,
                    wparam,
                    lparam,
                    SMTO_ABORTIFHUNG,
                    80,
                    Some(&mut res),
                )
                .0 != 0
                {
                    return LRESULT(res as isize);
                }
            }
            return LRESULT(1);
        }
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    pub fn start_systray_host_once(app: tauri::AppHandle) {
        let _ = TRAY_APP.set(app);
        if TRAY_STARTED.swap(true, Ordering::SeqCst) {
            return;
        }
        std::thread::Builder::new()
            .name("worker-systray".into())
            .spawn(move || unsafe {
                let real = find_real_explorer_tray();
                REAL_EXPLORER_TRAY.store(real, Ordering::SeqCst);

                let class_name = w!("Shell_TrayWnd");
                let wc = WNDCLASSW {
                    lpfnWndProc: Some(tray_wnd_proc),
                    lpszClassName: class_name,
                    ..Default::default()
                };
                let _ = RegisterClassW(&wc);

                // CRITICAL (glzr-io/zebar & ManagedShell technique):
                // Must be WS_EX_TOPMOST + HWND_TOPMOST so FindWindowW("Shell_TrayWnd") hits our
                // invisible 0x0 host BEFORE explorer.exe's Shell_TrayWnd (which is also TOPMOST),
                // then we forward every WM_COPYDATA intact to explorer.exe!
                let Ok(hwnd) = CreateWindowExW(
                    WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                    class_name,
                    w!("antiSky Tray Host"),
                    WS_POPUP,
                    0,
                    0,
                    0,
                    0,
                    None,
                    None,
                    None,
                    None,
                ) else {
                    return;
                };
                if hwnd.0.is_null() {
                    return;
                }
                OUR_TRAY_HOST.store(hwnd.0 as isize, Ordering::SeqCst);
                let _ = ChangeWindowMessageFilterEx(hwnd, WM_COPYDATA, MSGFLT_ALLOW, None);
                let _ = SetWindowPos(
                    hwnd,
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );

                // Ask running apps to announce their tray icons cleanly (standard Windows TaskbarCreated broadcast)
                std::thread::spawn(move || {
                    for delay_ms in [300u64, 1500u64, 4000u64] {
                        std::thread::sleep(std::time::Duration::from_millis(delay_ms));
                        ensure_host_above_explorer_tray();
                        let tb_created = RegisterWindowMessageW(w!("TaskbarCreated"));
                        if tb_created != 0 {
                            let _ = SendNotifyMessageW(
                                HWND_BROADCAST,
                                tb_created,
                                WPARAM(0),
                                LPARAM(0),
                            );
                            let _ = PostMessageW(HWND_BROADCAST, tb_created, WPARAM(0), LPARAM(0));
                        }
                    }
                });

                let mut msg = MSG::default();
                while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            })
            .ok();
    }

    fn ensure_host_above_explorer_tray() {
        let our_raw = OUR_TRAY_HOST.load(Ordering::Relaxed);
        if our_raw == 0 {
            return;
        }
        unsafe {
            let our_hwnd = HWND(our_raw as *mut _);
            if !IsWindow(our_hwnd).as_bool() {
                return;
            }
            if let Ok(first) = FindWindowW(w!("Shell_TrayWnd"), None) {
                if first.0 as isize != our_raw {
                    let _ = SetWindowPos(
                        our_hwnd,
                        HWND_TOPMOST,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                    );
                }
            }
        }
    }

    pub fn list_tray_icons() -> Vec<TrayIconEntry> {
        ensure_host_above_explorer_tray();
        if let Ok(mut list) = tray_icons().lock() {
            // Prune windows belonging to exited processes
            list.retain(|it| unsafe { IsWindow(HWND(it.hwnd as *mut _)).as_bool() });
            return list.clone();
        }
        Vec::new()
    }

    pub fn refresh_tray_icons() {
        ensure_host_above_explorer_tray();
        unsafe {
            let tb_created = RegisterWindowMessageW(w!("TaskbarCreated"));
            if tb_created != 0 {
                let _ = SendNotifyMessageW(HWND_BROADCAST, tb_created, WPARAM(0), LPARAM(0));
                let _ = PostMessageW(HWND_BROADCAST, tb_created, WPARAM(0), LPARAM(0));
            }
        }
    }

    fn find_visible_top_window_for_pid(pid: u32) -> Option<HWND> {
        use windows::Win32::Foundation::{BOOL, RECT};
        use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
        use windows::Win32::UI::WindowsAndMessaging::{
            EnumWindows, GetWindowLongW, GetWindowRect, IsWindowVisible, GWL_EXSTYLE,
            WS_EX_TOOLWINDOW,
        };
        if pid == 0 {
            return None;
        }
        struct Ctx {
            pid: u32,
            found: isize,
        }
        unsafe extern "system" fn enum_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
            let ctx = &mut *(lparam.0 as *mut Ctx);
            if !IsWindowVisible(hwnd).as_bool() {
                return BOOL(1);
            }
            let mut wpid: u32 = 0;
            GetWindowThreadProcessId(hwnd, Some(&mut wpid));
            if wpid != ctx.pid {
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
            if GetWindowRect(hwnd, &mut rc).is_ok()
                && (rc.right - rc.left) > 40
                && (rc.bottom - rc.top) > 40
            {
                ctx.found = hwnd.0 as isize;
                return BOOL(0);
            }
            BOOL(1)
        }
        let mut ctx = Ctx { pid, found: 0 };
        unsafe {
            let _ = EnumWindows(Some(enum_cb), LPARAM(&mut ctx as *mut Ctx as isize));
        }
        (ctx.found != 0).then(|| HWND(ctx.found as *mut _))
    }

    pub fn invoke_tray_icon(
        hwnd_raw: isize,
        uid: u32,
        callback_msg: u32,
        version: u32,
        button: &str,
    ) -> Result<(), String> {
        use windows::Win32::UI::WindowsAndMessaging::{
            BringWindowToTop, IsIconic, ShowWindow, SW_RESTORE,
        };
        if hwnd_raw == 0 || callback_msg == 0 {
            return Err("Invalid tray target".into());
        }
        unsafe {
            let hwnd = HWND(hwnd_raw as *mut _);
            if !IsWindow(hwnd).as_bool() {
                return Err("Tray window closed".into());
            }
            let mut target_pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, Some(&mut target_pid));
            if target_pid != 0 {
                let _ = AllowSetForegroundWindow(target_pid);
            }
            let _ = AllowSetForegroundWindow(ASFW_ANY);

            let proc_lower = process_path_for_hwnd(hwnd)
                .as_deref()
                .and_then(|p| std::path::Path::new(p).file_stem())
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let is_single_click_app = matches!(
                proc_lower.as_str(),
                "evkey64"
                    | "evkey32"
                    | "evkey"
                    | "unikeynt"
                    | "unikey"
                    | "openkey64"
                    | "openkey"
                    | "explorer"
                    | "sndvolsso"
                    | "securityhealthsystray"
                    | "shellexperiencehost"
                    | "sihost"
                    | "rundll32"
            );

            let mut pt = POINT::default();
            let _ = GetCursorPos(&mut pt);
            let xy_wparam = WPARAM((pt.x as u16 as usize) | ((pt.y as u16 as usize) << 16));
            let is_v4 = version >= 4;

            let send_ev = |ev: u32| -> Result<(), String> {
                let res = if is_v4 {
                    let lp = LPARAM(((ev as u16 as usize) | ((uid as u16 as usize) << 16)) as isize);
                    PostMessageW(hwnd, callback_msg, xy_wparam, lp)
                } else {
                    PostMessageW(hwnd, callback_msg, WPARAM(uid as usize), LPARAM(ev as isize))
                };
                res.map_err(|_| {
                    "Không thể gửi thao tác (app có thể đang chạy quyền Admin / UIPI)".to_string()
                })
            };

            const NIN_SELECT: u32 = 0x0400;
            const WM_CANCELMODE: u32 = 0x001F;
            match button {
                "right" => {
                    let _ = SetForegroundWindow(hwnd);
                    send_ev(WM_RBUTTONDOWN)?;
                    send_ev(WM_RBUTTONUP)?;
                    if is_v4 {
                        let _ = send_ev(WM_CONTEXTMENU);
                    }
                    let _ = PostMessageW(hwnd, WM_NULL, WPARAM(0), LPARAM(0));
                }
                "double" => {
                    send_ev(WM_LBUTTONDBLCLK)?;
                    let _ = send_ev(WM_LBUTTONUP);
                    std::thread::sleep(std::time::Duration::from_millis(90));
                    if let Some(vis) = find_visible_top_window_for_pid(target_pid) {
                        if IsIconic(vis).as_bool() {
                            let _ = ShowWindow(vis, SW_RESTORE);
                        }
                        let _ = BringWindowToTop(vis);
                        let _ = SetForegroundWindow(vis);
                    }
                }
                _ => {
                    if is_v4 || is_single_click_app {
                        send_ev(WM_LBUTTONDOWN)?;
                        send_ev(WM_LBUTTONUP)?;
                        if is_v4 {
                            let _ = send_ev(NIN_SELECT);
                        }
                        std::thread::sleep(std::time::Duration::from_millis(90));
                    } else {
                        // Classic v0/v3 desktop apps (XAMPP Control Panel, Zalo, Figma, Steam, IDM):
                        // send WM_LBUTTONDBLCLK directly WITHOUT a preceding WM_LBUTTONUP so Delphi/Win32
                        // TTrayIcon components don't open a modal TrackPopupMenu loop that freezes the window!
                        send_ev(WM_LBUTTONDBLCLK)?;
                        let _ = send_ev(WM_LBUTTONUP);
                        std::thread::sleep(std::time::Duration::from_millis(110));
                        if find_visible_top_window_for_pid(target_pid).is_none() {
                            let _ = PostMessageW(hwnd, WM_CANCELMODE, WPARAM(0), LPARAM(0));
                            let _ = send_ev(WM_LBUTTONDOWN);
                            let _ = send_ev(WM_LBUTTONUP);
                            std::thread::sleep(std::time::Duration::from_millis(90));
                        }
                    }
                    if let Some(vis_hwnd) = find_visible_top_window_for_pid(target_pid) {
                        if IsIconic(vis_hwnd).as_bool() {
                            let _ = ShowWindow(vis_hwnd, SW_RESTORE);
                        }
                        let _ = BringWindowToTop(vis_hwnd);
                        let _ = SetForegroundWindow(vis_hwnd);
                    }
                }
            }
        }
        Ok(())
    }
}

#[cfg(target_os = "windows")]
pub use imp::{
    find_real_explorer_tray_hwnd, invoke_tray_icon, list_tray_icons, refresh_tray_icons,
    start_systray_host_once,
};

#[cfg(not(target_os = "windows"))]
pub fn start_systray_host_once(_app: tauri::AppHandle) {}
#[cfg(not(target_os = "windows"))]
pub fn list_tray_icons() -> Vec<TrayIconEntry> {
    Vec::new()
}
#[cfg(not(target_os = "windows"))]
pub fn refresh_tray_icons() {}
#[cfg(not(target_os = "windows"))]
pub fn invoke_tray_icon(_h: isize, _u: u32, _c: u32, _v: u32, _b: &str) -> Result<(), String> {
    Ok(())
}
