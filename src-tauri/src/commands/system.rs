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
