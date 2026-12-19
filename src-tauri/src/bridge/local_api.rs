//! Local HTTP Bridge (`127.0.0.1:21346`) for Tampermonkey (NASANI) & AntiSky_4 integration.
//! Receives upcoming report schedules (`POST /api/report-sync`) and direct Dynamic Island alerts
//! (`POST /api/island-notify`), persists schedules to `%APPDATA%/antiSky_dock/report_schedules.json`,
//! and triggers tiered Dynamic Island countdown reminders (30m, 15m, 5m, due).

use crate::core::logger::log_info;
use crate::core::state::DYNAMIC_ISLAND_ON;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NasaniReportItem {
    pub contract_code: String,
    #[serde(default)]
    pub report_datetime: Option<String>,
    #[serde(default)]
    pub is_completed: bool,
    #[serde(default)]
    pub completed_datetime: Option<String>,
    #[serde(default)]
    pub month: Option<i32>,
    #[serde(default)]
    pub year: Option<i32>,
    #[serde(default)]
    pub target_project_path: Option<String>,
}

#[derive(Deserialize)]
struct ReportSyncRequest {
    #[serde(default)]
    items: Vec<NasaniReportItem>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IslandAlertPayload {
    pub id: String,
    pub title: String,
    pub body: String,
    #[serde(default = "default_urgency")]
    pub urgency: String, // "info" | "warn" | "urgent"
    #[serde(default)]
    pub action_label: Option<String>,
    #[serde(default)]
    pub action_url: Option<String>,
    #[serde(default = "default_duration")]
    pub duration_sec: u64,
}

fn default_urgency() -> String {
    "info".to_string()
}

fn default_duration() -> u64 {
    12
}

static SCHEDULES: OnceLock<Mutex<HashMap<String, NasaniReportItem>>> = OnceLock::new();
static FIRED_TIERS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn schedules_store() -> &'static Mutex<HashMap<String, NasaniReportItem>> {
    SCHEDULES.get_or_init(|| Mutex::new(load_schedules_from_disk()))
}

fn fired_tiers() -> &'static Mutex<HashSet<String>> {
    FIRED_TIERS.get_or_init(|| Mutex::new(HashSet::new()))
}

fn schedules_file_path() -> PathBuf {
    let base = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("antiSky_dock").join("report_schedules.json")
}

fn load_schedules_from_disk() -> HashMap<String, NasaniReportItem> {
    let Ok(raw) = std::fs::read_to_string(schedules_file_path()) else {
        return HashMap::new();
    };
    let list: Vec<NasaniReportItem> = serde_json::from_str(&raw).unwrap_or_default();
    let mut map = HashMap::new();
    for item in list {
        if !item.is_completed && item.report_datetime.as_deref().unwrap_or("").len() >= 16 {
            map.insert(item.contract_code.clone(), item);
        }
    }
    map
}

fn save_schedules_to_disk(map: &HashMap<String, NasaniReportItem>) {
    let path = schedules_file_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let list: Vec<&NasaniReportItem> = map.values().collect();
    if let Ok(json) = serde_json::to_string_pretty(&list) {
        let _ = std::fs::write(path, json);
    }
}

/// Converts civil date (y, m, d) to days since Unix epoch (Howard Hinnant's algorithm).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = m + if m > 2 { -3 } else { 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

/// Parses `YYYY-MM-DD HH:MM(:SS)` into local pseudo-epoch seconds.
fn parse_local_datetime_secs(s: &str) -> Option<i64> {
    let trimmed = s.trim();
    let mut parts = trimmed.split_whitespace();
    let date_part = parts.next()?;
    let time_part = parts.next()?;

    let d: Vec<i64> = date_part
        .split(['-', '/'])
        .filter_map(|p| p.parse::<i64>().ok())
        .collect();
    let t: Vec<i64> = time_part
        .split(':')
        .filter_map(|p| p.parse::<i64>().ok())
        .collect();
    if d.len() < 3 || t.len() < 2 {
        return None;
    }
    let (year, month, day) = (d[0], d[1], d[2]);
    let (hour, min, sec) = (t[0], t[1], *t.get(2).unwrap_or(&0));
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let days = days_from_civil(year, month, day);
    Some(days * 86400 + hour * 3600 + min * 60 + sec)
}

#[cfg(target_os = "windows")]
fn now_local_secs() -> i64 {
    #[repr(C)]
    #[derive(Default)]
    struct SystemTimeWin {
        year: u16,
        month: u16,
        day_of_week: u16,
        day: u16,
        hour: u16,
        minute: u16,
        second: u16,
        milliseconds: u16,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetLocalTime(lp_system_time: *mut SystemTimeWin);
    }
    let mut st = SystemTimeWin::default();
    unsafe {
        GetLocalTime(&mut st);
    }
    let days = days_from_civil(st.year as i64, st.month as i64, st.day as i64);
    days * 86400 + (st.hour as i64) * 3600 + (st.minute as i64) * 60 + (st.second as i64)
}

#[cfg(not(target_os = "windows"))]
fn now_local_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn format_hhmm(dt: &str) -> String {
    dt.split_whitespace()
        .nth(1)
        .map(|t| t.chars().take(5).collect::<String>())
        .unwrap_or_else(|| dt.to_string())
}

fn write_http_response(stream: &mut TcpStream, status: &str, body: &str) {
    let resp = format!(
        "HTTP/1.1 {status}\r\n\
         Content-Type: application/json; charset=utf-8\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
         Access-Control-Allow-Headers: Content-Type\r\n\
         Content-Length: {}\r\n\
         Connection: close\r\n\r\n\
         {body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

fn read_http_request(stream: &mut TcpStream) -> Option<(String, String, String)> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let mut buf = Vec::with_capacity(4096);
    let mut tmp = [0u8; 4096];
    let mut header_end: Option<usize> = None;
    let mut content_length: usize = 0;

    loop {
        let n = match stream.read(&mut tmp) {
            Ok(0) => break,
            Ok(n) => n,
            Err(_) => break,
        };
        buf.extend_from_slice(&tmp[..n]);
        if header_end.is_none() {
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                header_end = Some(pos + 4);
                let header_str = String::from_utf8_lossy(&buf[..pos]);
                for line in header_str.lines() {
                    let lower = line.to_ascii_lowercase();
                    if let Some(val) = lower.strip_prefix("content-length:") {
                        content_length = val.trim().parse::<usize>().unwrap_or(0);
                    }
                }
            }
        }
        if let Some(h_end) = header_end {
            if buf.len() >= h_end + content_length || buf.len() > 2 * 1024 * 1024 {
                break;
            }
        }
        if buf.len() > 2 * 1024 * 1024 {
            break;
        }
    }

    let h_end = header_end?;
    let header_str = String::from_utf8_lossy(&buf[..h_end]);
    let mut req_line = header_str.lines().next()?.split_whitespace();
    let method = req_line.next()?.to_string();
    let path = req_line.next()?.split('?').next().unwrap_or("/").to_string();
    let body_slice = &buf[h_end..buf.len().min(h_end + content_length)];
    let body = String::from_utf8_lossy(body_slice).to_string();
    Some((method, path, body))
}

fn handle_client(mut stream: TcpStream, app: &AppHandle) {
    let Some((method, path, body)) = read_http_request(&mut stream) else {
        return;
    };

    if method == "OPTIONS" {
        write_http_response(&mut stream, "204 No Content", "");
        return;
    }

    match (method.as_str(), path.as_str()) {
        ("GET", "/api/health") => {
            write_http_response(
                &mut stream,
                "200 OK",
                r#"{"status":"ok","app":"antiSky Dock","port":21346}"#,
            );
        }
        ("GET", "/api/reports") => {
            let list: Vec<NasaniReportItem> = schedules_store()
                .lock()
                .map(|m| m.values().cloned().collect())
                .unwrap_or_default();
            let json = serde_json::json!({ "status": "success", "items": list }).to_string();
            write_http_response(&mut stream, "200 OK", &json);
        }
        ("POST", "/api/report-sync") => {
            let Ok(req) = serde_json::from_str::<ReportSyncRequest>(&body) else {
                write_http_response(&mut stream, "400 Bad Request", r#"{"status":"error","message":"invalid json"}"#);
                return;
            };
            let mut synced_count = 0usize;
            let mut active_count = 0usize;
            if let Ok(mut map) = schedules_store().lock() {
                for item in req.items {
                    let code = item.contract_code.trim().to_string();
                    if code.is_empty() {
                        continue;
                    }
                    if item.is_completed {
                        if map.remove(&code).is_some() {
                            synced_count += 1;
                        }
                    } else if let Some(ref dt) = item.report_datetime {
                        if parse_local_datetime_secs(dt).is_some() {
                            map.insert(
                                code.clone(),
                                NasaniReportItem {
                                    contract_code: code,
                                    ..item
                                },
                            );
                            synced_count += 1;
                        }
                    }
                }
                active_count = map.len();
                save_schedules_to_disk(&map);
                let list: Vec<NasaniReportItem> = map.values().cloned().collect();
                let _ = app.emit("reports:sync", &list);
            }
            let resp = serde_json::json!({
                "status": "success",
                "synced_count": synced_count,
                "active_count": active_count
            })
            .to_string();
            write_http_response(&mut stream, "200 OK", &resp);
            // Immediately evaluate if any newly synced report is already within alert window
            check_upcoming_reports_once(app);
        }
        ("POST", "/api/island-notify") => {
            let Ok(alert) = serde_json::from_str::<IslandAlertPayload>(&body) else {
                write_http_response(&mut stream, "400 Bad Request", r#"{"status":"error","message":"invalid json"}"#);
                return;
            };
            let _ = app.emit("island:alert", &alert);
            write_http_response(&mut stream, "200 OK", r#"{"status":"ok"}"#);
        }
        _ => {
            write_http_response(&mut stream, "404 Not Found", r#"{"status":"not_found"}"#);
        }
    }
}

fn check_upcoming_reports_once(app: &AppHandle) {
    let now = now_local_secs();
    let items: Vec<NasaniReportItem> = schedules_store()
        .lock()
        .map(|m| m.values().cloned().collect())
        .unwrap_or_default();

    let mut expired_codes: Vec<String> = Vec::new();

    for item in items {
        let Some(ref dt) = item.report_datetime else {
            continue;
        };
        let Some(target) = parse_local_datetime_secs(dt) else {
            continue;
        };
        let diff_secs = target - now;

        // Clean up reports that are more than 6 hours past due
        if diff_secs < -21600 {
            expired_codes.push(item.contract_code.clone());
            continue;
        }

        let mins_left = (diff_secs as f64 / 60.0).ceil() as i64;
        let tier: Option<(&str, &str, String, u64)> = if (-15..=0).contains(&mins_left) {
            Some((
                "due",
                "urgent",
                format!("🔥 ĐẾN GIỜ BÁO CÁO HĐ {}!", item.contract_code),
                25,
            ))
        } else if (1..=5).contains(&mins_left) {
            Some((
                "5m",
                "urgent",
                format!("🚨 Còn {} phút báo cáo HĐ {}!", mins_left, item.contract_code),
                20,
            ))
        } else if (6..=15).contains(&mins_left) {
            Some((
                "15m",
                "warn",
                format!("🔔 Còn {} phút báo cáo HĐ {}", mins_left, item.contract_code),
                15,
            ))
        } else if (16..=30).contains(&mins_left) {
            Some((
                "30m",
                "info",
                format!("⏰ Sắp tới giờ báo cáo (còn {}p) · HĐ {}", mins_left, item.contract_code),
                12,
            ))
        } else {
            None
        };

        let Some((tier_key, urgency, title, duration_sec)) = tier else {
            continue;
        };

        let dedup_key = format!("{}|{}|{}", item.contract_code, dt, tier_key);
        let already_fired = fired_tiers()
            .lock()
            .map(|mut s| !s.insert(dedup_key.clone()))
            .unwrap_or(true);
        if already_fired {
            continue;
        }

        let hhmm = format_hhmm(dt);
        let mut url = format!(
            "https://projects.nasani.vn/ky-thuat/program/list/#antisky_report={}",
            item.contract_code
        );
        if let Some(ref p) = item.target_project_path {
            if !p.is_empty() {
                url.push_str("&project_path=");
                url.push_str(&p.replace(' ', "%20").replace('\\', "/"));
            }
        }

        let body = format!("Hạn dự kiến: {} · Bấm để mở NASANI & tự điền form", hhmm);
        let alert = IslandAlertPayload {
            id: dedup_key,
            title: title.clone(),
            body: body.clone(),
            urgency: urgency.to_string(),
            action_label: Some("⚡ Mở NASANI".to_string()),
            action_url: Some(url),
            duration_sec,
        };

        let _ = app.emit("island:alert", &alert);
        if !DYNAMIC_ISLAND_ON.load(Ordering::Relaxed) {
            let _ = app.emit(
                "notifications:push",
                serde_json::json!({ "title": title, "body": body }),
            );
        }
    }

    if !expired_codes.is_empty() {
        if let Ok(mut map) = schedules_store().lock() {
            for code in expired_codes {
                map.remove(&code);
            }
            save_schedules_to_disk(&map);
        }
    }
}

pub fn spawn_local_api_server(app: AppHandle) {
    // 1. Lightweight HTTP listener on 127.0.0.1:21346
    let app_http = app.clone();
    std::thread::Builder::new()
        .name("bridge-local-api".into())
        .spawn(move || {
            let Ok(listener) = TcpListener::bind("127.0.0.1:21346") else {
                return;
            };
            log_info("local-api", "Listening on http://127.0.0.1:21346 for NASANI & AntiSky_4");
            for stream in listener.incoming().flatten() {
                let app_c = app_http.clone();
                std::thread::spawn(move || handle_client(stream, &app_c));
            }
        })
        .ok();

    // 2. Periodic report schedule checker (15s interval, ~0% CPU when empty)
    std::thread::Builder::new()
        .name("worker-report-alerts".into())
        .spawn(move || loop {
            std::thread::sleep(Duration::from_secs(15));
            let has_any = schedules_store()
                .lock()
                .map(|m| !m.is_empty())
                .unwrap_or(false);
            if has_any {
                check_upcoming_reports_once(&app);
            }
        })
        .ok();
}
