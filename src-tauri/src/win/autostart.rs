#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
#[cfg(target_os = "windows")]
use std::path::Path;

#[cfg(target_os = "windows")]
const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
#[cfg(target_os = "windows")]
const VALUE_NAME: &str = "antiSkyDock";
#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(target_os = "windows")]
fn parse_reg_query_value(stdout: &str) -> Option<String> {
    for line in stdout.lines() {
        if let Some((_, rhs)) = line.split_once("REG_SZ") {
            let val = rhs.trim().trim_matches('"').trim();
            if !val.is_empty() {
                return Some(val.to_string());
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn registered_autostart_path() -> Option<String> {
    let out = std::process::Command::new("reg")
        .args(["query", RUN_KEY, "/v", VALUE_NAME])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    parse_reg_query_value(&String::from_utf8_lossy(&out.stdout))
}

#[cfg(target_os = "windows")]
fn is_same_exe_path(registered: &str, current: &Path) -> bool {
    registered.eq_ignore_ascii_case(current.to_string_lossy().as_ref())
}

#[cfg(target_os = "windows")]
pub fn is_autostart_enabled() -> bool {
    let Some(registered) = registered_autostart_path() else {
        return false;
    };
    match std::env::current_exe() {
        Ok(current) => current.exists() && is_same_exe_path(&registered, &current),
        Err(_) => Path::new(&registered).exists(),
    }
}

#[cfg(target_os = "windows")]
pub fn sync_autostart_path_on_boot() {
    let Some(registered) = registered_autostart_path() else {
        return;
    };
    if let Ok(current) = std::env::current_exe() {
        if !is_same_exe_path(&registered, &current) {
            let _ = set_autostart(true);
        }
    }
}

#[cfg(target_os = "windows")]
pub fn set_autostart(enabled: bool) -> Result<bool, String> {
    if enabled {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let exe_str = format!("\"{}\"", exe.to_string_lossy());
        let out = std::process::Command::new("reg")
            .args(["add", RUN_KEY, "/v", VALUE_NAME, "/t", "REG_SZ", "/d", &exe_str, "/f"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err("Không thể ghi Registry khởi động cùng Windows".into());
        }
        Ok(true)
    } else {
        let _ = std::process::Command::new("reg")
            .args(["delete", RUN_KEY, "/v", VALUE_NAME, "/f"])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        Ok(false)
    }
}

#[cfg(not(target_os = "windows"))]
pub fn is_autostart_enabled() -> bool {
    false
}

#[cfg(not(target_os = "windows"))]
pub fn set_autostart(_enabled: bool) -> Result<bool, String> {
    Ok(false)
}

#[cfg(not(target_os = "windows"))]
pub fn sync_autostart_path_on_boot() {}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::{is_same_exe_path, parse_reg_query_value};
    use std::path::Path;

    #[test]
    fn parses_reg_query_output() {
        let quoted = "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n    antiSkyDock    REG_SZ    \"D:\\Apps\\antiSky-Dock-portable\\antisky-dock.exe\"\r\n";
        assert_eq!(
            parse_reg_query_value(quoted).as_deref(),
            Some(r"D:\Apps\antiSky-Dock-portable\antisky-dock.exe")
        );

        let unquoted = "    antiSkyDock    REG_SZ    D:\\antisky-dock.exe\r\n";
        assert_eq!(
            parse_reg_query_value(unquoted).as_deref(),
            Some(r"D:\antisky-dock.exe")
        );

        assert_eq!(parse_reg_query_value(""), None);
        assert_eq!(parse_reg_query_value("    antiSkyDock    REG_SZ    \r\n"), None);
    }

    #[test]
    fn compares_exe_paths_case_insensitively() {
        assert!(is_same_exe_path(
            r"d:\apps\antisky-dock-portable\antisky-dock.exe",
            Path::new(r"D:\Apps\antiSky-Dock-portable\antisky-dock.exe")
        ));
        assert!(!is_same_exe_path(
            r"D:\antiSky-Dock-portable\antisky-dock.exe",
            Path::new(r"D:\Apps\antiSky-Dock-portable\antisky-dock.exe")
        ));
    }
}
