use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicI8, AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

static LAST_BRIGHTNESS: AtomicU32 = AtomicU32::new(100);
// -1 = unknown, 0 = desktop (no WMI internal panel), 1 = laptop (WMI supported)
static WMI_SUPPORTED: AtomicI8 = AtomicI8::new(-1);
static MONITOR_CACHE: OnceLock<Mutex<HashMap<String, u32>>> = OnceLock::new();

fn monitor_cache() -> &'static Mutex<HashMap<String, u32>> {
    MONITOR_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorBrightnessInfo {
    pub id: String,
    pub name: String,
    pub is_primary: bool,
    pub brightness: u32,
    pub method: String,
}

#[cfg(target_os = "windows")]
struct RawMonitor {
    hmon: windows::Win32::Graphics::Gdi::HMONITOR,
    device: String,
    is_primary: bool,
}

#[cfg(target_os = "windows")]
fn enumerate_monitors() -> Vec<RawMonitor> {
    use windows::Win32::Foundation::{BOOL, LPARAM, RECT};
    use windows::Win32::Graphics::Gdi::{
        EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFOEXW,
    };

    unsafe extern "system" fn cb(
        hmon: HMONITOR,
        _hdc: HDC,
        _rect: *mut RECT,
        lparam: LPARAM,
    ) -> BOOL {
        let list = &mut *(lparam.0 as *mut Vec<RawMonitor>);
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if GetMonitorInfoW(hmon, &mut info.monitorInfo).as_bool() {
            let len = info
                .szDevice
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(info.szDevice.len());
            let device = String::from_utf16_lossy(&info.szDevice[..len]);
            let is_primary = (info.monitorInfo.dwFlags & 1) != 0; // MONITORINFOF_PRIMARY
            list.push(RawMonitor {
                hmon,
                device,
                is_primary,
            });
        }
        BOOL(1)
    }

    let mut list: Vec<RawMonitor> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(
            None,
            None,
            Some(cb),
            LPARAM(&mut list as *mut Vec<RawMonitor> as isize),
        );
    }
    // Primary monitor first
    list.sort_by(|a, b| b.is_primary.cmp(&a.is_primary).then_with(|| a.device.cmp(&b.device)));
    list
}

/// Tier 1 (Laptop internal panel): Query WMI hardware backlight brightness (cached detection).
#[cfg(target_os = "windows")]
fn get_wmi_brightness() -> Option<u32> {
    if WMI_SUPPORTED.load(Ordering::SeqCst) == 0 {
        return None;
    }
    let out = std::process::Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            "$b = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction SilentlyContinue | Select-Object -First 1; if ($b) { $b.CurrentBrightness }",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    let txt = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if let Ok(val) = txt.parse::<u32>() {
        WMI_SUPPORTED.store(1, Ordering::SeqCst);
        return Some(val.clamp(10, 100));
    }
    WMI_SUPPORTED.store(0, Ordering::SeqCst);
    None
}

#[cfg(target_os = "windows")]
fn set_wmi_brightness(percent: u32) -> bool {
    if WMI_SUPPORTED.load(Ordering::SeqCst) == 0 {
        return false;
    }
    let clamped = percent.clamp(10, 100);
    let script = format!(
        "$m = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction SilentlyContinue | Select-Object -First 1; if ($m) {{ $m.WmiSetBrightness(0, {clamped}) | Out-Null; 'OK' }}"
    );
    let Ok(out) = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", &script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    else {
        return false;
    };
    let ok = String::from_utf8_lossy(&out.stdout).contains("OK");
    WMI_SUPPORTED.store(if ok { 1 } else { 0 }, Ordering::SeqCst);
    ok
}

/// Tier 2 (External monitor): DDC/CI hardware brightness for a specific HMONITOR.
#[cfg(target_os = "windows")]
fn get_ddc_brightness(hmon: windows::Win32::Graphics::Gdi::HMONITOR) -> Option<(u32, String)> {
    use windows::Win32::Devices::Display::{
        DestroyPhysicalMonitors, GetMonitorBrightness, GetNumberOfPhysicalMonitorsFromHMONITOR,
        GetPhysicalMonitorsFromHMONITOR, PHYSICAL_MONITOR,
    };

    unsafe {
        let mut count: u32 = 0;
        if GetNumberOfPhysicalMonitorsFromHMONITOR(hmon, &mut count).is_ok() && count > 0 {
            let mut mons = vec![PHYSICAL_MONITOR::default(); count as usize];
            if GetPhysicalMonitorsFromHMONITOR(hmon, &mut mons).is_ok() {
                let desc_arr = mons[0].szPhysicalMonitorDescription;
                let desc_len = desc_arr
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(desc_arr.len());
                let desc = String::from_utf16_lossy(&desc_arr[..desc_len])
                    .trim()
                    .to_string();
                let mut min_b = 0u32;
                let mut cur_b = 100u32;
                let mut max_b = 100u32;
                let ok =
                    GetMonitorBrightness(mons[0].hPhysicalMonitor, &mut min_b, &mut cur_b, &mut max_b);
                let _ = DestroyPhysicalMonitors(&mons);
                if ok != 0 && max_b > min_b {
                    let pct = (((cur_b.saturating_sub(min_b)) as f64 / (max_b - min_b) as f64) * 100.0)
                        .round()
                        .clamp(10.0, 100.0) as u32;
                    return Some((pct, desc));
                }
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn set_ddc_brightness(hmon: windows::Win32::Graphics::Gdi::HMONITOR, percent: u32) -> bool {
    use windows::Win32::Devices::Display::{
        DestroyPhysicalMonitors, GetMonitorBrightness, GetNumberOfPhysicalMonitorsFromHMONITOR,
        GetPhysicalMonitorsFromHMONITOR, SetMonitorBrightness, PHYSICAL_MONITOR,
    };

    let clamped = percent.clamp(10, 100);
    let mut hw_ok = false;
    unsafe {
        let mut count: u32 = 0;
        if GetNumberOfPhysicalMonitorsFromHMONITOR(hmon, &mut count).is_ok() && count > 0 {
            let mut mons = vec![PHYSICAL_MONITOR::default(); count as usize];
            if GetPhysicalMonitorsFromHMONITOR(hmon, &mut mons).is_ok() {
                for mon in &mons {
                    let mut min_b = 0u32;
                    let mut cur_b = 0u32;
                    let mut max_b = 0u32;
                    let res = if GetMonitorBrightness(
                        mon.hPhysicalMonitor,
                        &mut min_b,
                        &mut cur_b,
                        &mut max_b,
                    ) != 0
                        && max_b > min_b
                    {
                        let target = min_b
                            + ((clamped as f64 / 100.0) * (max_b - min_b) as f64).round() as u32;
                        SetMonitorBrightness(mon.hPhysicalMonitor, target)
                    } else {
                        SetMonitorBrightness(mon.hPhysicalMonitor, clamped)
                    };
                    if res != 0 {
                        hw_ok = true;
                    }
                }
                let _ = DestroyPhysicalMonitors(&mons);
            }
        }
    }
    hw_ok
}

/// Tier 3 (Universal per-monitor fallback): Win32 GDI `CreateDCW(szDevice)` + `SetDeviceGammaRamp`.
/// Targets ONLY the requested monitor (never dims sibling monitors!).
#[cfg(target_os = "windows")]
fn set_device_gamma_brightness(device: &str, percent: u32) -> bool {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{w, PCWSTR};
    use windows::Win32::Graphics::Gdi::{CreateDCW, DeleteDC};
    use windows::Win32::UI::ColorSystem::SetDeviceGammaRamp;

    let factor = (percent.clamp(20, 100) as f64) / 100.0;
    let mut ramp = [[0u16; 256]; 3];
    for i in 0..256 {
        let val = ((i as f64) * 256.0 * factor).round().clamp(0.0, 65535.0) as u16;
        ramp[0][i] = val;
        ramp[1][i] = val;
        ramp[2][i] = val;
    }

    let wide: Vec<u16> = OsStr::new(device).encode_wide().chain(Some(0)).collect();
    unsafe {
        let hdc = CreateDCW(w!("DISPLAY"), PCWSTR(wide.as_ptr()), None, None);
        if hdc.0.is_null() {
            return false;
        }
        let ok = SetDeviceGammaRamp(hdc, ramp.as_ptr() as *const _).as_bool();
        let _ = DeleteDC(hdc);
        ok
    }
}

#[cfg(target_os = "windows")]
pub fn list_monitors_brightness() -> Vec<MonitorBrightnessInfo> {
    let raw = enumerate_monitors();
    let wmi_val = get_wmi_brightness();
    let mut out = Vec::with_capacity(raw.len());

    for (idx, m) in raw.iter().enumerate() {
        let fallback_name = if m.is_primary {
            format!("Màn {} (Chính)", idx + 1)
        } else {
            format!("Màn {}", idx + 1)
        };
        let cached = monitor_cache()
            .lock()
            .ok()
            .and_then(|c| c.get(&m.device).copied());

        if let Some((pct, desc)) = get_ddc_brightness(m.hmon) {
            let label = if !desc.is_empty() && !desc.eq_ignore_ascii_case("Generic PnP Monitor") {
                desc
            } else {
                fallback_name
            };
            if let Ok(mut c) = monitor_cache().lock() {
                c.insert(m.device.clone(), pct);
            }
            out.push(MonitorBrightnessInfo {
                id: m.device.clone(),
                name: label,
                is_primary: m.is_primary,
                brightness: pct,
                method: "ddc".to_string(),
            });
        } else if m.is_primary && wmi_val.is_some() {
            let pct = wmi_val.unwrap_or(100);
            if let Ok(mut c) = monitor_cache().lock() {
                c.insert(m.device.clone(), pct);
            }
            out.push(MonitorBrightnessInfo {
                id: m.device.clone(),
                name: format!("{} · Laptop", fallback_name),
                is_primary: true,
                brightness: pct,
                method: "wmi".to_string(),
            });
        } else {
            let pct = cached.unwrap_or_else(|| LAST_BRIGHTNESS.load(Ordering::SeqCst));
            out.push(MonitorBrightnessInfo {
                id: m.device.clone(),
                name: fallback_name,
                is_primary: m.is_primary,
                brightness: pct,
                method: "gamma".to_string(),
            });
        }
    }
    out
}

#[cfg(target_os = "windows")]
pub fn set_monitor_brightness(monitor_id: &str, percent: u32) -> Result<u32, String> {
    let clamped = percent.clamp(15, 100);
    let raw = enumerate_monitors();
    if let Some(m) = raw.iter().find(|r| r.device.eq_ignore_ascii_case(monitor_id)) {
        // Tier 2: DDC/CI first for external monitor; Tier 1: WMI for primary laptop panel; Tier 3: per-monitor Gamma
        let mut ok = set_ddc_brightness(m.hmon, clamped);
        if !ok && m.is_primary {
            ok = set_wmi_brightness(clamped);
        }
        if !ok {
            let _ = set_device_gamma_brightness(&m.device, clamped);
        }
        if let Ok(mut c) = monitor_cache().lock() {
            c.insert(m.device.clone(), clamped);
        }
        if m.is_primary {
            LAST_BRIGHTNESS.store(clamped, Ordering::SeqCst);
        }
    }
    Ok(clamped)
}

#[cfg(target_os = "windows")]
pub fn get_brightness() -> u32 {
    let list = list_monitors_brightness();
    if let Some(first) = list.first() {
        LAST_BRIGHTNESS.store(first.brightness, Ordering::SeqCst);
        return first.brightness;
    }
    LAST_BRIGHTNESS.load(Ordering::SeqCst)
}

#[cfg(target_os = "windows")]
pub fn set_brightness(percent: u32) -> Result<u32, String> {
    let clamped = percent.clamp(15, 100);
    let raw = enumerate_monitors();
    let mut wmi_done = false;
    for m in &raw {
        let mut ok = set_ddc_brightness(m.hmon, clamped);
        if !ok && m.is_primary && !wmi_done {
            ok = set_wmi_brightness(clamped);
            wmi_done = ok;
        }
        if !ok {
            let _ = set_device_gamma_brightness(&m.device, clamped);
        }
        if let Ok(mut c) = monitor_cache().lock() {
            c.insert(m.device.clone(), clamped);
        }
    }
    LAST_BRIGHTNESS.store(clamped, Ordering::SeqCst);
    Ok(clamped)
}

#[cfg(not(target_os = "windows"))]
pub fn list_monitors_brightness() -> Vec<MonitorBrightnessInfo> {
    Vec::new()
}

#[cfg(not(target_os = "windows"))]
pub fn set_monitor_brightness(_monitor_id: &str, percent: u32) -> Result<u32, String> {
    Ok(percent.clamp(15, 100))
}

#[cfg(not(target_os = "windows"))]
pub fn get_brightness() -> u32 {
    LAST_BRIGHTNESS.load(Ordering::SeqCst)
}

#[cfg(not(target_os = "windows"))]
pub fn set_brightness(percent: u32) -> Result<u32, String> {
    let c = percent.clamp(15, 100);
    LAST_BRIGHTNESS.store(c, Ordering::SeqCst);
    Ok(c)
}
