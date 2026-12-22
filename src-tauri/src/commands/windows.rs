use crate::core::state::ACTIVE_MONITOR_IDX;
use crate::core::window_manager::{
    bring_popup_above_dock, clamp_popup_size, compute_anchored_popup_pos,
    destroy_window_deferred, enforce_z_order, get_monitor_metrics_by_index,
    position_and_show_settings, position_dynamic_island, trim_hidden_window_memory,
    wake_webview_visibility, PopupAlign,
};
use crate::win;
use crate::win::windows_tracker::DockAppEntry;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};

static CALENDAR_ACTIVE: AtomicBool = AtomicBool::new(false);
static SETTINGS_PENDING_SHOW: AtomicBool = AtomicBool::new(false);

static LATEST_SNIP_MODE: OnceLock<Mutex<String>> = OnceLock::new();
static LATEST_VIDEO_PAYLOAD: OnceLock<Mutex<Option<serde_json::Value>>> = OnceLock::new();

fn snip_mode_store() -> &'static Mutex<String> {
    LATEST_SNIP_MODE.get_or_init(|| Mutex::new("snip".to_string()))
}

fn video_payload_store() -> &'static Mutex<Option<serde_json::Value>> {
    LATEST_VIDEO_PAYLOAD.get_or_init(|| Mutex::new(None))
}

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
    pub mode: Option<String>,
    pub show_names: Option<bool>,
    pub apps: Vec<FolderAppPayload>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MultiWindowPreviewItem {
    pub hwnd: isize,
    pub title: String,
    pub active: bool,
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
    windows: Option<Vec<MultiWindowPreviewItem>>,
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
pub fn show_settings_ready(app: AppHandle) -> Result<(), String> {
    if SETTINGS_PENDING_SHOW.swap(false, Ordering::SeqCst) {
        let _ = position_and_show_settings(&app, Some(true));
        let _ = app.emit("popup:visibility", serde_json::json!({ "label": "settings", "open": true }));
    }
    Ok(())
}

#[tauri::command]
pub fn toggle_settings_window(app: AppHandle, open: Option<bool>) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("settings") {
        let should_open = match open {
            Some(v) => v,
            None => !win.is_visible().unwrap_or(false),
        };
        if !should_open {
            SETTINGS_PENDING_SHOW.store(false, Ordering::SeqCst);
            let _ = win.hide();
            enforce_z_order(&app);
            let _ = app.emit("popup:visibility", serde_json::json!({ "label": "settings", "open": false }));
            return Ok(());
        }
        SETTINGS_PENDING_SHOW.store(false, Ordering::SeqCst);
        position_and_show_settings(&app, Some(true))?;
        let _ = app.emit("popup:visibility", serde_json::json!({ "label": "settings", "open": true }));
        return Ok(());
    }

    if matches!(open, Some(false)) {
        SETTINGS_PENDING_SHOW.store(false, Ordering::SeqCst);
        let _ = app.emit("popup:visibility", serde_json::json!({ "label": "settings", "open": false }));
        return Ok(());
    }

    // Lazy-create settings hidden and wait for JS `show_settings_ready` (or 1500ms fallback)
    // so the user never sees a blank white/3-button frame while WebView2 initializes.
    SETTINGS_PENDING_SHOW.store(true, Ordering::SeqCst);
    let app_c = app.clone();
    std::thread::spawn(move || {
        if let Ok(_win) = WebviewWindowBuilder::new(&app_c, "settings", WebviewUrl::App("settings.html".into()))
            .title("Cài đặt dock")
            .inner_size(1120.0, 750.0)
            .center()
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .visible(false)
            .build()
        {
            let app_ui = app_c.clone();
            let _ = app_c.run_on_main_thread(move || {
                win::vibrancy::strip_native_caption_buttons(&_win, false);
                win::vibrancy::apply_dwm_theme(&_win, false);
                let _ = &app_ui;
            });
            std::thread::sleep(std::time::Duration::from_millis(1500));
            if SETTINGS_PENDING_SHOW.swap(false, Ordering::SeqCst) {
                let _ = position_and_show_settings(&app_c, Some(true));
                let _ = app_c.emit("popup:visibility", serde_json::json!({ "label": "settings", "open": true }));
            }
        } else {
            SETTINGS_PENDING_SHOW.store(false, Ordering::SeqCst);
        }
    });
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
        let ln_size = clamp_popup_size(m, 600.0, 420.0);
        let lw = ln_size.width;
        let lh = ln_size.height;
        let pad = (8.0 * m.scale).round() as i32;
        let lx = m.x + ((m.w - lw as i32) / 2).max(pad);
        let ly = (m.y + (m.h - lh as i32) / 3).clamp(m.y + pad, (m.y + m.h - lh as i32 - pad).max(m.y + pad));
        let _ = win.set_size(ln_size);
        let _ = win.set_position(PhysicalPosition::new(lx, ly));
        win::vibrancy::strip_native_caption_buttons(&win, false);
        win::vibrancy::apply_rounded_rgn_win10(&win, lw, lh, (8.0 * m.scale).round() as i32);
        let _ = win.with_webview(|wv| unsafe {
            let _ = wv.controller().SetIsVisible(true);
        });
        let _ = win.show();
        bring_popup_above_dock(&app, &win, true);
        let _ = win.eval("window.focus();const el=document.getElementById('ln-q');if(el){el.focus();}");
        let _ = app.emit("launcher:opened", ());
        // Wait for Alt key release (when triggered via Alt+Space) then perform one clean focus pass,
        // AND watch VK_ESCAPE while launcher is visible so Esc ALWAYS closes it 100% reliably
        let app_delayed = app.clone();
        std::thread::spawn(move || {
            #[cfg(target_os = "windows")]
            {
                use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_MENU};
                for _ in 0..24 {
                    let alt_down =
                        unsafe { (GetAsyncKeyState(VK_MENU.0 as i32) as u16 & 0x8000) != 0 };
                    if !alt_down {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(15));
                }
            }
            // Let Chromium finish processing WM_SYSKEYUP(VK_MENU) before focusing the input
            std::thread::sleep(std::time::Duration::from_millis(45));
            let app_ui = app_delayed.clone();
            let _ = app_delayed.run_on_main_thread(move || {
                if let Some(w) = app_ui.get_webview_window("launcher") {
                    if w.is_visible().unwrap_or(false) {
                        bring_popup_above_dock(&app_ui, &w, true);
                        let _ = app_ui.emit("launcher:focus", ());
                        let _ = w.eval("window.focus();const el=document.getElementById('ln-q');if(el){el.focus();el.setSelectionRange(el.value.length,el.value.length);}");
                    }
                }
            });
            std::thread::sleep(std::time::Duration::from_millis(90));
            let app_ui2 = app_delayed.clone();
            let _ = app_delayed.run_on_main_thread(move || {
                if let Some(w) = app_ui2.get_webview_window("launcher") {
                    if w.is_visible().unwrap_or(false) {
                        bring_popup_above_dock(&app_ui2, &w, true);
                        let _ = w.eval("window.focus();const el=document.getElementById('ln-q');if(el){el.focus();el.setSelectionRange(el.value.length,el.value.length);}");
                    }
                }
            });
            #[cfg(target_os = "windows")]
            {
                use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_ESCAPE};
                // Clear any stale Esc press
                unsafe {
                    let _ = GetAsyncKeyState(VK_ESCAPE.0 as i32);
                }
                loop {
                    std::thread::sleep(std::time::Duration::from_millis(45));
                    let visible = app_delayed
                        .get_webview_window("launcher")
                        .and_then(|w| w.is_visible().ok())
                        .unwrap_or(false);
                    if !visible {
                        break;
                    }
                    let esc_down = unsafe { (GetAsyncKeyState(VK_ESCAPE.0 as i32) as u16 & 0x8000) != 0 };
                    if esc_down {
                        let app_close = app_delayed.clone();
                        let _ = app_delayed.run_on_main_thread(move || {
                            let _ = toggle_launcher_window(app_close, Some(false));
                        });
                        break;
                    }
                }
            }
        });
    } else {
        let _ = win.hide();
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
    let Some(ctx) = app.get_webview_window("contextmenu") else {
        return Ok(());
    };
    let cal_visible = CALENDAR_ACTIVE.load(Ordering::SeqCst) && ctx.is_visible().unwrap_or(false);
    let should_open = match open {
        Some(v) => v,
        None => !cal_visible,
    };

    if !should_open {
        CALENDAR_ACTIVE.store(false, Ordering::SeqCst);
        let _ = ctx.hide();
        trim_hidden_window_memory(&app, &ctx);
        enforce_z_order(&app);
        let _ = app.emit("popup:visibility", serde_json::json!({ "label": "calendar", "open": false }));
        return Ok(());
    }

    CALENDAR_ACTIVE.store(true, Ordering::SeqCst);
    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let cal_size = clamp_popup_size(m, 560.0, 410.0);
    let _ = ctx.set_size(cal_size);
    win::vibrancy::apply_rounded_rgn_win10(&ctx, cal_size.width, cal_size.height, (8.0 * m.scale).round() as i32);
    if let Some(target_pos) =
        compute_anchored_popup_pos(&app, cal_size, anchor_x, anchor_y.unwrap_or(0.0), &pos, PopupAlign::Center)
    {
        let _ = ctx.set_position(target_pos);
    }
    let _ = app.emit("ctxmenu:calendar", ());
    wake_webview_visibility(&app, &ctx);
    win::vibrancy::strip_native_caption_buttons(&ctx, false);
    let _ = ctx.show();
    bring_popup_above_dock(&app, &ctx, true);
    spawn_ctxmenu_outside_click_watcher(&app);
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
            windows: None,
        },
    );

    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let pv_size = clamp_popup_size(m, 290.0, 190.0);
    let _ = pv.set_size(pv_size);
    win::vibrancy::apply_rounded_rgn_win10(&pv, pv_size.width, pv_size.height, (8.0 * m.scale).round() as i32);
    if let Some(target_pos) =
        compute_anchored_popup_pos(&app, pv_size, anchor_x, anchor_y.unwrap_or(0.0), &pos, PopupAlign::Center)
    {
        let _ = pv.set_position(target_pos);
    }
    wake_webview_visibility(&app, &pv);
    win::vibrancy::strip_native_caption_buttons(&pv, false);
    let _ = pv.show();
    bring_popup_above_dock(&app, &pv, false);
    spawn_preview_auto_hide_watcher(&app);
    Ok(())
}

fn position_preview_atomic(
    pv: &tauri::WebviewWindow,
    pos: Option<PhysicalPosition<i32>>,
    size: PhysicalSize<u32>,
    radius_px: i32,
) {
    #[cfg(target_os = "windows")]
    if let Ok(raw) = pv.hwnd() {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE,
        };
        let (x, y, flags) = match pos {
            Some(p) => (p.x, p.y, SWP_NOACTIVATE),
            None => (0, 0, SWP_NOMOVE | SWP_NOACTIVATE),
        };
        unsafe {
            let _ = SetWindowPos(
                HWND(raw.0),
                HWND_TOPMOST,
                x,
                y,
                size.width as i32,
                size.height as i32,
                flags,
            );
        }
        win::vibrancy::apply_rounded_rgn_win10(pv, size.width, size.height, radius_px);
        return;
    }
    let _ = pv.set_size(size);
    if let Some(p) = pos {
        let _ = pv.set_position(p);
    }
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
    let already_visible = pv.is_visible().unwrap_or(false);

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
            windows: None,
        },
    );

    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let pv_size = clamp_popup_size(m, 290.0, 196.0);
    let pv_w = pv_size.width;
    let pv_h = pv_size.height;
    let target_pos =
        compute_anchored_popup_pos(&app, pv_size, anchor_x, anchor_y.unwrap_or(0.0), &pos, PopupAlign::Center);
    position_preview_atomic(&pv, target_pos, pv_size, (8.0 * m.scale).round() as i32);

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
    if !already_visible {
        wake_webview_visibility(&app, &pv);
        win::vibrancy::strip_native_caption_buttons(&pv, false);
        let _ = pv.show();
        bring_popup_above_dock(&app, &pv, false);
    }
    spawn_preview_auto_hide_watcher(&app);
    Ok(())
}

#[tauri::command]
pub fn show_multi_window_preview(
    app: AppHandle,
    windows: Vec<MultiWindowPreviewItem>,
    anchor_x: f64,
    anchor_y: Option<f64>,
    pos: String,
) -> Result<(), String> {
    let Some(pv) = app.get_webview_window("preview") else {
        return Ok(());
    };
    let items: Vec<MultiWindowPreviewItem> = windows.into_iter().take(4).collect();
    if items.is_empty() {
        return Ok(());
    }
    let already_visible = pv.is_visible().unwrap_or(false);

    let _ = app.emit(
        "preview:data",
        PreviewPayload {
            mode: "multi-window".into(),
            tab_id: None,
            hwnd: None,
            title: String::new(),
            url: String::new(),
            color: "#4fc0ff".into(),
            preview_data_url: None,
            windows: Some(items.clone()),
        },
    );

    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let card_w = 232.0;
    let gap = 8.0;
    let outer = 16.0;
    let count = items.len() as f64;
    let logical_w = count * card_w + (count - 1.0) * gap + outer;
    let logical_h = 204.0;
    let pv_size = clamp_popup_size(m, logical_w, logical_h);
    let pv_h = pv_size.height;
    let target_pos =
        compute_anchored_popup_pos(&app, pv_size, anchor_x, anchor_y.unwrap_or(0.0), &pos, PopupAlign::Center);
    position_preview_atomic(&pv, target_pos, pv_size, (8.0 * m.scale).round() as i32);

    if let Ok(dst_raw) = pv.hwnd() {
        let mut slots = Vec::with_capacity(items.len());
        let top = (40.0 * m.scale).round() as i32;
        let bottom = (pv_h as i32 - (14.0 * m.scale).round() as i32).max(top + 1);
        for (idx, it) in items.iter().enumerate() {
            let x0 = ((8.0 + idx as f64 * (card_w + gap) + 6.0) * m.scale).round() as i32;
            let x1 = ((8.0 + idx as f64 * (card_w + gap) + card_w - 6.0) * m.scale).round() as i32;
            slots.push((it.hwnd, x0, top, x1.max(x0 + 1), bottom));
        }
        let _ = win::dwm_preview::attach_thumbnails(dst_raw.0 as isize, &slots);
    }
    if !already_visible {
        wake_webview_visibility(&app, &pv);
        win::vibrancy::strip_native_caption_buttons(&pv, false);
        let _ = pv.show();
        bring_popup_above_dock(&app, &pv, false);
    }
    spawn_preview_auto_hide_watcher(&app);
    Ok(())
}

#[cfg(target_os = "windows")]
fn spawn_preview_auto_hide_watcher(app: &AppHandle) {
    use std::sync::atomic::AtomicBool;
    static PREVIEW_WATCHER_RUNNING: AtomicBool = AtomicBool::new(false);
    if PREVIEW_WATCHER_RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app_c = app.clone();
    std::thread::spawn(move || {
        use windows::Win32::Foundation::{HWND, POINT, RECT};
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON,
        };
        use windows::Win32::UI::WindowsAndMessaging::{GetCursorPos, GetWindowRect};

        let mut outside_ticks: u32 = 0;
        loop {
            std::thread::sleep(std::time::Duration::from_millis(120));
            let Some(pv) = app_c.get_webview_window("preview") else {
                break;
            };
            if !pv.is_visible().unwrap_or(false) {
                break;
            }
            let mut pt = POINT::default();
            if unsafe { GetCursorPos(&mut pt) }.is_err() {
                continue;
            }
            let in_rect = |w: &tauri::WebviewWindow, pad: i32| -> bool {
                if let Ok(raw) = w.hwnd() {
                    let mut rc = RECT::default();
                    if unsafe { GetWindowRect(HWND(raw.0), &mut rc) }.is_ok() {
                        return pt.x >= rc.left - pad
                            && pt.x <= rc.right + pad
                            && pt.y >= rc.top - pad
                            && pt.y <= rc.bottom + pad;
                    }
                }
                false
            };
            let inside_pv = in_rect(&pv, 12);
            let inside_dock = app_c
                .get_webview_window("dock")
                .map(|d| in_rect(&d, 12))
                .unwrap_or(false);

            let clicked = unsafe {
                ((GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0)
                    || ((GetAsyncKeyState(VK_RBUTTON.0 as i32) as u16 & 0x8000) != 0)
            };

            if inside_pv || inside_dock {
                outside_ticks = 0;
            } else {
                outside_ticks += 1;
                if clicked || outside_ticks >= 4 {
                    win::dwm_preview::unregister_thumbnail();
                    let _ = pv.hide();
                    trim_hidden_window_memory(&app_c, &pv);
                    enforce_z_order(&app_c);
                    break;
                }
            }
        }
        PREVIEW_WATCHER_RUNNING.store(false, Ordering::SeqCst);
    });
}

#[cfg(not(target_os = "windows"))]
fn spawn_preview_auto_hide_watcher(_app: &AppHandle) {}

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
    if label == "contextmenu" || label == "calendar" {
        CALENDAR_ACTIVE.store(false, Ordering::SeqCst);
    }
    let target_label = if label == "calendar" { "contextmenu" } else { label.as_str() };
    if let Some(w) = app.get_webview_window(target_label) {
        // Keep settings warm once created; destroy only infrequent full-screen/video overlays
        if matches!(target_label, "snip" | "videoplayer") {
            destroy_window_deferred(&app, target_label);
        } else {
            let _ = w.hide();
            trim_hidden_window_memory(&app, &w);
        }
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
    let size = clamp_popup_size(m, 256.0, base_h.min(360) as f64);

    let _ = ctx.set_size(size);
    if let Some(target_pos) =
        compute_anchored_popup_pos(&app, size, anchor_x, anchor_y, &pos, PopupAlign::Center)
    {
        let _ = ctx.set_position(target_pos);
    }

    let _ = app.emit("ctxmenu:data", &entry);
    wake_webview_visibility(&app, &ctx);
    win::vibrancy::strip_native_caption_buttons(&ctx, false);
    let _ = ctx.show();
    bring_popup_above_dock(&app, &ctx, true);
    spawn_ctxmenu_outside_click_watcher(&app);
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

    let is_view = folder.mode.as_deref() == Some("view");
    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let (logical_w, logical_h) = if is_view {
        let n = folder.apps.len();
        // Compact 1 -> 2 -> 4 (2x2) -> 6 (3x2) -> 9 (3x3) -> 12 (4x3) layout
        let cols: u32 = if n <= 1 {
            1
        } else if n <= 4 {
            2
        } else if n <= 9 {
            3
        } else {
            4
        };
        let rows: u32 = (((n.max(1) as u32) + cols - 1) / cols).clamp(1, 4);
        let base_w: f64 = match cols {
            1 => 172.0,
            2 => 218.0,
            3 => 288.0,
            _ => 366.0,
        };
        let base_h: u32 = 54 + rows * 74;
        (base_w, base_h.min(392) as f64)
    } else {
        let app_rows = folder.apps.len().clamp(1, 7) as u32;
        let base_h: u32 = 146 + app_rows * 36;
        (268.0, base_h.min(410) as f64)
    };
    let size = clamp_popup_size(m, logical_w, logical_h);

    let _ = ctx.set_size(size);
    if let Some(target_pos) =
        compute_anchored_popup_pos(&app, size, anchor_x, anchor_y, &pos, PopupAlign::Center)
    {
        let _ = ctx.set_position(target_pos);
    }

    let _ = app.emit("ctxmenu:folder", &folder);
    wake_webview_visibility(&app, &ctx);
    win::vibrancy::strip_native_caption_buttons(&ctx, false);
    let _ = ctx.show();
    bring_popup_above_dock(&app, &ctx, true);
    spawn_ctxmenu_outside_click_watcher(&app);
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

    let devices = win::audio::list_audio_output_devices();
    let dev_rows = devices.len().clamp(1, 5) as f64;
    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let size = clamp_popup_size(m, 348.0, (128.0 + dev_rows * 44.0).min(340.0));

    let _ = ctx.set_size(size);
    win::vibrancy::apply_rounded_rgn_win10(&ctx, size.width, size.height, (8.0 * m.scale).round() as i32);
    if let Some(target_pos) =
        compute_anchored_popup_pos(&app, size, anchor_x, anchor_y, &pos, PopupAlign::Center)
    {
        let _ = ctx.set_position(target_pos);
    }

    let _ = app.emit(
        "ctxmenu:volume",
        serde_json::json!({
            "volume": volume,
            "muted": muted,
            "brightness": brightness,
            "devices": devices,
        }),
    );
    wake_webview_visibility(&app, &ctx);
    win::vibrancy::strip_native_caption_buttons(&ctx, false);
    let _ = ctx.show();
    bring_popup_above_dock(&app, &ctx, true);
    spawn_ctxmenu_outside_click_watcher(&app);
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
    let size = clamp_popup_size(m, 276.0, base_h.min(310) as f64);

    let _ = ctx.set_size(size);
    if let Some(target_pos) =
        compute_anchored_popup_pos(&app, size, anchor_x, anchor_y, &pos, PopupAlign::Center)
    {
        let _ = ctx.set_position(target_pos);
    }

    let _ = app.emit("ctxmenu:systray", &icons);
    wake_webview_visibility(&app, &ctx);
    win::vibrancy::strip_native_caption_buttons(&ctx, false);
    let _ = ctx.show();
    bring_popup_above_dock(&app, &ctx, true);
    spawn_ctxmenu_outside_click_watcher(&app);
    let _ = app.emit("popup:visibility", serde_json::json!({ "label": "contextmenu", "open": true }));
    Ok(())
}

#[tauri::command]
pub async fn invoke_systray_icon(
    hwnd: isize,
    uid: u32,
    callback_msg: u32,
    version: u32,
    button: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        // Let hide_window("contextmenu") + enforce_z_order finish before activating the target app/menu
        std::thread::sleep(std::time::Duration::from_millis(35));
        win::systray::invoke_tray_icon(hwnd, uid, callback_msg, version, &button)
    })
    .await
    .map_err(|e| e.to_string())?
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
    let size = clamp_popup_size(m, 428.0, 486.0);

    let _ = ctx.set_size(size);
    if let Some(target_pos) =
        compute_anchored_popup_pos(&app, size, anchor_x, anchor_y, &pos, PopupAlign::Center)
    {
        let _ = ctx.set_position(target_pos);
    }

    let _ = app.emit("ctxmenu:start", ());
    wake_webview_visibility(&app, &ctx);
    win::vibrancy::strip_native_caption_buttons(&ctx, false);
    let _ = ctx.show();
    bring_popup_above_dock(&app, &ctx, true);
    spawn_ctxmenu_outside_click_watcher(&app);
    let _ = app.emit("popup:visibility", serde_json::json!({ "label": "contextmenu", "open": true }));
    Ok(())
}

#[tauri::command]
pub fn show_notifications_popup(
    app: AppHandle,
    anchor_x: f64,
    anchor_y: f64,
    pos: String,
) -> Result<(), String> {
    let Some(ctx) = app.get_webview_window("contextmenu") else {
        return Ok(());
    };
    let items = win::notifications::list_windows_notifications(30);
    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let size = clamp_popup_size(m, 356.0, 340.0);

    let _ = ctx.set_size(size);
    win::vibrancy::apply_rounded_rgn_win10(&ctx, size.width, size.height, (8.0 * m.scale).round() as i32);
    if let Some(target_pos) =
        compute_anchored_popup_pos(&app, size, anchor_x, anchor_y, &pos, PopupAlign::Center)
    {
        let _ = ctx.set_position(target_pos);
    }

    let _ = app.emit("ctxmenu:notifications", serde_json::json!({ "items": items }));
    wake_webview_visibility(&app, &ctx);
    win::vibrancy::strip_native_caption_buttons(&ctx, false);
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
    let toggles = win::status::get_quick_toggles();
    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let size = clamp_popup_size(m, 356.0, 282.0);

    let _ = ctx.set_size(size);
    win::vibrancy::apply_rounded_rgn_win10(&ctx, size.width, size.height, (8.0 * m.scale).round() as i32);
    if let Some(target_pos) =
        compute_anchored_popup_pos(&app, size, anchor_x, anchor_y, &pos, PopupAlign::Center)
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
            "toggles": toggles,
        }),
    );
    wake_webview_visibility(&app, &ctx);
    win::vibrancy::strip_native_caption_buttons(&ctx, false);
    let _ = ctx.show();
    bring_popup_above_dock(&app, &ctx, true);
    spawn_ctxmenu_outside_click_watcher(&app);
    let _ = app.emit("popup:visibility", serde_json::json!({ "label": "contextmenu", "open": true }));
    Ok(())
}

#[cfg(target_os = "windows")]
fn spawn_ctxmenu_outside_click_watcher(app: &AppHandle) {
    use std::sync::atomic::AtomicBool;
    static WATCHER_RUNNING: AtomicBool = AtomicBool::new(false);
    if WATCHER_RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app_c = app.clone();
    std::thread::spawn(move || {
        use windows::Win32::Foundation::{HWND, POINT, RECT};
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON,
        };
        use windows::Win32::UI::WindowsAndMessaging::{GetCursorPos, GetWindowRect};

        // Wait for the opening click to release
        std::thread::sleep(std::time::Duration::from_millis(240));
        let mut prev_down = true;
        loop {
            std::thread::sleep(std::time::Duration::from_millis(40));
            let Some(ctx) = app_c.get_webview_window("contextmenu") else {
                break;
            };
            if !ctx.is_visible().unwrap_or(false) {
                break;
            }
            let down = unsafe {
                ((GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0)
                    || ((GetAsyncKeyState(VK_RBUTTON.0 as i32) as u16 & 0x8000) != 0)
            };
            if down && !prev_down {
                if let Ok(raw) = ctx.hwnd() {
                    let mut pt = POINT::default();
                    let mut rect = RECT::default();
                    let ok = unsafe {
                        GetCursorPos(&mut pt).is_ok()
                            && GetWindowRect(HWND(raw.0), &mut rect).is_ok()
                    };
                    if ok {
                        let inside = pt.x >= rect.left
                            && pt.x <= rect.right
                            && pt.y >= rect.top
                            && pt.y <= rect.bottom;
                        if !inside {
                            let _ = app_c.emit("ctxmenu:outside-click", ());
                        }
                    }
                }
            }
            prev_down = down;
        }
        WATCHER_RUNNING.store(false, Ordering::SeqCst);
    });
}

#[cfg(not(target_os = "windows"))]
fn spawn_ctxmenu_outside_click_watcher(_app: &AppHandle) {}

#[tauri::command]
pub fn show_weather_popup(
    app: AppHandle,
    weather: serde_json::Value,
    anchor_x: f64,
    anchor_y: f64,
    pos: String,
) -> Result<(), String> {
    let Some(ctx) = app.get_webview_window("contextmenu") else {
        return Ok(());
    };
    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let size = clamp_popup_size(m, 322.0, 202.0);

    let _ = ctx.set_size(size);
    win::vibrancy::apply_rounded_rgn_win10(&ctx, size.width, size.height, (8.0 * m.scale).round() as i32);
    if let Some(target_pos) =
        compute_anchored_popup_pos(&app, size, anchor_x, anchor_y, &pos, PopupAlign::Center)
    {
        let _ = ctx.set_position(target_pos);
    }

    let _ = app.emit("ctxmenu:weather", &weather);
    wake_webview_visibility(&app, &ctx);
    win::vibrancy::strip_native_caption_buttons(&ctx, false);
    let _ = ctx.show();
    bring_popup_above_dock(&app, &ctx, true);
    spawn_ctxmenu_outside_click_watcher(&app);
    let _ = app.emit("popup:visibility", serde_json::json!({ "label": "contextmenu", "open": true }));
    Ok(())
}

#[tauri::command]
pub fn show_media_popup(
    app: AppHandle,
    media: serde_json::Value,
    anchor_x: f64,
    anchor_y: f64,
    pos: String,
) -> Result<(), String> {
    let Some(ctx) = app.get_webview_window("contextmenu") else {
        return Ok(());
    };
    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let size = clamp_popup_size(m, 340.0, 188.0);

    let _ = ctx.set_size(size);
    win::vibrancy::apply_rounded_rgn_win10(&ctx, size.width, size.height, (8.0 * m.scale).round() as i32);
    if let Some(target_pos) =
        compute_anchored_popup_pos(&app, size, anchor_x, anchor_y, &pos, PopupAlign::Center)
    {
        let _ = ctx.set_position(target_pos);
    }

    let _ = app.emit("ctxmenu:media", &media);
    wake_webview_visibility(&app, &ctx);
    win::vibrancy::strip_native_caption_buttons(&ctx, false);
    let _ = ctx.show();
    bring_popup_above_dock(&app, &ctx, true);
    spawn_ctxmenu_outside_click_watcher(&app);
    let _ = app.emit("popup:visibility", serde_json::json!({ "label": "contextmenu", "open": true }));
    Ok(())
}

fn launch_snip_overlay(app: AppHandle, mode: &str) -> Result<(), String> {
    if let Ok(mut guard) = snip_mode_store().lock() {
        *guard = mode.to_string();
    }
    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let data_url = win::screenshot::capture_monitor_png_data_url(m.x, m.y, m.w, m.h)?;
    win::screenshot::store_latest_capture(data_url);

    if let Some(win) = app.get_webview_window("snip") {
        let _ = win.set_position(PhysicalPosition::new(m.x, m.y));
        let _ = win.set_size(PhysicalSize::new(m.w as u32, m.h as u32));
        wake_webview_visibility(&app, &win);
        let _ = app.emit("snip:ready", mode);
        let _ = win.show();
        bring_popup_above_dock(&app, &win, true);
        return Ok(());
    }

    let app_c = app.clone();
    let mode_s = mode.to_string();
    std::thread::spawn(move || {
        let logical_w = (m.w as f64 / m.scale).max(320.0);
        let logical_h = (m.h as f64 / m.scale).max(200.0);
        if let Ok(win) = WebviewWindowBuilder::new(&app_c, "snip", WebviewUrl::App("snip.html".into()))
            .title("antiSky Snip")
            .inner_size(logical_w, logical_h)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .visible(false)
            .build()
        {
            let app_ui = app_c.clone();
            let _ = app_c.run_on_main_thread(move || {
                let _ = win.set_position(PhysicalPosition::new(m.x, m.y));
                let _ = win.set_size(PhysicalSize::new(m.w as u32, m.h as u32));
                win::vibrancy::strip_native_caption_buttons(&win, false);
                let _ = app_ui.emit("snip:ready", mode_s);
                let _ = win.show();
                bring_popup_above_dock(&app_ui, &win, true);
            });
        }
    });
    Ok(())
}

#[tauri::command]
pub fn get_snip_mode() -> String {
    snip_mode_store()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "snip".to_string())
}

#[tauri::command]
pub fn get_latest_video_payload() -> Option<serde_json::Value> {
    video_payload_store().lock().ok().and_then(|g| g.clone())
}

#[tauri::command]
pub fn start_screenshot_snip(app: AppHandle) -> Result<(), String> {
    launch_snip_overlay(app, "snip")
}

#[tauri::command]
pub fn start_color_picker(app: AppHandle) -> Result<(), String> {
    launch_snip_overlay(app, "picker")
}

#[tauri::command]
pub fn get_latest_screenshot() -> String {
    win::screenshot::get_latest_capture()
}

#[tauri::command]
pub fn clear_latest_screenshot() {
    win::screenshot::clear_latest_capture();
}

#[tauri::command]
pub fn toggle_video_player(
    app: AppHandle,
    open: Option<bool>,
    payload: Option<serde_json::Value>,
) -> Result<(), String> {
    if let Some(ref p) = payload {
        if let Ok(mut guard) = video_payload_store().lock() {
            *guard = Some(p.clone());
        }
    }

    if let Some(win) = app.get_webview_window("videoplayer") {
        let should_open = match open {
            Some(v) => v,
            None => !win.is_visible().unwrap_or(false),
        };
        if !should_open {
            destroy_window_deferred(&app, "videoplayer");
            return Ok(());
        }
        wake_webview_visibility(&app, &win);
        if let Some(p) = payload {
            let _ = app.emit("videoplayer:load", p);
        }
        let _ = win.show();
        bring_popup_above_dock(&app, &win, true);
        return Ok(());
    }

    if matches!(open, Some(false)) {
        return Ok(());
    }

    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let vsize = clamp_popup_size(m, 390.0, 258.0);
    let vw = vsize.width;
    let vh = vsize.height;
    let x = m.x + (18.0 * m.scale).round() as i32;
    let y = (m.y + m.h - vh as i32 - (86.0 * m.scale).round() as i32).max(m.y + (8.0 * m.scale).round() as i32);
    let app_c = app.clone();
    std::thread::spawn(move || {
        if let Ok(win) = WebviewWindowBuilder::new(&app_c, "videoplayer", WebviewUrl::App("videoplayer.html".into()))
            .title("antiSky Pinned Video")
            .inner_size(390.0, 258.0)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(true)
            .visible(false)
            .build()
        {
            let app_ui = app_c.clone();
            let _ = app_c.run_on_main_thread(move || {
                let _ = win.set_size(PhysicalSize::new(vw, vh));
                let _ = win.set_position(PhysicalPosition::new(x, y));
                win::vibrancy::strip_native_caption_buttons(&win, true);
                if let Some(p) = payload {
                    let _ = app_ui.emit("videoplayer:load", p);
                }
                let _ = win.show();
                bring_popup_above_dock(&app_ui, &win, true);
            });
        }
    });
    Ok(())
}

#[tauri::command]
pub fn toggle_tiktok_window(_app: AppHandle, open: Option<bool>) -> Result<(), String> {
    if matches!(open, Some(false)) {
        return Ok(());
    }
    // Launch TikTok in a lightweight native Edge/Chrome App Window (zero WebView2 deadlock,
    // zero extra RAM inside antiSky Dock, and keeps the user's existing TikTok login!)
    #[cfg(target_os = "windows")]
    std::thread::spawn(|| {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let candidates = [
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        ];
        for exe in candidates {
            if std::path::Path::new(exe).exists() {
                let launched = Command::new(exe)
                    .args([
                        "--app=https://www.tiktok.com",
                        "--window-size=430,740",
                    ])
                    .creation_flags(CREATE_NO_WINDOW)
                    .spawn()
                    .is_ok();
                if launched {
                    return;
                }
            }
        }
        let _ = crate::win::macros::run_macro("url", "https://www.tiktok.com");
    });
    Ok(())
}

#[derive(Clone, Serialize)]
pub struct DesktopRegionColor {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub lum: u8,
}

#[tauri::command]
pub fn get_desktop_region_color(
    app: AppHandle,
    rx: Option<f64>,
    ry: Option<f64>,
    rw: Option<f64>,
    rh: Option<f64>,
) -> DesktopRegionColor {
    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let fx = rx.unwrap_or(0.2).clamp(0.0, 0.95);
    let fy = ry.unwrap_or(0.15).clamp(0.0, 0.95);
    let fw = rw.unwrap_or(0.6).clamp(0.05, 1.0 - fx);
    let fh = rh.unwrap_or(0.6).clamp(0.05, 1.0 - fy);
    let sx = m.x + (m.w as f64 * fx) as i32;
    let sy = m.y + (m.h as f64 * fy) as i32;
    let sw = ((m.w as f64 * fw) as i32).max(16);
    let sh = ((m.h as f64 * fh) as i32).max(16);
    let (r, g, b, lum) = win::screenshot::sample_region_color(sx, sy, sw, sh);
    DesktopRegionColor { r, g, b, lum }
}

#[tauri::command]
pub fn get_desktop_luminance(
    app: AppHandle,
    rx: Option<f64>,
    ry: Option<f64>,
    rw: Option<f64>,
    rh: Option<f64>,
) -> u8 {
    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(&app, mon_idx);
    let fx = rx.unwrap_or(0.2).clamp(0.0, 0.95);
    let fy = ry.unwrap_or(0.15).clamp(0.0, 0.95);
    let fw = rw.unwrap_or(0.6).clamp(0.05, 1.0 - fx);
    let fh = rh.unwrap_or(0.6).clamp(0.05, 1.0 - fy);
    let sx = m.x + (m.w as f64 * fx) as i32;
    let sy = m.y + (m.h as f64 * fy) as i32;
    let sw = ((m.w as f64 * fw) as i32).max(16);
    let sh = ((m.h as f64 * fh) as i32).max(16);
    win::screenshot::sample_region_luminance(sx, sy, sw, sh)
}

fn configure_and_show_desktop_widget(app: &AppHandle, win: &tauri::WebviewWindow) {
    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(app, mon_idx);
    // Full-monitor transparent wallpaper canvas (behind all windows, 100% click-through)
    let _ = win.set_size(PhysicalSize::new(m.w as u32, m.h as u32));
    let _ = win.set_position(PhysicalPosition::new(m.x, m.y));
    let _ = win.set_ignore_cursor_events(true);
    win::vibrancy::strip_native_caption_buttons(win, false);
    wake_webview_visibility(app, win);

    #[cfg(target_os = "windows")]
    if let Ok(raw) = win.hwnd() {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            GetWindowLongW, IsWindowVisible, SetWindowLongW, SetWindowPos, ShowWindow, GWL_EXSTYLE,
            HWND_BOTTOM, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SW_SHOWNOACTIVATE,
            WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT,
        };
        let hwnd = HWND(raw.0);
        unsafe {
            let ex = GetWindowLongW(hwnd, GWL_EXSTYLE);
            let want = ex | (WS_EX_NOACTIVATE.0 | WS_EX_TOOLWINDOW.0 | WS_EX_TRANSPARENT.0) as i32;
            if want != ex {
                let _ = SetWindowLongW(hwnd, GWL_EXSTYLE, want);
            }
            if !IsWindowVisible(hwnd).as_bool() {
                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            }
            // ALWAYS enforce HWND_BOTTOM LAST so Desktop Widget NEVER covers any app window!
            let _ = SetWindowPos(
                hwnd,
                HWND_BOTTOM,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }
}

#[tauri::command]
pub fn sync_desktop_widget(
    app: AppHandle,
    enabled: bool,
    _pos: String,
    _interactive: Option<bool>,
) -> Result<(), String> {
    static DESKTOP_WIDGET_CREATING: AtomicBool = AtomicBool::new(false);

    crate::core::state::DESKTOP_WIDGET_ON.store(enabled, Ordering::SeqCst);
    if !enabled {
        destroy_window_deferred(&app, "desktopwidget");
        return Ok(());
    }

    if let Some(win) = app.get_webview_window("desktopwidget") {
        configure_and_show_desktop_widget(&app, &win);
        return Ok(());
    }

    if DESKTOP_WIDGET_CREATING.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let app_c = app.clone();
    std::thread::spawn(move || {
        let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
        let m = get_monitor_metrics_by_index(&app_c, mon_idx);
        let built = WebviewWindowBuilder::new(
            &app_c,
            "desktopwidget",
            WebviewUrl::App("desktopwidget.html".into()),
        )
        .title("antiSky Desktop Widget")
        .inner_size((m.w as f64 / m.scale).max(320.0), (m.h as f64 / m.scale).max(200.0))
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(false)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .visible(false)
        .build();

        if let Ok(win) = built {
            let app_ui = app_c.clone();
            let _ = app_c.run_on_main_thread(move || {
                if crate::core::state::DESKTOP_WIDGET_ON.load(Ordering::SeqCst) {
                    configure_and_show_desktop_widget(&app_ui, &win);
                } else {
                    let _ = win.destroy();
                }
            });
        }
        DESKTOP_WIDGET_CREATING.store(false, Ordering::SeqCst);
    });
    Ok(())
}

/// Keeps `desktopwidget` visible when the user presses Win+D (Show Desktop),
/// placing it directly above `WorkerW` / `Progman` without ever covering normal app windows.
#[cfg(target_os = "windows")]
pub fn keep_desktop_widget_visible_on_desktop(app: &AppHandle) {
    use windows::core::w;
    use windows::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, FindWindowExW, FindWindowW, GetWindow, IsIconic, IsWindowVisible,
        SetWindowPos, ShowWindow, GW_HWNDPREV, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        SW_SHOWNOACTIVATE,
    };

    if !crate::core::state::DESKTOP_WIDGET_ON.load(Ordering::SeqCst)
        || crate::core::state::GAME_FULLSCREEN_ACTIVE.load(Ordering::SeqCst)
        || crate::core::state::is_dock_off()
    {
        return;
    }
    let Some(win) = app.get_webview_window("desktopwidget") else {
        return;
    };
    let Ok(raw) = win.hwnd() else {
        return;
    };
    let dw_hwnd = HWND(raw.0);

    unsafe {
        if IsIconic(dw_hwnd).as_bool() || !IsWindowVisible(dw_hwnd).as_bool() {
            let _ = ShowWindow(dw_hwnd, SW_SHOWNOACTIVATE);
        }

        let mut desktop_host = HWND(std::ptr::null_mut());
        if let Ok(pm) = FindWindowW(w!("Progman"), None) {
            if !pm.0.is_null()
                && FindWindowExW(pm, None, w!("SHELLDLL_DefView"), None)
                    .map(|dv| !dv.0.is_null())
                    .unwrap_or(false)
            {
                desktop_host = pm;
            }
        }
        if desktop_host.0.is_null() {
            let mut found: isize = 0;
            unsafe extern "system" fn enum_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
                if let Ok(dv) = FindWindowExW(hwnd, None, w!("SHELLDLL_DefView"), None) {
                    if !dv.0.is_null() {
                        *(lparam.0 as *mut isize) = hwnd.0 as isize;
                        return BOOL(0);
                    }
                }
                BOOL(1)
            }
            let _ = EnumWindows(Some(enum_cb), LPARAM(&mut found as *mut isize as isize));
            if found != 0 {
                desktop_host = HWND(found as *mut _);
            }
        }
        if desktop_host.0.is_null() {
            return;
        }

        match GetWindow(desktop_host, GW_HWNDPREV) {
            Ok(prev) if !prev.0.is_null() => {
                if prev != dw_hwnd {
                    let _ = SetWindowPos(
                        dw_hwnd,
                        prev,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                    );
                }
            }
            _ => {
                let _ = SetWindowPos(
                    dw_hwnd,
                    HWND_TOP,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
                enforce_z_order(app);
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn keep_desktop_widget_visible_on_desktop(_app: &AppHandle) {}

#[tauri::command]
pub async fn copy_screenshot_rgba(width: u32, height: u32, rgba: Vec<u8>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        win::screenshot::copy_rgba_to_clipboard(width, height, &rgba)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_screenshot_png(png_bytes: Vec<u8>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || win::screenshot::save_screenshot_png(&png_bytes))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn apply_blur_effect(app: AppHandle, enabled: bool, theme: String) -> Result<(), String> {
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
            // Apply real Win10/11 Acrylic backdrop to popup windows (never to full-width dock or solid-dark settings)
            if matches!(lbl, "calendar" | "contextmenu" | "preview" | "launcher") {
                win::vibrancy::apply_acrylic_backdrop(&w, enabled, is_light);
            } else if lbl == "dock" {
                // Never apply full-HWND Acrylic to dock because Win11 DWM ignores SetWindowRgn for Acrylic
                win::vibrancy::apply_acrylic_backdrop_dock(&w, false, is_light);
            }
        }
    }
    Ok(())
}
