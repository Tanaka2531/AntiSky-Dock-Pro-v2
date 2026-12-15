/// Executes user-defined Macro actions:
/// - "app" / "url": launches program, command, or URL via Windows ShellExecuteW
/// - "keys": synthesizes a real keyboard shortcut via Win32 SendInput (e.g. "Ctrl+Shift+T", "Win+D")
#[cfg(target_os = "windows")]
pub fn run_macro(macro_type: &str, value: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err("Giá trị macro trống".into());
    }

    match macro_type {
        "app" | "url" => {
            use std::ffi::OsStr;
            use std::os::windows::ffi::OsStrExt;
            use windows::core::{w, PCWSTR};
            use windows::Win32::UI::Shell::ShellExecuteW;
            use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

            let wide: Vec<u16> = OsStr::new(trimmed).encode_wide().chain(Some(0)).collect();
            unsafe {
                ShellExecuteW(
                    None,
                    w!("open"),
                    PCWSTR(wide.as_ptr()),
                    None,
                    None,
                    SW_SHOWNORMAL,
                );
            }
            Ok(())
        }
        "keys" => send_key_combo(trimmed),
        _ => Err(format!("Loại macro không hỗ trợ: {macro_type}")),
    }
}

#[cfg(target_os = "windows")]
fn parse_vk(part: &str) -> Option<u16> {
    match part.trim() {
        "Ctrl" | "Control" => Some(0x11), // VK_CONTROL
        "Alt" => Some(0x12),              // VK_MENU
        "Shift" => Some(0x10),            // VK_SHIFT
        "Win" | "Cmd" | "Meta" => Some(0x5B), // VK_LWIN
        "Enter" => Some(0x0D),
        "Tab" => Some(0x09),
        "Space" => Some(0x20),
        "Escape" | "Esc" => Some(0x1B),
        "Backspace" => Some(0x08),
        "Delete" | "Del" => Some(0x2E),
        "ArrowLeft" => Some(0x25),
        "ArrowUp" => Some(0x26),
        "ArrowRight" => Some(0x27),
        "ArrowDown" => Some(0x28),
        other if other.len() == 1 => {
            let ch = other.chars().next()?.to_ascii_uppercase();
            if ch.is_ascii_alphanumeric() {
                Some(ch as u16)
            } else {
                None
            }
        }
        other if other.starts_with('F') || other.starts_with('f') => {
            let n = other[1..].parse::<u16>().ok()?;
            if (1..=12).contains(&n) {
                Some(0x6F + n)
            } else {
                None
            }
        }
        _ => None,
    }
}

#[cfg(target_os = "windows")]
fn send_key_combo(combo: &str) -> Result<(), String> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY,
    };

    let vks: Vec<u16> = combo.split('+').filter_map(parse_vk).collect();
    if vks.is_empty() {
        return Err("Tổ hợp phím macro không hợp lệ".into());
    }

    let mut inputs: Vec<INPUT> = Vec::with_capacity(vks.len() * 2);
    for &vk in &vks {
        inputs.push(INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VIRTUAL_KEY(vk),
                    ..Default::default()
                },
            },
        });
    }
    for &vk in vks.iter().rev() {
        inputs.push(INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VIRTUAL_KEY(vk),
                    dwFlags: KEYEVENTF_KEYUP,
                    ..Default::default()
                },
            },
        });
    }

    unsafe {
        SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn run_macro(_macro_type: &str, _value: &str) -> Result<(), String> {
    Ok(())
}
