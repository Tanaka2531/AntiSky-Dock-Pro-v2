use serde::Serialize;
use std::ffi::{c_char, c_int, c_void, CString};
use std::path::PathBuf;
use std::ptr;
use std::sync::OnceLock;
use windows::core::{HSTRING, PCWSTR};
use windows::UI::Notifications::ToastNotificationManager;
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WinNotificationItem {
    pub id: String,
    pub app: String,
    pub primary_id: String,
    pub tag: String,
    pub group: String,
    pub title: String,
    pub body: String,
    pub timestamp_ms: i64,
}

const SQLITE_OK: c_int = 0;
const SQLITE_ROW: c_int = 100;
const SQLITE_OPEN_READONLY: c_int = 1;

type Sqlite3OpenV2 =
    unsafe extern "C" fn(*const c_char, *mut *mut c_void, c_int, *const c_char) -> c_int;
type Sqlite3PrepareV2 =
    unsafe extern "C" fn(*mut c_void, *const c_char, c_int, *mut *mut c_void, *mut *const c_char) -> c_int;
type Sqlite3BindInt = unsafe extern "C" fn(*mut c_void, c_int, c_int) -> c_int;
type Sqlite3Step = unsafe extern "C" fn(*mut c_void) -> c_int;
type Sqlite3ColumnInt64 = unsafe extern "C" fn(*mut c_void, c_int) -> i64;
type Sqlite3ColumnText = unsafe extern "C" fn(*mut c_void, c_int) -> *const u8;
type Sqlite3ColumnBytes = unsafe extern "C" fn(*mut c_void, c_int) -> c_int;
type Sqlite3Finalize = unsafe extern "C" fn(*mut c_void) -> c_int;
type Sqlite3Close = unsafe extern "C" fn(*mut c_void) -> c_int;

struct WinSqliteApi {
    open_v2: Sqlite3OpenV2,
    prepare_v2: Sqlite3PrepareV2,
    bind_int: Sqlite3BindInt,
    step: Sqlite3Step,
    column_int64: Sqlite3ColumnInt64,
    column_text: Sqlite3ColumnText,
    column_bytes: Sqlite3ColumnBytes,
    finalize: Sqlite3Finalize,
    close: Sqlite3Close,
}

unsafe impl Send for WinSqliteApi {}
unsafe impl Sync for WinSqliteApi {}

static WIN_SQLITE: OnceLock<Option<WinSqliteApi>> = OnceLock::new();

fn load_winsqlite() -> Option<&'static WinSqliteApi> {
    WIN_SQLITE
        .get_or_init(|| unsafe {
            let dll: Vec<u16> = "winsqlite3.dll\0".encode_utf16().collect();
            let hmod = LoadLibraryW(PCWSTR(dll.as_ptr())).ok()?;
            if hmod.is_invalid() {
                return None;
            }
            macro_rules! sym {
                ($name:literal, $ty:ty) => {{
                    let p = GetProcAddress(hmod, windows::core::PCSTR(concat!($name, "\0").as_ptr()))?;
                    std::mem::transmute::<_, $ty>(p)
                }};
            }
            Some(WinSqliteApi {
                open_v2: sym!("sqlite3_open_v2", Sqlite3OpenV2),
                prepare_v2: sym!("sqlite3_prepare_v2", Sqlite3PrepareV2),
                bind_int: sym!("sqlite3_bind_int", Sqlite3BindInt),
                step: sym!("sqlite3_step", Sqlite3Step),
                column_int64: sym!("sqlite3_column_int64", Sqlite3ColumnInt64),
                column_text: sym!("sqlite3_column_text", Sqlite3ColumnText),
                column_bytes: sym!("sqlite3_column_bytes", Sqlite3ColumnBytes),
                finalize: sym!("sqlite3_finalize", Sqlite3Finalize),
                close: sym!("sqlite3_close", Sqlite3Close),
            })
        })
        .as_ref()
}

unsafe fn read_col_string(api: &WinSqliteApi, stmt: *mut c_void, col: c_int) -> String {
    let ptr_txt = (api.column_text)(stmt, col);
    if ptr_txt.is_null() {
        return String::new();
    }
    let len = (api.column_bytes)(stmt, col);
    if len <= 0 {
        return String::new();
    }
    let slice = std::slice::from_raw_parts(ptr_txt, len as usize);
    String::from_utf8_lossy(slice).into_owned()
}

fn decode_xml_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp..];
        if let Some(semi) = after.find(';') {
            let entity = &after[1..semi];
            match entity {
                "amp" => out.push('&'),
                "lt" => out.push('<'),
                "gt" => out.push('>'),
                "quot" => out.push('"'),
                "apos" => out.push('\''),
                _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                    if let Some(ch) = u32::from_str_radix(&entity[2..], 16).ok().and_then(char::from_u32) {
                        out.push(ch);
                    }
                }
                _ if entity.starts_with('#') => {
                    if let Some(ch) = entity[1..].parse::<u32>().ok().and_then(char::from_u32) {
                        out.push(ch);
                    }
                }
                _ => {
                    out.push('&');
                    out.push_str(entity);
                    out.push(';');
                }
            }
            rest = &after[semi + 1..];
        } else {
            out.push_str(after);
            rest = "";
        }
    }
    out.push_str(rest);
    out
}

pub(crate) fn extract_toast_texts(xml: &str) -> (String, String) {
    let mut parts: Vec<String> = Vec::new();
    let mut rest = xml;
    while let Some(start) = rest.find("<text") {
        let after_tag = &rest[start + 5..];
        let Some(gt) = after_tag.find('>') else {
            break;
        };
        // Self-closing <text .../> has no inner content
        if gt > 0 && after_tag.as_bytes()[gt - 1] == b'/' {
            rest = &after_tag[gt + 1..];
            continue;
        }
        let content_start = &after_tag[gt + 1..];
        let Some(end) = content_start.find("</text>") else {
            break;
        };
        let raw = &content_start[..end];
        let decoded = decode_xml_entities(raw).trim().to_string();
        if !decoded.is_empty() {
            parts.push(decoded);
        }
        rest = &content_start[end + 7..];
    }
    if parts.is_empty() {
        return (String::new(), String::new());
    }
    let title = parts.remove(0);
    let body = parts.join(" · ");
    (title, body)
}

pub(crate) fn pretty_app_name(primary_id: &str) -> String {
    let trimmed = primary_id.trim();
    if trimmed.is_empty() {
        return "Windows".to_string();
    }
    let before_bang = trimmed.split('!').next().unwrap_or(trimmed);
    let last_seg = before_bang
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(before_bang);
    let without_pfn = last_seg
        .split('_')
        .next()
        .filter(|s| last_seg.contains('_') && last_seg.len() > 14 && s.contains('.'))
        .unwrap_or(last_seg);
    let candidate = without_pfn
        .rsplit('.')
        .find(|seg| {
            !seg.is_empty()
                && !seg.eq_ignore_ascii_case("exe")
                && !seg.eq_ignore_ascii_case("app")
                && !seg.eq_ignore_ascii_case("desktop")
        })
        .unwrap_or(without_pfn);
    let clean = candidate.trim();
    if clean.is_empty() {
        "Windows".to_string()
    } else {
        clean.to_string()
    }
}

fn filetime_to_unix_ms(filetime_100ns: i64) -> i64 {
    if filetime_100ns <= 0 {
        return 0;
    }
    ((filetime_100ns.saturating_sub(116_444_736_000_000_000)) / 10_000).max(0)
}

pub fn list_windows_notifications(limit: usize) -> Vec<WinNotificationItem> {
    let Some(api) = load_winsqlite() else {
        return Vec::new();
    };
    let Ok(local_app_data) = std::env::var("LOCALAPPDATA") else {
        return Vec::new();
    };
    let wpn_dir = PathBuf::from(local_app_data)
        .join("Microsoft")
        .join("Windows")
        .join("Notifications");
    let db_src = wpn_dir.join("wpndatabase.db");
    if !db_src.exists() {
        return Vec::new();
    }

    let snap_dir = std::env::temp_dir().join(format!("antisky_wpn_snap_{}", std::process::id()));
    if std::fs::create_dir_all(&snap_dir).is_err() {
        return Vec::new();
    }
    let db_dst = snap_dir.join("wpndatabase.db");
    if std::fs::copy(&db_src, &db_dst).is_err() {
        let _ = std::fs::remove_dir_all(&snap_dir);
        return Vec::new();
    }
    for ext in ["wpndatabase.db-wal", "wpndatabase.db-shm"] {
        let src = wpn_dir.join(ext);
        if src.exists() {
            let _ = std::fs::copy(&src, snap_dir.join(ext));
        }
    }

    let mut items = Vec::new();
    if let Ok(c_path) = CString::new(db_dst.to_string_lossy().as_bytes()) {
        let mut db: *mut c_void = ptr::null_mut();
        let rc = unsafe { (api.open_v2)(c_path.as_ptr(), &mut db, SQLITE_OPEN_READONLY, ptr::null()) };
        if rc == SQLITE_OK && !db.is_null() {
            let sql = CString::new(
                "SELECT n.Id, n.ArrivalTime, COALESCE(h.PrimaryId, ''), COALESCE(n.Tag, ''), COALESCE(n.\"Group\", ''), CAST(n.Payload AS TEXT) \
                 FROM Notification n \
                 LEFT JOIN NotificationHandler h ON n.HandlerId = h.RecordId \
                 WHERE n.Type = 'toast' \
                 ORDER BY n.ArrivalTime DESC LIMIT ?1",
            )
            .expect("static sql");
            let mut stmt: *mut c_void = ptr::null_mut();
            let prep = unsafe { (api.prepare_v2)(db, sql.as_ptr(), -1, &mut stmt, ptr::null_mut()) };
            if prep == SQLITE_OK && !stmt.is_null() {
                unsafe {
                    (api.bind_int)(stmt, 1, limit.clamp(1, 100) as c_int);
                    while (api.step)(stmt) == SQLITE_ROW {
                        let id_num = (api.column_int64)(stmt, 0);
                        let arrival = (api.column_int64)(stmt, 1);
                        let primary_id = read_col_string(api, stmt, 2);
                        let tag = read_col_string(api, stmt, 3);
                        let group = read_col_string(api, stmt, 4);
                        let payload = read_col_string(api, stmt, 5);
                        let (title, body) = extract_toast_texts(&payload);
                        if title.is_empty() && body.is_empty() {
                            continue;
                        }
                        items.push(WinNotificationItem {
                            id: format!("{id_num}_{arrival}"),
                            app: pretty_app_name(&primary_id),
                            primary_id,
                            tag,
                            group,
                            title,
                            body,
                            timestamp_ms: filetime_to_unix_ms(arrival),
                        });
                    }
                    (api.finalize)(stmt);
                }
            }
            unsafe {
                (api.close)(db);
            }
        }
    }

    let _ = std::fs::remove_dir_all(&snap_dir);
    items
}

pub fn dismiss_windows_notification(primary_id: &str, tag: &str, group: &str) -> bool {
    let pid = primary_id.trim();
    if pid.is_empty() {
        return false;
    }
    let Ok(history) = ToastNotificationManager::History() else {
        return false;
    };
    let h_pid = HSTRING::from(pid);
    if !tag.is_empty() {
        if history
            .RemoveGroupedTagWithId(&HSTRING::from(tag), &HSTRING::from(group), &h_pid)
            .is_ok()
        {
            return true;
        }
    }
    history.ClearWithId(&h_pid).is_ok()
}

pub fn clear_all_windows_notifications(extra_primary_ids: &[String]) -> usize {
    let Ok(history) = ToastNotificationManager::History() else {
        return 0;
    };
    let mut ids: Vec<String> = Vec::new();
    for raw in extra_primary_ids {
        let trimmed = raw.trim();
        if !trimmed.is_empty() && !ids.iter().any(|x| x == trimmed) {
            ids.push(trimmed.to_string());
        }
    }
    for item in list_windows_notifications(100) {
        let trimmed = item.primary_id.trim();
        if !trimmed.is_empty() && !ids.iter().any(|x| x == trimmed) {
            ids.push(trimmed.to_string());
        }
    }
    let mut cleared = 0usize;
    for pid in ids {
        if history.ClearWithId(&HSTRING::from(pid.as_str())).is_ok() {
            cleared += 1;
        }
    }
    cleared
}

#[cfg(test)]
mod tests {
    use super::{extract_toast_texts, pretty_app_name};

    #[test]
    fn parses_toast_xml_and_entities() {
        let xml = r#"<toast><visual><binding template="ToastGeneric"><text>Zalo &amp; Tin nhắn</text><text>Xin chào &lt;bạn&gt; &#33;</text></binding></visual></toast>"#;
        let (title, body) = extract_toast_texts(xml);
        assert_eq!(title, "Zalo & Tin nhắn");
        assert_eq!(body, "Xin chào <bạn> !");
    }

    #[test]
    fn cleans_primary_app_id() {
        assert_eq!(pretty_app_name("Microsoft.Windows.Explorer!App"), "Explorer");
        assert_eq!(
            pretty_app_name(r"C:\Program Files\Zalo\Zalo.exe"),
            "Zalo"
        );
        assert_eq!(pretty_app_name(""), "Windows");
    }
}
