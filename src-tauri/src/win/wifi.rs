use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::process::Command;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiNetworkInfo {
    pub ssid: String,
    pub signal: u8,
    pub secured: bool,
    pub connected: bool,
    pub saved: bool,
    pub auth: String,
}

#[cfg(target_os = "windows")]
fn run_netsh(args: &[&str]) -> Option<String> {
    let mut cmd = Command::new("netsh");
    cmd.args(args);
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = cmd.output().ok()?;
    let txt = String::from_utf8_lossy(&out.stdout).into_owned();
    Some(txt)
}

#[cfg(target_os = "windows")]
fn parse_connected_ssid() -> Option<String> {
    let txt = run_netsh(&["wlan", "show", "interfaces"])?;
    for line in txt.lines() {
        let trimmed = line.trim();
        // Match "SSID : MyWifi" (exclude "BSSID")
        if trimmed.starts_with("SSID") && !trimmed.starts_with("BSSID") {
            if let Some((_, val)) = trimmed.split_once(':') {
                let ssid = val.trim();
                if !ssid.is_empty() {
                    return Some(ssid.to_string());
                }
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn parse_saved_profiles() -> HashSet<String> {
    let mut set = HashSet::new();
    let Some(txt) = run_netsh(&["wlan", "show", "profiles"]) else {
        return set;
    };
    for line in txt.lines() {
        if let Some((left, right)) = line.split_once(':') {
            let l = left.trim().to_ascii_lowercase();
            if l.contains("profile") || l.contains("hồ sơ") {
                let name = right.trim();
                if !name.is_empty() {
                    set.insert(name.to_string());
                }
            }
        }
    }
    set
}

#[cfg(target_os = "windows")]
pub fn list_wifi_networks() -> Vec<WifiNetworkInfo> {
    let connected_ssid = parse_connected_ssid();
    let saved_profiles = parse_saved_profiles();
    let Some(txt) = run_netsh(&["wlan", "show", "networks", "mode=bssid"]) else {
        return Vec::new();
    };

    let mut map: HashMap<String, WifiNetworkInfo> = HashMap::new();
    let mut cur_ssid: Option<String> = None;

    for line in txt.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.starts_with("SSID ") {
            if let Some((_, val)) = trimmed.split_once(':') {
                let ssid = val.trim().to_string();
                if ssid.is_empty() {
                    cur_ssid = None;
                } else {
                    cur_ssid = Some(ssid.clone());
                    let is_conn = connected_ssid.as_deref() == Some(ssid.as_str());
                    let is_saved = saved_profiles.contains(&ssid) || is_conn;
                    map.entry(ssid.clone()).or_insert(WifiNetworkInfo {
                        ssid,
                        signal: 0,
                        secured: true,
                        connected: is_conn,
                        saved: is_saved,
                        auth: String::new(),
                    });
                }
            }
            continue;
        }

        let Some(ref ssid) = cur_ssid else {
            continue;
        };

        if let Some((left, right)) = trimmed.split_once(':') {
            let l = left.trim().to_ascii_lowercase();
            let r = right.trim();
            if l.starts_with("authentication") || l.contains("xác thực") {
                let secured = !r.to_ascii_lowercase().contains("open");
                if let Some(entry) = map.get_mut(ssid) {
                    entry.auth = r.to_string();
                    entry.secured = secured;
                }
            } else if l.starts_with("signal") || l.contains("tín hiệu") {
                let pct = r.trim_end_matches('%').trim().parse::<u8>().unwrap_or(0);
                if let Some(entry) = map.get_mut(ssid) {
                    if pct > entry.signal {
                        entry.signal = pct;
                    }
                }
            }
        }
    }

    // Ensure currently connected network appears even if scan cache temporarily omitted it
    if let Some(ref conn) = connected_ssid {
        map.entry(conn.clone()).or_insert(WifiNetworkInfo {
            ssid: conn.clone(),
            signal: 100,
            secured: true,
            connected: true,
            saved: true,
            auth: "WPA2".to_string(),
        });
    }

    let mut list: Vec<WifiNetworkInfo> = map.into_values().collect();
    list.sort_by(|a, b| {
        b.connected
            .cmp(&a.connected)
            .then_with(|| b.saved.cmp(&a.saved))
            .then_with(|| b.signal.cmp(&a.signal))
            .then_with(|| a.ssid.to_lowercase().cmp(&b.ssid.to_lowercase()))
    });
    list
}

#[cfg(target_os = "windows")]
fn escape_xml(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

#[cfg(target_os = "windows")]
pub fn connect_wifi_network(ssid: &str, password: Option<&str>) -> Result<(), String> {
    let clean_ssid = ssid.trim();
    if clean_ssid.is_empty() {
        return Err("Tên mạng Wi-Fi không hợp lệ".into());
    }

    if let Some(pw) = password.map(str::trim).filter(|s| !s.is_empty()) {
        let ssid_xml = escape_xml(clean_ssid);
        let pw_xml = escape_xml(pw);
        let xml = format!(
            r#"<?xml version="1.0"?>
<WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1">
  <name>{ssid_xml}</name>
  <SSIDConfig>
    <SSID>
      <name>{ssid_xml}</name>
    </SSID>
  </SSIDConfig>
  <connectionType>ESS</connectionType>
  <connectionMode>auto</connectionMode>
  <MSM>
    <security>
      <authEncryption>
        <authentication>WPA2PSK</authentication>
        <encryption>AES</encryption>
        <useOneX>false</useOneX>
      </authEncryption>
      <sharedKey>
        <keyType>passPhrase</keyType>
        <protected>false</protected>
        <keyMaterial>{pw_xml}</keyMaterial>
      </sharedKey>
    </security>
  </MSM>
</WLANProfile>"#
        );
        let tmp = std::env::temp_dir().join(format!("antisky_wifi_{}.xml", std::process::id()));
        std::fs::write(&tmp, xml).map_err(|e| format!("Không tạo được profile Wi-Fi: {e}"))?;
        let tmp_str = tmp.to_string_lossy().to_string();
        let arg = format!("filename={tmp_str}");
        let mut add_cmd = Command::new("netsh");
        add_cmd.args(["wlan", "add", "profile", &arg]);
        add_cmd.creation_flags(CREATE_NO_WINDOW);
        let add_out = add_cmd.output();
        let _ = std::fs::remove_file(&tmp);
        if let Ok(o) = add_out {
            if !o.status.success() {
                return Err(format!(
                    "Không lưu được cấu hình Wi-Fi: {}",
                    String::from_utf8_lossy(&o.stdout).trim()
                ));
            }
        }
    }

    let name_arg = format!("name={clean_ssid}");
    let ssid_arg = format!("ssid={clean_ssid}");
    let mut cmd = Command::new("netsh");
    cmd.args(["wlan", "connect", &name_arg, &ssid_arg]);
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = cmd
        .output()
        .map_err(|e| format!("Không chạy được lệnh kết nối Wi-Fi: {e}"))?;
    if !out.status.success() {
        let msg = String::from_utf8_lossy(&out.stdout).trim().to_string();
        return Err(if msg.is_empty() {
            "Không thể kết nối mạng Wi-Fi này (kiểm tra lại mật khẩu)".into()
        } else {
            msg
        });
    }
    Ok(())
}

#[cfg(target_os = "windows")]
pub fn disconnect_wifi() -> Result<(), String> {
    let mut cmd = Command::new("netsh");
    cmd.args(["wlan", "disconnect"]);
    cmd.creation_flags(CREATE_NO_WINDOW);
    let _ = cmd.output();
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn list_wifi_networks() -> Vec<WifiNetworkInfo> {
    Vec::new()
}

#[cfg(not(target_os = "windows"))]
pub fn connect_wifi_network(_ssid: &str, _password: Option<&str>) -> Result<(), String> {
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn disconnect_wifi() -> Result<(), String> {
    Ok(())
}
