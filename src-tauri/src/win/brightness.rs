#[cfg(target_os = "windows")]
fn get_primary_hmonitor() -> windows::Win32::Graphics::Gdi::HMONITOR {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::Graphics::Gdi::{MonitorFromPoint, MONITOR_DEFAULTTOPRIMARY};
    unsafe { MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY) }
}

#[cfg(target_os = "windows")]
pub fn get_brightness() -> u32 {
    use windows::Win32::Devices::Display::{
        DestroyPhysicalMonitors, GetMonitorBrightness, GetNumberOfPhysicalMonitorsFromHMONITOR,
        GetPhysicalMonitorsFromHMONITOR, PHYSICAL_MONITOR,
    };

    unsafe {
        let hmon = get_primary_hmonitor();
        let mut count: u32 = 0;
        if GetNumberOfPhysicalMonitorsFromHMONITOR(hmon, &mut count).is_err() || count == 0 {
            return 100;
        }
        let mut mons = vec![PHYSICAL_MONITOR::default(); count as usize];
        if GetPhysicalMonitorsFromHMONITOR(hmon, &mut mons).is_err() {
            return 100;
        }
        let mut min_b = 0u32;
        let mut cur_b = 100u32;
        let mut max_b = 100u32;
        let ok = GetMonitorBrightness(mons[0].hPhysicalMonitor, &mut min_b, &mut cur_b, &mut max_b);
        let _ = DestroyPhysicalMonitors(&mons);
        if ok != 0 && max_b > min_b {
            return (((cur_b.saturating_sub(min_b)) as f64 / (max_b - min_b) as f64) * 100.0)
                .round()
                .clamp(0.0, 100.0) as u32;
        }
        100
    }
}

#[cfg(target_os = "windows")]
pub fn set_brightness(percent: u32) -> Result<u32, String> {
    use windows::Win32::Devices::Display::{
        DestroyPhysicalMonitors, GetMonitorBrightness, GetNumberOfPhysicalMonitorsFromHMONITOR,
        GetPhysicalMonitorsFromHMONITOR, SetMonitorBrightness, PHYSICAL_MONITOR,
    };

    let clamped = percent.clamp(10, 100);
    unsafe {
        let hmon = get_primary_hmonitor();
        let mut count: u32 = 0;
        if GetNumberOfPhysicalMonitorsFromHMONITOR(hmon, &mut count).is_err() || count == 0 {
            return Ok(clamped);
        }
        let mut mons = vec![PHYSICAL_MONITOR::default(); count as usize];
        if GetPhysicalMonitorsFromHMONITOR(hmon, &mut mons).is_err() {
            return Ok(clamped);
        }
        for mon in &mons {
            let mut min_b = 0u32;
            let mut cur_b = 0u32;
            let mut max_b = 100u32;
            if GetMonitorBrightness(mon.hPhysicalMonitor, &mut min_b, &mut cur_b, &mut max_b) != 0
                && max_b > min_b
            {
                let target = min_b + ((clamped as f64 / 100.0) * (max_b - min_b) as f64).round() as u32;
                let _ = SetMonitorBrightness(mon.hPhysicalMonitor, target);
            } else {
                let _ = SetMonitorBrightness(mon.hPhysicalMonitor, clamped);
            }
        }
        let _ = DestroyPhysicalMonitors(&mons);
    }
    Ok(clamped)
}

#[cfg(not(target_os = "windows"))]
pub fn get_brightness() -> u32 {
    100
}

#[cfg(not(target_os = "windows"))]
pub fn set_brightness(percent: u32) -> Result<u32, String> {
    Ok(percent.clamp(10, 100))
}
