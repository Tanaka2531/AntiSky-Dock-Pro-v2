use crate::core::state::ACTIVE_MONITOR_IDX;
use crate::core::window_manager::{
    bring_popup_above_dock, compute_anchored_popup_pos, enforce_z_order,
    get_monitor_metrics_by_index, position_and_show_settings, position_dynamic_island,
    trim_hidden_window_memory, wake_webview_visibility,
};
use crate::win;
use crate::win::windows_tracker::DockAppEntry;
use serde::{Deserialize, Serialize};
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderAppPayload {
    pub id: Option<String>,
    pub name: String,
    pub path: String,
    pub icon_data_url: Option<String>,
    pub hwnd: Option<isize>,
    pub running: Option<bool>,
    pub active: Option<bool>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderPopupPayload {
    pub id: String,
    pub name: String,
    pub color: Option<String>,
    pub apps: Vec<FolderAppPayload>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PreviewPayload {
    mode: String,
    tab_id: Option<i64>,
    hwnd: Option<isize>,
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

#[tauri::command]
pub fn set_dynamic_island(
    app: AppHandle,
    enabled: bool,
    expanded: Option<bool>,
    visible: Option<bool>,
) -> Result<(), String> {
    position_dynamic_island(&app, enabled, expanded.unwrap_or(false), visible.unwrap_or(enabled))
}

#[tauri::command]
pub fn toggle_settings_window(app: AppHandle, open: Option<bool>) -> Result<(), String> {
    position_and_show_settings(&app, open)?;
    let visible = app
        .get_webview_window("settings")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    let _ = app.emit("popup:visibility", serde_json::json!({ "label": "settings", "open": visible }));
    Ok(())
}

/// Guarantees OS foreground activation + WebView2 `MoveFocus` whenever the user clicks a text input
/// inside a frameless Tauri popup window (`settings`, `launcher`, `calendar`).
#[tauri::command]
pub fn focus_window_input(app: AppHandle, label: String) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(&label) {
        bring_popup_above_dock(&app, &win, true);
    }
    Ok(())
}

#[tauri::command]
pub fn toggle_launcher_window(app: AppHandle, open: Option<bool>) -> Result<(), String> {
    let Some(win) = app.get_webview_window("launcher") else {
        return Ok(());
    };
    let should_open = match open {
        Some(v) => v,
        None => !win.is_visible().unwrap_or(false),
    };
    if should_open {
        let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
        let m = get_monitor_metrics_by_index(&app, mon_idx);
        let lw = (600.0 * m.scale).round() as u32;
        let lh = (420.0 * m.scale).round() as u32;
        let lx = m.x + ((m.w - lw as i32) / 2).max(8);
        let ly = m.y + ((m.h - lh as i32) / 3).max(24);
        let _ = win.set_size(PhysicalSize::new(lw, lh));
        let _ = win.set_position(PhysicalPosition::new(lx, ly));
        wake_webview_visibility(&app, &win);
        let _ = app.emit("launcher:opened", ());
        let _ = win.show();
        bring_popup_above_dock(&app, &win, true);
        // Re-assert WebView2 focus right after the user releases the Alt key from Alt+Space!
        let app_delayed = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(145));
            if let Some(w) = app_delayed.get_webview_window("launcher") {
                if w.is_visible().unwrap_or(false) {
                    crate::core::window_manager::focus_webview_controller(&app_delayed, &w);
                }
            }
        });
    } else {
        let _ = win.hide();
        trim_hidden_window_memory(&app, &win);
        enforce_z_order(&app);
    }
    let _ = app.emit("popup:visibility", serde_json::json!({ "label": "launcher", "open": should_open }));
    Ok(())
}

#[tauri::command]
pub fn toggle_calendar_window(
    app: AppHandle,
    anchor_x: f64,
    anchor_y: Option<f64>,
    pos: String,
    open: Option<bool>,
) -> Result<(), String> {
    let Some(cal) = app.get_webview_window("calendar") else {
        return Ok(());
    };
    let should_open = match open {
        Some(v) => v,
        None => !cal.is_visible().unwrap_or(false),
    };

    if !should_open {
        let _ = cal.hide();
        trim_hidden_window_memory(&app, &cal);
        enforce_z_order(&app);
        let _ = app.emit("popup:visibility", serde_json::json!({ "label": "calendar", "open": false }));
        return Ok(());
    }
    wake_webview_visibility(&app, &cal);

    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let cal_size = PhysicalSize::new(
        (332.0 * m.scale).round() as u32,
        (440.0 * m.scale).round() as u32,
    );
    let _ = cal.set_size(cal_size);
    if let Some(target_pos) =
        compute_anchored_popup_pos(&app, cal_size, anchor_x, anchor_y.unwrap_or(0.0), &pos, false)
    {
        let _ = cal.set_position(target_pos);
    }
    let _ = app.emit("calendar:opened", ());
    let _ = cal.show();
    bring_popup_above_dock(&app, &cal, true);
    let _ = app.emit("popup:visibility", serde_json::json!({ "label": "calendar", "open": true }));
    Ok(())
}

#[tauri::command]
pub fn show_tab_preview(
    app: AppHandle,
    tab_id: Option<i64>,
    title: String,
    url: String,
    color: String,
    preview_data_url: Option<String>,
    anchor_x: f64,
    anchor_y: Option<f64>,
    pos: String,
) -> Result<(), String> {
    let Some(pv) = app.get_webview_window("preview") else {
        return Ok(());
    };

    win::dwm_preview::unregister_thumbnail();
    let _ = app.emit(
        "preview:data",
        PreviewPayload {
            mode: "tab".into(),
            tab_id,
            hwnd: None,
            title,
            url,
            color,
            preview_data_url,
        },
    );

    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let pv_size = PhysicalSize::new(
        (290.0 * m.scale).round() as u32,
        (190.0 * m.scale).round() as u32,
    );
    let _ = pv.set_size(pv_size);
    if let Some(target_pos) =
        compute_anchored_popup_pos(&app, pv_size, anchor_x, anchor_y.unwrap_or(0.0), &pos, true)
    {
        let _ = pv.set_position(target_pos);
    }
    wake_webview_visibility(&app, &pv);
    let _ = pv.show();
    bring_popup_above_dock(&app, &pv, false);
    Ok(())
}

#[tauri::command]
pub fn show_window_preview(
    app: AppHandle,
    hwnd: isize,
    title: String,
    anchor_x: f64,
    anchor_y: Option<f64>,
    pos: String,
) -> Result<(), String> {
    let Some(pv) = app.get_webview_window("preview") else {
        return Ok(());
    };

    let _ = app.emit(
        "preview:data",
        PreviewPayload {
            mode: "window".into(),
            tab_id: None,
            hwnd: Some(hwnd),
            title: title.clone(),
            url: title,
            color: "#3ddbb0".into(),
            preview_data_url: None,
        },
    );

    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let pv_w = (290.0 * m.scale).round() as u32;
    let pv_h = (196.0 * m.scale).round() as u32;
    let pv_size = PhysicalSize::new(pv_w, pv_h);
    let _ = pv.set_size(pv_size);
    if let Some(target_pos) =
        compute_anchored_popup_pos(&app, pv_size, anchor_x, anchor_y.unwrap_or(0.0), &pos, true)
    {
        let _ = pv.set_position(target_pos);
    }
    wake_webview_visibility(&app, &pv);
    let _ = pv.show();
    bring_popup_above_dock(&app, &pv, false);

    if let Ok(dst_raw) = pv.hwnd() {
        let pad = (10.0 * m.scale).round() as i32;
        let top = (36.0 * m.scale).round() as i32;
        let _ = win::dwm_preview::attach_thumbnail(
            dst_raw.0 as isize,
            hwnd,
            pad,
            top,
            (pv_w as i32 - pad).max(pad + 1),
            (pv_h as i32 - pad).max(top + 1),
        );
    }
    Ok(())
}

#[tauri::command]
pub fn hide_tab_preview(app: AppHandle) -> Result<(), String> {
    win::dwm_preview::unregister_thumbnail();
    if let Some(pv) = app.get_webview_window("preview") {
        let _ = pv.hide();
        trim_hidden_window_memory(&app, &pv);
        enforce_z_order(&app);
    }
    Ok(())
}

#[tauri::command]
pub fn push_notification(
    app: AppHandle,
    title: String,
    body: String,
    pos: String,
) -> Result<(), String> {
    if let Some(nt) = app.get_webview_window("notifications") {
        let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
        let m = get_monitor_metrics_by_index(&app, mon_idx);
        let nt_size = nt.outer_size().unwrap_or(PhysicalSize::new(300, 360));
        let pad = (14.0 * m.scale).round() as i32;

        // Place notifications on the opposite side of the Dock so they never overlap
        let x = if pos == "right" {
            m.x + pad
        } else {
            m.x + m.w - nt_size.width as i32 - pad
        };
        let y = if pos == "top" {
            m.y + m.h - nt_size.height as i32 - pad
        } else {
            m.y + pad
        };
        let _ = nt.set_position(PhysicalPosition::new(x, y));
        wake_webview_visibility(&app, &nt);
        let _ = nt.show();
        bring_popup_above_dock(&app, &nt, false);
    }
    let _ = app.emit("notifications:push", NotificationPayload { title, body });
    Ok(())
}

#[tauri::command]
pub fn hide_window(app: AppHandle, label: String) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.hide();
        trim_hidden_window_memory(&app, &w);
        enforce_z_order(&app);
    }
    let _ = app.emit("popup:visibility", serde_json::json!({ "label": label, "open": false }));
    Ok(())
}

#[tauri::command]
pub fn show_app_context_popup(
    app: AppHandle,
    entry: DockAppEntry,
    anchor_x: f64,
    anchor_y: f64,
    pos: String,
) -> Result<(), String> {
    let Some(ctx) = app.get_webview_window("contextmenu") else {
        return Ok(());
    };

    // Estimate height cleanly based on window list & action items
    let win_rows = entry.windows.len().min(6) as u32;
    let base_h: u32 = 136 + if win_rows > 0 { win_rows * 32 + 44 } else { 0 };
    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let pw = (256.0 * m.scale).round() as u32;
    let ph = ((base_h.min(360) as f64) * m.scale).round() as u32;
    let size = PhysicalSize::new(pw, ph);

    let _ = ctx.set_size(size);
    if let Some(target_pos) =
        compute_anchored_popup_pos(&app, size, anchor_x, anchor_y, &pos, true)
    {
        let _ = ctx.set_position(target_pos);
    }

    let _ = app.emit("ctxmenu:data", &entry);
    wake_webview_visibility(&app, &ctx);
    let _ = ctx.show();
    bring_popup_above_dock(&app, &ctx, true);
    let _ = app.emit("popup:visibility", serde_json::json!({ "label": "contextmenu", "open": true }));
    Ok(())
}

#[tauri::command]
pub fn show_folder_popup(
    app: AppHandle,
    folder: FolderPopupPayload,
    anchor_x: f64,
    anchor_y: f64,
    pos: String,
) -> Result<(), String> {
    let Some(ctx) = app.get_webview_window("contextmenu") else {
        return Ok(());
    };

    let app_rows = folder.apps.len().clamp(1, 7) as u32;
    let base_h: u32 = 146 + app_rows * 36;
    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let pw = (268.0 * m.scale).round() as u32;
    let ph = ((base_h.min(410) as f64) * m.scale).round() as u32;
    let size = PhysicalSize::new(pw, ph);

    let _ = ctx.set_size(size);
    if let Some(target_pos) =
        compute_anchored_popup_pos(&app, size, anchor_x, anchor_y, &pos, true)
    {
        let _ = ctx.set_position(target_pos);
    }

    let _ = app.emit("ctxmenu:folder", &folder);
    wake_webview_visibility(&app, &ctx);
    let _ = ctx.show();
    bring_popup_above_dock(&app, &ctx, true);
    let _ = app.emit("popup:visibility", serde_json::json!({ "label": "contextmenu", "open": true }));
    Ok(())
}

#[tauri::command]
pub fn show_volume_popup(
    app: AppHandle,
    volume: u8,
    muted: bool,
    brightness: u8,
    anchor_x: f64,
    anchor_y: f64,
    pos: String,
) -> Result<(), String> {
    let Some(ctx) = app.get_webview_window("contextmenu") else {
        return Ok(());
    };

    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let pw = (248.0 * m.scale).round() as u32;
    let ph = (118.0 * m.scale).round() as u32;
    let size = PhysicalSize::new(pw, ph);

    let _ = ctx.set_size(size);
    if let Some(target_pos) =
        compute_anchored_popup_pos(&app, size, anchor_x, anchor_y, &pos, true)
    {
        let _ = ctx.set_position(target_pos);
    }

    let _ = app.emit(
        "ctxmenu:volume",
        serde_json::json!({
            "volume": volume,
            "muted": muted,
            "brightness": brightness,
        }),
    );
    wake_webview_visibility(&app, &ctx);
    let _ = ctx.show();
    bring_popup_above_dock(&app, &ctx, true);
    let _ = app.emit("popup:visibility", serde_json::json!({ "label": "contextmenu", "open": true }));
    Ok(())
}

#[tauri::command]
pub fn show_systray_popup(
    app: AppHandle,
    anchor_x: f64,
    anchor_y: f64,
    pos: String,
) -> Result<(), String> {
    let Some(ctx) = app.get_webview_window("contextmenu") else {
        return Ok(());
    };
    let icons = win::systray::list_tray_icons();
    let rows = ((icons.len().max(4) + 3) / 4).clamp(1, 4) as u32;
    let base_h: u32 = 96 + rows * 48;
    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let pw = (276.0 * m.scale).round() as u32;
    let ph = ((base_h.min(310) as f64) * m.scale).round() as u32;
    let size = PhysicalSize::new(pw, ph);

    let _ = ctx.set_size(size);
    if let Some(target_pos) =
        compute_anchored_popup_pos(&app, size, anchor_x, anchor_y, &pos, true)
    {
        let _ = ctx.set_position(target_pos);
    }

    let _ = app.emit("ctxmenu:systray", &icons);
    wake_webview_visibility(&app, &ctx);
    let _ = ctx.show();
    bring_popup_above_dock(&app, &ctx, true);
    let _ = app.emit("popup:visibility", serde_json::json!({ "label": "contextmenu", "open": true }));
    Ok(())
}

#[tauri::command]
pub fn invoke_systray_icon(
    hwnd: isize,
    uid: u32,
    callback_msg: u32,
    version: u32,
    button: String,
) -> Result<(), String> {
    win::systray::invoke_tray_icon(hwnd, uid, callback_msg, version, &button)
}

#[tauri::command]
pub fn refresh_systray_icons(app: AppHandle) -> Result<(), String> {
    win::systray::refresh_tray_icons();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(280));
        let icons = win::systray::list_tray_icons();
        let _ = app.emit("ctxmenu:systray-update", &icons);
    });
    Ok(())
}

#[tauri::command]
pub fn show_start_menu_popup(
    app: AppHandle,
    anchor_x: f64,
    anchor_y: f64,
    pos: String,
) -> Result<(), String> {
    let Some(ctx) = app.get_webview_window("contextmenu") else {
        return Ok(());
    };
    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let pw = (428.0 * m.scale).round() as u32;
    let ph = (486.0 * m.scale).round() as u32;
    let size = PhysicalSize::new(pw, ph);

    let _ = ctx.set_size(size);
    if let Some(target_pos) =
        compute_anchored_popup_pos(&app, size, anchor_x, anchor_y, &pos, false)
    {
        let _ = ctx.set_position(target_pos);
    }

    let _ = app.emit("ctxmenu:start", ());
    wake_webview_visibility(&app, &ctx);
    let _ = ctx.show();
    bring_popup_above_dock(&app, &ctx, true);
    let _ = app.emit("popup:visibility", serde_json::json!({ "label": "contextmenu", "open": true }));
    Ok(())
}

#[tauri::command]
pub fn show_quick_settings_popup(
    app: AppHandle,
    online: bool,
    layout: String,
    volume: u8,
    muted: bool,
    brightness: u8,
    eco_mode: bool,
    dynamic_island: bool,
    anchor_x: f64,
    anchor_y: f64,
    pos: String,
) -> Result<(), String> {
    let Some(ctx) = app.get_webview_window("contextmenu") else {
        return Ok(());
    };
    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let pw = (322.0 * m.scale).round() as u32;
    let ph = (330.0 * m.scale).round() as u32;
    let size = PhysicalSize::new(pw, ph);

    let _ = ctx.set_size(size);
    if let Some(target_pos) =
        compute_anchored_popup_pos(&app, size, anchor_x, anchor_y, &pos, true)
    {
        let _ = ctx.set_position(target_pos);
    }

    let _ = app.emit(
        "ctxmenu:quick",
        serde_json::json!({
            "online": online,
            "layout": layout,
            "volume": volume,
            "muted": muted,
            "brightness": brightness,
            "ecoMode": eco_mode,
            "dynamicIsland": dynamic_island,
        }),
    );
    wake_webview_visibility(&app, &ctx);
    let _ = ctx.show();
    bring_popup_above_dock(&app, &ctx, true);
    let _ = app.emit("popup:visibility", serde_json::json!({ "label": "contextmenu", "open": true }));
    Ok(())
}

#[tauri::command]
pub fn apply_blur_effect(app: AppHandle, _enabled: bool, theme: String) -> Result<(), String> {
    let is_light = theme == "light" || theme == "frost";
    for lbl in [
        "dock",
        "calendar",
        "preview",
        "contextmenu",
        "settings",
        "notifications",
        "restore",
        "launcher",
    ] {
        if let Some(w) = app.get_webview_window(lbl) {
            win::vibrancy::apply_dwm_theme(&w, is_light);
        }
    }
    Ok(())
}
