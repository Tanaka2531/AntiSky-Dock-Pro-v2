use crate::core::state::{
    get_current_edge, get_last_dock_geo, get_replace_cfg, is_dock_off, lock_safe,
    reset_last_dock_geo, set_current_edge, set_replace_cfg, spawn_watchdog_once,
    ACTIVE_MONITOR_IDX, DOCK_IS_OFF, LAST_DOCK_GEO, LAST_FULL_DOCK_GEO, PINNED_BAR_ON,
};
use crate::win;
use crate::win::appbar::AppBarEdge;
use serde::Serialize;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

static GEO_GENERATION: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub index: usize,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub scale: f64,
    pub is_primary: bool,
}

#[derive(Clone, Copy, Debug)]
pub struct MonitorMetrics {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub scale: f64,
}

#[cfg(target_os = "windows")]
pub fn get_monitor_work_area(m: MonitorMetrics) -> (i32, i32, i32, i32) {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    unsafe {
        let hmon = MonitorFromPoint(
            POINT {
                x: m.x + 10,
                y: m.y + 10,
            },
            MONITOR_DEFAULTTONEAREST,
        );
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if GetMonitorInfoW(hmon, &mut info).as_bool() {
            let r = info.rcWork;
            return (r.left, r.top, r.right - r.left, r.bottom - r.top);
        }
    }
    (m.x, m.y, m.w, m.h)
}

#[cfg(not(target_os = "windows"))]
pub fn get_monitor_work_area(m: MonitorMetrics) -> (i32, i32, i32, i32) {
    (m.x, m.y, m.w, m.h)
}

pub fn get_monitor_metrics_by_index(app: &AppHandle, monitor_index: usize) -> MonitorMetrics {
    if let Some(dock) = app.get_webview_window("dock") {
        if let Ok(list) = dock.available_monitors() {
            if let Some(mon) = list.get(monitor_index).or_else(|| list.first()) {
                let pos = mon.position();
                let size = mon.size();
                return MonitorMetrics {
                    x: pos.x,
                    y: pos.y,
                    w: size.width as i32,
                    h: size.height as i32,
                    scale: mon.scale_factor(),
                };
            }
        }
        if let Ok(Some(mon)) = dock.primary_monitor() {
            let pos = mon.position();
            let size = mon.size();
            return MonitorMetrics {
                x: pos.x,
                y: pos.y,
                w: size.width as i32,
                h: size.height as i32,
                scale: mon.scale_factor(),
            };
        }
    }
    MonitorMetrics {
        x: 0,
        y: 0,
        w: 1920,
        h: 1080,
        scale: 1.0,
    }
}

pub fn list_monitors(app: &AppHandle) -> Vec<MonitorInfo> {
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
                name: m
                    .name()
                    .cloned()
                    .unwrap_or_else(|| format!("Monitor {}", index + 1)),
                width: m.size().width,
                height: m.size().height,
                scale: m.scale_factor(),
                is_primary,
            }
        })
        .collect()
}

/// Ensures Dock NEVER covers higher-tier windows (Settings, Launcher, Calendar, Preview, Notifications).
#[cfg(target_os = "windows")]
pub fn enforce_z_order(app: &AppHandle) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    };

    let Some(dock) = app.get_webview_window("dock") else {
        return;
    };
    let Ok(dock_raw) = dock.hwnd() else {
        return;
    };
    let dock_hwnd = HWND(dock_raw.0);

    // Find the lowest visible popup/modal window so Dock stays strictly BELOW it while still TOPMOST over normal apps
    let higher_tiers = ["calendar", "preview", "contextmenu", "notifications", "settings", "launcher"];
    let mut visible_higher: Vec<WebviewWindow> = Vec::new();
    for lbl in higher_tiers {
        if let Some(w) = app.get_webview_window(lbl) {
            if w.is_visible().unwrap_or(false) {
                visible_higher.push(w);
            }
        }
    }

    unsafe {
        if visible_higher.is_empty() {
            let _ = SetWindowPos(
                dock_hwnd,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        } else {
            // Re-assert higher tier windows on top, then insert Dock strictly below the first higher window
            for w in &visible_higher {
                if let Ok(raw) = w.hwnd() {
                    let _ = SetWindowPos(
                        HWND(raw.0),
                        HWND_TOPMOST,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                    );
                }
            }
            if let Ok(anchor_raw) = visible_higher[0].hwnd() {
                let _ = SetWindowPos(
                    dock_hwnd,
                    HWND(anchor_raw.0),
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

#[cfg(not(target_os = "windows"))]
pub fn enforce_z_order(_app: &AppHandle) {}

/// Transfers Win32 keyboard focus synchronously into WebView2's `ICoreWebView2Controller`
/// and deepest `Chrome_RenderWidgetHostHWND` child (attaching to Chrome's thread if needed).
#[cfg(target_os = "windows")]
pub fn focus_webview_controller_now(w: &WebviewWindow) {
    use windows::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetFocus, SetActiveWindow, SetFocus};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumChildWindows, GetClassNameW, GetWindowThreadProcessId,
    };

    if let Ok(raw) = w.hwnd() {
        unsafe {
            let _ = SetActiveWindow(HWND(raw.0));
        }
    }

    // 1) Ask WebView2 COM controller directly to take programmatic focus (`COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC = 0`)
    let _ = w.with_webview(|wv| unsafe {
        let ctrl = wv.controller();
        let _ = ctrl.MoveFocus(std::mem::transmute(0i32));
    });

    // 2) Only force Win32 SetFocus onto Chrome_RenderWidgetHostHWND if MoveFocus left focus on outer TaoWindowClass or NULL
    if let Ok(raw) = w.hwnd() {
        let top = HWND(raw.0);
        let cur_focus = unsafe { GetFocus() };
        if !cur_focus.0.is_null() && cur_focus != top {
            return;
        }
        struct FindChrome {
            best: HWND,
        }
        unsafe extern "system" fn enum_child(hwnd: HWND, lparam: LPARAM) -> BOOL {
            let st = &mut *(lparam.0 as *mut FindChrome);
            let mut buf = [0u16; 96];
            let len = GetClassNameW(hwnd, &mut buf);
            if len > 0 {
                let cls = String::from_utf16_lossy(&buf[..len as usize]);
                if cls == "Chrome_RenderWidgetHostHWND" {
                    st.best = hwnd;
                    return BOOL(0);
                }
                if cls.starts_with("Chrome_WidgetWin_") && st.best.0.is_null() {
                    st.best = hwnd;
                }
            }
            BOOL(1)
        }
        let mut finder = FindChrome {
            best: HWND(std::ptr::null_mut()),
        };
        unsafe {
            let _ = EnumChildWindows(
                top,
                Some(enum_child),
                LPARAM(&mut finder as *mut FindChrome as isize),
            );
            if !finder.best.0.is_null() {
                let cur_tid = GetCurrentThreadId();
                let chrome_tid = GetWindowThreadProcessId(finder.best, None);
                let attached = chrome_tid != 0 && chrome_tid != cur_tid
                    && AttachThreadInput(cur_tid, chrome_tid, true).as_bool();
                let _ = SetFocus(finder.best);
                if attached {
                    let _ = AttachThreadInput(cur_tid, chrome_tid, false);
                }
            }
        }
    }
}

#[cfg(target_os = "windows")]
pub fn focus_webview_controller(app: &AppHandle, win: &WebviewWindow) {
    let label = win.label().to_string();
    let app_ui = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(w) = app_ui.get_webview_window(&label) {
            focus_webview_controller_now(&w);
        }
    });
}

#[cfg(not(target_os = "windows"))]
pub fn focus_webview_controller_now(_w: &WebviewWindow) {}

#[cfg(not(target_os = "windows"))]
pub fn focus_webview_controller(_app: &AppHandle, _win: &WebviewWindow) {}

/// Puts hidden secondary WebView2 windows into zero-GPU-compositing state (`SetIsVisible(false)`)
/// WITHOUT calling `K32EmptyWorkingSet` (which caused page-fault lag when reopening popups).
#[cfg(target_os = "windows")]
pub fn trim_hidden_window_memory(app: &AppHandle, win: &WebviewWindow) {
    let label = win.label().to_string();
    // Keep interactive warm popups composited so showing them never flashes a blank HWND frame
    if matches!(label.as_str(), "contextmenu" | "preview" | "launcher" | "settings") {
        return;
    }
    let app_ui = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(w) = app_ui.get_webview_window(&label) else {
            return;
        };
        if w.is_visible().unwrap_or(false) {
            return;
        }
        let _ = w.with_webview(|wv| unsafe {
            let _ = wv.controller().SetIsVisible(false);
        });
    });
}

#[cfg(not(target_os = "windows"))]
pub fn trim_hidden_window_memory(_app: &AppHandle, _win: &WebviewWindow) {}

/// Safely hides a lazy WebView2 window immediately and destroys it 60ms later on the main thread
/// (off the IPC call stack, preventing WebView2 COM/renderer teardown crashes).
pub fn destroy_window_deferred(app: &AppHandle, label: &str) {
    if let Some(w) = app.get_webview_window(label) {
        let _ = w.hide();
    }
    let app_c = app.clone();
    let lbl = label.to_string();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(60));
        let app_ui = app_c.clone();
        let _ = app_c.run_on_main_thread(move || {
            if let Some(w) = app_ui.get_webview_window(&lbl) {
                if !w.is_visible().unwrap_or(false) {
                    let _ = w.destroy();
                }
            }
        });
    });
}

/// Restores WebView2 controller visibility right before showing a previously trimmed popup window.
#[cfg(target_os = "windows")]
pub fn wake_webview_visibility(app: &AppHandle, win: &WebviewWindow) {
    let label = win.label().to_string();
    let app_ui = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(w) = app_ui.get_webview_window(&label) {
            let _ = w.with_webview(|wv| unsafe {
                let _ = wv.controller().SetIsVisible(true);
            });
        }
    });
}

#[cfg(not(target_os = "windows"))]
pub fn wake_webview_visibility(_app: &AppHandle, _win: &WebviewWindow) {}

#[cfg(target_os = "windows")]
pub fn bring_popup_above_dock(app: &AppHandle, win: &WebviewWindow, focus: bool) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
    use windows::Win32::UI::WindowsAndMessaging::{
        AllowSetForegroundWindow, BringWindowToTop, GetForegroundWindow, GetWindowThreadProcessId,
        SetForegroundWindow, SetWindowPos, ShowWindow, SwitchToThisWindow, ASFW_ANY, HWND_TOPMOST,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SW_SHOW,
    };

    if let Ok(raw) = win.hwnd() {
        let hwnd = HWND(raw.0);
        if focus {
            unsafe {
                let fg = GetForegroundWindow();
                if fg != hwnd {
                    let _ = SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
                    let cur_tid = GetCurrentThreadId();
                    let fg_tid = if !fg.0.is_null() {
                        GetWindowThreadProcessId(fg, None)
                    } else {
                        0
                    };
                    let target_tid = GetWindowThreadProcessId(hwnd, None);
                    let _ = AllowSetForegroundWindow(ASFW_ANY);

                    if fg_tid != 0 && fg_tid != cur_tid {
                        let _ = AttachThreadInput(cur_tid, fg_tid, true);
                    }
                    if target_tid != 0 && target_tid != cur_tid && target_tid != fg_tid {
                        let _ = AttachThreadInput(cur_tid, target_tid, true);
                    }

                    let _ = ShowWindow(hwnd, SW_SHOW);
                    let _ = BringWindowToTop(hwnd);
                    let _ = windows::Win32::UI::Input::KeyboardAndMouse::SetActiveWindow(hwnd);
                    if !SetForegroundWindow(hwnd).as_bool() {
                        use windows::Win32::UI::Input::KeyboardAndMouse::{
                            GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT,
                            KEYBD_EVENT_FLAGS, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, VK_MENU,
                        };
                        let alt_held = (GetAsyncKeyState(VK_MENU.0 as i32) as u16 & 0x8000) != 0;
                        if !alt_held {
                            let dummy = [
                                INPUT {
                                    r#type: INPUT_KEYBOARD,
                                    Anonymous: INPUT_0 {
                                        ki: KEYBDINPUT {
                                            wVk: VK_MENU,
                                            wScan: 0,
                                            dwFlags: KEYBD_EVENT_FLAGS(0),
                                            time: 0,
                                            dwExtraInfo: 0,
                                        },
                                    },
                                },
                                INPUT {
                                    r#type: INPUT_KEYBOARD,
                                    Anonymous: INPUT_0 {
                                        ki: KEYBDINPUT {
                                            wVk: VK_MENU,
                                            wScan: 0,
                                            dwFlags: KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP,
                                            time: 0,
                                            dwExtraInfo: 0,
                                        },
                                    },
                                },
                            ];
                            let _ = SendInput(&dummy, std::mem::size_of::<INPUT>() as i32);
                        }
                        SwitchToThisWindow(hwnd, true);
                        let _ = BringWindowToTop(hwnd);
                        let _ = windows::Win32::UI::Input::KeyboardAndMouse::SetActiveWindow(hwnd);
                        let _ = SetForegroundWindow(hwnd);
                    }

                    if target_tid != 0 && target_tid != cur_tid && target_tid != fg_tid {
                        let _ = AttachThreadInput(cur_tid, target_tid, false);
                    }
                    if fg_tid != 0 && fg_tid != cur_tid {
                        let _ = AttachThreadInput(cur_tid, fg_tid, false);
                    }
                }
            }
        } else {
            unsafe {
                let _ = SetWindowPos(
                    hwnd,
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
    enforce_z_order(app);

    // CRITICAL: Never call `win.set_focus()` here — in Tauri v2, `WebviewWindow::set_focus()` calls
    // `tao::Window::set_focus()` which sets Win32 focus on the OUTER `TaoWindowClass` HWND, stealing
    // keyboard focus AWAY from `Chrome_RenderWidgetHostHWND`! Always use `focus_webview_controller_now` instead.
    if focus {
        focus_webview_controller_now(win);
    }
}

#[cfg(not(target_os = "windows"))]
pub fn bring_popup_above_dock(_app: &AppHandle, _win: &WebviewWindow, _focus: bool) {}

/// Forces BOTH WRY's child host HWND (`WRY_WEBVIEW`) AND Microsoft WebView2's
/// `ICoreWebView2Controller::SetBounds(0, 0, phys_w, phys_h)` to match the top-level HWND size.
/// This eliminates EVERY stale-viewport clipping bug across Pin / Unpin / Mini / Full / 4-Edge switches!
#[cfg(target_os = "windows")]
fn force_webview_bounds_sync(win: &WebviewWindow, phys_w: u32, phys_h: u32) {
    use windows::core::w;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        FindWindowExW, SetWindowPos, SWP_NOACTIVATE, SWP_NOZORDER,
    };

    if let Ok(raw) = win.hwnd() {
        let top = HWND(raw.0);
        unsafe {
            if let Ok(child) = FindWindowExW(top, None, w!("WRY_WEBVIEW"), None) {
                if !child.0.is_null() {
                    let _ = SetWindowPos(
                        child,
                        None,
                        0,
                        0,
                        phys_w as i32,
                        phys_h as i32,
                        SWP_NOZORDER | SWP_NOACTIVATE,
                    );
                }
            }
        }
    }

    // Directly update ICoreWebView2Controller bounds so Chrome_WidgetWin_0 / Chrome_RenderWidgetHostHWND
    // ALWAYS match the exact top-level HWND client dimensions (even below Windows 136px SM_CXMINTRACK).
    let w_i32 = phys_w as i32;
    let h_i32 = phys_h as i32;
    let _ = win.with_webview(move |wv| unsafe {
        let ctrl = wv.controller();
        let mut rect = std::mem::zeroed();
        if ctrl.Bounds(&mut rect).is_ok() {
            rect.left = 0;
            rect.top = 0;
            rect.right = w_i32;
            rect.bottom = h_i32;
            let _ = ctrl.SetBounds(rect);
        }
    });
}

#[cfg(not(target_os = "windows"))]
fn force_webview_bounds_sync(_win: &WebviewWindow, _phys_w: u32, _phys_h: u32) {}

/// Synchronizes Dock window geometry for all 4 edges: top, bottom, left, right.
pub fn sync_dock_geometry(
    app: &AppHandle,
    height: f64,
    edge: &str,
    mini: bool,
    width: Option<f64>,
    monitor_index: Option<usize>,
    width_mode: Option<&str>,
    pinned_bar: Option<bool>,
) -> Result<(), String> {
    let Some(dock) = app.get_webview_window("dock") else {
        return Ok(());
    };

    let mon_idx = monitor_index.unwrap_or_else(|| ACTIVE_MONITOR_IDX.load(Ordering::SeqCst));
    ACTIVE_MONITOR_IDX.store(mon_idx, Ordering::SeqCst);
    set_current_edge(edge);

    let m = get_monitor_metrics_by_index(app, mon_idx);
    let screen_logical_w = m.w as f64 / m.scale;
    let screen_logical_h = m.h as f64 / m.scale;
    let is_pinned = pinned_bar.unwrap_or(false);
    let wm = width_mode.unwrap_or("compact");
    let is_vertical = edge == "left" || edge == "right";

    // CRITICAL: Remove stale AppBar BEFORE querying get_monitor_work_area when unpinning OR switching edges!
    let was_pinned = PINNED_BAR_ON.swap(is_pinned, Ordering::SeqCst);
    let replace_enabled = get_replace_cfg().enabled;
    let want_appbar = (replace_enabled || is_pinned) && !is_dock_off();
    let target_edge = AppBarEdge::from_str(edge);

    if !want_appbar {
        win::appbar::remove_appbar();
        if was_pinned
            && !replace_enabled
            && !crate::core::state::HIDE_TASKBAR_ONLY.load(Ordering::SeqCst)
            && win::taskbar::is_taskbar_hidden()
        {
            win::taskbar::restore_windows_taskbar();
        }
    } else {
        if win::appbar::needs_edge_change(target_edge) {
            win::appbar::remove_appbar();
        }
        if is_pinned {
            // Guarantee Windows Taskbar hides immediately when Pin is active (no IPC race with set_hide_taskbar_only)
            spawn_watchdog_once();
            if !win::taskbar::is_taskbar_hidden() {
                win::taskbar::hide_windows_taskbar();
            }
        }
    }

    let (wx, wy, ww, wh) = get_monitor_work_area(m);
    let taskbar_hidden = win::taskbar::is_os_taskbar_actually_hidden();
    let margin = if is_pinned {
        0
    } else {
        (4.0 * m.scale).round() as i32
    };

    let (x, y, phys_w, phys_h, appbar_thickness) = if is_vertical {
        // Respect Windows Taskbar at bottom when taskbar is visible
        let avail_h = if taskbar_hidden { m.h } else { wh };
        let avail_y = if taskbar_hidden { m.y } else { wy };
        let avail_logical_h = avail_h as f64 / m.scale;

        let target_h = if is_pinned {
            avail_logical_h
        } else if mini {
            height.clamp(220.0, avail_logical_h - 16.0)
        } else {
            match wm {
                "full" => (avail_logical_h - 8.0).max(400.0),
                "wide" => (avail_logical_h * 0.88).clamp(440.0, avail_logical_h - 16.0),
                _ => (avail_logical_h * 0.78).clamp(420.0, avail_logical_h - 24.0),
            }
        };

        let target_w = if mini {
            width.unwrap_or(76.0).clamp(64.0, 140.0)
        } else {
            width
                .unwrap_or(310.0)
                .clamp(220.0, (screen_logical_w * 0.44).max(320.0).min(560.0))
        };

        let pw = (target_w * m.scale).round() as u32;
        let ph = if is_pinned {
            avail_h as u32
        } else {
            (target_h * m.scale).round() as u32
        };

        // Always anchor left/right dock directly to monitor edge so it never drifts inward
        let px = if edge == "left" {
            m.x + margin
        } else {
            m.x + m.w - pw as i32 - margin
        };

        let py = if is_pinned {
            avail_y
        } else {
            avail_y + ((avail_h - ph as i32) / 2)
        };

        (px, py, pw, ph, pw as i32)
    } else {
        let avail_w = if taskbar_hidden || is_pinned { m.w } else { ww };
        let avail_x = if taskbar_hidden || is_pinned { m.x } else { wx };
        let avail_logical_w = avail_w as f64 / m.scale;

        let target_full_w = match wm {
            "full" => avail_logical_w.max(600.0),
            "wide" => (avail_logical_w * 0.88).clamp(720.0, avail_logical_w - 16.0),
            _ => (avail_logical_w - 24.0).clamp(600.0, 1180.0),
        };

        let logical_w = if is_pinned || wm == "full" {
            avail_logical_w
        } else if mini {
            width
                .unwrap_or(620.0)
                .clamp(380.0, (avail_logical_w - 24.0).max(380.0))
        } else {
            target_full_w
        };
        let max_h = (screen_logical_h * 0.62).clamp(240.0, 560.0);
        let logical_h = height.clamp(72.0, max_h);

        let pw = if is_pinned || wm == "full" {
            avail_w as u32
        } else {
            (logical_w * m.scale).round() as u32
        };
        let ph = (logical_h * m.scale).round() as u32;

        let px = if is_pinned || wm == "full" {
            avail_x
        } else {
            avail_x + ((avail_w - pw as i32) / 2)
        };

        let eff_margin = if wm == "full" { 0 } else { margin };
        let py = if edge == "top" {
            if taskbar_hidden {
                m.y + eff_margin
            } else {
                wy + eff_margin
            }
        } else if taskbar_hidden {
            m.y + m.h - ph as i32 - eff_margin
        } else {
            wy + wh - ph as i32 - eff_margin
        };

        // For Pro 2 full-width bar (logical_h includes transparent magnification headroom),
        // only reserve the actual 48px bar height in Windows AppBar so maximized apps sit FLUSH
        // directly above the bar with ZERO empty wallpaper gap!
        let appbar_h = if wm == "full" && !is_pinned {
            (48.0 * m.scale).round() as i32
        } else {
            ph as i32
        };

        (px, py, pw, ph, appbar_h)
    };

    // Skip redundant native resize/reposition ONLY if AppBar registration state is already satisfied!
    let appbar_missing = want_appbar && !win::appbar::is_registered();
    {
        let mut last = lock_safe(&LAST_DOCK_GEO);
        if !appbar_missing
            && (last.0 - x).abs() <= 1
            && (last.1 - y).abs() <= 1
            && last.2.abs_diff(phys_w) <= 2
            && last.3.abs_diff(phys_h) <= 2
        {
            return Ok(());
        }
        *last = (x, y, phys_w, phys_h);
    }
    if !mini {
        *lock_safe(&LAST_FULL_DOCK_GEO) = (x, y, phys_w, phys_h);
    }

    // Keep AppBar config updated
    let mut cfg = get_replace_cfg();
    cfg.edge = edge.to_string();
    cfg.thickness = if is_vertical {
        phys_w as f64 / m.scale
    } else {
        phys_h as f64 / m.scale
    };
    set_replace_cfg(cfg);

    let my_gen = GEO_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;

    // 0) If already registered as an AppBar on a DIFFERENT edge or thickness (e.g. Left->Bottom or Full->Mini),
    // release the old AppBar BEFORE resizing so Explorer never constrains/clips the HWND to the old rect!
    let appbar_edge = AppBarEdge::from_str(edge);
    if want_appbar && win::appbar::needs_reposition(appbar_edge, appbar_thickness) {
        win::appbar::remove_appbar();
    }

    // 1) Allow narrow 76px vertical mini width (bypass Windows 136px SM_CXMINTRACK), then resize & sync WebView2 bounds
    let _ = dock.set_min_size(Some(PhysicalSize::new(20, 20)));
    let _ = dock.set_position(PhysicalPosition::new(x, y));
    let _ = dock.set_size(PhysicalSize::new(phys_w, phys_h));
    win::vibrancy::strip_native_caption_buttons(&dock, false);
    force_webview_bounds_sync(&dock, phys_w, phys_h);

    // Follow-up WebView2 bounds sync after 60ms so unpinning/shrinking height ALWAYS resizes Chrome_RenderWidgetHostHWND
    {
        let app_sync = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(60));
            if GEO_GENERATION.load(Ordering::SeqCst) != my_gen {
                return;
            }
            let app_ui = app_sync.clone();
            let _ = app_sync.run_on_main_thread(move || {
                if GEO_GENERATION.load(Ordering::SeqCst) != my_gen {
                    return;
                }
                if let Some(d) = app_ui.get_webview_window("dock") {
                    force_webview_bounds_sync(&d, phys_w, phys_h);
                }
            });
        });
    }

    // 2) Apply tiered Z-order
    enforce_z_order(app);

    // 3) Run Windows Explorer SHAppBarMessage asynchronously with generation guard (prevents stale thread races!)
    if want_appbar {
        spawn_watchdog_once();
        if let Ok(raw_hwnd) = dock.hwnd() {
            let hwnd_val = raw_hwnd.0 as isize;
            let app_clone = app.clone();
            std::thread::spawn(move || {
                if GEO_GENERATION.load(Ordering::SeqCst) != my_gen {
                    return;
                }
                win::appbar::set_appbar(
                    hwnd_val,
                    appbar_edge,
                    m.x,
                    m.y,
                    m.w,
                    m.h,
                    appbar_thickness,
                );
                if GEO_GENERATION.load(Ordering::SeqCst) != my_gen {
                    return;
                }
                // Dispatch strictly on the main UI thread so WRY/WebView2 DirectComposition never blanks out
                let app_ui = app_clone.clone();
                let _ = app_clone.run_on_main_thread(move || {
                    if GEO_GENERATION.load(Ordering::SeqCst) != my_gen {
                        return;
                    }
                    if let Some(d) = app_ui.get_webview_window("dock") {
                        let _ = d.set_min_size(Some(PhysicalSize::new(20, 20)));
                        let _ = d.set_position(PhysicalPosition::new(x, y));
                        let _ = d.set_size(PhysicalSize::new(phys_w, phys_h));
                        force_webview_bounds_sync(&d, phys_w, phys_h);
                        enforce_z_order(&app_ui);
                    }
                });
                // Counteract Windows Explorer's delayed (~100ms) ABM_SETPOS window-shift
                std::thread::sleep(std::time::Duration::from_millis(140));
                if GEO_GENERATION.load(Ordering::SeqCst) != my_gen {
                    return;
                }
                let app_ui2 = app_clone.clone();
                let _ = app_clone.run_on_main_thread(move || {
                    if GEO_GENERATION.load(Ordering::SeqCst) != my_gen {
                        return;
                    }
                    if let Some(d) = app_ui2.get_webview_window("dock") {
                        let _ = d.set_position(PhysicalPosition::new(x, y));
                        force_webview_bounds_sync(&d, phys_w, phys_h);
                        enforce_z_order(&app_ui2);
                    }
                });
            });
        }
    }
    Ok(())
}

/// Fast-path live width resize for vertical docks while dragging the custom edge handle.
/// Updates HWND position/size + WebView2 bounds immediately without spamming SHAppBarMessage.
pub fn resize_dock_live(
    app: &AppHandle,
    width: f64,
    edge: &str,
    monitor_index: Option<usize>,
    is_pinned: bool,
) -> Result<(), String> {
    if edge != "left" && edge != "right" {
        return Ok(());
    }
    let Some(dock) = app.get_webview_window("dock") else {
        return Ok(());
    };

    let mon_idx = monitor_index.unwrap_or_else(|| ACTIVE_MONITOR_IDX.load(Ordering::SeqCst));
    let m = get_monitor_metrics_by_index(app, mon_idx);
    let screen_logical_w = m.w as f64 / m.scale;
    let clamped_w = width.clamp(220.0, (screen_logical_w * 0.44).max(320.0).min(560.0));
    let phys_w = (clamped_w * m.scale).round() as u32;

    let cur_size = dock.outer_size().unwrap_or(PhysicalSize::new(phys_w, m.h as u32));
    let cur_pos = dock.outer_position().unwrap_or(PhysicalPosition::new(m.x, m.y));
    let phys_h = cur_size.height.max(200);

    let margin = if is_pinned {
        0
    } else {
        (4.0 * m.scale).round() as i32
    };
    let px = if edge == "left" {
        m.x + margin
    } else {
        m.x + m.w - phys_w as i32 - margin
    };
    let py = cur_pos.y;

    GEO_GENERATION.fetch_add(1, Ordering::SeqCst);
    {
        let mut last = lock_safe(&LAST_DOCK_GEO);
        *last = (px, py, phys_w, phys_h);
    }
    *lock_safe(&LAST_FULL_DOCK_GEO) = (px, py, phys_w, phys_h);

    let _ = dock.set_min_size(Some(PhysicalSize::new(20, 20)));
    let _ = dock.set_position(PhysicalPosition::new(px, py));
    let _ = dock.set_size(PhysicalSize::new(phys_w, phys_h));
    force_webview_bounds_sync(&dock, phys_w, phys_h);
    Ok(())
}

/// Positions Settings window inside the safe area (never overlapped by Dock).
pub fn position_and_show_settings(app: &AppHandle, open: Option<bool>) -> Result<(), String> {
    let Some(win) = app.get_webview_window("settings") else {
        return Ok(());
    };
    let should_open = match open {
        Some(v) => v,
        None => !win.is_visible().unwrap_or(false),
    };
    if !should_open {
        let _ = win.hide();
        trim_hidden_window_memory(app, &win);
        enforce_z_order(app);
        return Ok(());
    }
    wake_webview_visibility(app, &win);

    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(app, mon_idx);
    let (wx, wy, ww, wh) = get_monitor_work_area(m);
    let edge = get_current_edge();
    let (_, _, dw, dh) = get_last_dock_geo();
    let dock_visible = !is_dock_off();

    // Compute safe box excluding Dock region
    let mut safe_x = wx;
    let mut safe_y = wy;
    let mut safe_w = ww;
    let mut safe_h = wh;

    if dock_visible {
        let pad = (10.0 * m.scale).round() as i32;
        match edge.as_str() {
            "top" => {
                let reserve = (dh as i32 + pad).min(wh / 2);
                safe_y += reserve;
                safe_h -= reserve;
            }
            "bottom" => {
                let reserve = (dh as i32 + pad).min(wh / 2);
                safe_h -= reserve;
            }
            "left" => {
                let reserve = (dw as i32 + pad).min(ww / 2);
                safe_x += reserve;
                safe_w -= reserve;
            }
            "right" => {
                let reserve = (dw as i32 + pad).min(ww / 2);
                safe_w -= reserve;
            }
            _ => {}
        }
    }

    let pad_outer = (16.0 * m.scale).round() as i32;
    let desired_w = (1120.0 * m.scale).round() as i32;
    let desired_h = (750.0 * m.scale).round() as i32;

    let final_w = desired_w.min((safe_w - pad_outer * 2).max((420.0 * m.scale) as i32));
    let final_h = desired_h.min((safe_h - pad_outer * 2).max((360.0 * m.scale) as i32));
    let px = safe_x + ((safe_w - final_w) / 2).max(pad_outer);
    let py = safe_y + ((safe_h - final_h) / 2).max(pad_outer);

    let _ = win.set_size(PhysicalSize::new(final_w as u32, final_h as u32));
    let _ = win.set_position(PhysicalPosition::new(px, py));
    force_webview_bounds_sync(&win, final_w as u32, final_h as u32);
    win::vibrancy::strip_native_caption_buttons(&win, false);
    let _ = win.show();
    bring_popup_above_dock(app, &win, true);
    Ok(())
}

/// Positions and toggles the Restore strip on any of the 4 screen edges.
pub fn set_dock_off(
    app: &AppHandle,
    off: bool,
    edge: &str,
    monitor_index: Option<usize>,
) -> Result<(), String> {
    if off && app.get_webview_window("restore").is_none() {
        crate::core::logger::log_info(
            "dock",
            "Ignoring set_dock_off(true) because restore window does not exist",
        );
        return Ok(());
    }
    DOCK_IS_OFF.store(off, Ordering::SeqCst);
    let mon_idx = monitor_index.unwrap_or_else(|| ACTIVE_MONITOR_IDX.load(Ordering::SeqCst));
    ACTIVE_MONITOR_IDX.store(mon_idx, Ordering::SeqCst);
    set_current_edge(edge);

    let m = get_monitor_metrics_by_index(app, mon_idx);

    if let Some(dock) = app.get_webview_window("dock") {
        if off {
            win::appbar::remove_appbar();
            let _ = dock.hide();
        } else {
            reset_last_dock_geo();
            let _ = dock.show();
            enforce_z_order(app);
        }
    }

    if let Some(restore) = app.get_webview_window("restore") {
        if off {
            let taskbar_hidden = win::taskbar::is_os_taskbar_actually_hidden();
            let (wx, wy, ww, wh) = get_monitor_work_area(m);
            let is_vertical = edge == "left" || edge == "right";

            let (rw, rh, x, y) = if is_vertical {
                let rw = (22.0 * m.scale).round() as i32;
                let rh = (180.0 * m.scale).round() as i32;
                let avail_y = if taskbar_hidden { m.y } else { wy };
                let avail_h = if taskbar_hidden { m.h } else { wh };
                let x = if edge == "left" {
                    if taskbar_hidden { m.x } else { wx }
                } else if taskbar_hidden {
                    m.x + m.w - rw
                } else {
                    wx + ww - rw
                };
                let y = avail_y + (avail_h - rh) / 2;
                (rw, rh, x, y)
            } else {
                let rw = (220.0 * m.scale).round() as i32;
                let rh = (22.0 * m.scale).round() as i32;
                let avail_x = if taskbar_hidden { m.x } else { wx };
                let avail_w = if taskbar_hidden { m.w } else { ww };
                let x = avail_x + (avail_w - rw) / 2;
                let y = if edge == "top" {
                    if taskbar_hidden { m.y } else { wy }
                } else if taskbar_hidden {
                    m.y + m.h - rh
                } else {
                    wy + wh - rh
                };
                (rw, rh, x, y)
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PopupAlign {
    Left,
    Center,
    Right,
}

/// Scales logical popup dimensions by monitor DPI and clamps them so popups never
/// overflow smaller monitors (e.g. 1280x720, 1366x768, or 150%+ DPI scaling).
pub fn clamp_popup_size(m: MonitorMetrics, logical_w: f64, logical_h: f64) -> PhysicalSize<u32> {
    let pad_w = (16.0 * m.scale).round() as i32;
    let pad_h = (80.0 * m.scale).round() as i32;
    let max_w = (m.w - pad_w).max(200) as u32;
    let max_h = (m.h - pad_h).max(160) as u32;
    let pw = ((logical_w * m.scale).round() as u32).min(max_w);
    let ph = ((logical_h * m.scale).round() as u32).min(max_h);
    PhysicalSize::new(pw, ph)
}

/// Computes smart popup position anchored to an element inside Dock for any of the 4 edges.
/// Centers on the parent element when space allows, and clamps to the visible Dock/Taskbar span
/// FIRST before falling back to the monitor edge.
pub fn compute_anchored_popup_pos(
    app: &AppHandle,
    popup_size: PhysicalSize<u32>,
    anchor_x: f64,
    anchor_y: f64,
    edge: &str,
    align: PopupAlign,
) -> Option<PhysicalPosition<i32>> {
    let dock = app.get_webview_window("dock")?;
    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(app, mon_idx);
    let dock_pos = dock.outer_position().unwrap_or(PhysicalPosition::new(m.x, m.y));
    let dock_size = dock.outer_size().unwrap_or(PhysicalSize::new(1120, 260));
    let gap = (2.0 * m.scale).round() as i32;
    let pad = (8.0 * m.scale).round() as i32;
    let pw = popup_size.width as i32;
    let ph = popup_size.height as i32;

    let (raw_x, raw_y) = match edge {
        "top" => {
            let ax = dock_pos.x + (anchor_x * m.scale).round() as i32;
            let x = match align {
                PopupAlign::Left => ax,
                PopupAlign::Center => ax - pw / 2,
                PopupAlign::Right => ax - pw,
            };
            let y = dock_pos.y + dock_size.height as i32 + gap;
            (x, y)
        }
        "left" => {
            let ay = dock_pos.y + (anchor_y * m.scale).round() as i32;
            let x = dock_pos.x + dock_size.width as i32 + gap;
            let y = match align {
                PopupAlign::Left => ay,
                PopupAlign::Center => ay - ph / 2,
                PopupAlign::Right => ay - ph,
            };
            (x, y)
        }
        "right" => {
            let ay = dock_pos.y + (anchor_y * m.scale).round() as i32;
            let x = dock_pos.x - pw - gap;
            let y = match align {
                PopupAlign::Left => ay,
                PopupAlign::Center => ay - ph / 2,
                PopupAlign::Right => ay - ph,
            };
            (x, y)
        }
        _ => {
            // bottom: when anchor_y > 8 (e.g. Pro 2 3-pill bar with transparent magnification headroom above pills),
            // anchor popup directly above the clicked pill instead of floating above the invisible headroom!
            let ax = dock_pos.x + (anchor_x * m.scale).round() as i32;
            let x = match align {
                PopupAlign::Left => ax,
                PopupAlign::Center => ax - pw / 2,
                PopupAlign::Right => ax - pw,
            };
            let pill_top_y = if anchor_y > 8.0 {
                dock_pos.y + (anchor_y * m.scale).round() as i32
            } else {
                dock_pos.y
            };
            let pro_gap = (4.0 * m.scale).round() as i32;
            let y = pill_top_y - ph - pro_gap.max(gap);
            (x, y)
        }
    };

    let mon_min_x = m.x + pad;
    let mon_max_x = (m.x + m.w - pw - pad).max(mon_min_x);
    let mon_min_y = m.y + pad;
    let mon_max_y = (m.y + m.h - ph - pad).max(mon_min_y);

    let (final_x, final_y) = if edge == "left" || edge == "right" {
        let bar_min_y = dock_pos.y.max(mon_min_y);
        let bar_max_y = (dock_pos.y + dock_size.height as i32 - ph).min(mon_max_y);
        let y = if bar_max_y >= bar_min_y {
            raw_y.clamp(bar_min_y, bar_max_y)
        } else {
            raw_y.clamp(mon_min_y, mon_max_y)
        };
        (raw_x.clamp(mon_min_x, mon_max_x), y)
    } else {
        let (bar_left, bar_right) = match crate::core::state::get_bar_span_x() {
            Some((lx, rx)) => (
                dock_pos.x + (lx as f64 * m.scale).floor() as i32,
                dock_pos.x + (rx as f64 * m.scale).ceil() as i32,
            ),
            None => (dock_pos.x, dock_pos.x + dock_size.width as i32),
        };
        let bar_min_x = bar_left.max(mon_min_x);
        let bar_max_x = (bar_right - pw).min(mon_max_x);
        let x = if bar_max_x >= bar_min_x {
            raw_x.clamp(bar_min_x, bar_max_x)
        } else {
            raw_x.clamp(mon_min_x, mon_max_x)
        };
        (x, raw_y.clamp(mon_min_y, mon_max_y))
    };

    Some(PhysicalPosition::new(final_x, final_y))
}

/// Positions, sizes, and toggles the top-center Dynamic Island window.
/// `enabled` controls whether the Dynamic Island feature is active (keeping media/alert listeners alive);
/// `visible` controls whether the floating pill window is currently shown on screen (for Auto-Hide mode).
pub fn position_dynamic_island(
    app: &AppHandle,
    enabled: bool,
    expanded: bool,
    visible: bool,
) -> Result<(), String> {
    use std::sync::atomic::AtomicBool;
    static ISLAND_CREATING: AtomicBool = AtomicBool::new(false);

    crate::core::state::DYNAMIC_ISLAND_ON.store(enabled, Ordering::SeqCst);
    if !enabled {
        destroy_window_deferred(app, "island");
        return Ok(());
    }

    if !visible {
        if let Some(island) = app.get_webview_window("island") {
            let _ = island.hide();
            trim_hidden_window_memory(app, &island);
        }
        return Ok(());
    }

    let _ = expanded;
    let mon_idx = ACTIVE_MONITOR_IDX.load(Ordering::SeqCst);
    let m = get_monitor_metrics_by_index(app, mon_idx);
    let lw = 380.0;
    let lh = 116.0;
    let pw = (lw * m.scale).round() as u32;
    let ph = (lh * m.scale).round() as u32;
    let px = m.x + ((m.w - pw as i32) / 2);
    let py = m.y + (6.0 * m.scale).round() as i32;
    let island_hit = win::vibrancy::HitRect {
        x: if expanded { 4 } else { 81 },
        y: 0,
        w: if expanded { 372 } else { 218 },
        h: if expanded { 112 } else { 40 },
        r: if expanded { 26 } else { 20 },
    };

    if let Some(island) = app.get_webview_window("island") {
        wake_webview_visibility(app, &island);
        let _ = island.set_min_size(Some(PhysicalSize::new(32, 24)));
        let _ = island.set_size(PhysicalSize::new(pw, ph));
        let _ = island.set_position(PhysicalPosition::new(px, py));
        force_webview_bounds_sync(&island, pw, ph);
        win::vibrancy::set_window_hit_regions(&island, &[island_hit]);
        win::vibrancy::strip_native_caption_buttons(&island, false);
        let _ = island.show();
        bring_popup_above_dock(app, &island, false);
        return Ok(());
    }

    if ISLAND_CREATING.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let app_c = app.clone();
    std::thread::spawn(move || {
        let built = tauri::WebviewWindowBuilder::new(
            &app_c,
            "island",
            tauri::WebviewUrl::App("island.html".into()),
        )
        .title("antiSky Dynamic Island")
        .inner_size(lw, lh)
        .min_inner_size(32.0, 24.0)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .visible(false)
        .build();

        if let Ok(island) = built {
            let app_ui = app_c.clone();
            let _ = app_c.run_on_main_thread(move || {
                win::vibrancy::strip_native_caption_buttons(&island, false);
                win::vibrancy::configure_overlay_window(&island, true);
                win::vibrancy::apply_dwm_theme(&island, false);
                let _ = island.set_min_size(Some(PhysicalSize::new(32, 24)));
                let _ = island.set_size(PhysicalSize::new(pw, ph));
                let _ = island.set_position(PhysicalPosition::new(px, py));
                force_webview_bounds_sync(&island, pw, ph);
                win::vibrancy::set_window_hit_regions(&island, &[island_hit]);
                if crate::core::state::DYNAMIC_ISLAND_ON.load(Ordering::SeqCst) {
                    let _ = island.show();
                    bring_popup_above_dock(&app_ui, &island, false);
                } else {
                    let _ = island.destroy();
                }
            });
        }
        ISLAND_CREATING.store(false, Ordering::SeqCst);
    });
    Ok(())
}
