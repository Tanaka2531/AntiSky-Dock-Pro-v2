use serde::Serialize;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemStatus {
    pub online: bool,
    pub layout: String,
}

#[cfg(target_os = "windows")]
pub fn get_system_status() -> SystemStatus {
    use windows::Win32::UI::Input::KeyboardAndMouse::GetKeyboardLayout;
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

    let layout = unsafe {
        let fg = GetForegroundWindow();
        let tid = if !fg.0.is_null() {
            GetWindowThreadProcessId(fg, None)
        } else {
            0
        };
        let hkl = GetKeyboardLayout(tid);
        let lang_id = (hkl.0 as usize) & 0xFFFF;
        let primary = lang_id & 0x03FF;
        match primary {
            0x2A => "VIE".to_string(),
            0x09 => "ENG".to_string(),
            0x11 => "JPN".to_string(),
            0x12 => "KOR".to_string(),
            0x04 => "CHN".to_string(),
            _ => "ENG".to_string(),
        }
    };

    // Fast non-blocking check if any non-loopback network route exists
    let online = std::net::UdpSocket::bind("0.0.0.0:0")
        .and_then(|s| s.connect("8.8.8.8:80"))
        .is_ok();

    SystemStatus { online, layout }
}

#[cfg(target_os = "windows")]
pub fn open_start_menu() -> Result<(), String> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY,
    };

    const VK_LWIN: u16 = 0x5B;
    let inputs = [
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VIRTUAL_KEY(VK_LWIN),
                    ..Default::default()
                },
            },
        },
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VIRTUAL_KEY(VK_LWIN),
                    dwFlags: KEYEVENTF_KEYUP,
                    ..Default::default()
                },
            },
        },
    ];
    unsafe {
        SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
    }
    Ok(())
}

#[cfg(target_os = "windows")]
pub fn switch_input_language() -> Result<(), String> {
    crate::win::macros::run_macro("keys", "Win+Space")
}

#[cfg(target_os = "windows")]
pub fn open_wifi_settings() -> Result<(), String> {
    crate::win::macros::run_macro("url", "ms-settings:network-wifi")
}

#[cfg(target_os = "windows")]
pub fn open_task_manager() -> Result<(), String> {
    use windows::core::w;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    unsafe {
        ShellExecuteW(None, w!("open"), w!("taskmgr.exe"), None, None, SW_SHOWNORMAL);
    }
    Ok(())
}

/// Opens the native Windows System Tray Overflow popup (`^` hidden background icons).
#[cfg(target_os = "windows")]
pub fn open_tray_overflow() -> Result<(), String> {
    use windows::core::w;
    use windows::Win32::Foundation::{LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        FindWindowExW, FindWindowW, IsWindowVisible, PostMessageW, SetForegroundWindow,
        ShowWindow, SW_HIDE, SW_SHOW,
    };

    const BM_CLICK: u32 = 0x00F5;

    unsafe {
        // Toggle off if already visible
        if let Ok(ov) = FindWindowW(w!("NotifyIconOverflowWindow"), None) {
            if !ov.0.is_null() && IsWindowVisible(ov).as_bool() {
                let _ = ShowWindow(ov, SW_HIDE);
                return Ok(());
            }
        }

        // Windows 10: click the real TrayNotifyWnd chevron Button so all live tray icons populate & work natively
        if let Ok(tray) = FindWindowW(w!("Shell_TrayWnd"), None) {
            if !tray.0.is_null() {
                if let Ok(notify) = FindWindowExW(tray, None, w!("TrayNotifyWnd"), None) {
                    if !notify.0.is_null() {
                        if let Ok(btn) = FindWindowExW(notify, None, w!("Button"), None) {
                            if !btn.0.is_null() {
                                let _ = PostMessageW(btn, BM_CLICK, WPARAM(0), LPARAM(0));
                                std::thread::sleep(std::time::Duration::from_millis(60));
                                if let Ok(ov) = FindWindowW(w!("NotifyIconOverflowWindow"), None) {
                                    if !ov.0.is_null() {
                                        let _ = ShowWindow(ov, SW_SHOW);
                                        let _ = SetForegroundWindow(ov);
                                    }
                                }
                                return Ok(());
                            }
                        }
                    }
                }
            }
        }
    }

    // Windows 11 fallback: Win+B focuses system tray overflow chevron
    let _ = crate::win::macros::run_macro("keys", "Win+B");
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn get_system_status() -> SystemStatus {
    SystemStatus {
        online: true,
        layout: "VIE".into(),
    }
}

#[cfg(not(target_os = "windows"))]
pub fn open_start_menu() -> Result<(), String> {
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn switch_input_language() -> Result<(), String> {
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn open_wifi_settings() -> Result<(), String> {
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn open_task_manager() -> Result<(), String> {
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn open_tray_overflow() -> Result<(), String> {
    Ok(())
}
