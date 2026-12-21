use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppWindowInfo {
    pub hwnd: isize,
    pub title: String,
    pub active: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockAppEntry {
    pub id: String,
    pub name: String,
    pub path: String,
    pub icon_data_url: Option<String>,
    pub running: bool,
    pub active: bool,
    pub pinned: bool,
    pub hwnd: Option<isize>,
    pub window_count: usize,
    pub title: String,
    pub badge_count: u32,
    pub windows: Vec<AppWindowInfo>,
}

/// Extracts unread notification count from common chat/mail/browser window titles
/// such as `(3) Zalo`, `(12) Discord`, `[4] Slack`, `(99+) Messenger`.
fn parse_badge_count_from_title(title: &str) -> u32 {
    let trimmed = title.trim_start();
    let bytes = trimmed.as_bytes();
    if bytes.len() < 3 {
        return 0;
    }
    let close = match bytes[0] {
        b'(' => b')',
        b'[' => b']',
        _ => return 0,
    };
    if let Some(end) = bytes[1..].iter().position(|&b| b == close) {
        let inner = &trimmed[1..1 + end];
        let digits = inner.trim_end_matches('+');
        if !digits.is_empty() && digits.len() <= 4 && digits.bytes().all(|b| b.is_ascii_digit()) {
            return digits.parse::<u32>().unwrap_or(0).min(999);
        }
    }
    0
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledAppEntry {
    pub name: String,
    pub path: String,
    pub icon_data_url: Option<String>,
}

static ICON_CACHE: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();

fn icon_cache() -> &'static Mutex<HashMap<String, Option<String>>> {
    ICON_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn icon_disk_dir() -> std::path::PathBuf {
    let base = std::env::var_os("APPDATA")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::PathBuf::from("."));
    base.join("antiSky_dock").join("icons_hd2")
}

/// Fast FNV-1a 64-bit hash + file mtime stamp for persistent disk icon cache (`<0.2s` warm startup!).
fn icon_disk_path(cache_key: &str, file_path: Option<&str>) -> std::path::PathBuf {
    let mut h: u64 = 0xcbf29ce484222325;
    for &b in cache_key.as_bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    if let Some(fp) = file_path {
        if let Ok(meta) = std::fs::metadata(fp) {
            if let Ok(mtime) = meta.modified() {
                if let Ok(dur) = mtime.duration_since(std::time::UNIX_EPOCH) {
                    h ^= dur.as_secs();
                    h = h.wrapping_mul(0x100000001b3);
                }
            }
        }
    }
    icon_disk_dir().join(format!("{h:016x}.b64"))
}

fn read_disk_icon_cache(cache_key: &str, file_path: Option<&str>) -> Option<String> {
    let p = icon_disk_path(cache_key, file_path);
    let data = std::fs::read_to_string(p).ok()?;
    if data.starts_with("data:image/png;base64,") {
        Some(data)
    } else {
        None
    }
}

fn write_disk_icon_cache(cache_key: &str, file_path: Option<&str>, data_url: &str) {
    let dir = icon_disk_dir();
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let p = icon_disk_path(cache_key, file_path);
    let _ = std::fs::write(p, data_url);
}

fn friendly_name_from_path(path: &str, fallback_title: &str) -> String {
    let stem = Path::new(path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .trim();

    let lower = stem.to_ascii_lowercase();
    match lower.as_str() {
        "chrome" => "Chrome".into(),
        "msedge" => "Edge".into(),
        "firefox" => "Firefox".into(),
        "brave" => "Brave".into(),
        "code" => "VS Code".into(),
        "windowsterminal" | "wt" => "Terminal".into(),
        "explorer" => "Explorer".into(),
        "zalo" => "Zalo".into(),
        "spotify" => "Spotify".into(),
        "discord" => "Discord".into(),
        "telegram" => "Telegram".into(),
        "figma" => "Figma".into(),
        "notion" => "Notion".into(),
        "postman" => "Postman".into(),
        "slack" => "Slack".into(),
        "excel" => "Excel".into(),
        "winword" => "Word".into(),
        "powerpnt" => "PowerPoint".into(),
        "photoshop" => "Photoshop".into(),
        "antigravity" => "Antigravity".into(),
        "" => fallback_title.chars().take(24).collect(),
        _ => {
            let mut chars = stem.chars();
            match chars.next() {
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                None => fallback_title.chars().take(24).collect(),
            }
        }
    }
}

#[cfg(target_os = "windows")]
pub fn extract_icon_data_url(path: &str) -> Option<String> {
    let hide_arrow = HIDE_SHORTCUT_ARROW.load(std::sync::atomic::Ordering::SeqCst);
    let key = format!("{}|{}", if hide_arrow { "clean" } else { "raw" }, path.to_ascii_lowercase());
    if let Ok(cache) = icon_cache().lock() {
        if let Some(cached) = cache.get(&key) {
            return cached.clone();
        }
    }

    if let Some(disk_hit) = read_disk_icon_cache(&key, Some(path)) {
        if let Ok(mut cache) = icon_cache().lock() {
            if cache.len() >= 256 {
                cache.clear();
            }
            cache.insert(key, Some(disk_hit.clone()));
        }
        return Some(disk_hit);
    }

    let result = extract_icon_uncached(path);
    if let Some(ref url) = result {
        write_disk_icon_cache(&key, Some(path), url);
    }
    if let Ok(mut cache) = icon_cache().lock() {
        // Keep icon cache bounded to 256 entries so long-running memory stays flat
        if cache.len() >= 256 {
            cache.clear();
        }
        cache.insert(key, result.clone());
    }
    result
}

#[cfg(target_os = "windows")]
pub(crate) fn hicon_to_png_data_url(hicon: windows::Win32::UI::WindowsAndMessaging::HICON) -> Option<String> {
    use base64::Engine;
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC,
        BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HGDIOBJ,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetIconInfo, ICONINFO};

    if hicon.0.is_null() {
        return None;
    }

    unsafe {
        let mut icon_info = ICONINFO::default();
        if GetIconInfo(hicon, &mut icon_info).is_err() {
            return None;
        }

        let hbm_color = icon_info.hbmColor;
        let hbm_mask = icon_info.hbmMask;
        let mut out: Option<String> = None;

        if !hbm_color.0.is_null() {
            let mut bmp = BITMAP::default();
            if GetObjectW(
                HGDIOBJ(hbm_color.0),
                std::mem::size_of::<BITMAP>() as i32,
                Some(&mut bmp as *mut BITMAP as *mut _),
            ) > 0
            {
                let w = bmp.bmWidth.max(1) as u32;
                let h = bmp.bmHeight.max(1) as u32;
                let mut bi = BITMAPINFO {
                    bmiHeader: BITMAPINFOHEADER {
                        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                        biWidth: w as i32,
                        biHeight: -(h as i32), // top-down DIB
                        biPlanes: 1,
                        biBitCount: 32,
                        biCompression: BI_RGB.0,
                        ..Default::default()
                    },
                    ..Default::default()
                };

                let mut pixels = vec![0u8; (w * h * 4) as usize];
                let screen_dc = GetDC(None);
                let mem_dc = CreateCompatibleDC(screen_dc);
                let lines = GetDIBits(
                    mem_dc,
                    hbm_color,
                    0,
                    h,
                    Some(pixels.as_mut_ptr() as *mut _),
                    &mut bi,
                    DIB_RGB_COLORS,
                );
                let _ = DeleteDC(mem_dc);
                let _ = ReleaseDC(None, screen_dc);

                if lines > 0 {
                    let mut has_alpha = false;
                    for px in pixels.chunks_exact_mut(4) {
                        px.swap(0, 2);
                        if px[3] != 0 {
                            has_alpha = true;
                        }
                    }
                    if !has_alpha {
                        for px in pixels.chunks_exact_mut(4) {
                            if px[0] != 0 || px[1] != 0 || px[2] != 0 {
                                px[3] = 255;
                            }
                        }
                    }

                    let mut png_bytes = Vec::new();
                    let encoded_ok = {
                        let mut enc = png::Encoder::new(&mut png_bytes, w, h);
                        enc.set_color(png::ColorType::Rgba);
                        enc.set_depth(png::BitDepth::Eight);
                        enc.write_header()
                            .and_then(|mut writer| writer.write_image_data(&pixels))
                            .is_ok()
                    };
                    if encoded_ok {
                        let b64 = base64::engine::general_purpose::STANDARD.encode(&png_bytes);
                        out = Some(format!("data:image/png;base64,{b64}"));
                    }
                }
            }
        }

        if !hbm_color.0.is_null() {
            let _ = DeleteObject(HGDIOBJ(hbm_color.0));
        }
        if !hbm_mask.0.is_null() {
            let _ = DeleteObject(HGDIOBJ(hbm_mask.0));
        }
        out
    }
}

static HIDE_SHORTCUT_ARROW: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);

pub fn set_hide_shortcut_arrow(hide: bool) {
    let prev = HIDE_SHORTCUT_ARROW.swap(hide, std::sync::atomic::Ordering::SeqCst);
    if prev != hide {
        if let Ok(mut cache) = icon_cache().lock() {
            cache.clear();
        }
    }
}

#[cfg(target_os = "windows")]
fn resolve_shortcut_icon_source(path: &str) -> Option<(String, i32)> {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".url") {
        let content = std::fs::read_to_string(path).ok()?;
        let mut icon_file = String::new();
        let mut icon_idx: i32 = 0;
        for line in content.lines() {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("IconFile=").or_else(|| trimmed.strip_prefix("iconfile=")) {
                icon_file = rest.trim().trim_matches('"').to_string();
            } else if let Some(rest) = trimmed.strip_prefix("IconIndex=").or_else(|| trimmed.strip_prefix("iconindex=")) {
                icon_idx = rest.trim().parse::<i32>().unwrap_or(0);
            }
        }
        if !icon_file.is_empty() && Path::new(&icon_file).exists() {
            return Some((icon_file, icon_idx));
        }
        return None;
    }

    if lower.ends_with(".lnk") {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows::core::{Interface, PCWSTR};
        use windows::Win32::System::Com::{
            CoCreateInstance, CoInitializeEx, IPersistFile, CLSCTX_INPROC_SERVER,
            COINIT_APARTMENTTHREADED, STGM_READ,
        };
        use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};

        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
            let persist: IPersistFile = link.cast().ok()?;
            let wide: Vec<u16> = OsStr::new(path).encode_wide().chain(Some(0)).collect();
            persist.Load(PCWSTR(wide.as_ptr()), STGM_READ).ok()?;

            let mut ico_buf = [0u16; 260];
            let mut ico_idx: i32 = 0;
            if link.GetIconLocation(&mut ico_buf, &mut ico_idx).is_ok() {
                let len = ico_buf.iter().position(|&c| c == 0).unwrap_or(ico_buf.len());
                let s = String::from_utf16_lossy(&ico_buf[..len]).trim().to_string();
                if !s.is_empty() && Path::new(&s).exists() {
                    return Some((s, ico_idx));
                }
            }
            let mut target_buf = [0u16; 260];
            if link.GetPath(&mut target_buf, std::ptr::null_mut(), 0).is_ok() {
                let len = target_buf.iter().position(|&c| c == 0).unwrap_or(target_buf.len());
                let s = String::from_utf16_lossy(&target_buf[..len]).trim().to_string();
                if !s.is_empty() && Path::new(&s).exists() {
                    return Some((s, 0));
                }
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn extract_icon_uncached(path: &str) -> Option<String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::FILE_FLAGS_AND_ATTRIBUTES;
    use windows::Win32::UI::Shell::{SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON};
    use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, PrivateExtractIconsW, HICON};

    let hide_arrow = HIDE_SHORTCUT_ARROW.load(std::sync::atomic::Ordering::SeqCst);
    let (eff_path, eff_idx) = if hide_arrow {
        resolve_shortcut_icon_source(path).unwrap_or_else(|| (path.to_string(), 0))
    } else {
        (path.to_string(), 0)
    };

    let wide: Vec<u16> = OsStr::new(&eff_path).encode_wide().chain(Some(0)).collect();

    unsafe {
        // 1. Primary: Extract crisp 128x128 HD icon directly from .exe/.dll/.ico (zero shortcut arrow!)
        let lower = eff_path.to_ascii_lowercase();
        if (lower.ends_with(".exe") || lower.ends_with(".dll") || lower.ends_with(".ico"))
            && wide.len() <= 260
        {
            let mut path_buf = [0u16; 260];
            path_buf[..wide.len()].copy_from_slice(&wide);
            let mut hicon = [HICON::default(); 1];
            let mut icon_id: u32 = 0;
            let extracted = PrivateExtractIconsW(
                &path_buf,
                eff_idx,
                128,
                128,
                Some(&mut hicon[..]),
                Some(&mut icon_id as *mut u32),
                0,
            );
            if extracted > 0 && !hicon[0].0.is_null() {
                let out = hicon_to_png_data_url(hicon[0]);
                let _ = DestroyIcon(hicon[0]);
                if out.is_some() {
                    return out;
                }
            }
        }

        // 2. Fallback: SHGetFileInfoW for .lnk shortcuts or shell items
        let mut sfi = SHFILEINFOW::default();
        let ok = SHGetFileInfoW(
            PCWSTR(wide.as_ptr()),
            FILE_FLAGS_AND_ATTRIBUTES(0),
            Some(&mut sfi),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        );
        if ok == 0 || sfi.hIcon.0.is_null() {
            return None;
        }
        let out = hicon_to_png_data_url(sfi.hIcon);
        let _ = DestroyIcon(sfi.hIcon);
        out
    }
}

/// Extracts a crisp window-specific icon (fixes UWP/Store apps hosted in `ApplicationFrameHost.exe`
/// and Electron/PWA apps that override their window HICON), falling back to executable icon cache.
#[cfg(target_os = "windows")]
pub fn extract_icon_for_window(hwnd_raw: isize, path: &str, title: &str) -> Option<String> {
    let lower_path = path.to_ascii_lowercase();
    let is_uwp_host = lower_path.ends_with("\\applicationframehost.exe");
    let cache_key = if is_uwp_host {
        format!("uwp::{}", title.to_ascii_lowercase())
    } else {
        lower_path.clone()
    };

    if let Ok(cache) = icon_cache().lock() {
        if let Some(cached) = cache.get(&cache_key) {
            if cached.is_some() {
                return cached.clone();
            }
        }
    }

    let disk_file_ref = if is_uwp_host { None } else { Some(path) };
    if let Some(disk_hit) = read_disk_icon_cache(&cache_key, disk_file_ref) {
        if let Ok(mut cache) = icon_cache().lock() {
            if cache.len() >= 256 {
                cache.clear();
            }
            cache.insert(cache_key, Some(disk_hit.clone()));
        }
        return Some(disk_hit);
    }

    // Try WM_GETICON / GCLP_HICON first for UWP apps or when exe icon isn't cached yet
    let mut result: Option<String> = None;
    if is_uwp_host {
        use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
        use windows::Win32::UI::WindowsAndMessaging::{
            GetClassLongPtrW, SendMessageTimeoutW, GCLP_HICON, HICON, ICON_BIG, ICON_SMALL2,
            SMTO_ABORTIFHUNG, WM_GETICON,
        };
        let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
        unsafe {
            let mut res: usize = 0;
            let _ = SendMessageTimeoutW(
                hwnd,
                WM_GETICON,
                WPARAM(ICON_BIG as usize),
                LPARAM(0),
                SMTO_ABORTIFHUNG,
                80,
                Some(&mut res),
            );
            if res == 0 {
                let _ = SendMessageTimeoutW(
                    hwnd,
                    WM_GETICON,
                    WPARAM(ICON_SMALL2 as usize),
                    LPARAM(0),
                    SMTO_ABORTIFHUNG,
                    80,
                    Some(&mut res),
                );
            }
            if res == 0 {
                res = GetClassLongPtrW(hwnd, GCLP_HICON);
            }
            if res != 0 {
                result = hicon_to_png_data_url(HICON(res as *mut core::ffi::c_void));
            }
        }
    }

    if result.is_none() {
        result = extract_icon_uncached(path);
    }

    if let Some(ref url) = result {
        write_disk_icon_cache(&cache_key, disk_file_ref, url);
    }

    if let Ok(mut cache) = icon_cache().lock() {
        if cache.len() >= 256 {
            cache.clear();
        }
        cache.insert(cache_key, result.clone());
    }
    result
}

#[cfg(not(target_os = "windows"))]
pub fn extract_icon_for_window(_hwnd_raw: isize, path: &str, _title: &str) -> Option<String> {
    extract_icon_data_url(path)
}

#[cfg(not(target_os = "windows"))]
pub fn extract_icon_data_url(_path: &str) -> Option<String> {
    None
}

#[cfg(target_os = "windows")]
pub fn scan_running_windows() -> Vec<DockAppEntry> {
    use windows::core::PWSTR;
    use windows::Win32::Foundation::{BOOL, CloseHandle, HWND, LPARAM};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetClassNameW, GetForegroundWindow, GetWindow, GetWindowLongW,
        GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible,
        GWL_EXSTYLE, GW_OWNER, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
    };

    struct RawWin {
        hwnd: isize,
        path: String,
        title: String,
        active: bool,
    }

    struct EnumCtx {
        self_pid: u32,
        fg_hwnd: isize,
        items: Vec<RawWin>,
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut EnumCtx);
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }

        let title_len = GetWindowTextLengthW(hwnd);
        if title_len <= 0 {
            return BOOL(1);
        }

        // Skip owned windows unless explicitly marked as WS_EX_APPWINDOW
        let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        let is_tool = (ex_style & WS_EX_TOOLWINDOW.0) != 0;
        let is_app = (ex_style & WS_EX_APPWINDOW.0) != 0;
        if is_tool && !is_app {
            return BOOL(1);
        }
        if !is_app {
            if let Ok(owner) = GetWindow(hwnd, GW_OWNER) {
                if !owner.0.is_null() {
                    return BOOL(1);
                }
            }
        }

        // Skip cloaked UWP background windows (Settings, Photos, etc.)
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

        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 || pid == ctx.self_pid {
            return BOOL(1);
        }

        // Skip Windows shell desktop/taskbar classes
        let mut cls_buf = [0u16; 128];
        let cls_len = GetClassNameW(hwnd, &mut cls_buf);
        if cls_len > 0 {
            let cls = String::from_utf16_lossy(&cls_buf[..cls_len as usize]);
            if matches!(
                cls.as_str(),
                "Progman"
                    | "WorkerW"
                    | "Shell_TrayWnd"
                    | "Shell_SecondaryTrayWnd"
                    | "Windows.UI.Core.CoreWindow"
                    | "ApplicationFrameWindow"
            ) {
                // Allow ApplicationFrameWindow only if it has a real title & isn't cloaked
                if cls != "ApplicationFrameWindow" {
                    return BOOL(1);
                }
            }
        }

        let mut title_buf = vec![0u16; (title_len + 1) as usize];
        let actual_len = GetWindowTextW(hwnd, &mut title_buf);
        let title = String::from_utf16_lossy(&title_buf[..actual_len as usize])
            .trim()
            .to_string();
        if title.is_empty() {
            return BOOL(1);
        }

        let mut exe_path = String::new();
        if let Ok(proc_h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
            let mut path_buf = [0u16; 1024];
            let mut sz = path_buf.len() as u32;
            if QueryFullProcessImageNameW(
                proc_h,
                PROCESS_NAME_WIN32,
                PWSTR(path_buf.as_mut_ptr()),
                &mut sz,
            )
            .is_ok()
            {
                exe_path = String::from_utf16_lossy(&path_buf[..sz as usize]);
            }
            let _ = CloseHandle(proc_h);
        }

        if exe_path.is_empty() {
            return BOOL(1);
        }

        // Skip Windows internal system host processes
        let lower_path = exe_path.to_ascii_lowercase();
        if lower_path.ends_with("\\textinputhost.exe")
            || lower_path.ends_with("\\searchhost.exe")
            || lower_path.ends_with("\\startmenuexperiencehost.exe")
            || lower_path.ends_with("\\shellexperiencehost.exe")
            || lower_path.ends_with("\\lockapp.exe")
        {
            return BOOL(1);
        }

        ctx.items.push(RawWin {
            hwnd: hwnd.0 as isize,
            path: exe_path,
            title,
            active: hwnd.0 as isize == ctx.fg_hwnd,
        });
        BOOL(1)
    }

    let fg = unsafe { GetForegroundWindow().0 as isize };
    let mut ctx = EnumCtx {
        self_pid: std::process::id(),
        fg_hwnd: fg,
        items: Vec::new(),
    };

    unsafe {
        let _ = EnumWindows(Some(enum_proc), LPARAM(&mut ctx as *mut EnumCtx as isize));
    }

    // Group windows by executable path (case-insensitive)
    let mut order: Vec<String> = Vec::new();
    let mut grouped: HashMap<String, DockAppEntry> = HashMap::new();

    for w in ctx.items {
        let key = w.path.to_ascii_lowercase();
        let win_info = AppWindowInfo {
            hwnd: w.hwnd,
            title: w.title.clone(),
            active: w.active,
        };
        let badge = parse_badge_count_from_title(&w.title);
        if let Some(entry) = grouped.get_mut(&key) {
            entry.window_count += 1;
            entry.badge_count = entry.badge_count.saturating_add(badge).min(999);
            entry.windows.push(win_info);
            if w.active {
                entry.active = true;
                entry.hwnd = Some(w.hwnd);
                entry.title = w.title;
            }
        } else {
            let name = friendly_name_from_path(&w.path, &w.title);
            let icon_data_url = extract_icon_for_window(w.hwnd, &w.path, &w.title);
            order.push(key.clone());
            grouped.insert(
                key.clone(),
                DockAppEntry {
                    id: key,
                    name,
                    path: w.path,
                    icon_data_url,
                    running: true,
                    active: w.active,
                    pinned: false,
                    hwnd: Some(w.hwnd),
                    window_count: 1,
                    title: w.title,
                    badge_count: badge,
                    windows: vec![win_info],
                },
            );
        }
    }

    order.into_iter().filter_map(|k| grouped.remove(&k)).collect()
}

#[cfg(not(target_os = "windows"))]
pub fn scan_running_windows() -> Vec<DockAppEntry> {
    Vec::new()
}

#[cfg(target_os = "windows")]
pub fn close_window(hwnd_raw: isize) -> Result<(), String> {
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{IsWindow, PostMessageW, WM_CLOSE};

    let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
    unsafe {
        if IsWindow(hwnd).as_bool() {
            PostMessageW(hwnd, WM_CLOSE, WPARAM(0), LPARAM(0)).map_err(|_| {
                "Không thể đóng cửa sổ (app có thể đang chạy quyền Admin / UIPI)".to_string()
            })?;
        }
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn close_window(_hwnd_raw: isize) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "windows")]
pub fn minimize_window(hwnd_raw: isize) -> Result<(), String> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{IsWindow, ShowWindow, SW_MINIMIZE};

    let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
    unsafe {
        if IsWindow(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_MINIMIZE);
        }
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn minimize_window(_hwnd_raw: isize) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "windows")]
unsafe fn is_window_behind_desktop(target: windows::Win32::Foundation::HWND) -> bool {
    use windows::core::w;
    use windows::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, FindWindowExW, GetClassNameW, IsWindowVisible,
    };
    struct Ctx {
        target: isize,
        behind: bool,
    }
    unsafe extern "system" fn enum_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut Ctx);
        if hwnd.0 as isize == ctx.target {
            ctx.behind = false;
            return BOOL(0);
        }
        if IsWindowVisible(hwnd).as_bool() {
            let mut cls_buf = [0u16; 64];
            let len = GetClassNameW(hwnd, &mut cls_buf);
            if len > 0 {
                let cls = String::from_utf16_lossy(&cls_buf[..len as usize]);
                if (cls == "WorkerW" || cls == "Progman")
                    && FindWindowExW(hwnd, None, w!("SHELLDLL_DefView"), None)
                        .map(|dv| !dv.0.is_null())
                        .unwrap_or(false)
                {
                    ctx.behind = true;
                    return BOOL(0);
                }
            }
        }
        BOOL(1)
    }
    let mut ctx = Ctx {
        target: target.0 as isize,
        behind: false,
    };
    let _ = EnumWindows(Some(enum_cb), LPARAM(&mut ctx as *mut Ctx as isize));
    ctx.behind
}

#[cfg(target_os = "windows")]
pub fn activate_or_launch_app(
    hwnd_raw: Option<isize>,
    path: &str,
    force_focus: bool,
) -> Result<(), String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::{
        AllowSetForegroundWindow, BringWindowToTop, GetForegroundWindow, GetWindowThreadProcessId,
        IsIconic, IsWindow, SetForegroundWindow, SetWindowPos, ShowWindow, SwitchToThisWindow,
        ASFW_ANY, HWND_TOP, SWP_NOMOVE, SWP_NOSIZE, SW_MINIMIZE, SW_RESTORE, SW_SHOW,
        SW_SHOWNORMAL,
    };

    if let Some(raw) = hwnd_raw {
        let hwnd = HWND(raw as *mut core::ffi::c_void);
        unsafe {
            if IsWindow(hwnd).as_bool() {
                let behind_desktop = is_window_behind_desktop(hwnd);
                let fg = GetForegroundWindow();
                let mut fg_pid: u32 = 0;
                let fg_tid = if !fg.0.is_null() {
                    GetWindowThreadProcessId(fg, Some(&mut fg_pid))
                } else {
                    0
                };
                let was_active = fg == hwnd
                    || (fg_pid == std::process::id()
                        && crate::core::state::get_last_external_fg_hwnd() == raw);
                if !force_focus && was_active && !IsIconic(hwnd).as_bool() && !behind_desktop {
                    let _ = ShowWindow(hwnd, SW_MINIMIZE);
                    crate::core::state::set_last_external_fg_hwnd(0);
                    return Ok(());
                }

                // Reliably bring target window to foreground on Windows 10/11 (even after Win+D)
                let cur_tid = GetCurrentThreadId();
                let target_tid = GetWindowThreadProcessId(hwnd, None);
                let _ = AllowSetForegroundWindow(ASFW_ANY);

                if fg_tid != 0 && fg_tid != cur_tid {
                    let _ = AttachThreadInput(cur_tid, fg_tid, true);
                }
                if target_tid != 0 && target_tid != cur_tid && target_tid != fg_tid {
                    let _ = AttachThreadInput(cur_tid, target_tid, true);
                }

                if behind_desktop || IsIconic(hwnd).as_bool() {
                    SwitchToThisWindow(hwnd, true);
                }
                if IsIconic(hwnd).as_bool() {
                    let _ = ShowWindow(hwnd, SW_RESTORE);
                } else {
                    let _ = ShowWindow(hwnd, SW_SHOW);
                }
                let _ = SetWindowPos(hwnd, HWND_TOP, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
                let _ = BringWindowToTop(hwnd);
                let _ = SetForegroundWindow(hwnd);
                crate::core::state::set_last_external_fg_hwnd(raw);

                if target_tid != 0 && target_tid != cur_tid && target_tid != fg_tid {
                    let _ = AttachThreadInput(cur_tid, target_tid, false);
                }
                if fg_tid != 0 && fg_tid != cur_tid {
                    let _ = AttachThreadInput(cur_tid, fg_tid, false);
                }
                return Ok(());
            }
        }
    }

    if path.is_empty() {
        return Err("Empty app path".into());
    }

    let wide: Vec<u16> = OsStr::new(path).encode_wide().chain(Some(0)).collect();
    unsafe {
        let _ = AllowSetForegroundWindow(ASFW_ANY);
        ShellExecuteW(
            None,
            w!("open"),
            PCWSTR(wide.as_ptr()),
            None,
            None,
            SW_SHOWNORMAL,
        );
    }
    Ok(())
}

/// Launches `app_path` with one or more dropped file paths passed as quoted command-line arguments.
#[cfg(target_os = "windows")]
pub fn open_files_with_app(app_path: &str, files: &[String]) -> Result<(), String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{w, PCWSTR};
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    if app_path.is_empty() || files.is_empty() {
        return Err("Missing app path or files".into());
    }
    let params = files
        .iter()
        .map(|f| format!("\"{}\"", f.replace('"', "\\\"")))
        .collect::<Vec<_>>()
        .join(" ");
    let wide_app: Vec<u16> = OsStr::new(app_path).encode_wide().chain(Some(0)).collect();
    let wide_params: Vec<u16> = OsStr::new(&params).encode_wide().chain(Some(0)).collect();
    unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            PCWSTR(wide_app.as_ptr()),
            PCWSTR(wide_params.as_ptr()),
            None,
            SW_SHOWNORMAL,
        );
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn open_files_with_app(_app_path: &str, _files: &[String]) -> Result<(), String> {
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn activate_or_launch_app(
    _hwnd_raw: Option<isize>,
    _path: &str,
    _force_focus: bool,
) -> Result<(), String> {
    Ok(())
}

/// Scans Start Menu shortcuts (.lnk) PLUS User & Public Desktop (.lnk, .url games, .exe, and Desktop folders)
/// so the user can pin or group games, apps, and Desktop folders effortlessly.
pub fn scan_start_menu_apps() -> Vec<InstalledAppEntry> {
    let mut start_dirs = Vec::new();
    if let Some(appdata) = std::env::var_os("APPDATA") {
        start_dirs.push(
            Path::new(&appdata)
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs"),
        );
    }
    if let Some(progdata) = std::env::var_os("ProgramData") {
        start_dirs.push(
            Path::new(&progdata)
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs"),
        );
    }

    let mut seen = HashMap::<String, InstalledAppEntry>::new();
    for root in start_dirs {
        collect_lnk_recursive(&root, 0, &mut seen);
    }

    // Also scan Desktop (User + Public) for Games (.lnk, .url, .exe) AND Desktop Folders!
    let mut desktop_dirs = Vec::new();
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        desktop_dirs.push(Path::new(&profile).join("Desktop"));
        desktop_dirs.push(Path::new(&profile).join("OneDrive").join("Desktop"));
    }
    if let Some(pubdir) = std::env::var_os("PUBLIC") {
        desktop_dirs.push(Path::new(&pubdir).join("Desktop"));
    }
    for desk in desktop_dirs {
        collect_desktop_items(&desk, &mut seen);
    }

    let mut list: Vec<InstalledAppEntry> = seen.into_values().collect();
    list.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    list
}

fn collect_desktop_items(dir: &Path, seen: &mut HashMap<String, InstalledAppEntry>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(fname) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if fname.starts_with('.') || fname.eq_ignore_ascii_case("desktop.ini") {
            continue;
        }
        if path.is_dir() {
            let key = format!("dir:{}", fname.to_ascii_lowercase());
            if seen.contains_key(&key) {
                continue;
            }
            let path_str = path.to_string_lossy().to_string();
            let icon_data_url = extract_icon_data_url(&path_str);
            seen.insert(
                key,
                InstalledAppEntry {
                    name: format!("📁 {fname} (Desktop)"),
                    path: path_str,
                    icon_data_url,
                },
            );
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        if !matches!(ext.as_str(), "lnk" | "url" | "exe") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let lower = stem.to_ascii_lowercase();
        if seen.contains_key(&lower) {
            continue;
        }
        let path_str = path.to_string_lossy().to_string();
        let icon_data_url = extract_icon_data_url(&path_str);
        seen.insert(
            lower,
            InstalledAppEntry {
                name: stem.to_string(),
                path: path_str,
                icon_data_url,
            },
        );
    }
}

/// Resolves a `.lnk` shortcut to its underlying target `.exe` path (cached in memory).
#[cfg(target_os = "windows")]
pub fn resolve_shortcut_target_path(path: &str) -> Option<String> {
    static LNK_CACHE: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();
    let lower = path.to_ascii_lowercase();
    if !lower.ends_with(".lnk") {
        return None;
    }
    let cache = LNK_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(hit) = guard.get(&lower) {
            return hit.clone();
        }
    }

    let resolved = (|| -> Option<String> {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows::core::{Interface, PCWSTR};
        use windows::Win32::System::Com::{
            CoCreateInstance, CoInitializeEx, IPersistFile, CLSCTX_INPROC_SERVER,
            COINIT_APARTMENTTHREADED, STGM,
        };
        use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};

        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
            let persist: IPersistFile = link.cast().ok()?;
            let wide: Vec<u16> = OsStr::new(path).encode_wide().chain(Some(0)).collect();
            persist.Load(PCWSTR(wide.as_ptr()), STGM(0)).ok()?;
            let mut tgt_buf = [0u16; 1024];
            if link.GetPath(&mut tgt_buf, std::ptr::null_mut(), 0).is_ok() {
                let len = tgt_buf.iter().position(|&c| c == 0).unwrap_or(0);
                if len > 0 {
                    let s = String::from_utf16_lossy(&tgt_buf[..len]).trim().to_string();
                    if !s.is_empty() {
                        return Some(s);
                    }
                }
            }
            None
        }
    })();

    if let Ok(mut guard) = cache.lock() {
        if guard.len() >= 256 {
            guard.clear();
        }
        guard.insert(lower, resolved.clone());
    }
    resolved
}

#[cfg(not(target_os = "windows"))]
pub fn resolve_shortcut_target_path(_path: &str) -> Option<String> {
    None
}

fn collect_lnk_recursive(dir: &Path, depth: usize, seen: &mut HashMap<String, InstalledAppEntry>) {
    if depth > 3 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(dname) = path.file_name().and_then(|s| s.to_str()) {
                let dl = dname.to_ascii_lowercase();
                if matches!(
                    dl.as_str(),
                    "administrative tools"
                        | "windows administrative tools"
                        | "windows tools"
                        | "windows accessories"
                        | "windows system"
                        | "windows powershell"
                        | "accessibility"
                        | "windows ease of access"
                        | "maintenance"
                        | "system tools"
                ) {
                    continue;
                }
            }
            collect_lnk_recursive(&path, depth + 1, seen);
            continue;
        }
        let is_lnk = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("lnk"))
            .unwrap_or(false);
        if !is_lnk {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let lower = stem.to_ascii_lowercase();
        if lower.contains("uninstall")
            || lower.contains("readme")
            || lower.contains("help")
            || lower.contains("website")
            || lower.contains("documentation")
            || lower.contains("administrative tools")
            || lower.contains("character map")
            || lower.contains("component services")
            || lower.contains("computer management")
            || lower.contains("configure display language")
            || lower.contains("defragment")
            || lower.contains("disk cleanup")
            || lower.contains("event viewer")
            || lower.contains("iscsi")
            || lower.contains("local security")
            || lower.contains("odbc")
            || lower.contains("performance monitor")
            || lower.contains("print management")
            || lower.contains("recovery drive")
            || lower.contains("registry editor")
            || lower.contains("resource monitor")
            || lower == "services"
            || lower.contains("steps recorder")
            || lower.contains("system configuration")
            || lower.contains("system information")
            || lower.contains("task scheduler")
            || lower.contains("windows defender firewall")
            || lower.contains("windows memory diagnostic")
            || lower.contains("narrator")
            || lower.contains("magnifier")
            || lower.contains("on-screen keyboard")
            || lower.contains("speech recognition")
            || lower.contains("quick assist")
            || lower.contains("powershell ise")
            || lower.contains("live captions")
            || lower.contains("voice access")
        {
            continue;
        }
        if seen.contains_key(&lower) {
            continue;
        }
        let path_str = path.to_string_lossy().to_string();
        let icon_data_url = extract_icon_data_url(&path_str);
        seen.insert(
            lower,
            InstalledAppEntry {
                name: stem.to_string(),
                path: path_str,
                icon_data_url,
            },
        );
    }
}
