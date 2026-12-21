// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "windows")]
enum SingleInstanceStatus {
    Acquired(*mut core::ffi::c_void),
    AlreadyRunning,
    /// If OS denied mutex creation for any unexpected reason, still allow app to launch.
    FallbackAllow,
}

#[cfg(target_os = "windows")]
fn acquire_single_instance_lock() -> SingleInstanceStatus {
    use windows::core::w;
    use windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE};

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateMutexW(
            lp_mutex_attributes: *const core::ffi::c_void,
            b_initial_owner: i32,
            lp_name: *const u16,
        ) -> *mut core::ffi::c_void;
    }

    unsafe {
        // Use Local\ namespace so standard (non-admin) Windows users ALWAYS succeed
        let handle = CreateMutexW(
            core::ptr::null(),
            0,
            w!("Local\\antiSky_Dock_SingleInstance_v1").as_ptr(),
        );
        if handle.is_null() {
            return SingleInstanceStatus::FallbackAllow;
        }
        if GetLastError() == ERROR_ALREADY_EXISTS {
            let _ = CloseHandle(HANDLE(handle));
            // Wake existing Dock window if it's already running
            use windows::Win32::UI::WindowsAndMessaging::{
                FindWindowW, SetForegroundWindow, ShowWindow, SW_SHOW,
            };
            if let Ok(hwnd) = FindWindowW(None, w!("antiSky Dock")) {
                if !hwnd.0.is_null() {
                    let _ = ShowWindow(hwnd, SW_SHOW);
                    let _ = SetForegroundWindow(hwnd);
                }
            }
            return SingleInstanceStatus::AlreadyRunning;
        }
        SingleInstanceStatus::Acquired(handle)
    }
}

#[cfg(target_os = "windows")]
fn configure_webview2_args() {
    const KEY: &str = "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS";
    const EXTRA: &str = "--disable-features=Translate,OptimizationHints,msEdgeEnableNurturingFramework,msWebOOUI,msPdfOOUI";
    let merged = match std::env::var(KEY) {
        Ok(cur) if !cur.trim().is_empty() => format!("{cur} {EXTRA}"),
        _ => EXTRA.to_string(),
    };
    std::env::set_var(KEY, merged);
}

fn main() {
    #[cfg(target_os = "windows")]
    configure_webview2_args();

    #[cfg(target_os = "windows")]
    let _instance_guard = {
        let is_admin_restart = std::env::args().any(|a| a == "--restart-admin");
        let mut status = acquire_single_instance_lock();
        if is_admin_restart {
            for _ in 0..40 {
                if !matches!(status, SingleInstanceStatus::AlreadyRunning) {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
                status = acquire_single_instance_lock();
            }
        }
        match status {
            SingleInstanceStatus::Acquired(h) => {
                antisky_dock_lib::set_instance_mutex(h as isize);
                Some(h)
            }
            SingleInstanceStatus::FallbackAllow => None,
            SingleInstanceStatus::AlreadyRunning => return,
        }
    };

    antisky_dock_lib::run();
}
