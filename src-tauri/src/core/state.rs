use crate::win::windows_tracker::InstalledAppEntry;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicUsize, Ordering};
use std::sync::{Mutex, MutexGuard};

pub fn lock_safe<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(Clone, Debug)]
pub struct ReplaceTaskbarConfig {
    pub enabled: bool,
    pub edge: String,
    pub thickness: f64,
}

impl Default for ReplaceTaskbarConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            edge: "bottom".into(),
            thickness: 260.0,
        }
    }
}

pub static WATCHDOG_SPAWNED: AtomicBool = AtomicBool::new(false);
pub static FULLSCREEN_AUTO_HIDE: AtomicBool = AtomicBool::new(true);
pub static INTELLIHIDE_ON: AtomicBool = AtomicBool::new(false);
pub static ADAPTIVE_GLASS_ON: AtomicBool = AtomicBool::new(false);
pub static AUDIO_VIZ_ON: AtomicBool = AtomicBool::new(true);
pub static WIDGET_SYSINFO_ON: AtomicBool = AtomicBool::new(true);
pub static WIDGET_MEDIA_ON: AtomicBool = AtomicBool::new(true);
pub static WIDGET_VOLUME_ON: AtomicBool = AtomicBool::new(true);
pub static WIDGET_CLIPBOARD_ON: AtomicBool = AtomicBool::new(true);
pub static WIDGET_CLOCK_ON: AtomicBool = AtomicBool::new(true);
pub static DOCK_IS_OFF: AtomicBool = AtomicBool::new(false);
pub static DOCK_IS_ECO: AtomicBool = AtomicBool::new(false);
pub static DOCK_IS_LOCKED: AtomicBool = AtomicBool::new(false);
pub static GAME_FULLSCREEN_ACTIVE: AtomicBool = AtomicBool::new(false);
pub static HIDE_TASKBAR_ONLY: AtomicBool = AtomicBool::new(false);
pub static PINNED_BAR_ON: AtomicBool = AtomicBool::new(false);
pub static DYNAMIC_ISLAND_ON: AtomicBool = AtomicBool::new(false);
pub static DESKTOP_WIDGET_ON: AtomicBool = AtomicBool::new(false);
pub static ACTIVE_MONITOR_IDX: AtomicUsize = AtomicUsize::new(0);
pub static LAST_EXTERNAL_FG_HWND: AtomicIsize = AtomicIsize::new(0);

pub static CURRENT_EDGE: Mutex<String> = Mutex::new(String::new());
pub static LAST_REPLACE_CFG: Mutex<Option<ReplaceTaskbarConfig>> = Mutex::new(None);
pub static LAST_DOCK_GEO: Mutex<(i32, i32, u32, u32)> = Mutex::new((0, 0, 0, 0));
pub static LAST_FULL_DOCK_GEO: Mutex<(i32, i32, u32, u32)> = Mutex::new((0, 0, 0, 0));
pub static LAST_BAR_SPAN_X: Mutex<Option<(i32, i32)>> = Mutex::new(None);
pub static INSTALLED_CACHE: Mutex<Option<Vec<InstalledAppEntry>>> = Mutex::new(None);

pub fn get_current_edge() -> String {
    let g = lock_safe(&CURRENT_EDGE);
    if g.is_empty() {
        "bottom".into()
    } else {
        g.clone()
    }
}

pub fn set_current_edge(edge: &str) {
    let mut g = lock_safe(&CURRENT_EDGE);
    *g = match edge {
        "top" | "left" | "right" | "bottom" => edge.to_string(),
        _ => "bottom".to_string(),
    };
}

pub fn is_dock_off() -> bool {
    DOCK_IS_OFF.load(Ordering::SeqCst)
}

pub fn is_eco_mode() -> bool {
    DOCK_IS_OFF.load(Ordering::SeqCst)
        || DOCK_IS_ECO.load(Ordering::SeqCst)
        || DOCK_IS_LOCKED.load(Ordering::SeqCst)
}

pub fn reset_last_dock_geo() {
    *lock_safe(&LAST_DOCK_GEO) = (0, 0, 0, 0);
}

pub fn get_last_dock_geo() -> (i32, i32, u32, u32) {
    *lock_safe(&LAST_DOCK_GEO)
}

pub fn get_last_full_dock_geo() -> (i32, i32, u32, u32) {
    let full = *lock_safe(&LAST_FULL_DOCK_GEO);
    if full.2 > 20 && full.3 > 20 {
        full
    } else {
        *lock_safe(&LAST_DOCK_GEO)
    }
}

pub fn get_replace_cfg() -> ReplaceTaskbarConfig {
    lock_safe(&LAST_REPLACE_CFG)
        .clone()
        .unwrap_or_default()
}

pub fn set_replace_cfg(cfg: ReplaceTaskbarConfig) {
    *lock_safe(&LAST_REPLACE_CFG) = Some(cfg);
}

pub fn get_bar_span_x() -> Option<(i32, i32)> {
    *lock_safe(&LAST_BAR_SPAN_X)
}

pub fn set_bar_span_x(span: Option<(i32, i32)>) {
    *lock_safe(&LAST_BAR_SPAN_X) = span;
}

pub fn get_last_external_fg_hwnd() -> isize {
    LAST_EXTERNAL_FG_HWND.load(Ordering::SeqCst)
}

pub fn set_last_external_fg_hwnd(hwnd: isize) {
    LAST_EXTERNAL_FG_HWND.store(hwnd, Ordering::SeqCst);
}

pub static INSTANCE_MUTEX_HANDLE: AtomicIsize = AtomicIsize::new(0);

pub fn set_instance_mutex(handle: isize) {
    INSTANCE_MUTEX_HANDLE.store(handle, Ordering::SeqCst);
}

pub fn release_instance_mutex() {
    let h = INSTANCE_MUTEX_HANDLE.swap(0, Ordering::SeqCst);
    #[cfg(target_os = "windows")]
    if h != 0 {
        use windows::Win32::Foundation::{CloseHandle, HANDLE};
        unsafe {
            let _ = CloseHandle(HANDLE(h as *mut core::ffi::c_void));
        }
    }
}

pub fn spawn_watchdog_once() {
    if WATCHDOG_SPAWNED.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let wd = dir.join("antisky-watchdog.exe");
            if wd.exists() {
                let pid = std::process::id().to_string();
                let _ = std::process::Command::new(wd).args(["--pid", &pid]).spawn();
            }
        }
    }
}
