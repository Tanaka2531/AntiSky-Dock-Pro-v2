#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

/// Crash-safe Watchdog binary for antiSky Dock.
/// Waits with 0% CPU on the Dock process handle; if the Dock crashes or is terminated hard
/// (without cleaning up appbar.lock / taskbar.lock), immediately:
/// 1) Unregisters the dead Dock's AppBar via SHAppBarMessage(ABM_REMOVE)
/// 2) Restores Windows Taskbar (Shell_TrayWnd + Shell_SecondaryTrayWnd + original ABM_SETSTATE)
/// 3) Resets any stuck monitor work area so maximized apps expand back to full screen immediately.
#[cfg(target_os = "windows")]
fn main() {
    use std::path::PathBuf;
    use windows::core::w;
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT};
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTOPRIMARY,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, WaitForSingleObject, INFINITE, PROCESS_SYNCHRONIZE,
    };
    use windows::Win32::UI::Shell::{SHAppBarMessage, ABM_REMOVE, ABM_SETSTATE, APPBARDATA};
    use windows::Win32::UI::WindowsAndMessaging::{
        FindWindowExW, FindWindowW, ShowWindow, SystemParametersInfoW, SPIF_SENDCHANGE,
        SPI_SETWORKAREA, SW_SHOW,
    };

    let args: Vec<String> = std::env::args().collect();
    let pid: u32 = args
        .windows(2)
        .find(|w| w[0] == "--pid")
        .and_then(|w| w[1].parse().ok())
        .unwrap_or(0);

    if pid == 0 {
        return;
    }

    unsafe {
        if let Ok(handle) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
            let _ = WaitForSingleObject(handle, INFINITE);
            let _ = CloseHandle(handle);
        }

        // Small grace period so a clean exit's final file deletes complete
        std::thread::sleep(std::time::Duration::from_millis(80));

        let appdata = std::env::var("APPDATA").unwrap_or_else(|_| ".".to_string());
        let dir = PathBuf::from(appdata).join("antiSky_dock");
        let appbar_lock = dir.join("appbar.lock");
        let taskbar_lock = dir.join("taskbar.lock");

        let had_appbar_crash = appbar_lock.exists();
        let had_taskbar_crash = taskbar_lock.exists();

        // 1) Clean up dead AppBar reservation so maximized windows reclaim the edge immediately
        if had_appbar_crash {
            if let Ok(content) = std::fs::read_to_string(&appbar_lock) {
                if let Ok(hwnd_val) = content.trim().parse::<isize>() {
                    if hwnd_val != 0 {
                        let mut abd = APPBARDATA {
                            cbSize: std::mem::size_of::<APPBARDATA>() as u32,
                            hWnd: HWND(hwnd_val as *mut core::ffi::c_void),
                            ..Default::default()
                        };
                        let _ = SHAppBarMessage(ABM_REMOVE, &mut abd);
                    }
                }
            }
            let _ = std::fs::remove_file(&appbar_lock);
        }

        // 2) Restore Windows Taskbar ONLY if antiSky Dock crashed while hiding it
        if had_taskbar_crash {
            let prev_state: u32 = std::fs::read_to_string(&taskbar_lock)
                .ok()
                .and_then(|s| s.trim().parse::<u32>().ok())
                .unwrap_or(0);
            let _ = std::fs::remove_file(&taskbar_lock);

            if let Ok(hwnd) = FindWindowW(w!("Shell_TrayWnd"), None) {
                if !hwnd.0.is_null() {
                    let mut abd = APPBARDATA {
                        cbSize: std::mem::size_of::<APPBARDATA>() as u32,
                        hWnd: hwnd,
                        lParam: LPARAM(prev_state as isize),
                        ..Default::default()
                    };
                    let _ = SHAppBarMessage(ABM_SETSTATE, &mut abd);
                    let _ = ShowWindow(hwnd, SW_SHOW);
                }
            }
            if let Ok(btn) = FindWindowW(w!("Button"), w!("Start")) {
                if !btn.0.is_null() {
                    let _ = ShowWindow(btn, SW_SHOW);
                }
            }
            let mut prev = HWND(std::ptr::null_mut());
            loop {
                match FindWindowExW(None, prev, w!("Shell_SecondaryTrayWnd"), None) {
                    Ok(hwnd) if !hwnd.0.is_null() => {
                        let _ = ShowWindow(hwnd, SW_SHOW);
                        prev = hwnd;
                    }
                    _ => break,
                }
            }
        }

        // 3) Safety net: if AppBar crashed and Windows still holds a stale shrunk work area,
        // force primary monitor work-area refresh so maximized apps snap back to full width.
        if had_appbar_crash {
            std::thread::sleep(std::time::Duration::from_millis(120));
            let hmon = MonitorFromPoint(
                windows::Win32::Foundation::POINT { x: 0, y: 0 },
                MONITOR_DEFAULTTOPRIMARY,
            );
            let mut info = MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if GetMonitorInfoW(hmon, &mut info).as_bool() {
                let mon = info.rcMonitor;
                let wrk = info.rcWork;
                // If left/right/top still has a phantom strip reserved, reset work area cleanly
                if wrk.left > mon.left || wrk.right < mon.right || wrk.top > mon.top {
                    let mut target = RECT {
                        left: mon.left,
                        top: mon.top,
                        right: mon.right,
                        bottom: wrk.bottom,
                    };
                    let _ = SystemParametersInfoW(
                        SPI_SETWORKAREA,
                        0,
                        Some(&mut target as *mut RECT as *mut core::ffi::c_void),
                        SPIF_SENDCHANGE,
                    );
                }
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn main() {}
