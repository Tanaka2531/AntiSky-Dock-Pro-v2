mod bridge;
mod commands;
mod core;
mod storage;
mod win;
mod workers;

use core::logger::{log_error, log_info};
use core::state::get_current_edge;
use core::window_manager;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, RunEvent};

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
        let suffix = part.find('.').map(|dot| &part[dot..]).unwrap_or("");
        let mut matched = None;
        for entry in entries.flatten() {
            let p = entry.path();
            if (is_last && !p.is_file()) || (!is_last && !p.is_dir()) {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if !suffix.is_empty()
                && name
                    .to_ascii_lowercase()
                    .ends_with(&suffix.to_ascii_lowercase())
            {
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

fn build_empty_response(status: u16) -> tauri::http::Response<Vec<u8>> {
    tauri::http::Response::builder()
        .status(status)
        .body(Vec::new())
        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
}

pub fn set_instance_mutex(h: isize) {
    core::state::set_instance_mutex(h);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Crash safety: log panic & always restore Windows Taskbar + AppBar
    let prev_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        log_error("panic", &format!("Unhandled panic: {info}"));
        win::appbar::remove_appbar();
        if win::taskbar::is_taskbar_hidden() {
            win::taskbar::restore_windows_taskbar();
        }
        prev_hook(info);
    }));

    log_info("boot", "Starting antiSky dock pro 2 v2.0.0");
    win::appbar::cleanup_stale_appbar_on_startup();
    std::thread::spawn(win::autostart::sync_autostart_path_on_boot);

    let app = tauri::Builder::default()
        .register_uri_scheme_protocol("antiskymedia", |_ctx, req| {
            let raw_path = req.uri().path().trim_start_matches('/');
            let decoded = percent_decode_utf8(raw_path);
            if decoded.is_empty()
                || decoded.contains("..")
                || decoded.starts_with('/')
                || decoded.contains('\\')
            {
                return build_empty_response(400);
            }
            let Some(full) = resolve_media_path(&storage::config::media_dir(), &decoded) else {
                return build_empty_response(404);
            };
            let Ok(data) = std::fs::read(&full) else {
                return build_empty_response(404);
            };
            let mime = mime_from_ext(&decoded);
            let total = data.len();

            if let Some(range_val) = req.headers().get("range").and_then(|v| v.to_str().ok()) {
                if let Some(spec) = range_val.strip_prefix("bytes=") {
                    let mut parts = spec.split('-');
                    let start = parts
                        .next()
                        .and_then(|s| s.parse::<usize>().ok())
                        .unwrap_or(0);
                    let end = parts
                        .next()
                        .and_then(|s| s.parse::<usize>().ok())
                        .unwrap_or(total.saturating_sub(1))
                        .min(total.saturating_sub(1));
                    if start <= end && start < total {
                        let chunk = data[start..=end].to_vec();
                        if let Ok(resp) = tauri::http::Response::builder()
                            .status(206)
                            .header("Content-Type", mime)
                            .header("Access-Control-Allow-Origin", "*")
                            .header("Accept-Ranges", "bytes")
                            .header("Content-Range", format!("bytes {start}-{end}/{total}"))
                            .header("Content-Length", chunk.len().to_string())
                            .body(chunk)
                        {
                            return resp;
                        }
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
                .unwrap_or_else(|_| build_empty_response(500))
        })
        .setup(|app| {
            // NOTE: Never apply WS_EX_TOOLWINDOW to interactive dialogs ("settings", "launcher", "calendar", "contextmenu");
            // `skipTaskbar: true` in tauri.conf.json already hides them from Taskbar without breaking WebView2 focus!
            for lbl in [
                "dock",
                "preview",
                "notifications",
                "restore",
                "island",
                "settings",
                "launcher",
                "calendar",
                "contextmenu",
                "desktopwidget",
            ] {
                if let Some(w) = app.get_webview_window(lbl) {
                    win::vibrancy::strip_native_caption_buttons(&w, false);
                }
            }
            for (lbl, no_activate) in [
                ("dock", false),
                ("preview", true),
                ("notifications", true),
                ("restore", false),
                ("island", true),
            ] {
                if let Some(w) = app.get_webview_window(lbl) {
                    win::vibrancy::configure_overlay_window(&w, no_activate);
                    win::vibrancy::apply_dwm_theme(&w, false);
                }
            }
            for lbl in ["settings", "launcher", "calendar", "contextmenu"] {
                if let Some(w) = app.get_webview_window(lbl) {
                    win::vibrancy::apply_dwm_theme(&w, false);
                    win::vibrancy::apply_acrylic_backdrop(&w, true, false);
                }
            }
            for lbl in ["preview", "notifications"] {
                if let Some(w) = app.get_webview_window(lbl) {
                    win::vibrancy::apply_acrylic_backdrop(&w, true, false);
                }
            }
            // Trim idle RAM of secondary WebView2 windows after boot (keep launcher warm for instant Alt+Space)
            for lbl in ["settings", "calendar", "contextmenu", "preview", "notifications", "restore", "island"] {
                if let Some(w) = app.get_webview_window(lbl) {
                    if !w.is_visible().unwrap_or(false) {
                        window_manager::trim_hidden_window_memory(app.handle(), &w);
                    }
                }
            }

            win::hotkey::spawn_emergency_hotkey(app.handle().clone());
            win::systray::start_systray_host_once(app.handle().clone());
            workers::spawn_all_workers(app.handle().clone());
            bridge::browser_ws::spawn_browser_ws_server(app.handle().clone());
            bridge::local_api::spawn_local_api_server(app.handle().clone());

            let toggle_i = MenuItem::with_id(app, "toggle", "Hiện / Bật lại Dock", true, None::<&str>)?;
            let settings_i = MenuItem::with_id(app, "settings", "Cài đặt Dock", true, None::<&str>)?;
            let reset_layout_i = MenuItem::with_id(
                app,
                "reset_layout",
                "Đặt lại vị trí & bố cục mặc định",
                true,
                None::<&str>,
            )?;
            let restore_tb_i = MenuItem::with_id(
                app,
                "restore_tb",
                "Khôi phục Taskbar Windows (Ctrl+Alt+Shift+T)",
                true,
                None::<&str>,
            )?;
            let quit_i = MenuItem::with_id(app, "quit", "Thoát antiSky dock pro 2", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[&toggle_i, &settings_i, &reset_layout_i, &restore_tb_i, &quit_i],
            )?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("antiSky dock pro 2")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "toggle" => {
                        let edge = get_current_edge();
                        let _ = window_manager::set_dock_off(app, false, &edge, None);
                        let _ = app.emit("dock:restore", ());
                    }
                    "settings" => {
                        let app_c = app.clone();
                        let _ = app.run_on_main_thread(move || {
                            let _ = commands::windows::toggle_settings_window(app_c, Some(true));
                        });
                    }
                    "reset_layout" => {
                        let edge = get_current_edge();
                        let _ = window_manager::set_dock_off(app, false, &edge, None);
                        let _ = app.emit("dock:safe-reset", ());
                    }
                    "restore_tb" => {
                        let _ = commands::dock::restore_system_taskbar(app.clone());
                    }
                    "quit" => {
                        win::appbar::remove_appbar();
                        // Only restore Taskbar if antiSky Dock itself hid it (respect external tools like Taskbar Eliminator.exe)
                        if win::taskbar::is_taskbar_hidden() {
                            win::taskbar::restore_windows_taskbar();
                        }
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
                        let edge = get_current_edge();
                        let _ = window_manager::set_dock_off(tray.app_handle(), false, &edge, None);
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
            commands::dock::list_monitors,
            commands::dock::sync_dock_geometry,
            commands::dock::set_dock_off,
            commands::dock::set_dock_eco_mode,
            commands::dock::set_dock_resizable,
            commands::dock::resize_dock_live,
            commands::dock::restore_dock,
            commands::dock::set_hide_taskbar_only,
            commands::dock::set_replace_taskbar,
            commands::dock::set_fullscreen_auto_hide,
            commands::dock::set_intellihide,
            commands::dock::set_dock_hit_regions,
            commands::dock::set_adaptive_glass,
            commands::dock::set_audio_visualizer,
            commands::dock::set_active_widgets,
            commands::dock::get_wallpaper_accent,
            commands::dock::restore_system_taskbar,
            commands::apps::get_dock_apps,
            commands::apps::activate_app,
            commands::apps::pin_app,
            commands::apps::unpin_app,
            commands::apps::reorder_pinned_apps,
            commands::apps::list_installed_apps,
            commands::apps::close_app_window,
            commands::apps::minimize_app_window,
            commands::apps::open_files_with_app,
            commands::media::get_media_state,
            commands::media::media_control,
            commands::media::get_audio_state,
            commands::media::set_master_volume,
            commands::media::toggle_mute,
            commands::media::list_audio_sessions,
            commands::media::set_app_volume,
            commands::media::list_audio_output_devices,
            commands::media::set_default_audio_output,
            commands::media::open_sound_settings,
            commands::media::get_brightness,
            commands::media::set_brightness,
            commands::media::list_brightness_monitors,
            commands::media::set_monitor_brightness,
            commands::system::list_wifi_networks,
            commands::system::connect_wifi_network,
            commands::system::disconnect_wifi,
            commands::media::save_media_file,
            commands::media::import_live2d_folder,
            commands::system::sync_global_hotkeys,
            commands::system::load_app_state,
            commands::system::save_app_state,
            commands::system::browser_command,
            commands::system::execute_macro,
            commands::system::set_hide_shortcut_arrow,
            commands::system::are_desktop_icons_visible,
            commands::system::toggle_desktop_icons,
            commands::system::is_running_as_admin,
            commands::system::restart_as_admin,
            commands::system::quit_dock_app,
            commands::system::get_autostart,
            commands::system::set_autostart,
            commands::system::get_system_status,
            commands::system::open_start_menu,
            commands::system::switch_input_language,
            commands::system::open_wifi_settings,
            commands::system::open_task_manager,
            commands::system::open_notification_center,
            commands::system::list_windows_notifications,
            commands::system::dismiss_windows_notification,
            commands::system::clear_all_windows_notifications,
            commands::system::get_quick_toggles,
            commands::system::open_quick_setting_uri,
            commands::system::open_recycle_bin,
            commands::system::list_systray_icons_inline,
            commands::system::open_tray_overflow,
            commands::system::set_clipboard_text,
            commands::system::export_backup,
            commands::system::import_backup,
            commands::system::open_logs_folder,
            commands::system::get_recent_logs,
            commands::system::check_github_update,
            commands::system::install_github_update,
            commands::windows::toggle_settings_window,
            commands::windows::show_settings_ready,
            commands::windows::focus_window_input,
            commands::windows::set_dynamic_island,
            commands::windows::toggle_launcher_window,
            commands::windows::toggle_calendar_window,
            commands::windows::show_tab_preview,
            commands::windows::show_window_preview,
            commands::windows::show_multi_window_preview,
            commands::windows::hide_tab_preview,
            commands::windows::show_app_context_popup,
            commands::windows::show_folder_popup,
            commands::windows::show_volume_popup,
            commands::windows::show_systray_popup,
            commands::windows::invoke_systray_icon,
            commands::windows::refresh_systray_icons,
            commands::windows::show_start_menu_popup,
            commands::windows::show_quick_settings_popup,
            commands::windows::show_notifications_popup,
            commands::windows::show_weather_popup,
            commands::windows::show_media_popup,
            commands::windows::start_screenshot_snip,
            commands::windows::start_color_picker,
            commands::windows::get_snip_mode,
            commands::windows::get_latest_screenshot,
            commands::windows::clear_latest_screenshot,
            commands::windows::toggle_video_player,
            commands::windows::get_latest_video_payload,
            commands::windows::toggle_tiktok_window,
            commands::windows::get_desktop_luminance,
            commands::windows::get_desktop_region_color,
            commands::windows::sync_desktop_widget,
            commands::windows::copy_screenshot_rgba,
            commands::windows::save_screenshot_png,
            commands::windows::push_notification,
            commands::windows::hide_window,
            commands::windows::apply_blur_effect,
        ])
        .build(tauri::generate_context!())
        .expect("error while building antiSky Dock");

    app.run(|_app_handle, event| match event {
        RunEvent::ExitRequested { api, code, .. } => {
            if code.is_none() {
                api.prevent_exit();
                log_info("lifecycle", "Prevented unexpected ExitRequested (code=None)");
            } else {
                log_info("lifecycle", &format!("ExitRequested with code={code:?}"));
                win::appbar::remove_appbar();
                if win::taskbar::is_taskbar_hidden() {
                    win::taskbar::restore_windows_taskbar();
                }
            }
        }
        RunEvent::Exit => {
            win::appbar::remove_appbar();
            // Only restore Taskbar if antiSky Dock itself hid it (never override Taskbar Eliminator.exe)
            if win::taskbar::is_taskbar_hidden() {
                win::taskbar::restore_windows_taskbar();
            }
        }
        RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::ScaleFactorChanged { .. },
            ..
        } if label == "dock" => {
            core::state::reset_last_dock_geo();
            let _ = _app_handle.emit("dock:reposition", ());
        }
        RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Over { position }),
            ..
        } if label == "dock" => {
            let scale = _app_handle
                .get_webview_window("dock")
                .and_then(|w| w.scale_factor().ok())
                .unwrap_or(1.0)
                .max(0.5);
            let _ = _app_handle.emit(
                "dock:file-drag-over",
                serde_json::json!({
                    "x": position.x / scale,
                    "y": position.y / scale,
                }),
            );
        }
        RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, position }),
            ..
        } if label == "dock" => {
            let scale = _app_handle
                .get_webview_window("dock")
                .and_then(|w| w.scale_factor().ok())
                .unwrap_or(1.0)
                .max(0.5);
            let lx = position.x / scale;
            let ly = position.y / scale;
            let path_strings: Vec<String> = paths
                .iter()
                .map(|p| p.to_string_lossy().to_string())
                .collect();
            let _ = _app_handle.emit(
                "dock:file-drop",
                serde_json::json!({
                    "paths": path_strings,
                    "x": lx,
                    "y": ly,
                }),
            );
        }
        RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::CloseRequested { api, .. },
            ..
        } if label == "dock" => {
            api.prevent_close();
            log_info("lifecycle", "Prevented CloseRequested on dock window");
        }
        RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Destroyed,
            ..
        } if label == "dock" => {
            log_info("lifecycle", "Dock window destroyed");
            win::appbar::remove_appbar();
            if win::taskbar::is_taskbar_hidden() {
                win::taskbar::restore_windows_taskbar();
            }
        }
        _ => {}
    });
}
