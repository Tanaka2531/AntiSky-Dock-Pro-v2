#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

/// Crash-safe Watchdog binary for antiSky Dock.
/// Waits with 0% CPU on the Dock process handle; if the Dock terminates unexpectedly,
/// immediately restores Windows Taskbar (Shell_TrayWnd + Shell_SecondaryTrayWnd).
#[cfg(target_os = "windows")]
fn main() {
    use windows::core::w;
    use windows::Win32::Foundation::{CloseHandle, HWND};
    use windows::Win32::System::Threading::{
        OpenProcess, WaitForSingleObject, INFINITE, PROCESS_SYNCHRONIZE,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        FindWindowExW, FindWindowW, ShowWindow, SW_SHOW,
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

        // Restore primary and secondary Windows Taskbars unconditionally on dock exit
        if let Ok(hwnd) = FindWindowW(w!("Shell_TrayWnd"), None) {
            if !hwnd.0.is_null() {
                let _ = ShowWindow(hwnd, SW_SHOW);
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
}

#[cfg(not(target_os = "windows"))]
fn main() {}
