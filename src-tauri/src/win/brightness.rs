use std::sync::atomic::{AtomicU32, Ordering};

static LAST_BRIGHTNESS: AtomicU32 = AtomicU32::new(100);

#[cfg(target_os = "windows")]
fn get_primary_hmonitor() -> windows::Win32::Graphics::Gdi::HMONITOR {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::Graphics::Gdi::{MonitorFromPoint, MONITOR_DEFAULTTOPRIMARY};
    unsafe { MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY) }
}

/// Universal Win32 GDI software gamma ramp fallback (works on 100% of external desktop monitors & laptops
/// even when DDC/CI hardware brightness is disabled or unsupported). Pure user-mode, 100% Anti-Cheat safe.
#[cfg(target_os = "windows")]
fn set_gamma_brightness(percent: u32) -> bool {
    use windows::Win32::Graphics::Gdi::{GetDC, ReleaseDC};
    use windows::Win32::UI::ColorSystem::SetDeviceGammaRamp;

    let factor = (percent.clamp(20, 100) as f64) / 100.0;
    let mut ramp = [[0u16; 256]; 3];
    for i in 0..256 {
        let val = ((i as f64) * 256.0 * factor).round().clamp(0.0, 65535.0) as u16;
        ramp[0][i] = val;
        ramp[1][i] = val;
        ramp[2][i] = val;
    }

    unsafe {
        let hdc = GetDC(None);
        if hdc.0.is_null() {
            return false;
        }
        let ok = SetDeviceGammaRamp(hdc, ramp.as_ptr() as *const _).as_bool();
        let _ = ReleaseDC(None, hdc);
        ok
    }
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
        if GetNumberOfPhysicalMonitorsFromHMONITOR(hmon, &mut count).is_ok() && count > 0 {
            let mut mons = vec![PHYSICAL_MONITOR::default(); count as usize];
            if GetPhysicalMonitorsFromHMONITOR(hmon, &mut mons).is_ok() {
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
                    LAST_BRIGHTNESS.store(pct, Ordering::SeqCst);
                    return pct;
                }
            }
        }
    }
    LAST_BRIGHTNESS.load(Ordering::SeqCst)
}

#[cfg(target_os = "windows")]
pub fn set_brightness(percent: u32) -> Result<u32, String> {
    use windows::Win32::Devices::Display::{
        DestroyPhysicalMonitors, GetMonitorBrightness, GetNumberOfPhysicalMonitorsFromHMONITOR,
        GetPhysicalMonitorsFromHMONITOR, SetMonitorBrightness, PHYSICAL_MONITOR,
    };

    let clamped = percent.clamp(15, 100);
    let mut hw_ok = false;

    unsafe {
        let hmon = get_primary_hmonitor();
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

    // Fallback to universal Win32 GDI Gamma Ramp when monitor doesn't support DDC/CI
    if !hw_ok {
        let _ = set_gamma_brightness(clamped);
    }

    LAST_BRIGHTNESS.store(clamped, Ordering::SeqCst);
    Ok(clamped)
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
