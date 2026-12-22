use crate::core::logger::{log_error, log_info};
use crate::core::state::{
    get_last_full_dock_geo, is_dock_off, is_eco_mode, reset_last_dock_geo, ACTIVE_MONITOR_IDX,
    DOCK_IS_LOCKED, DYNAMIC_ISLAND_ON, FULLSCREEN_AUTO_HIDE, GAME_FULLSCREEN_ACTIVE,
    INTELLIHIDE_ON, WIDGET_CLIPBOARD_ON, WIDGET_CLOCK_ON, WIDGET_MEDIA_ON, WIDGET_SYSINFO_ON,
    WIDGET_VOLUME_ON,
};
use crate::core::window_manager::{
    enforce_z_order, get_monitor_metrics_by_index, trim_hidden_window_memory,
    wake_webview_visibility,
};
use crate::storage::pinned::load_pinned_apps;
use crate::win;
use crate::win::windows_tracker::DockAppEntry;
use std::collections::{HashMap, HashSet};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::Ordering;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

/// Preserves stable first-seen order for unpinned running apps so switching active windows
/// NEVER reshuffles or jumps the active app to the front of the Dock.
static RUNNING_APP_ORDER: OnceLock<Mutex<Vec<String>>> = OnceLock::new();

fn running_app_order() -> &'static Mutex<Vec<String>> {
    RUNNING_APP_ORDER.get_or_init(|| Mutex::new(Vec::new()))
}

/// Allows user drag-reorder on the Dock to update the stable order of unpinned running apps as well.
pub fn set_running_app_order(ids: &[String]) {
    if let Ok(mut order) = running_app_order().lock() {
        let mut next: Vec<String> = Vec::with_capacity(ids.len() + order.len());
        for id in ids {
            let lower = id.to_ascii_lowercase();
            if !next.contains(&lower) {
                next.push(lower);
            }
        }
        for existing in order.iter() {
            if !next.contains(existing) {
                next.push(existing.clone());
            }
        }
        *order = next;
    }
}

pub fn merge_running_and_pinned() -> Vec<DockAppEntry> {
    let running = win::windows_tracker::scan_running_windows();
    let pinned = load_pinned_apps();

    let mut run_by_id: HashMap<String, DockAppEntry> = running
        .into_iter()
        .map(|a| (a.id.clone(), a))
        .collect();

    let mut result: Vec<DockAppEntry> = Vec::new();
    let mut consumed_running = HashSet::<String>::new();

    // 1. Pinned apps ALWAYS stay in their exact pinned order (running or not).
    //    Resolve `.lnk` targets AND normalize names so pinned shortcuts (e.g. Microsoft Edge.lnk,
    //    Discord.lnk) ALWAYS merge cleanly with their running `.exe` instead of duplicating!
    for p in &pinned {
        let key = p.id.to_ascii_lowercase();
        let resolved_target = win::windows_tracker::resolve_shortcut_target_path(&p.path);
        let target_exe_name = resolved_target
            .as_deref()
            .or(Some(p.path.as_str()))
            .and_then(|s| std::path::Path::new(s).file_name().and_then(|f| f.to_str()))
            .map(|s| s.to_ascii_lowercase())
            .filter(|s| s.ends_with(".exe") && s != "update.exe" && s != "launcher.exe");
        let p_name_norm = p.name.trim().to_ascii_lowercase();

        let matched_key = if run_by_id.contains_key(&key) {
            Some(key.clone())
        } else {
            run_by_id
                .iter()
                .find(|(rk, r)| {
                    if consumed_running.contains(*rk) {
                        return false;
                    }
                    if r.path.eq_ignore_ascii_case(&p.path) {
                        return true;
                    }
                    if let Some(ref tgt) = resolved_target {
                        if r.path.eq_ignore_ascii_case(tgt) {
                            return true;
                        }
                    }
                    if let Some(ref want_exe) = target_exe_name {
                        let r_exe = std::path::Path::new(&r.path)
                            .file_name()
                            .and_then(|f| f.to_str())
                            .map(|s| s.to_ascii_lowercase());
                        if r_exe.as_deref() == Some(want_exe.as_str()) {
                            return true;
                        }
                    }
                    let r_name_norm = r.name.trim().to_ascii_lowercase();
                    if !p_name_norm.is_empty() && !r_name_norm.is_empty() {
                        if r_name_norm == p_name_norm
                            || p_name_norm.ends_with(&format!(" {r_name_norm}"))
                            || r_name_norm.ends_with(&format!(" {p_name_norm}"))
                        {
                            return true;
                        }
                    }
                    false
                })
                .map(|(rk, _)| rk.clone())
        };

        if let Some(rk) = matched_key {
            if let Some(mut app) = run_by_id.remove(&rk) {
                consumed_running.insert(rk);
                app.pinned = true;
                result.push(app);
                continue;
            }
        }

        let icon_data_url = win::windows_tracker::extract_icon_data_url(&p.path);
        result.push(DockAppEntry {
            id: key,
            name: p.name.clone(),
            path: p.path.clone(),
            icon_data_url,
            running: false,
            active: false,
            pinned: true,
            hwnd: None,
            window_count: 0,
            title: p.name.clone(),
            badge_count: 0,
            windows: Vec::new(),
        });
    }

    // 2. Unpinned running apps follow in stable first-seen order (never Z-order!).
    let mut remaining_ids: Vec<String> = run_by_id.keys().cloned().collect();
    // Deterministic tie-breaker for brand-new apps discovered in the same scan
    remaining_ids.sort();

    let ordered_unpinned_ids: Vec<String> = if let Ok(mut order) = running_app_order().lock() {
        // Drop apps that are no longer running (or became pinned)
        order.retain(|id| run_by_id.contains_key(id));
        // Append newly launched unpinned apps to the end
        for id in remaining_ids {
            if !order.contains(&id) {
                order.push(id);
            }
        }
        order.clone()
    } else {
        remaining_ids
    };

    for id in ordered_unpinned_ids {
        if let Some(mut app) = run_by_id.remove(&id) {
            app.pinned = false;
            result.push(app);
        }
    }

    result
}

#[cfg(target_os = "windows")]
fn is_workstation_locked() -> bool {
    #[link(name = "user32")]
    extern "system" {
        fn OpenInputDesktop(
            dw_flags: u32,
            f_inherit: i32,
            dw_desired_access: u32,
        ) -> *mut core::ffi::c_void;
        fn CloseDesktop(h_desktop: *mut core::ffi::c_void) -> i32;
    }
    const DESKTOP_READOBJECTS: u32 = 0x0001;
    unsafe {
        let h = OpenInputDesktop(0, 0, DESKTOP_READOBJECTS);
        if h.is_null() {
            return true;
        }
        CloseDesktop(h);
        false
    }
}

#[cfg(not(target_os = "windows"))]
fn is_workstation_locked() -> bool {
    false
}

/// Runs a periodic worker safely: catches any panic so a Win32/COM glitch never kills antiSky Dock.
fn spawn_safe_loop<F>(name: &'static str, mut tick: F)
where
    F: FnMut() -> Duration + Send + 'static,
{
    std::thread::Builder::new()
        .name(format!("worker-{name}"))
        .spawn(move || loop {
            let sleep_dur = match catch_unwind(AssertUnwindSafe(&mut tick)) {
                Ok(d) => d,
                Err(payload) => {
                    let msg = if let Some(s) = payload.downcast_ref::<&str>() {
                        (*s).to_string()
                    } else if let Some(s) = payload.downcast_ref::<String>() {
                        s.clone()
                    } else {
                        "unknown panic".to_string()
                    };
                    log_error(name, &format!("Worker panicked and recovered: {msg}"));
                    Duration::from_secs(3)
                }
            };
            std::thread::sleep(sleep_dur);
        })
        .ok();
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
        let hwnd_raw = fg.0 as isize;
        crate::core::state::set_last_external_fg_hwnd(hwnd_raw);
        Some(hwnd_raw)
    }
}

#[cfg(not(target_os = "windows"))]
fn get_external_foreground_hwnd() -> Option<isize> {
    None
}

pub fn spawn_all_workers(app: AppHandle) {
    log_info("workers", "Starting all protected background workers");

    // Start OS-level Win32 SetWinEventHook (event-driven window tracking, ~0% idle CPU!)
    win::win_event_hook::start_win_event_hook_once();

    // 1. Event-driven Apps & Instant Maximized-State watcher (wakes in <16ms on SetWinEventHook!)
    static LAST_MAXIMIZED_STATE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    {
        let app = app.clone();
        let mut last_sig = String::new();
        let mut last_evt_seq: u64 = 0;
        let mut last_fg_seq: u64 = 0;
        spawn_safe_loop("apps", move || {
            if is_dock_off() {
                last_evt_seq = win::win_event_hook::wait_for_window_event(
                    last_evt_seq,
                    Duration::from_millis(4000),
                );
                return Duration::from_millis(50);
            }

            // Instant maximized-state check on every WinEvent (zero 500ms lag!)
            if let Some(dock) = app.get_webview_window("dock") {
                let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
                let m = get_monitor_metrics_by_index(&app, mon_idx);
                let dock_hwnd = dock.hwnd().map(|h| h.0 as isize).unwrap_or(0);
                let maximized = win::fullscreen::is_any_window_maximized_on_monitor(
                    m.x, m.y, m.w, m.h, dock_hwnd,
                );
                if LAST_MAXIMIZED_STATE.swap(maximized, Ordering::SeqCst) != maximized {
                    let _ = app.emit("dock:maximized-state", maximized);
                }
            }

            let apps = merge_running_and_pinned();
            let sig: String = apps
                .iter()
                .map(|a| {
                    format!(
                        "{}|{}|{}|{}|{};",
                        a.id, a.running as u8, a.active as u8, a.window_count, a.badge_count
                    )
                })
                .collect();
            if sig != last_sig {
                last_sig = sig;
                let _ = app.emit("apps:sync", &apps);
            }

            let fg_seq = win::win_event_hook::current_foreground_seq();
            if fg_seq != last_fg_seq {
                last_fg_seq = fg_seq;
                if get_external_foreground_hwnd().is_some() {
                    let _ = app.emit("window:switched", ());
                }
                if !is_dock_off() && !GAME_FULLSCREEN_ACTIVE.load(Ordering::SeqCst) {
                    let cfg = crate::core::state::get_replace_cfg();
                    if cfg.enabled && !win::appbar::is_registered() {
                        if let Some(dock) = app.get_webview_window("dock") {
                            if let Ok(raw) = dock.hwnd() {
                                let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
                                let m = get_monitor_metrics_by_index(&app, mon_idx);
                                let bar_logical = if cfg.thickness <= 64.0 {
                                    cfg.thickness.clamp(40.0, 64.0)
                                } else {
                                    48.0
                                };
                                let phys_thick = (bar_logical * m.scale).round() as i32;
                                win::appbar::set_appbar(
                                    raw.0 as isize,
                                    win::appbar::AppBarEdge::from_str(&cfg.edge),
                                    m.x,
                                    m.y,
                                    m.w,
                                    m.h,
                                    phys_thick,
                                );
                            }
                        }
                    }
                    let app_ui = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        enforce_z_order(&app_ui);
                    });
                }
            }
            crate::commands::windows::keep_desktop_widget_visible_on_desktop(&app);

            let max_wait = if is_eco_mode() && !DYNAMIC_ISLAND_ON.load(Ordering::SeqCst) {
                Duration::from_secs(18)
            } else {
                Duration::from_secs(12)
            };
            let next_seq = win::win_event_hook::wait_for_window_event(last_evt_seq, max_wait);
            if next_seq != last_evt_seq {
                last_evt_seq = next_seq;
                // Short 65ms debounce to coalesce bursts of Win32 window events
                Duration::from_millis(65)
            } else {
                Duration::from_millis(10)
            }
        });
    }

    // 2. Media & Audio watcher (Zero-CPU sleep when both widgets & Dynamic Island are disabled!)
    {
        let app = app.clone();
        let mut last_media_sig = String::new();
        let mut last_audio_sig = String::new();
        spawn_safe_loop("media-audio", move || {
            let island_on = DYNAMIC_ISLAND_ON.load(Ordering::Relaxed);
            let want_media = WIDGET_MEDIA_ON.load(Ordering::Relaxed) || island_on;
            let want_vol = WIDGET_VOLUME_ON.load(Ordering::Relaxed);

            if (is_dock_off() && !island_on)
                || DOCK_IS_LOCKED.load(Ordering::Relaxed)
                || GAME_FULLSCREEN_ACTIVE.load(Ordering::Relaxed)
                || (!want_media && !want_vol)
            {
                return Duration::from_millis(4500);
            }

            if want_media {
                let m = win::media::get_media_state();
                let msig = format!(
                    "{}|{}|{}|{}|{}|{}|{}",
                    m.has_session as u8,
                    m.title,
                    m.artist,
                    m.playing as u8,
                    m.position,
                    m.duration,
                    m.cover_data_url.as_ref().map(|s| s.len()).unwrap_or(0)
                );
                if msig != last_media_sig {
                    last_media_sig = msig;
                    let _ = app.emit("media:sync", &m);
                }
            }

            if want_vol && !is_dock_off() {
                let a = win::audio::get_audio_state();
                let asig = format!("{}|{}", a.volume, a.muted as u8);
                if asig != last_audio_sig {
                    last_audio_sig = asig;
                    let _ = app.emit("audio:sync", &a);
                }
            }

            if is_eco_mode() && !island_on {
                Duration::from_millis(6000)
            } else {
                Duration::from_millis(2000)
            }
        });
    }

    // 3. Sysinfo & System Status watcher (Zero-CPU sleep when SysInfo & Clock widgets are disabled!)
    {
        let app = app.clone();
        let mut mon = win::sysinfo::SysMonitor::new();
        spawn_safe_loop("sysinfo", move || {
            let island_on = DYNAMIC_ISLAND_ON.load(Ordering::Relaxed);
            let want_sys = (WIDGET_SYSINFO_ON.load(Ordering::Relaxed) && !is_eco_mode()) || island_on;
            let want_clk = WIDGET_CLOCK_ON.load(Ordering::Relaxed) && !is_dock_off();

            if DOCK_IS_LOCKED.load(Ordering::Relaxed)
                || GAME_FULLSCREEN_ACTIVE.load(Ordering::Relaxed)
                || ((is_dock_off() && !island_on) || (!want_sys && !want_clk))
            {
                return Duration::from_millis(6000);
            }

            if want_sys {
                let stats = mon.sample();
                let _ = app.emit("sysinfo:sync", &stats);
            }
            if want_clk {
                let st = win::status::get_system_status();
                let _ = app.emit("status:sync", &st);
            }

            if is_eco_mode() && !island_on {
                Duration::from_millis(8000)
            } else {
                Duration::from_millis(2500)
            }
        });
    }

    // 4. Clipboard watcher (Zero-CPU sleep when Clipboard widget is disabled or screen is locked!)
    {
        let app = app.clone();
        let mut last_seq = win::clipboard::get_clipboard_sequence();
        spawn_safe_loop("clipboard", move || {
            if !WIDGET_CLIPBOARD_ON.load(Ordering::Relaxed)
                || DOCK_IS_LOCKED.load(Ordering::Relaxed)
                || GAME_FULLSCREEN_ACTIVE.load(Ordering::Relaxed)
                || is_dock_off()
            {
                return Duration::from_millis(3500);
            }
            let seq = win::clipboard::get_clipboard_sequence();
            if seq != last_seq {
                last_seq = seq;
                if let Some(text) = win::clipboard::read_clipboard_text() {
                    let _ = app.emit("clipboard:new", text);
                }
            }
            Duration::from_millis(800)
        });
    }

    // 5. Fullscreen, Intellihide Overlap, Adaptive Glass, Display/DPI Change & Taskbar Eliminator Guard
    {
        let app = app.clone();
        let mut hidden_for_fs = false;
        let mut last_overlapped = false;
        let mut last_maximized = false;
        let mut last_mon_sig: (i32, i32, i32, i32, i32) = (0, 0, 0, 0, 0);
        spawn_safe_loop("fullscreen", move || {
            // Built-in Taskbar Eliminator Guard: if user enabled hide taskbar in antiSky Dock,
            // keep Shell_TrayWnd hidden even if Windows Explorer tries to pop it back up!
            if win::taskbar::is_taskbar_hidden() {
                win::taskbar::preserve_hidden_taskbar_now();
            }

            let locked = is_workstation_locked();
            let prev_locked = DOCK_IS_LOCKED.swap(locked, Ordering::SeqCst);
            if locked != prev_locked {
                let _ = app.emit("dock:lock-state", locked);
            }
            if locked {
                return Duration::from_millis(1200);
            }

            let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
            let m = get_monitor_metrics_by_index(&app, mon_idx);
            let mon_sig = (m.x, m.y, m.w, m.h, (m.scale * 100.0).round() as i32);
            if last_mon_sig.2 != 0 && mon_sig != last_mon_sig {
                last_mon_sig = mon_sig;
                reset_last_dock_geo();
                let _ = app.emit("dock:reposition", ());
            } else {
                last_mon_sig = mon_sig;
            }

            if !is_dock_off() && INTELLIHIDE_ON.load(Ordering::SeqCst) {
                if let Some(dock) = app.get_webview_window("dock") {
                    let dock_hwnd = dock.hwnd().map(|h| h.0 as isize).unwrap_or(0);
                    // Always test against the EXPANDED (full) Dock rect so collapsing to Mini
                    // never causes a expand <-> collapse oscillation loop!
                    let (dx, dy, dw, dh) = get_last_full_dock_geo();
                    let pad = if last_overlapped { 6 } else { 0 };
                    let overlapped = if dw > 20 && dh > 20 {
                        win::fullscreen::is_any_window_overlapping_rect(
                            dx - pad,
                            dy - pad,
                            dx + dw as i32 + pad,
                            dy + dh as i32 + pad,
                            dock_hwnd,
                        )
                    } else {
                        false
                    };
                    if overlapped != last_overlapped {
                        last_overlapped = overlapped;
                        let _ = app.emit("dock:overlap-state", overlapped);
                    }
                }
            } else if last_overlapped {
                last_overlapped = false;
                let _ = app.emit("dock:overlap-state", false);
            }

            if !is_dock_off() {
                if let Some(dock) = app.get_webview_window("dock") {
                    let dock_hwnd = dock.hwnd().map(|h| h.0 as isize).unwrap_or(0);
                    let maximized = win::fullscreen::is_any_window_maximized_on_monitor(
                        m.x, m.y, m.w, m.h, dock_hwnd,
                    );
                    if LAST_MAXIMIZED_STATE.swap(maximized, Ordering::SeqCst) != maximized {
                        last_maximized = maximized;
                        let _ = app.emit("dock:maximized-state", maximized);
                        if maximized && !GAME_FULLSCREEN_ACTIVE.load(Ordering::SeqCst) {
                            let app_ui = app.clone();
                            let _ = app.run_on_main_thread(move || {
                                enforce_z_order(&app_ui);
                            });
                        }
                    }
                }
            } else if LAST_MAXIMIZED_STATE.swap(false, Ordering::SeqCst) || last_maximized {
                last_maximized = false;
                let _ = app.emit("dock:maximized-state", false);
            }

            if !FULLSCREEN_AUTO_HIDE.load(Ordering::SeqCst) || is_dock_off() {
                if hidden_for_fs {
                    hidden_for_fs = false;
                    if let Some(dock) = app.get_webview_window("dock") {
                        let _ = dock.show();
                        enforce_z_order(&app);
                    }
                    let _ = app.emit("dock:fullscreen-state", false);
                }
                return Duration::from_millis(500);
            }

            let Some(dock) = app.get_webview_window("dock") else {
                return Duration::from_millis(500);
            };
            let dock_hwnd = dock.hwnd().map(|h| h.0 as isize).unwrap_or(0);

            let fs = win::fullscreen::is_fullscreen_active_on_monitor(m.x, m.y, m.w, m.h, dock_hwnd);
            if !fs {
                crate::commands::windows::keep_desktop_widget_visible_on_desktop(&app);
            }
            if fs && !hidden_for_fs {
                hidden_for_fs = true;
                GAME_FULLSCREEN_ACTIVE.store(true, Ordering::SeqCst);
                win::appbar::remove_appbar();
                let _ = dock.hide();
                trim_hidden_window_memory(&app, &dock);
                // Hide ALL overlay windows (including Desktop Widget & Pinned Video) so ZERO overlay sits over fullscreen/borderless games
                for lbl in ["calendar", "contextmenu", "preview", "island", "notifications", "snip", "desktopwidget", "videoplayer", "tiktok"] {
                    if let Some(w) = app.get_webview_window(lbl) {
                        let _ = w.hide();
                        trim_hidden_window_memory(&app, &w);
                    }
                }
                let _ = app.emit("dock:fullscreen-state", true);
            } else if !fs && hidden_for_fs {
                hidden_for_fs = false;
                GAME_FULLSCREEN_ACTIVE.store(false, Ordering::SeqCst);
                wake_webview_visibility(&app, &dock);
                let _ = dock.show();
                if DYNAMIC_ISLAND_ON.load(Ordering::SeqCst) {
                    if let Some(isl) = app.get_webview_window("island") {
                        wake_webview_visibility(&app, &isl);
                        let _ = isl.show();
                    }
                }
                enforce_z_order(&app);
                let _ = app.emit("dock:fullscreen-state", false);
                let _ = app.emit("dock:reposition", ());
            }

            Duration::from_millis(500)
        });
    }

    // 7. Periodic RAM & Garbage Cleanup (every 5 minutes: trim idle hidden WebView2 memory + prune dead tray icons)
    {
        let app = app.clone();
        spawn_safe_loop("ram-gc", move || {
            for lbl in ["calendar", "contextmenu", "preview", "notifications", "settings", "restore", "island", "snip", "desktopwidget", "videoplayer"] {
                if let Some(w) = app.get_webview_window(lbl) {
                    if !w.is_visible().unwrap_or(false) {
                        trim_hidden_window_memory(&app, &w);
                    }
                }
            }
            // Also prune tray icons belonging to exited processes
            let _ = win::systray::list_tray_icons();
            Duration::from_secs(300)
        });
    }

    // 6. Real-time WASAPI Loopback Audio Spectrum Visualizer
    {
        let app = app.clone();
        std::thread::Builder::new()
            .name("worker-audio-viz".into())
            .spawn(move || {
                let _ = catch_unwind(AssertUnwindSafe(|| {
                    win::audio_viz::run_audio_visualizer_loop(app);
                }));
            })
            .ok();
    }
}
