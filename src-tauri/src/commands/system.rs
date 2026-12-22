use crate::bridge;
use crate::core::{logger, updater};
use crate::storage;
use crate::storage::pinned::{load_pinned_apps, save_pinned_apps, PinnedApp};
use crate::win;
use crate::win::hotkey::HotkeyBinding;
use tauri::{AppHandle, Emitter};

#[tauri::command]
pub fn sync_global_hotkeys(bindings: Vec<HotkeyBinding>) {
    win::hotkey::update_dynamic_hotkeys(bindings);
}

#[tauri::command]
pub async fn load_app_state() -> Option<serde_json::Value> {
    tauri::async_runtime::spawn_blocking(storage::config::load_app_state)
        .await
        .ok()
        .flatten()
}

#[tauri::command]
pub async fn save_app_state(state: serde_json::Value) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || storage::config::save_app_state(&state))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn browser_command(payload: serde_json::Value) {
    bridge::browser_ws::send_browser_command(payload);
}

#[tauri::command]
pub async fn execute_macro(macro_type: String, value: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || win::macros::run_macro(&macro_type, &value))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(target_os = "windows")]
fn find_desktop_listview_hwnd() -> Option<windows::Win32::Foundation::HWND> {
    use windows::core::w;
    use windows::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, FindWindowExW, FindWindowW};

    unsafe {
        let progman = FindWindowW(w!("Progman"), None).ok();
        if let Some(pm) = progman {
            if let Ok(def_view) = FindWindowExW(pm, None, w!("SHELLDLL_DefView"), None) {
                if !def_view.0.is_null() {
                    if let Ok(lv) = FindWindowExW(def_view, None, w!("SysListView32"), None) {
                        if !lv.0.is_null() {
                            return Some(lv);
                        }
                    }
                }
            }
        }
        // Fallback when WorkerW owns SHELLDLL_DefView (e.g. Wallpaper Engine / Win11 desktop)
        let mut found: isize = 0;
        unsafe extern "system" fn enum_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
            if let Ok(def_view) = FindWindowExW(hwnd, None, w!("SHELLDLL_DefView"), None) {
                if !def_view.0.is_null() {
                    if let Ok(lv) = FindWindowExW(def_view, None, w!("SysListView32"), None) {
                        if !lv.0.is_null() {
                            *(lparam.0 as *mut isize) = lv.0 as isize;
                            return BOOL(0);
                        }
                    }
                }
            }
            BOOL(1)
        }
        let _ = EnumWindows(Some(enum_cb), LPARAM(&mut found as *mut isize as isize));
        if found != 0 {
            Some(HWND(found as *mut std::ffi::c_void))
        } else {
            None
        }
    }
}

#[tauri::command]
pub fn set_hide_shortcut_arrow(hide: bool) {
    win::windows_tracker::set_hide_shortcut_arrow(hide);
}

#[tauri::command]
pub fn are_desktop_icons_visible() -> bool {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::UI::WindowsAndMessaging::IsWindowVisible;
        if let Some(lv) = find_desktop_listview_hwnd() {
            return unsafe { IsWindowVisible(lv).as_bool() };
        }
    }
    true
}

#[tauri::command]
pub fn toggle_desktop_icons(show: Option<bool>) -> bool {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::UI::WindowsAndMessaging::{IsWindowVisible, ShowWindow, SW_HIDE, SW_SHOW};
        if let Some(lv) = find_desktop_listview_hwnd() {
            unsafe {
                let cur = IsWindowVisible(lv).as_bool();
                let next = show.unwrap_or(!cur);
                let _ = ShowWindow(lv, if next { SW_SHOW } else { SW_HIDE });
                return next;
            }
        }
    }
    show.unwrap_or(true)
}

#[tauri::command]
pub fn is_running_as_admin() -> bool {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::{CloseHandle, HANDLE};
        use windows::Win32::Security::{
            GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
        };
        use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

        unsafe {
            let mut token = HANDLE::default();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() {
                return false;
            }
            let mut elevation = TOKEN_ELEVATION::default();
            let mut ret_len = 0u32;
            let ok = GetTokenInformation(
                token,
                TokenElevation,
                Some(&mut elevation as *mut _ as *mut _),
                std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                &mut ret_len,
            )
            .is_ok();
            let _ = CloseHandle(token);
            ok && elevation.TokenIsElevated != 0
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

#[tauri::command]
pub fn quit_dock_app(app: AppHandle) {
    crate::core::state::release_instance_mutex();
    crate::win::appbar::remove_appbar();
    if crate::win::taskbar::is_taskbar_hidden() {
        crate::win::taskbar::restore_windows_taskbar();
    }
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_millis(1200));
        std::process::exit(0);
    });
    app.exit(0);
}

#[tauri::command]
pub async fn restart_as_admin(app: AppHandle) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use tauri::Manager;
        use windows::core::PCWSTR;
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        if let Some(st) = app.get_webview_window("settings") {
            let _ = st.hide();
        }
        if let Some(dock) = app.get_webview_window("dock") {
            let _ = dock.set_always_on_top(false);
        }

        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let exe_str = exe.to_string_lossy();
        let clean_exe = exe_str.strip_prefix(r"\\?\").unwrap_or(&exe_str).to_string();
        let work_dir = std::path::Path::new(&clean_exe)
            .parent()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();

        let launch_res = tauri::async_runtime::spawn_blocking(move || -> isize {
            let verb: Vec<u16> = OsStr::new("runas").encode_wide().chain(Some(0)).collect();
            let file: Vec<u16> = OsStr::new(&clean_exe).encode_wide().chain(Some(0)).collect();
            let params: Vec<u16> = OsStr::new("--restart-admin").encode_wide().chain(Some(0)).collect();
            let dir: Vec<u16> = OsStr::new(&work_dir).encode_wide().chain(Some(0)).collect();
            let dir_ptr = if work_dir.is_empty() {
                PCWSTR::null()
            } else {
                PCWSTR(dir.as_ptr())
            };
            let res = unsafe {
                ShellExecuteW(
                    None,
                    PCWSTR(verb.as_ptr()),
                    PCWSTR(file.as_ptr()),
                    PCWSTR(params.as_ptr()),
                    dir_ptr,
                    SW_SHOWNORMAL,
                )
            };
            res.0 as isize
        })
        .await
        .map_err(|e| e.to_string())?;

        if launch_res <= 32 {
            if let Some(dock) = app.get_webview_window("dock") {
                let _ = dock.set_always_on_top(true);
            }
            return Err("Người dùng đã hủy hoặc không thể nâng quyền Admin (UAC)".into());
        }

        // Release single-instance mutex BEFORE exiting so the elevated process acquires it immediately!
        crate::core::state::release_instance_mutex();
        crate::win::appbar::remove_appbar();
        if crate::win::taskbar::is_taskbar_hidden() {
            crate::win::taskbar::restore_windows_taskbar();
        }
        std::thread::spawn(|| {
            std::thread::sleep(std::time::Duration::from_millis(1500));
            std::process::exit(0);
        });
        app.exit(0);
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        Err("Only supported on Windows".into())
    }
}

#[tauri::command]
pub async fn get_autostart() -> bool {
    tauri::async_runtime::spawn_blocking(win::autostart::is_autostart_enabled)
        .await
        .unwrap_or(false)
}

#[tauri::command]
pub async fn set_autostart(enabled: bool) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || win::autostart::set_autostart(enabled))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_system_status() -> win::status::SystemStatus {
    tauri::async_runtime::spawn_blocking(win::status::get_system_status)
        .await
        .unwrap_or(win::status::SystemStatus {
            online: true,
            layout: "VIE".into(),
        })
}

#[tauri::command]
pub async fn open_start_menu() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(win::status::open_start_menu)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn switch_input_language() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(win::status::switch_input_language)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn open_wifi_settings() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(win::status::open_wifi_settings)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn open_task_manager() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(win::status::open_task_manager)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn open_notification_center() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(win::status::open_notification_center)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn list_windows_notifications() -> Vec<win::notifications::WinNotificationItem> {
    tauri::async_runtime::spawn_blocking(|| win::notifications::list_windows_notifications(30))
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn dismiss_windows_notification(primary_id: String, tag: String, group: String) -> bool {
    tauri::async_runtime::spawn_blocking(move || {
        win::notifications::dismiss_windows_notification(&primary_id, &tag, &group)
    })
    .await
    .unwrap_or(false)
}

#[tauri::command]
pub async fn clear_all_windows_notifications(primary_ids: Vec<String>) -> usize {
    tauri::async_runtime::spawn_blocking(move || {
        win::notifications::clear_all_windows_notifications(&primary_ids)
    })
    .await
    .unwrap_or(0)
}

#[tauri::command]
pub async fn get_quick_toggles() -> win::status::QuickTogglesState {
    tauri::async_runtime::spawn_blocking(win::status::get_quick_toggles)
        .await
        .unwrap_or(win::status::QuickTogglesState {
            wifi: true,
            bluetooth: true,
            airplane: false,
            battery_saver: false,
            night_light: false,
            hotspot: false,
        })
}

#[tauri::command]
pub async fn open_quick_setting_uri(key: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || win::status::open_quick_setting_uri(&key))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn open_recycle_bin() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(win::status::open_recycle_bin)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn list_systray_icons_inline() -> Vec<win::systray::TrayIconEntry> {
    tauri::async_runtime::spawn_blocking(win::systray::list_tray_icons)
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn open_tray_overflow(
    app: AppHandle,
    anchor_x: Option<f64>,
    anchor_y: Option<f64>,
    pos: Option<String>,
) -> Result<(), String> {
    use crate::core::state::{get_current_edge, ACTIVE_MONITOR_IDX};
    use crate::core::window_manager::get_monitor_metrics_by_index;
    use std::sync::atomic::Ordering;
    use tauri::Manager;

    let edge = pos.unwrap_or_else(get_current_edge);
    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let mon_rect = Some((m.x, m.y, m.w, m.h));

    let (dock_rect, anchor) = if let Some(dock) = app.get_webview_window("dock") {
        let dp = dock.outer_position().ok();
        let ds = dock.outer_size().ok();
        if let (Some(p), Some(s)) = (dp, ds) {
            let ax = p.x + (anchor_x.unwrap_or(0.0) * m.scale).round() as i32;
            let ay = p.y + (anchor_y.unwrap_or(0.0) * m.scale).round() as i32;
            (Some((p.x, p.y, s.width as i32, s.height as i32)), Some((ax, ay)))
        } else {
            (None, None)
        }
    } else {
        (None, None)
    };

    tauri::async_runtime::spawn_blocking(move || {
        win::status::open_tray_overflow_at(anchor, &edge, dock_rect, mon_rect)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn set_clipboard_text(text: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || win::clipboard::write_clipboard_text(&text))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn export_backup() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let state = storage::config::load_app_state().unwrap_or(serde_json::json!({}));
        let pinned = load_pinned_apps();
        let bundle = serde_json::json!({
            "version": 2,
            "state": state,
            "pinnedApps": pinned,
        });
        serde_json::to_string_pretty(&bundle).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn import_backup(app: AppHandle, json_str: String) -> Result<(), String> {
    let parsed: serde_json::Value = serde_json::from_str(&json_str).map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        if let Some(st) = parsed.get("state") {
            storage::config::save_app_state(st)?;
        }
        if let Some(pinned_val) = parsed.get("pinnedApps") {
            if let Ok(list) = serde_json::from_value::<Vec<PinnedApp>>(pinned_val.clone()) {
                save_pinned_apps(&list)?;
            }
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("backup:restored", ());
    Ok(())
}

#[tauri::command]
pub async fn open_logs_folder() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(logger::open_logs_directory)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_recent_logs() -> String {
    tauri::async_runtime::spawn_blocking(|| logger::read_recent_logs(60))
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn check_github_update(repo: Option<String>) -> Result<updater::UpdateCheckResult, String> {
    tauri::async_runtime::spawn_blocking(move || updater::check_github_update(repo.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn install_github_update(
    app: AppHandle,
    download_url: String,
    asset_name: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        updater::install_github_update(&app, &download_url, &asset_name)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn list_wifi_networks() -> Vec<win::wifi::WifiNetworkInfo> {
    tauri::async_runtime::spawn_blocking(win::wifi::list_wifi_networks)
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn connect_wifi_network(ssid: String, password: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        win::wifi::connect_wifi_network(&ssid, password.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn disconnect_wifi() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(win::wifi::disconnect_wifi)
        .await
        .map_err(|e| e.to_string())?
}
