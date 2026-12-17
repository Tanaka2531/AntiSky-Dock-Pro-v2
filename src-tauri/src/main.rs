// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "windows")]
fn acquire_single_instance_lock() -> Option<*mut core::ffi::c_void> {
    use windows::core::w;
    use windows::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateMutexW(
            lp_mutex_attributes: *const core::ffi::c_void,
            b_initial_owner: i32,
            lp_name: *const u16,
        ) -> *mut core::ffi::c_void;
    }

    unsafe {
        let handle = CreateMutexW(
            core::ptr::null(),
            0,
            w!("Global\\antiSky_Dock_SingleInstance_v1").as_ptr(),
        );
        if handle.is_null() || GetLastError() == ERROR_ALREADY_EXISTS {
            return None;
        }
        Some(handle)
    }
}

fn main() {
    #[cfg(target_os = "windows")]
    let _instance_guard = match acquire_single_instance_lock() {
        Some(h) => h,
        None => return, // Another antiSky Dock instance is already running
    };

    antisky_dock_lib::run();
}
