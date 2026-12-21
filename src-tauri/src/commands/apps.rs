use crate::core::state::{lock_safe, INSTALLED_CACHE};
use crate::storage::pinned::{load_pinned_apps, save_pinned_apps, PinnedApp};
use crate::win;
use crate::win::windows_tracker::{DockAppEntry, InstalledAppEntry};
use crate::workers::{merge_running_and_pinned, set_running_app_order};
use tauri::{AppHandle, Emitter};

#[tauri::command]
pub async fn get_dock_apps() -> Vec<DockAppEntry> {
    tauri::async_runtime::spawn_blocking(merge_running_and_pinned)
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn activate_app(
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
pub async fn pin_app(app: AppHandle, name: String, path: String) -> Result<Vec<DockAppEntry>, String> {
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
pub async fn unpin_app(app: AppHandle, id: String) -> Result<Vec<DockAppEntry>, String> {
    let merged = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<DockAppEntry>, String> {
        let mut pinned = load_pinned_apps();
        pinned.retain(|p| {
            if p.id.eq_ignore_ascii_case(&id) || p.path.eq_ignore_ascii_case(&id) {
                return false;
            }
            if let Some(tgt) = win::windows_tracker::resolve_shortcut_target_path(&p.path) {
                if tgt.eq_ignore_ascii_case(&id) {
                    return false;
                }
            }
            true
        });
        save_pinned_apps(&pinned)?;
        Ok(merge_running_and_pinned())
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("apps:sync", &merged);
    Ok(merged)
}

#[tauri::command]
pub async fn reorder_pinned_apps(
    app: AppHandle,
    ids: Vec<String>,
) -> Result<Vec<DockAppEntry>, String> {
    let merged = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<DockAppEntry>, String> {
        let mut pinned = load_pinned_apps();
        let mut ordered = Vec::with_capacity(pinned.len());
        for id in &ids {
            if let Some(pos) = pinned
                .iter()
                .position(|p| p.id.eq_ignore_ascii_case(id) || p.path.eq_ignore_ascii_case(id))
            {
                ordered.push(pinned.remove(pos));
            }
        }
        ordered.extend(pinned);
        save_pinned_apps(&ordered)?;
        set_running_app_order(&ids);
        Ok(merge_running_and_pinned())
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("apps:sync", &merged);
    Ok(merged)
}

#[tauri::command]
pub async fn list_installed_apps(force_refresh: Option<bool>) -> Vec<InstalledAppEntry> {
    let force = force_refresh.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        if !force {
            let guard = lock_safe(&INSTALLED_CACHE);
            if let Some(cached) = guard.as_ref() {
                return cached.clone();
            }
        }
        let list = win::windows_tracker::scan_start_menu_apps();
        *lock_safe(&INSTALLED_CACHE) = Some(list.clone());
        list
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
pub async fn close_app_window(hwnd: isize) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || win::windows_tracker::close_window(hwnd))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn minimize_app_window(hwnd: isize) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || win::windows_tracker::minimize_window(hwnd))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn open_files_with_app(app_path: String, files: Vec<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        win::windows_tracker::open_files_with_app(&app_path, &files)
    })
    .await
    .map_err(|e| e.to_string())?
}
