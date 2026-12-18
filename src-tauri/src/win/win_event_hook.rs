//! Event-driven Win32 window hook (`SetWinEventHook`) inspired by Seelen-UI & YASB.
//! Replaces frequent `EnumWindows` polling with instant OS notifications (~0% idle CPU).

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::Duration;

static HOOK_STARTED: AtomicBool = AtomicBool::new(false);
static WINDOW_EVENT_SEQ: AtomicU64 = AtomicU64::new(0);
static FOREGROUND_EVENT_SEQ: AtomicU64 = AtomicU64::new(0);

static SIGNAL: OnceLock<(Mutex<u64>, Condvar)> = OnceLock::new();

fn signal_pair() -> &'static (Mutex<u64>, Condvar) {
    SIGNAL.get_or_init(|| (Mutex::new(0), Condvar::new()))
}

fn notify_window_change(is_foreground: bool) {
    let next = WINDOW_EVENT_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    if is_foreground {
        FOREGROUND_EVENT_SEQ.fetch_add(1, Ordering::SeqCst);
    }
    let (lock, cv) = signal_pair();
    if let Ok(mut seq) = lock.lock() {
        *seq = next;
        cv.notify_all();
    }
}

pub fn current_foreground_seq() -> u64 {
    FOREGROUND_EVENT_SEQ.load(Ordering::SeqCst)
}

/// Waits until a Win32 window lifecycle/focus event arrives OR `max_wait` elapses.
/// Returns the latest sequence number.
pub fn wait_for_window_event(last_seen: u64, max_wait: Duration) -> u64 {
    let (lock, cv) = signal_pair();
    let Ok(guard) = lock.lock() else {
        std::thread::sleep(max_wait);
        return WINDOW_EVENT_SEQ.load(Ordering::SeqCst);
    };
    if *guard != last_seen {
        return *guard;
    }
    let (guard, _) = cv
        .wait_timeout(guard, max_wait)
        .unwrap_or_else(|e| e.into_inner());
    *guard
}

#[cfg(target_os = "windows")]
pub fn start_win_event_hook_once() {
    if HOOK_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }

    std::thread::Builder::new()
        .name("win-event-hook".into())
        .spawn(|| {
            use windows::Win32::Foundation::HWND;
            use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
            use windows::Win32::UI::WindowsAndMessaging::{
                DispatchMessageW, GetMessageW, TranslateMessage, EVENT_OBJECT_CREATE,
                EVENT_OBJECT_DESTROY, EVENT_OBJECT_HIDE, EVENT_OBJECT_LOCATIONCHANGE,
                EVENT_OBJECT_NAMECHANGE, EVENT_OBJECT_SHOW, EVENT_SYSTEM_FOREGROUND,
                EVENT_SYSTEM_MINIMIZEEND, EVENT_SYSTEM_MINIMIZESTART, MSG, OBJID_WINDOW,
                WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS,
            };

            unsafe extern "system" fn hook_proc(
                _hook: HWINEVENTHOOK,
                event: u32,
                hwnd: HWND,
                id_object: i32,
                id_child: i32,
                _event_thread: u32,
                _event_time: u32,
            ) {
                // Keep callback strictly lock-free / minimal so OS input never stalls.
                if hwnd.0.is_null() {
                    return;
                }
                let is_fg = event == EVENT_SYSTEM_FOREGROUND
                    || event == EVENT_SYSTEM_MINIMIZESTART
                    || event == EVENT_SYSTEM_MINIMIZEEND;
                if is_fg {
                    notify_window_change(true);
                    return;
                }
                // Only react to top-level window object events (OBJID_WINDOW == 0, CHILDID_SELF == 0)
                if id_object == OBJID_WINDOW.0 && id_child == 0 {
                    if matches!(
                        event,
                        EVENT_OBJECT_CREATE
                            | EVENT_OBJECT_DESTROY
                            | EVENT_OBJECT_SHOW
                            | EVENT_OBJECT_HIDE
                            | EVENT_OBJECT_NAMECHANGE
                            | EVENT_OBJECT_LOCATIONCHANGE
                    ) {
                        notify_window_change(false);
                    }
                }
            }

            let flags = WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS;
            unsafe {
                let h1 = SetWinEventHook(
                    EVENT_SYSTEM_FOREGROUND,
                    EVENT_SYSTEM_MINIMIZEEND,
                    None,
                    Some(hook_proc),
                    0,
                    0,
                    flags,
                );
                let h2 = SetWinEventHook(
                    EVENT_OBJECT_CREATE,
                    EVENT_OBJECT_NAMECHANGE,
                    None,
                    Some(hook_proc),
                    0,
                    0,
                    flags,
                );

                let mut msg = MSG::default();
                while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }

                if !h1.is_invalid() {
                    let _ = UnhookWinEvent(h1);
                }
                if !h2.is_invalid() {
                    let _ = UnhookWinEvent(h2);
                }
            }
        })
        .ok();
}

#[cfg(not(target_os = "windows"))]
pub fn start_win_event_hook_once() {}
