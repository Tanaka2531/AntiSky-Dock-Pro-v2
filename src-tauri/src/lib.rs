mod bridge;
mod storage;
mod win;

use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use storage::pinned::{load_pinned_apps, save_pinned_apps, PinnedApp};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, RunEvent};
use win::audio::AudioState;
use win::hotkey::HotkeyBinding;
use win::media::MediaState;
use win::windows_tracker::{DockAppEntry, InstalledAppEntry};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PreviewPayload {
    tab_id: Option<i64>,
    title: String,
    url: String,
    color: String,
    preview_data_url: Option<String>,
}

#[derive(Clone, Serialize)]
struct NotificationPayload {
    title: String,
    body: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MonitorInfo {
    index: usize,
    name: String,
    width: u32,
    height: u32,
    scale: f64,
    is_primary: bool,
}

static WATCHDOG_SPAWNED: AtomicBool = AtomicBool::new(false);
static FULLSCREEN_AUTO_HIDE: AtomicBool = AtomicBool::new(true);
static DOCK_IS_OFF: AtomicBool = AtomicBool::new(false);
static HIDE_TASKBAR_ONLY: AtomicBool = AtomicBool::new(false);
static ACTIVE_MONITOR_IDX: AtomicUsize = AtomicUsize::new(0);
static LAST_REPLACE_CFG: Mutex<(bool, String, f64)> = Mutex::new((false, String::new(), 260.0));
static LAST_DOCK_GEO: Mutex<(i32, i32, u32, u32)> = Mutex::new((0, 0, 0, 0));
static INSTALLED_CACHE: Mutex<Option<Vec<InstalledAppEntry>>> = Mutex::new(None);

/// Returns (work_x, work_y, work_w, work_h) for the monitor containing (mon_x + 10, mon_y + 10).
#[cfg(target_os = "windows")]
fn get_monitor_work_area(mon_x: i32, mon_y: i32, mon_w: i32, mon_h: i32) -> (i32, i32, i32, i32) {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    unsafe {
        let hmon = MonitorFromPoint(POINT { x: mon_x + 10, y: mon_y + 10 }, MONITOR_DEFAULTTONEAREST);
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if GetMonitorInfoW(hmon, &mut info).as_bool() {
            let r = info.rcWork;
            return (r.left, r.top, r.right - r.left, r.bottom - r.top);
        }
    }
    (mon_x, mon_y, mon_w, mon_h)
}

#[cfg(not(target_os = "windows"))]
fn get_monitor_work_area(mon_x: i32, mon_y: i32, mon_w: i32, mon_h: i32) -> (i32, i32, i32, i32) {
    (mon_x, mon_y, mon_w, mon_h)
}

fn merge_running_and_pinned() -> Vec<DockAppEntry> {
    let running = win::windows_tracker::scan_running_windows();
    let pinned = load_pinned_apps();

    let mut run_by_id: HashMap<String, DockAppEntry> = running
        .iter()
        .cloned()
        .map(|a| (a.id.clone(), a))
        .collect();

    let mut result: Vec<DockAppEntry> = Vec::new();
    let mut seen = std::collections::HashSet::<String>::new();

    // 1. Running apps first (preserving active/running grouping cleanly)
    for mut app in running {
        let is_pinned = pinned
            .iter()
            .any(|p| p.id.eq_ignore_ascii_case(&app.id) || p.name.eq_ignore_ascii_case(&app.name));
        app.pinned = is_pinned;
        seen.insert(app.id.clone());
        result.push(app);
    }

    // 2. Non-running pinned apps after separator
    for p in pinned {
        let key = p.id.to_ascii_lowercase();
        let already_running = seen.contains(&key)
            || result
                .iter()
                .any(|r| r.name.eq_ignore_ascii_case(&p.name) || r.path.eq_ignore_ascii_case(&p.path));
        if already_running {
            let _ = run_by_id.remove(&key);
            continue;
        }
        let icon_data_url = win::windows_tracker::extract_icon_data_url(&p.path);
        result.push(DockAppEntry {
            id: key,
            name: p.name.clone(),
            path: p.path,
            icon_data_url,
            running: false,
            active: false,
            pinned: true,
            hwnd: None,
            window_count: 0,
            title: p.name,
            windows: Vec::new(),
        });
    }

    result
}

#[tauri::command]
async fn get_dock_apps() -> Vec<DockAppEntry> {
    tauri::async_runtime::spawn_blocking(merge_running_and_pinned)
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn activate_app(
    hwnd: Option<isize>,
    path: String,
    force_focus: Option<bool>,
) -> Result<(), String> {
    let force = force_focus.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        win::windows_tracker::activate_or_launch_app(hwnd, &path, force)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn pin_app(app: AppHandle, name: String, path: String) -> Result<Vec<DockAppEntry>, String> {
    let merged = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<DockAppEntry>, String> {
        let mut pinned = load_pinned_apps();
        let id = path.to_ascii_lowercase();
        if !pinned.iter().any(|p| p.id == id || p.path.eq_ignore_ascii_case(&path)) {
            pinned.push(PinnedApp { id, name, path });
            save_pinned_apps(&pinned)?;
        }
        Ok(merge_running_and_pinned())
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("apps:sync", &merged);
    Ok(merged)
}

#[tauri::command]
async fn unpin_app(app: AppHandle, id: String) -> Result<Vec<DockAppEntry>, String> {
    let merged = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<DockAppEntry>, String> {
        let mut pinned = load_pinned_apps();
        pinned.retain(|p| !p.id.eq_ignore_ascii_case(&id) && !p.path.eq_ignore_ascii_case(&id));
        save_pinned_apps(&pinned)?;
        Ok(merge_running_and_pinned())
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("apps:sync", &merged);
    Ok(merged)
}

#[tauri::command]
async fn list_installed_apps(force_refresh: Option<bool>) -> Vec<InstalledAppEntry> {
    let force = force_refresh.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        if !force {
            if let Ok(guard) = INSTALLED_CACHE.lock() {
                if let Some(cached) = guard.as_ref() {
                    return cached.clone();
                }
            }
        }
        let list = win::windows_tracker::scan_start_menu_apps();
        if let Ok(mut guard) = INSTALLED_CACHE.lock() {
            *guard = Some(list.clone());
        }
        list
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
async fn get_media_state() -> MediaState {
    tauri::async_runtime::spawn_blocking(win::media::get_media_state)
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn media_control(app: AppHandle, cmd: String, seek_secs: Option<u64>) -> Result<(), String> {
    let state = tauri::async_runtime::spawn_blocking(move || -> Result<MediaState, String> {
        win::media::media_command(&cmd, seek_secs)?;
        Ok(win::media::get_media_state())
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("media:sync", &state);
    Ok(())
}

#[tauri::command]
async fn get_audio_state() -> AudioState {
    tauri::async_runtime::spawn_blocking(win::audio::get_audio_state)
        .await
        .unwrap_or(AudioState {
            volume: 65,
            muted: false,
        })
}

#[tauri::command]
async fn set_master_volume(app: AppHandle, volume: u32) -> Result<AudioState, String> {
    let st = tauri::async_runtime::spawn_blocking(move || win::audio::set_master_volume(volume))
        .await
        .map_err(|e| e.to_string())??;
    let _ = app.emit("audio:sync", &st);
    Ok(st)
}

#[tauri::command]
async fn toggle_mute(app: AppHandle) -> Result<AudioState, String> {
    let st = tauri::async_runtime::spawn_blocking(win::audio::toggle_mute)
        .await
        .map_err(|e| e.to_string())??;
    let _ = app.emit("audio:sync", &st);
    Ok(st)
}

#[tauri::command]
async fn get_brightness() -> u32 {
    tauri::async_runtime::spawn_blocking(win::brightness::get_brightness)
        .await
        .unwrap_or(100)
}

#[tauri::command]
async fn set_brightness(percent: u32) -> Result<u32, String> {
    tauri::async_runtime::spawn_blocking(move || win::brightness::set_brightness(percent))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn sync_global_hotkeys(bindings: Vec<HotkeyBinding>) {
    win::hotkey::update_dynamic_hotkeys(bindings);
}

#[tauri::command]
async fn load_app_state() -> Option<serde_json::Value> {
    tauri::async_runtime::spawn_blocking(storage::config::load_app_state)
        .await
        .ok()
        .flatten()
}

#[tauri::command]
async fn save_app_state(state: serde_json::Value) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || storage::config::save_app_state(&state))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn save_media_file(kind: String, ext: String, bytes: Vec<u8>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || storage::config::save_media_bytes(&kind, &ext, &bytes))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn browser_command(payload: serde_json::Value) {
    bridge::browser_ws::send_browser_command(payload);
}

#[tauri::command]
async fn execute_macro(macro_type: String, value: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || win::macros::run_macro(&macro_type, &value))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_autostart() -> bool {
    tauri::async_runtime::spawn_blocking(win::autostart::is_autostart_enabled)
        .await
        .unwrap_or(false)
}

#[tauri::command]
async fn set_autostart(enabled: bool) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || win::autostart::set_autostart(enabled))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn toggle_launcher_window(app: AppHandle, open: Option<bool>) -> Result<(), String> {
    let Some(win) = app.get_webview_window("launcher") else {
        return Ok(());
    };
    let should_open = match open {
        Some(v) => v,
        None => !win.is_visible().unwrap_or(false),
    };
    if should_open {
        let _ = win.center();
        let _ = win.show();
        let _ = win.set_focus();
        let _ = app.emit("launcher:opened", ());
    } else {
        let _ = win.hide();
    }
    Ok(())
}

#[tauri::command]
async fn close_app_window(hwnd: isize) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || win::windows_tracker::close_window(hwnd))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_system_status() -> win::status::SystemStatus {
    tauri::async_runtime::spawn_blocking(win::status::get_system_status)
        .await
        .unwrap_or(win::status::SystemStatus {
            online: true,
            layout: "VIE".into(),
        })
}

#[tauri::command]
async fn open_start_menu() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(win::status::open_start_menu)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn switch_input_language() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(win::status::switch_input_language)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn open_wifi_settings() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(win::status::open_wifi_settings)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn import_live2d_folder(app: AppHandle) -> Result<Option<String>, String> {
    if let Some(dock) = app.get_webview_window("dock") {
        let _ = dock.set_always_on_top(false);
    }
    let res = tauri::async_runtime::spawn_blocking(storage::config::pick_and_import_live2d_folder)
        .await
        .map_err(|e| e.to_string())?;
    if let Some(dock) = app.get_webview_window("dock") {
        let _ = dock.set_always_on_top(true);
    }
    res
}

#[tauri::command]
async fn export_backup() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let state = storage::config::load_app_state().unwrap_or(serde_json::json!({}));
        let pinned = load_pinned_apps();
        let bundle = serde_json::json!({
            "version": 1,
            "state": state,
            "pinnedApps": pinned,
        });
        serde_json::to_string_pretty(&bundle).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn import_backup(app: AppHandle, json_str: String) -> Result<(), String> {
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
async fn set_clipboard_text(text: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || win::clipboard::write_clipboard_text(&text))
        .await
        .map_err(|e| e.to_string())?
}

fn spawn_sysinfo_watcher(app: AppHandle) {
    std::thread::spawn(move || {
        let mut mon = win::sysinfo::SysMonitor::new();
        loop {
            std::thread::sleep(Duration::from_millis(2500));
            if DOCK_IS_OFF.load(Ordering::SeqCst) {
                continue;
            }
            let stats = mon.sample();
            let _ = app.emit("sysinfo:sync", &stats);
            let st = win::status::get_system_status();
            let _ = app.emit("status:sync", &st);
        }
    });
}

fn spawn_clipboard_watcher(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last_seq = win::clipboard::get_clipboard_sequence();
        loop {
            std::thread::sleep(Duration::from_millis(700));
            let seq = win::clipboard::get_clipboard_sequence();
            if seq != last_seq {
                last_seq = seq;
                if let Some(text) = win::clipboard::read_clipboard_text() {
                    let _ = app.emit("clipboard:new", text);
                }
            }
        }
    });
}

fn percent_decode_utf8(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Resolves a relative path inside `media_dir()`, with automatic fallback for
/// Live2D zip packs whose filenames were garbled by GBK/Shift-JIS extraction
/// (e.g. model3.json references `符玄.moc3` / `符玄.4096/texture_00.png` while disk has `╖√╨■.moc3`).
fn resolve_media_path(base: &std::path::Path, rel: &str) -> Option<std::path::PathBuf> {
    let direct = base.join(rel);
    if direct.is_file() {
        return Some(direct);
    }
    let mut cur = base.to_path_buf();
    let parts: Vec<&str> = rel.split('/').filter(|s| !s.is_empty()).collect();
    for (idx, part) in parts.iter().enumerate() {
        let exact = cur.join(part);
        if exact.exists() {
            cur = exact;
            continue;
        }
        let is_last = idx + 1 == parts.len();
        let entries = std::fs::read_dir(&cur).ok()?;
        let suffix = if let Some(dot) = part.find('.') {
            &part[dot..]
        } else {
            ""
        };
        let mut matched = None;
        for entry in entries.flatten() {
            let p = entry.path();
            if is_last && !p.is_file() {
                continue;
            }
            if !is_last && !p.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if !suffix.is_empty() && name.to_ascii_lowercase().ends_with(&suffix.to_ascii_lowercase()) {
                matched = Some(p);
                break;
            }
        }
        cur = matched?;
    }
    if cur.is_file() {
        Some(cur)
    } else {
        None
    }
}

fn mime_from_ext(name: &str) -> &'static str {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".mp4") {
        "video/mp4"
    } else if lower.ends_with(".webm") {
        "video/webm"
    } else if lower.ends_with(".mov") {
        "video/quicktime"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else if lower.ends_with(".json") {
        "application/json"
    } else if lower.ends_with(".js") {
        "application/javascript"
    } else {
        "application/octet-stream"
    }
}

fn spawn_media_and_audio_watcher(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last_media_sig = String::new();
        let mut last_audio_sig = String::new();
        loop {
            std::thread::sleep(Duration::from_millis(2000));
            if DOCK_IS_OFF.load(Ordering::SeqCst) {
                continue;
            }
            let m = win::media::get_media_state();
            let msig = format!(
                "{}|{}|{}|{}|{}|{}|{}",
                m.has_session as u8,
                m.title,
                m.artist,
                m.playing as u8,
                m.position,
                m.duration,
                m.cover_data_url.is_some() as u8
            );
            if msig != last_media_sig {
                last_media_sig = msig;
                let _ = app.emit("media:sync", &m);
            }

            let a = win::audio::get_audio_state();
            let asig = format!("{}|{}", a.volume, a.muted as u8);
            if asig != last_audio_sig {
                last_audio_sig = asig;
                let _ = app.emit("audio:sync", &a);
            }
        }
    });
}

fn spawn_apps_watcher(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last_sig = String::new();
        loop {
            std::thread::sleep(Duration::from_millis(2000));
            if DOCK_IS_OFF.load(Ordering::SeqCst) {
                continue;
            }
            let apps = merge_running_and_pinned();
            let sig: String = apps
                .iter()
                .map(|a| format!("{}|{}|{}|{};", a.id, a.running as u8, a.active as u8, a.window_count))
                .collect();
            if sig != last_sig {
                last_sig = sig;
                let _ = app.emit("apps:sync", &apps);
            }
        }
    });
}

fn spawn_watchdog_once() {
    if WATCHDOG_SPAWNED.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let wd = dir.join("antisky-watchdog.exe");
            if wd.exists() {
                let pid = std::process::id().to_string();
                let _ = std::process::Command::new(wd).args(["--pid", &pid]).spawn();
            }
        }
    }
}

fn get_monitor_metrics_by_index(app: &AppHandle, monitor_index: usize) -> (i32, i32, i32, i32, f64) {
    if let Some(dock) = app.get_webview_window("dock") {
        if let Ok(list) = dock.available_monitors() {
            if let Some(mon) = list.get(monitor_index).or_else(|| list.first()) {
                let pos = mon.position();
                let size = mon.size();
                let scale = mon.scale_factor();
                return (pos.x, pos.y, size.width as i32, size.height as i32, scale);
            }
        }
        if let Ok(Some(mon)) = dock.primary_monitor() {
            let pos = mon.position();
            let size = mon.size();
            let scale = mon.scale_factor();
            return (pos.x, pos.y, size.width as i32, size.height as i32, scale);
        }
    }
    (0, 0, 1920, 1080, 1.0)
}

#[tauri::command]
fn list_monitors(app: AppHandle) -> Vec<MonitorInfo> {
    let Some(dock) = app.get_webview_window("dock") else {
        return vec![];
    };
    let primary_pos = dock
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| (m.position().x, m.position().y));

    let Ok(list) = dock.available_monitors() else {
        return vec![];
    };

    list.into_iter()
        .enumerate()
        .map(|(index, m)| {
            let is_primary = primary_pos
                .map(|(px, py)| px == m.position().x && py == m.position().y)
                .unwrap_or(index == 0);
            MonitorInfo {
                index,
                name: m.name().cloned().unwrap_or_else(|| format!("Monitor {}", index + 1)),
                width: m.size().width,
                height: m.size().height,
                scale: m.scale_factor(),
                is_primary,
            }
        })
        .collect()
}

#[tauri::command]
fn sync_dock_geometry(
    app: AppHandle,
    height: f64,
    pos: String,
    mini: bool,
    width: Option<f64>,
    monitor_index: Option<usize>,
    width_mode: Option<String>,
    pinned_bar: Option<bool>,
) -> Result<(), String> {
    let Some(dock) = app.get_webview_window("dock") else {
        return Ok(());
    };
    let mon_idx = monitor_index.unwrap_or_else(|| ACTIVE_MONITOR_IDX.load(Ordering::SeqCst));
    ACTIVE_MONITOR_IDX.store(mon_idx, Ordering::SeqCst);

    let (mx, my, mw, mh, scale) = get_monitor_metrics_by_index(&app, mon_idx);
    let screen_logical_w = mw as f64 / scale;
    let is_pinned = pinned_bar.unwrap_or(false);
    let wm = width_mode.as_deref().unwrap_or("compact");

    let target_full_w = match wm {
        "full" => (screen_logical_w - 8.0).max(640.0),
        "wide" => (screen_logical_w * 0.88).clamp(800.0, screen_logical_w - 16.0),
        _ => (screen_logical_w - 24.0).clamp(640.0, 1160.0),
    };

    let logical_w = if is_pinned {
        screen_logical_w
    } else if mini {
        width.unwrap_or(620.0).clamp(420.0, screen_logical_w - 24.0)
    } else {
        target_full_w
    };
    let logical_h = height.clamp(76.0, 520.0);

    let phys_w = if is_pinned {
        mw as u32
    } else {
        (logical_w * scale).round() as u32
    };
    let phys_h = (logical_h * scale).round() as u32;

    let x = if is_pinned {
        mx
    } else {
        mx + ((mw - phys_w as i32) / 2)
    };
    let margin = if is_pinned { 0 } else { (2.0 * scale).round() as i32 };
    let taskbar_hidden = win::taskbar::is_taskbar_hidden() || is_pinned;
    let (_, wy, _, wh) = get_monitor_work_area(mx, my, mw, mh);

    let y = if pos == "top" {
        if taskbar_hidden { my + margin } else { wy + margin }
    } else if taskbar_hidden {
        my + mh - phys_h as i32 - margin
    } else {
        // Place cleanly above Windows Taskbar when Taskbar is visible so Dock never sinks under it
        wy + wh - phys_h as i32 - margin
    };

    // Skip redundant native resize/reposition calls to prevent layout/hit-test stutter
    {
        let mut last = LAST_DOCK_GEO.lock().unwrap();
        if (last.0 - x).abs() <= 1
            && (last.1 - y).abs() <= 1
            && last.2.abs_diff(phys_w) <= 2
            && last.3.abs_diff(phys_h) <= 2
        {
            return Ok(());
        }
        *last = (x, y, phys_w, phys_h);
    }

    // Keep AppBar reservation synced BEFORE positioning the dock so AppBar never shifts our HWND
    let replace_on = {
        let mut cfg = LAST_REPLACE_CFG.lock().unwrap();
        cfg.2 = logical_h;
        cfg.0 || is_pinned
    };
    if replace_on && !DOCK_IS_OFF.load(Ordering::SeqCst) {
        if let Ok(raw_hwnd) = dock.hwnd() {
            win::appbar::set_appbar(
                raw_hwnd.0 as isize,
                pos == "top",
                mx,
                my,
                mw,
                mh,
                phys_h as i32,
            );
        }
    }

    // Always use Tauri's set_size/set_position so WebView2's inner controller bounds resize in lockstep
    let _ = dock.set_size(PhysicalSize::new(phys_w, phys_h));
    let _ = dock.set_position(PhysicalPosition::new(x, y));

    // Keep Z-order on top without overriding WRY's size/position
    #[cfg(target_os = "windows")]
    if let Ok(raw_hwnd) = dock.hwnd() {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        };
        unsafe {
            let _ = SetWindowPos(
                HWND(raw_hwnd.0),
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }
    Ok(())
}

#[tauri::command]
fn set_dock_off(
    app: AppHandle,
    off: bool,
    pos: String,
    monitor_index: Option<usize>,
) -> Result<(), String> {
    DOCK_IS_OFF.store(off, Ordering::SeqCst);
    let mon_idx = monitor_index.unwrap_or_else(|| ACTIVE_MONITOR_IDX.load(Ordering::SeqCst));
    ACTIVE_MONITOR_IDX.store(mon_idx, Ordering::SeqCst);

    let (mx, my, mw, mh, scale) = get_monitor_metrics_by_index(&app, mon_idx);

    if let Some(dock) = app.get_webview_window("dock") {
        if off {
            win::appbar::remove_appbar();
            let _ = dock.hide();
        } else {
            let _ = dock.show();
        }
    }

    if let Some(restore) = app.get_webview_window("restore") {
        if off {
            let rw = (220.0 * scale).round() as i32;
            let rh = (24.0 * scale).round() as i32;
            let x = mx + (mw - rw) / 2;
            let taskbar_hidden = win::taskbar::is_taskbar_hidden();
            let (_, wy, _, wh) = get_monitor_work_area(mx, my, mw, mh);
            let y = if pos == "top" {
                if taskbar_hidden { my } else { wy }
            } else if taskbar_hidden {
                my + mh - rh
            } else {
                // Place cleanly above Windows Taskbar so restore line is never buried under it
                wy + wh - rh
            };
            let _ = restore.set_size(PhysicalSize::new(rw as u32, rh as u32));
            let _ = restore.set_position(PhysicalPosition::new(x, y));
            let _ = restore.show();
        } else {
            let _ = restore.hide();
        }
    }

    if off {
        for lbl in ["calendar", "preview"] {
            if let Some(w) = app.get_webview_window(lbl) {
                let _ = w.hide();
            }
        }
    }

    Ok(())
}

#[tauri::command]
fn restore_dock(app: AppHandle) -> Result<(), String> {
    let _ = set_dock_off(app.clone(), false, "bottom".into(), None);
    *LAST_DOCK_GEO.lock().unwrap() = (0, 0, 0, 0);
    let _ = app.emit("dock:restore", ());
    Ok(())
}

#[tauri::command]
fn set_hide_taskbar_only(app: AppHandle, hidden: bool) -> Result<(), String> {
    HIDE_TASKBAR_ONLY.store(hidden, Ordering::SeqCst);
    if hidden {
        spawn_watchdog_once();
        win::taskbar::hide_windows_taskbar();
    } else {
        let (replace_on, _, _) = LAST_REPLACE_CFG.lock().unwrap().clone();
        if !replace_on {
            win::taskbar::restore_windows_taskbar();
        }
    }
    // Force dock to reposition cleanly relative to taskbar visibility
    *LAST_DOCK_GEO.lock().unwrap() = (0, 0, 0, 0);
    let _ = app.emit("dock:reposition", ());
    Ok(())
}

#[tauri::command]
fn set_replace_taskbar(
    app: AppHandle,
    enabled: bool,
    pos: String,
    height: f64,
    monitor_index: Option<usize>,
) -> Result<(), String> {
    let mon_idx = monitor_index.unwrap_or_else(|| ACTIVE_MONITOR_IDX.load(Ordering::SeqCst));
    ACTIVE_MONITOR_IDX.store(mon_idx, Ordering::SeqCst);

    {
        let mut cfg = LAST_REPLACE_CFG.lock().unwrap();
        *cfg = (enabled, pos.clone(), height);
    }

    if enabled {
        spawn_watchdog_once();
        win::taskbar::hide_windows_taskbar();
        if let Some(dock) = app.get_webview_window("dock") {
            let (mx, my, mw, mh, scale) = get_monitor_metrics_by_index(&app, mon_idx);
            let phys_h = (height.clamp(84.0, 520.0) * scale).round() as i32;
            if let Ok(raw_hwnd) = dock.hwnd() {
                win::appbar::set_appbar(
                    raw_hwnd.0 as isize,
                    pos == "top",
                    mx,
                    my,
                    mw,
                    mh,
                    phys_h,
                );
            }
        }
    } else {
        win::appbar::remove_appbar();
        if !HIDE_TASKBAR_ONLY.load(Ordering::SeqCst) {
            win::taskbar::restore_windows_taskbar();
        }
    }

    // Force dock to snap immediately to the new work area / screen edge
    *LAST_DOCK_GEO.lock().unwrap() = (0, 0, 0, 0);
    let _ = app.emit("dock:reposition", ());
    Ok(())
}

#[tauri::command]
fn set_fullscreen_auto_hide(enabled: bool) -> Result<(), String> {
    FULLSCREEN_AUTO_HIDE.store(enabled, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
fn restore_system_taskbar(app: AppHandle) -> Result<(), String> {
    {
        let mut cfg = LAST_REPLACE_CFG.lock().unwrap();
        cfg.0 = false;
    }
    win::appbar::remove_appbar();
    win::taskbar::restore_windows_taskbar();
    let _ = app.emit("taskbar:restored", ());
    Ok(())
}

#[tauri::command]
fn toggle_settings_window(app: AppHandle, open: Option<bool>) -> Result<(), String> {
    let Some(win) = app.get_webview_window("settings") else {
        return Ok(());
    };
    let should_open = match open {
        Some(v) => v,
        None => !win.is_visible().unwrap_or(false),
    };
    if should_open {
        let _ = win.center();
        let _ = win.show();
        let _ = win.set_focus();
    } else {
        let _ = win.hide();
    }
    Ok(())
}

#[tauri::command]
fn toggle_calendar_window(
    app: AppHandle,
    anchor_x: f64,
    pos: String,
    open: Option<bool>,
) -> Result<(), String> {
    let (Some(dock), Some(cal)) = (
        app.get_webview_window("dock"),
        app.get_webview_window("calendar"),
    ) else {
        return Ok(());
    };

    let should_open = match open {
        Some(v) => v,
        None => !cal.is_visible().unwrap_or(false),
    };

    if !should_open {
        let _ = cal.hide();
        return Ok(());
    }

    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let (mx, my, mw, mh, scale) = get_monitor_metrics_by_index(&app, mon_idx);
    let dock_pos = dock.outer_position().unwrap_or(PhysicalPosition::new(mx, my));
    let dock_size = dock.outer_size().unwrap_or(PhysicalSize::new(1120, 260));
    let cal_size = cal.outer_size().unwrap_or(PhysicalSize::new(332, 440));

    let raw_x = dock_pos.x + (anchor_x * scale).round() as i32;
    let x = raw_x.clamp(mx + 8, mx + mw - cal_size.width as i32 - 8);
    let gap = (8.0 * scale).round() as i32;
    let y = if pos == "top" {
        (dock_pos.y + dock_size.height as i32 + gap).min(my + mh - cal_size.height as i32 - 8)
    } else {
        (dock_pos.y - cal_size.height as i32 - gap).max(my + 8)
    };

    let _ = cal.set_position(PhysicalPosition::new(x, y));
    let _ = cal.show();
    let _ = cal.set_focus();
    Ok(())
}

#[tauri::command]
fn show_tab_preview(
    app: AppHandle,
    tab_id: Option<i64>,
    title: String,
    url: String,
    color: String,
    preview_data_url: Option<String>,
    anchor_x: f64,
    pos: String,
) -> Result<(), String> {
    let (Some(dock), Some(pv)) = (
        app.get_webview_window("dock"),
        app.get_webview_window("preview"),
    ) else {
        return Ok(());
    };

    let _ = app.emit(
        "preview:data",
        PreviewPayload {
            tab_id,
            title,
            url,
            color,
            preview_data_url,
        },
    );

    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let (mx, my, mw, mh, scale) = get_monitor_metrics_by_index(&app, mon_idx);
    let dock_pos = dock.outer_position().unwrap_or(PhysicalPosition::new(mx, my));
    let dock_size = dock.outer_size().unwrap_or(PhysicalSize::new(1120, 260));
    let pv_size = pv.outer_size().unwrap_or(PhysicalSize::new(290, 190));

    let center_x = dock_pos.x + (anchor_x * scale).round() as i32;
    let x = (center_x - (pv_size.width as i32 / 2)).clamp(mx + 8, mx + mw - pv_size.width as i32 - 8);
    let gap = (8.0 * scale).round() as i32;
    let y = if pos == "top" {
        (dock_pos.y + dock_size.height as i32 + gap).min(my + mh - pv_size.height as i32 - 8)
    } else {
        (dock_pos.y - pv_size.height as i32 - gap).max(my + 8)
    };

    let _ = pv.set_position(PhysicalPosition::new(x, y));
    let _ = pv.show();
    Ok(())
}

#[tauri::command]
fn hide_tab_preview(app: AppHandle) -> Result<(), String> {
    if let Some(pv) = app.get_webview_window("preview") {
        let _ = pv.hide();
    }
    Ok(())
}

#[tauri::command]
fn push_notification(
    app: AppHandle,
    title: String,
    body: String,
    pos: String,
) -> Result<(), String> {
    if let Some(nt) = app.get_webview_window("notifications") {
        let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
        let (mx, my, mw, mh, scale) = get_monitor_metrics_by_index(&app, mon_idx);
        let nt_size = nt.outer_size().unwrap_or(PhysicalSize::new(300, 360));
        let pad = (14.0 * scale).round() as i32;
        let x = mx + mw - nt_size.width as i32 - pad;
        let y = if pos == "top" {
            my + mh - nt_size.height as i32 - pad
        } else {
            my + pad
        };
        let _ = nt.set_position(PhysicalPosition::new(x, y));
        let _ = nt.show();
    }
    let _ = app.emit("notifications:push", NotificationPayload { title, body });
    Ok(())
}

#[tauri::command]
fn hide_window(app: AppHandle, label: String) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.hide();
    }
    Ok(())
}

#[tauri::command]
fn apply_blur_effect(app: AppHandle, _enabled: bool, theme: String) -> Result<(), String> {
    let is_light = theme == "light";
    for lbl in ["dock", "calendar", "preview", "settings", "notifications", "restore", "launcher"] {
        if let Some(w) = app.get_webview_window(lbl) {
            win::vibrancy::apply_dwm_theme(&w, is_light);
        }
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn get_external_foreground_hwnd() -> Option<isize> {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    unsafe {
        let fg = GetForegroundWindow();
        if fg.0.is_null() {
            return None;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(fg, Some(&mut pid));
        if pid == 0 || pid == std::process::id() {
            return None;
        }
        Some(fg.0 as isize)
    }
}

#[cfg(not(target_os = "windows"))]
fn get_external_foreground_hwnd() -> Option<isize> {
    None
}

fn spawn_fullscreen_watcher(app: AppHandle) {
    std::thread::spawn(move || {
        let mut hidden_for_fs = false;
        let mut last_ext_fg: Option<isize> = get_external_foreground_hwnd();
        loop {
            std::thread::sleep(Duration::from_millis(450));

            // Detect Alt+Tab or switching to another external app while Dock is visible
            let cur_fg = get_external_foreground_hwnd();
            if cur_fg.is_some() && cur_fg != last_ext_fg {
                last_ext_fg = cur_fg;
                if !DOCK_IS_OFF.load(Ordering::SeqCst) {
                    let _ = app.emit("window:switched", ());
                }
            }

            if !FULLSCREEN_AUTO_HIDE.load(Ordering::SeqCst) || DOCK_IS_OFF.load(Ordering::SeqCst) {
                if hidden_for_fs {
                    hidden_for_fs = false;
                    if let Some(dock) = app.get_webview_window("dock") {
                        let _ = dock.show();
                    }
                }
                continue;
            }

            let Some(dock) = app.get_webview_window("dock") else {
                continue;
            };
            let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
            let (mx, my, mw, mh, _) = get_monitor_metrics_by_index(&app, mon_idx);
            let dock_hwnd = dock.hwnd().map(|h| h.0 as isize).unwrap_or(0);

            let fs = win::fullscreen::is_fullscreen_active_on_monitor(mx, my, mw, mh, dock_hwnd);
            if fs && !hidden_for_fs {
                hidden_for_fs = true;
                let _ = dock.hide();
                for lbl in ["calendar", "preview"] {
                    if let Some(w) = app.get_webview_window(lbl) {
                        let _ = w.hide();
                    }
                }
            } else if !fs && hidden_for_fs {
                hidden_for_fs = false;
                let _ = dock.show();
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Layer 2 crash safety: always restore Windows Taskbar & AppBar on panic
    let prev_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        win::appbar::remove_appbar();
        if win::taskbar::is_taskbar_hidden() {
            win::taskbar::restore_windows_taskbar();
        }
        prev_hook(info);
    }));

    let app = tauri::Builder::default()
        .register_uri_scheme_protocol("antiskymedia", |_ctx, req| {
            let raw_path = req.uri().path().trim_start_matches('/');
            let decoded = percent_decode_utf8(raw_path);
            if decoded.is_empty() || decoded.contains("..") || decoded.starts_with('/') || decoded.contains('\\') {
                return tauri::http::Response::builder()
                    .status(400)
                    .body(Vec::new())
                    .unwrap();
            }
            let Some(full) = resolve_media_path(&storage::config::media_dir(), &decoded) else {
                return tauri::http::Response::builder()
                    .status(404)
                    .body(Vec::new())
                    .unwrap();
            };
            let Ok(data) = std::fs::read(&full) else {
                return tauri::http::Response::builder()
                    .status(404)
                    .body(Vec::new())
                    .unwrap();
            };
            let mime = mime_from_ext(&decoded);
            let total = data.len();

            // Support HTTP Range for smooth HTML5 <video> playback & looping
            if let Some(range_val) = req.headers().get("range").and_then(|v| v.to_str().ok()) {
                if let Some(spec) = range_val.strip_prefix("bytes=") {
                    let mut parts = spec.split('-');
                    let start = parts.next().and_then(|s| s.parse::<usize>().ok()).unwrap_or(0);
                    let end = parts
                        .next()
                        .and_then(|s| s.parse::<usize>().ok())
                        .unwrap_or(total.saturating_sub(1))
                        .min(total.saturating_sub(1));
                    if start <= end && start < total {
                        let chunk = data[start..=end].to_vec();
                        return tauri::http::Response::builder()
                            .status(206)
                            .header("Content-Type", mime)
                            .header("Access-Control-Allow-Origin", "*")
                            .header("Accept-Ranges", "bytes")
                            .header("Content-Range", format!("bytes {start}-{end}/{total}"))
                            .header("Content-Length", chunk.len().to_string())
                            .body(chunk)
                            .unwrap();
                    }
                }
            }

            tauri::http::Response::builder()
                .status(200)
                .header("Content-Type", mime)
                .header("Access-Control-Allow-Origin", "*")
                .header("Accept-Ranges", "bytes")
                .header("Content-Length", total.to_string())
                .body(data)
                .unwrap()
        })
        .setup(|app| {
            for (lbl, no_activate) in [
                ("dock", false),
                ("calendar", false),
                ("preview", true),
                ("settings", false),
                ("notifications", true),
                ("restore", false),
                ("launcher", false),
            ] {
                if let Some(w) = app.get_webview_window(lbl) {
                    win::vibrancy::configure_overlay_window(&w, no_activate);
                    win::vibrancy::apply_dwm_theme(&w, false);
                }
            }

            // Emergency hotkey Ctrl+Alt+Shift+T + Fullscreen + Apps + Media/Audio + Sysinfo + Clipboard
            win::hotkey::spawn_emergency_hotkey(app.handle().clone());
            spawn_fullscreen_watcher(app.handle().clone());
            spawn_apps_watcher(app.handle().clone());
            spawn_media_and_audio_watcher(app.handle().clone());
            spawn_sysinfo_watcher(app.handle().clone());
            spawn_clipboard_watcher(app.handle().clone());
            bridge::browser_ws::spawn_browser_ws_server(app.handle().clone());

            // Build System Tray
            let toggle_i = MenuItem::with_id(app, "toggle", "Hiện / Bật lại Dock", true, None::<&str>)?;
            let settings_i = MenuItem::with_id(app, "settings", "Cài đặt Dock", true, None::<&str>)?;
            let restore_tb_i = MenuItem::with_id(
                app,
                "restore_tb",
                "Khôi phục Taskbar Windows (Ctrl+Alt+Shift+T)",
                true,
                None::<&str>,
            )?;
            let quit_i = MenuItem::with_id(app, "quit", "Thoát antiSky Dock", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&toggle_i, &settings_i, &restore_tb_i, &quit_i])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("antiSky Dock")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "toggle" => {
                        let _ = set_dock_off(app.clone(), false, "bottom".into(), None);
                        let _ = app.emit("dock:restore", ());
                    }
                    "settings" => {
                        let _ = toggle_settings_window(app.clone(), Some(true));
                    }
                    "restore_tb" => {
                        let _ = restore_system_taskbar(app.clone());
                    }
                    "quit" => {
                        win::appbar::remove_appbar();
                        win::taskbar::restore_windows_taskbar();
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let _ = set_dock_off(tray.app_handle().clone(), false, "bottom".into(), None);
                        let _ = tray.app_handle().emit("dock:restore", ());
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            tray_builder.build(app)?;

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_monitors,
            get_dock_apps,
            activate_app,
            pin_app,
            unpin_app,
            list_installed_apps,
            get_media_state,
            media_control,
            get_audio_state,
            set_master_volume,
            toggle_mute,
            get_brightness,
            set_brightness,
            sync_global_hotkeys,
            load_app_state,
            save_app_state,
            save_media_file,
            set_clipboard_text,
            browser_command,
            execute_macro,
            get_autostart,
            set_autostart,
            toggle_launcher_window,
            close_app_window,
            get_system_status,
            open_start_menu,
            switch_input_language,
            open_wifi_settings,
            import_live2d_folder,
            export_backup,
            import_backup,
            sync_dock_geometry,
            set_dock_off,
            restore_dock,
            set_hide_taskbar_only,
            set_replace_taskbar,
            set_fullscreen_auto_hide,
            restore_system_taskbar,
            toggle_settings_window,
            toggle_calendar_window,
            show_tab_preview,
            hide_tab_preview,
            push_notification,
            hide_window,
            apply_blur_effect,
        ])
        .build(tauri::generate_context!())
        .expect("error while building antiSky Dock");

    app.run(|_app_handle, event| {
        if let RunEvent::Exit = event {
            // Layer 1 crash safety: restore Taskbar & remove AppBar on normal exit
            win::appbar::remove_appbar();
            win::taskbar::restore_windows_taskbar();
        }
    });
}
