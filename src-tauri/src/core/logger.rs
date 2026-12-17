use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

static LOG_LOCK: Mutex<()> = Mutex::new(());
const MAX_LOG_BYTES: u64 = 512 * 1024;

pub fn logs_dir() -> PathBuf {
    crate::storage::config::app_data_dir().join("logs")
}

pub fn log_file_path() -> PathBuf {
    logs_dir().join("antisky.log")
}

pub fn log_line(level: &str, module: &str, msg: &str) {
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let dir = logs_dir();
    let _ = fs::create_dir_all(&dir);
    let path = log_file_path();

    if let Ok(meta) = fs::metadata(&path) {
        if meta.len() > MAX_LOG_BYTES {
            let rotated = dir.join("antisky.prev.log");
            let _ = fs::remove_file(&rotated);
            let _ = fs::rename(&path, &rotated);
        }
    }

    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(file, "[{ts}] [{level}] [{module}] {msg}");
    }
}

pub fn log_info(module: &str, msg: &str) {
    log_line("INFO", module, msg);
}

pub fn log_error(module: &str, msg: &str) {
    log_line("ERROR", module, msg);
}

pub fn read_recent_logs(max_lines: usize) -> String {
    let Ok(raw) = fs::read_to_string(log_file_path()) else {
        return String::new();
    };
    let lines: Vec<&str> = raw.lines().collect();
    let start = lines.len().saturating_sub(max_lines);
    lines[start..].join("\n")
}

#[cfg(target_os = "windows")]
pub fn open_logs_directory() -> Result<(), String> {
    let dir = logs_dir();
    let _ = fs::create_dir_all(&dir);
    std::process::Command::new("explorer")
        .arg(dir)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn open_logs_directory() -> Result<(), String> {
    Ok(())
}
