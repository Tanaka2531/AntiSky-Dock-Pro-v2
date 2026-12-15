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
        const VK_T: u32 = 0x54;

        let tid = GetCurrentThreadId();
        HOTKEY_THREAD_ID.store(tid, Ordering::SeqCst);

        let _ = RegisterHotKey(
            None,
            EMERGENCY_ID,
            MOD_CONTROL | MOD_ALT | MOD_SHIFT | MOD_NOREPEAT,
            VK_T,
        );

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
                } else if let Some(action) = registered.get(&id) {
                    let _ = app.emit("hotkey:fired", action.clone());
                }
            }
        }

        for id in registered.keys().copied() {
            let _ = UnregisterHotKey(None, id);
        }
        let _ = UnregisterHotKey(None, EMERGENCY_ID);
    });
}

#[cfg(not(target_os = "windows"))]
pub fn spawn_emergency_hotkey(_app: AppHandle) {}
