use serde::Deserialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyBinding {
    pub combo: String,
    pub action: String,
}

static HOTKEY_THREAD_ID: AtomicU32 = AtomicU32::new(0);
static PENDING_BINDINGS: OnceLock<Mutex<Vec<HotkeyBinding>>> = OnceLock::new();

fn pending_bindings() -> &'static Mutex<Vec<HotkeyBinding>> {
    PENDING_BINDINGS.get_or_init(|| Mutex::new(Vec::new()))
}

#[cfg(target_os = "windows")]
fn parse_combo(combo: &str) -> Option<(windows::Win32::UI::Input::KeyboardAndMouse::HOT_KEY_MODIFIERS, u32)> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        HOT_KEY_MODIFIERS, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT, MOD_WIN,
    };

    let mut mods = MOD_NOREPEAT;
    let mut vk: Option<u32> = None;

    for raw in combo.split('+') {
        let part = raw.trim();
        match part {
            "Ctrl" | "Control" => mods |= MOD_CONTROL,
            "Alt" => mods |= MOD_ALT,
            "Shift" => mods |= MOD_SHIFT,
            "Cmd" | "Win" | "Meta" => mods |= MOD_WIN,
            "Space" => vk = Some(0x20),
            "ArrowLeft" => vk = Some(0x25),
            "ArrowUp" => vk = Some(0x26),
            "ArrowRight" => vk = Some(0x27),
            "ArrowDown" => vk = Some(0x28),
            "[" => vk = Some(0xDB),
            "]" => vk = Some(0xDD),
            ";" => vk = Some(0xBA),
            "," => vk = Some(0xBC),
            "." => vk = Some(0xBE),
            "/" => vk = Some(0xBF),
            "-" => vk = Some(0xBD),
            "=" => vk = Some(0xBB),
            other if other.len() == 1 => {
                let ch = other.chars().next()?.to_ascii_uppercase();
                if ch.is_ascii_alphanumeric() {
                    vk = Some(ch as u32);
                }
            }
            other if other.starts_with('F') => {
                if let Ok(n) = other[1..].parse::<u32>() {
                    if (1..=12).contains(&n) {
                        vk = Some(0x6F + n);
                    }
                }
            }
            _ => {}
        }
    }

    let key = vk?;
    if mods == HOT_KEY_MODIFIERS(MOD_NOREPEAT.0) {
        // Never hijack bare single keys globally without a modifier
        return None;
    }
    Some((mods, key))
}

#[cfg(target_os = "windows")]
pub fn update_dynamic_hotkeys(bindings: Vec<HotkeyBinding>) {
    use windows::Win32::Foundation::{LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{PostThreadMessageW, WM_APP};

    if let Ok(mut guard) = pending_bindings().lock() {
        *guard = bindings;
    }
    let tid = HOTKEY_THREAD_ID.load(Ordering::SeqCst);
    if tid != 0 {
        unsafe {
            let _ = PostThreadMessageW(tid, WM_APP + 1, WPARAM(0), LPARAM(0));
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn update_dynamic_hotkeys(_bindings: Vec<HotkeyBinding>) {}

/// Spawns a lightweight background thread listening for:
/// 1) Emergency hotkey Ctrl+Alt+Shift+T (always active)
/// 2) Dynamic user-configured dock shortcuts (reloaded via WM_APP+1)
#[cfg(target_os = "windows")]
pub fn spawn_emergency_hotkey(app: AppHandle) {
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetMessageW, MSG, WM_APP, WM_HOTKEY};

    std::thread::spawn(move || unsafe {
        const EMERGENCY_ID: i32 = 0x5442; // 'TB'
        const VIDEO_TOGGLE_ID: i32 = 0x5644; // 'VD'
        const SNIP_ID: i32 = 0x534E; // 'SN'
        const PICKER_ID: i32 = 0x504B; // 'PK'
        const DESKTOP_ICONS_ID: i32 = 0x4449; // 'DI'
        const PROFILE_TOGGLE_ID: i32 = 0x5052; // 'PR'
        const VK_T: u32 = 0x54;
        const VK_V: u32 = 0x56;
        const VK_S: u32 = 0x53;
        const VK_P: u32 = 0x50;
        const VK_D: u32 = 0x44;
        const VK_G: u32 = 0x47;

        let tid = GetCurrentThreadId();
        HOTKEY_THREAD_ID.store(tid, Ordering::SeqCst);

        let _ = RegisterHotKey(
            None,
            EMERGENCY_ID,
            MOD_CONTROL | MOD_ALT | MOD_SHIFT | MOD_NOREPEAT,
            VK_T,
        );
        // Global Alt+V hotkey to show/hide the Video Card
        let _ = RegisterHotKey(None, VIDEO_TOGGLE_ID, MOD_ALT | MOD_NOREPEAT, VK_V);
        // Global Alt+S hotkey to launch Lightshot-style Screenshot Snip
        let _ = RegisterHotKey(None, SNIP_ID, MOD_ALT | MOD_NOREPEAT, VK_S);
        // Global Alt+P hotkey to launch Color Picker Eyedropper
        let _ = RegisterHotKey(None, PICKER_ID, MOD_ALT | MOD_NOREPEAT, VK_P);
        // Global Alt+D hotkey to toggle Desktop Icons visibility
        let _ = RegisterHotKey(None, DESKTOP_ICONS_ID, MOD_ALT | MOD_NOREPEAT, VK_D);
        // Global Alt+G hotkey to toggle Work <-> Game profile
        let _ = RegisterHotKey(None, PROFILE_TOGGLE_ID, MOD_ALT | MOD_NOREPEAT, VK_G);

        let mut registered: HashMap<i32, String> = HashMap::new();

        let reload = |registered: &mut HashMap<i32, String>| {
            for id in registered.keys().copied().collect::<Vec<_>>() {
                let _ = UnregisterHotKey(None, id);
            }
            registered.clear();

            let list = pending_bindings()
                .lock()
                .map(|g| g.clone())
                .unwrap_or_default();

            let mut next_id = 100i32;
            for item in list {
                if let Some((mods, vk)) = parse_combo(&item.combo) {
                    if RegisterHotKey(None, next_id, mods, vk).is_ok() {
                        registered.insert(next_id, item.action);
                        next_id += 1;
                    }
                }
            }
        };

        // Initial load if bindings arrived before thread started
        reload(&mut registered);

        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            if msg.message == WM_APP + 1 {
                reload(&mut registered);
            } else if msg.message == WM_HOTKEY {
                let id = msg.wParam.0 as i32;
                if id == EMERGENCY_ID {
                    crate::win::appbar::remove_appbar();
                    crate::win::taskbar::restore_windows_taskbar();
                    let _ = app.emit("taskbar:restored", ());
                } else if id == VIDEO_TOGGLE_ID {
                    let app_c = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        let _ = crate::commands::windows::toggle_video_player(app_c, None, None);
                    });
                } else if id == SNIP_ID {
                    let app_c = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        let _ = crate::commands::windows::start_screenshot_snip(app_c);
                    });
                } else if id == PICKER_ID {
                    let app_c = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        let _ = crate::commands::windows::start_color_picker(app_c);
                    });
                } else if id == DESKTOP_ICONS_ID {
                    let visible = crate::commands::system::toggle_desktop_icons(None);
                    let _ = app.emit(
                        "island:alert",
                        serde_json::json!({
                            "id": format!("desk_{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)),
                            "title": if visible { "🖥️ Đã hiện lại icon Desktop" } else { "🖥️ Đã ẩn icon Desktop" },
                            "body": "Nhấn Alt+D lần nữa để bật/tắt nhanh",
                            "urgency": "info"
                        }),
                    );
                } else if id == PROFILE_TOGGLE_ID {
                    let _ = app.emit("dock:toggle-profile", ());
                } else if let Some(action) = registered.get(&id) {
                    if action == "launcher" {
                        let _ = windows::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(
                            std::process::id(),
                        );
                        let app_c = app.clone();
                        let _ = app.run_on_main_thread(move || {
                            let _ = crate::commands::windows::toggle_launcher_window(app_c, None);
                        });
                    } else {
                        let _ = app.emit("hotkey:fired", action.clone());
                    }
                }
            }
        }

        for id in registered.keys().copied() {
            let _ = UnregisterHotKey(None, id);
        }
        let _ = UnregisterHotKey(None, EMERGENCY_ID);
        let _ = UnregisterHotKey(None, VIDEO_TOGGLE_ID);
        let _ = UnregisterHotKey(None, SNIP_ID);
        let _ = UnregisterHotKey(None, PICKER_ID);
        let _ = UnregisterHotKey(None, DESKTOP_ICONS_ID);
        let _ = UnregisterHotKey(None, PROFILE_TOGGLE_ID);
    });
}

#[cfg(not(target_os = "windows"))]
pub fn spawn_emergency_hotkey(_app: AppHandle) {}
