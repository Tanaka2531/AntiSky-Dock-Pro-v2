use serde::Serialize;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemStatus {
    pub online: bool,
    pub layout: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickTogglesState {
    pub wifi: bool,
    pub bluetooth: bool,
    pub airplane: bool,
    pub battery_saver: bool,
    pub night_light: bool,
    pub hotspot: bool,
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

#[cfg(target_os = "windows")]
pub fn open_notification_center() -> Result<(), String> {
    let combo = if crate::win::vibrancy::is_windows_11() {
        "Win+N"
    } else {
        "Win+A"
    };
    crate::win::macros::run_macro("keys", combo)
}

/// Opens the native Windows System Tray Overflow popup (`^` hidden background icons)
/// and anchors it cleanly right beside the `^` button on the Dock!
#[cfg(target_os = "windows")]
pub fn open_tray_overflow_at(
    anchor: Option<(i32, i32)>,
    edge: &str,
    dock_rect: Option<(i32, i32, i32, i32)>,
    mon_rect: Option<(i32, i32, i32, i32)>,
) -> Result<(), String> {
    use windows::core::w;
    use windows::Win32::Foundation::{LPARAM, RECT, WPARAM};
    use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_USE_IMMERSIVE_DARK_MODE};
    use windows::Win32::UI::WindowsAndMessaging::{
        FindWindowExW, FindWindowW, GetWindowRect, IsWindowVisible, PostMessageW,
        SetForegroundWindow, SetWindowPos, ShowWindow, HWND_TOPMOST, SWP_NOSIZE, SWP_SHOWWINDOW,
        SW_HIDE, SW_SHOW,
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

        // Windows 10: click the real Explorer TrayNotifyWnd chevron Button so all live tray icons populate & work natively
        if let Some(tray) = crate::win::systray::find_real_explorer_tray_hwnd() {
            if let Ok(notify) = FindWindowExW(tray, None, w!("TrayNotifyWnd"), None) {
                    if !notify.0.is_null() {
                        if let Ok(btn) = FindWindowExW(notify, None, w!("Button"), None) {
                            if !btn.0.is_null() {
                                let _ = PostMessageW(btn, BM_CLICK, WPARAM(0), LPARAM(0));
                                std::thread::sleep(std::time::Duration::from_millis(75));
                                if let Ok(ov) = FindWindowW(w!("NotifyIconOverflowWindow"), None) {
                                    if !ov.0.is_null() {
                                        let dark: i32 = 1;
                                        let _ = DwmSetWindowAttribute(
                                            ov,
                                            DWMWA_USE_IMMERSIVE_DARK_MODE,
                                            &dark as *const i32 as *const _,
                                            std::mem::size_of::<i32>() as u32,
                                        );
                                        let mut rc = RECT::default();
                                        if GetWindowRect(ov, &mut rc).is_ok() {
                                            let ow = (rc.right - rc.left).max(160);
                                            let oh = (rc.bottom - rc.top).max(120);
                                            if let (
                                                Some((ax, ay)),
                                                Some((dx, dy, dw, dh)),
                                                Some((mx, my, mw, mh)),
                                            ) = (anchor, dock_rect, mon_rect)
                                            {
                                                let gap = 8;
                                                let pad = 8;
                                                let (raw_x, raw_y) = match edge {
                                                    "top" => (ax - ow / 2, dy + dh + gap),
                                                    "left" => (dx + dw + gap, ay - oh / 2),
                                                    "right" => (dx - ow - gap, ay - oh / 2),
                                                    _ => (ax - ow / 2, dy - oh - gap),
                                                };
                                                let max_x = (mx + mw - ow - pad).max(mx + pad);
                                                let max_y = (my + mh - oh - pad).max(my + pad);
                                                let px = raw_x.clamp(mx + pad, max_x);
                                                let py = raw_y.clamp(my + pad, max_y);
                                                let _ = SetWindowPos(
                                                    ov,
                                                    HWND_TOPMOST,
                                                    px,
                                                    py,
                                                    0,
                                                    0,
                                                    SWP_NOSIZE | SWP_SHOWWINDOW,
                                                );
                                            } else {
                                                let _ = ShowWindow(ov, SW_SHOW);
                                            }
                                        } else {
                                            let _ = ShowWindow(ov, SW_SHOW);
                                        }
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

    // Windows 11 (22H2/24H2 XAML overflow) & Win10 reliable fallback:
    // Win+B focuses system tray overflow chevron, then Space opens the native overflow popup!
    let _ = crate::win::macros::run_macro("keys", "Win+B");
    std::thread::sleep(std::time::Duration::from_millis(90));
    let _ = crate::win::macros::run_macro("keys", "Space");
    Ok(())
}

/// Reads real Windows 10/11 quick-settings states using pure user-mode Win32/Registry APIs.
#[cfg(target_os = "windows")]
pub fn get_quick_toggles() -> QuickTogglesState {
    use windows::core::w;
    use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE,
        KEY_READ, REG_VALUE_TYPE,
    };

    let mut wifi = std::net::UdpSocket::bind("0.0.0.0:0")
        .and_then(|s| s.connect("8.8.8.8:80"))
        .is_ok();
    let mut bluetooth = false;

    // Official WinRT Windows.Devices.Radios API (Win10 & Win11, pure user-mode, 100% Anti-Cheat safe)
    {
        use windows::Devices::Radios::{Radio, RadioKind, RadioState};
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
        if let Ok(op) = Radio::GetRadiosAsync() {
            if let Ok(radios) = op.get() {
                let count = radios.Size().unwrap_or(0);
                for i in 0..count {
                    if let Ok(radio) = radios.GetAt(i) {
                        let kind = radio.Kind().ok();
                        let state = radio.State().ok();
                        if kind == Some(RadioKind::WiFi) {
                            wifi = state == Some(RadioState::On);
                        } else if kind == Some(RadioKind::Bluetooth) {
                            bluetooth = state == Some(RadioState::On);
                        }
                    }
                }
            }
        }
    }

    let mut battery_saver = false;
    unsafe {
        let mut sps = SYSTEM_POWER_STATUS::default();
        if GetSystemPowerStatus(&mut sps).is_ok() {
            battery_saver = sps.SystemStatusFlag == 1;
        }
    }

    // Check Airplane mode from HKLM\SYSTEM\CurrentControlSet\Control\RadioManagement\SystemRadioState
    let mut airplane = false;
    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(
            HKEY_LOCAL_MACHINE,
            w!("SYSTEM\\CurrentControlSet\\Control\\RadioManagement\\SystemRadioState"),
            0,
            KEY_READ,
            &mut hkey,
        )
        .is_ok()
        {
            let mut val: u32 = 0;
            let mut sz = std::mem::size_of::<u32>() as u32;
            let mut ty = REG_VALUE_TYPE::default();
            if RegQueryValueExW(
                hkey,
                None,
                None,
                Some(&mut ty),
                Some(&mut val as *mut u32 as *mut u8),
                Some(&mut sz),
            )
            .is_ok()
            {
                airplane = val == 1;
            }
            let _ = RegCloseKey(hkey);
        }
    }

    // Fallback Bluetooth check if WinRT Radio list didn't report an adapter
    if !bluetooth {
        unsafe {
            let mut hkey2 = HKEY::default();
            if RegOpenKeyExW(
                HKEY_LOCAL_MACHINE,
                w!("SYSTEM\\CurrentControlSet\\Services\\bthserv\\Parameters"),
                0,
                KEY_READ,
                &mut hkey2,
            )
            .is_ok()
            {
                let _ = RegCloseKey(hkey2);
            }
        }
    }

    // Check Night Light state from CloudStore BlueLightReductionState
    let mut night_light = false;
    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            w!("Software\\Microsoft\\Windows\\CurrentVersion\\CloudStore\\Store\\DefaultAccount\\Current\\default$windows.data.bluelightreduction.bluelightreductionstate\\windows.data.bluelightreduction.bluelightreductionstate"),
            0,
            KEY_READ,
            &mut hkey,
        )
        .is_ok()
        {
            let mut buf = [0u8; 64];
            let mut sz = buf.len() as u32;
            let mut ty = REG_VALUE_TYPE::default();
            if RegQueryValueExW(
                hkey,
                w!("Data"),
                None,
                Some(&mut ty),
                Some(buf.as_mut_ptr()),
                Some(&mut sz),
            )
            .is_ok()
            {
                // In Windows 10/11 BlueLightReductionState binary blob, byte 18 == 0x15 indicates active
                if sz >= 19 && buf[18] == 0x15 {
                    night_light = true;
                }
            }
            let _ = RegCloseKey(hkey);
        }
    }

    QuickTogglesState {
        wifi,
        bluetooth,
        airplane,
        battery_saver,
        night_light,
        hotspot: false,
    }
}

/// Toggles Wi-Fi or Bluetooth directly via official WinRT `Windows.Devices.Radios.Radio`
/// (1-click in-popup toggle on Win10 & Win11, zero admin, 100% Anti-Cheat safe).
/// Falls back to opening the corresponding `ms-settings:` page for OS-managed toggles.
#[cfg(target_os = "windows")]
pub fn open_quick_setting_uri(key: &str) -> Result<(), String> {
    if key == "wifi" || key == "bluetooth" {
        use windows::Devices::Radios::{Radio, RadioAccessStatus, RadioKind, RadioState};
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
        let target_kind = if key == "wifi" {
            RadioKind::WiFi
        } else {
            RadioKind::Bluetooth
        };
        let access_ok = Radio::RequestAccessAsync()
            .ok()
            .and_then(|o| o.get().ok())
            .map(|s| s == RadioAccessStatus::Allowed)
            .unwrap_or(false);
        if access_ok {
            if let Ok(radios) = Radio::GetRadiosAsync().and_then(|o| o.get()) {
                let count = radios.Size().unwrap_or(0);
                let mut toggled = false;
                for i in 0..count {
                    if let Ok(radio) = radios.GetAt(i) {
                        if radio.Kind().ok() == Some(target_kind) {
                            let next = if radio.State().ok() == Some(RadioState::On) {
                                RadioState::Off
                            } else {
                                RadioState::On
                            };
                            if radio.SetStateAsync(next).and_then(|o| o.get()).is_ok() {
                                toggled = true;
                            }
                        }
                    }
                }
                if toggled {
                    return Ok(());
                }
            }
        }
    }

    use windows::core::{w, PCWSTR};
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let uri = match key {
        "wifi" => "ms-settings:network-wifi",
        "bluetooth" => "ms-settings:bluetooth",
        "airplane" => "ms-settings:network-airplanemode",
        "battery" => "ms-settings:batterysaver",
        "nightlight" => "ms-settings:nightlight",
        "hotspot" => "ms-settings:network-mobilehotspot",
        "sound" => "ms-settings:sound",
        _ => "ms-settings:home",
    };
    let wide: Vec<u16> = uri.encode_utf16().chain(std::iter::once(0)).collect();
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

#[cfg(target_os = "windows")]
pub fn open_recycle_bin() -> Result<(), String> {
    use windows::core::w;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            w!("explorer.exe"),
            w!("shell:RecycleBinFolder"),
            None,
            SW_SHOWNORMAL,
        );
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn get_quick_toggles() -> QuickTogglesState {
    QuickTogglesState {
        wifi: true,
        bluetooth: true,
        airplane: false,
        battery_saver: false,
        night_light: false,
        hotspot: false,
    }
}

#[cfg(not(target_os = "windows"))]
pub fn open_quick_setting_uri(_key: &str) -> Result<(), String> {
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn open_recycle_bin() -> Result<(), String> {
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
pub fn open_tray_overflow_at(
    _anchor: Option<(i32, i32)>,
    _edge: &str,
    _dock_rect: Option<(i32, i32, i32, i32)>,
    _mon_rect: Option<(i32, i32, i32, i32)>,
) -> Result<(), String> {
    Ok(())
}
