use serde::Serialize;
use std::path::PathBuf;
use std::process::Command;
use tauri::{AppHandle, Emitter};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub const DEFAULT_GITHUB_REPO: &str = "antisky-stack/AntiSky-Dock-Pro-v2";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_url: String,
    pub download_url: Option<String>,
    pub asset_name: Option<String>,
    pub notes: String,
    pub published_at: String,
    pub message: String,
}

fn sanitize_repo(repo: &str) -> Result<String, String> {
    let trimmed = repo.trim().trim_matches('/');
    let trimmed = trimmed
        .strip_prefix("https://github.com/")
        .or_else(|| trimmed.strip_prefix("http://github.com/"))
        .unwrap_or(trimmed)
        .trim_end_matches(".git");

    let parts: Vec<&str> = trimmed.split('/').collect();
    if parts.len() != 2
        || parts.iter().any(|p| {
            p.is_empty()
                || !p
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
        })
    {
        return Err("Định dạng repo GitHub không hợp lệ (cần dạng: owner/repo)".into());
    }
    Ok(format!("{}/{}", parts[0], parts[1]))
}

fn parse_semver(v: &str) -> (u32, u32, u32) {
    let clean = v.trim().trim_start_matches(['v', 'V']);
    let core = clean.split('-').next().unwrap_or(clean);
    let mut nums = core
        .split('.')
        .map(|s| s.parse::<u32>().unwrap_or(0));
    (
        nums.next().unwrap_or(0),
        nums.next().unwrap_or(0),
        nums.next().unwrap_or(0),
    )
}

pub fn check_github_update(repo_opt: Option<&str>) -> Result<UpdateCheckResult, String> {
    let raw_repo = repo_opt
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("antisky-stack/antisky-dock"))
        .unwrap_or(DEFAULT_GITHUB_REPO);
    let repo = sanitize_repo(raw_repo)?;
    let current = env!("CARGO_PKG_VERSION").to_string();
    let api_url = format!("https://api.github.com/repos/{repo}/releases/latest");
    let releases_page = format!("https://github.com/{repo}/releases");

    let mut cmd = Command::new("curl.exe");
    cmd.args([
        "-sSL",
        "--max-time",
        "12",
        "-H",
        "User-Agent: antiSky-Dock-Updater",
        "-H",
        "Accept: application/vnd.github+json",
        &api_url,
    ]);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd
        .output()
        .map_err(|e| format!("Không thể chạy curl.exe để kiểm tra cập nhật: {e}"))?;

    if !output.status.success() {
        return Err("Không thể kết nối GitHub. Hãy kiểm tra kết nối mạng.".into());
    }

    let body = String::from_utf8_lossy(&output.stdout);
    let json: serde_json::Value = serde_json::from_str(&body)
        .map_err(|_| "Phản hồi từ GitHub không hợp lệ.".to_string())?;

    // Repo exists but has no published releases yet
    if let Some(msg) = json.get("message").and_then(|v| v.as_str()) {
        if msg.eq_ignore_ascii_case("Not Found") {
            return Ok(UpdateCheckResult {
                current_version: current.clone(),
                latest_version: current,
                has_update: false,
                release_url: releases_page,
                download_url: None,
                asset_name: None,
                notes: String::new(),
                published_at: String::new(),
                message: "Repo chưa có bản phát hành (Release) nào trên GitHub.".into(),
            });
        }
        return Err(format!("GitHub API: {msg}"));
    }

    let tag = json
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or(&current)
        .to_string();
    let latest_clean = tag.trim_start_matches(['v', 'V']).to_string();
    let has_update = parse_semver(&latest_clean) > parse_semver(&current);

    let release_url = json
        .get("html_url")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .unwrap_or(releases_page);

    let notes = json
        .get("body")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .chars()
        .take(600)
        .collect::<String>();

    let published_at = json
        .get("published_at")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    // Pick portable .zip first, fallback to standalone antisky-dock.exe
    let mut download_url: Option<String> = None;
    let mut asset_name: Option<String> = None;

    if let Some(assets) = json.get("assets").and_then(|v| v.as_array()) {
        for pass in 0..2 {
            for a in assets {
                let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let url = a
                    .get("browser_download_url")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let lower = name.to_ascii_lowercase();
                let matched = if pass == 0 {
                    lower.ends_with(".zip") && (lower.contains("portable") || lower.contains("dock"))
                } else {
                    lower.ends_with(".exe") && lower.contains("dock") && !lower.contains("watchdog")
                };
                if matched && !url.is_empty() {
                    download_url = Some(url.to_string());
                    asset_name = Some(name.to_string());
                    break;
                }
            }
            if download_url.is_some() {
                break;
            }
        }
    }

    let message = if has_update {
        format!("Đã có phiên bản mới v{latest_clean} (hiện tại v{current})")
    } else {
        format!("Bạn đang dùng phiên bản mới nhất (v{current})")
    };

    Ok(UpdateCheckResult {
        current_version: current,
        latest_version: latest_clean,
        has_update,
        release_url,
        download_url,
        asset_name,
        notes,
        published_at,
        message,
    })
}

pub fn install_github_update(
    app: &AppHandle,
    download_url: &str,
    asset_name: &str,
) -> Result<(), String> {
    if !download_url.starts_with("https://github.com/")
        && !download_url.starts_with("https://objects.githubusercontent.com/")
    {
        return Err("Đường dẫn tải cập nhật không thuộc GitHub chính thức.".into());
    }

    let safe_name: String = asset_name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_' || *c == '.')
        .collect();
    if safe_name.is_empty() {
        return Err("Tên file cập nhật không hợp lệ.".into());
    }

    let current_exe =
        std::env::current_exe().map_err(|e| format!("Không xác định được thư mục ứng dụng: {e}"))?;
    let install_dir = current_exe
        .parent()
        .ok_or_else(|| "Không xác định được thư mục cài đặt.".to_string())?
        .to_path_buf();

    let work_dir = std::env::temp_dir().join("antisky_update");
    let _ = std::fs::remove_dir_all(&work_dir);
    std::fs::create_dir_all(&work_dir)
        .map_err(|e| format!("Không tạo được thư mục tạm cập nhật: {e}"))?;

    let emit_stage = |msg: &str| {
        let _ = app.emit("update:progress", msg);
    };

    emit_stage("⬇️ Đang tải từ GitHub...");
    let downloaded = work_dir.join(&safe_name);
    let mut dl_cmd = Command::new("curl.exe");
    dl_cmd.args([
        "-fSL",
        "--connect-timeout",
        "15",
        "--max-time",
        "120",
        "--retry",
        "2",
        "--retry-delay",
        "1",
        "-H",
        "User-Agent: antiSky-Dock-Updater",
        "-o",
        downloaded.to_string_lossy().as_ref(),
        download_url,
    ]);
    #[cfg(target_os = "windows")]
    dl_cmd.creation_flags(CREATE_NO_WINDOW);

    let dl_status = dl_cmd
        .status()
        .map_err(|e| format!("Lỗi tải gói cập nhật: {e}"))?;
    if !dl_status.success() {
        return Err("Tải file cập nhật từ GitHub thất bại (timeout hoặc lỗi mạng).".into());
    }

    let meta = std::fs::metadata(&downloaded)
        .map_err(|e| format!("Không đọc được file vừa tải: {e}"))?;
    if meta.len() < 100_000 {
        return Err("File cập nhật tải về bị lỗi hoặc không đầy đủ.".into());
    }

    emit_stage("📦 Đang giải nén nhanh...");
    let payload_dir: PathBuf;
    if safe_name.to_ascii_lowercase().ends_with(".zip") {
        let extracted = work_dir.join("extracted");
        std::fs::create_dir_all(&extracted)
            .map_err(|e| format!("Không tạo được thư mục giải nén: {e}"))?;

        // Fast native Windows tar.exe extraction (~0.1s vs 10-20s for PowerShell Expand-Archive!)
        let mut tar_cmd = Command::new("tar.exe");
        tar_cmd.args([
            "-xf",
            downloaded.to_string_lossy().as_ref(),
            "-C",
            extracted.to_string_lossy().as_ref(),
        ]);
        #[cfg(target_os = "windows")]
        tar_cmd.creation_flags(CREATE_NO_WINDOW);

        let tar_ok = tar_cmd.status().map(|s| s.success()).unwrap_or(false);
        if !tar_ok {
            let ps_script = format!(
                "$ProgressPreference = 'SilentlyContinue'; Expand-Archive -LiteralPath '{}' -DestinationPath '{}' -Force",
                downloaded.to_string_lossy().replace('\'', "''"),
                extracted.to_string_lossy().replace('\'', "''"),
            );
            let mut unzip_cmd = Command::new("powershell.exe");
            unzip_cmd.args(["-NoProfile", "-NonInteractive", "-Command", &ps_script]);
            #[cfg(target_os = "windows")]
            unzip_cmd.creation_flags(CREATE_NO_WINDOW);

            let unzip_status = unzip_cmd
                .status()
                .map_err(|e| format!("Không giải nén được gói cập nhật: {e}"))?;
            if !unzip_status.success() {
                return Err("Giải nén gói cập nhật .zip thất bại.".into());
            }
        }
        payload_dir = extracted;
    } else {
        // Standalone .exe downloaded directly
        let extracted = work_dir.join("extracted");
        std::fs::create_dir_all(&extracted)
            .map_err(|e| format!("Không tạo được thư mục tạm: {e}"))?;
        let target_exe = extracted.join("antisky-dock.exe");
        std::fs::copy(&downloaded, &target_exe)
            .map_err(|e| format!("Không chuẩn bị được file .exe mới: {e}"))?;
        payload_dir = extracted;
    }

    emit_stage("🚀 Đang áp dụng & khởi động lại...");

    let pid = std::process::id();
    let script_path = work_dir.join("apply_update.ps1");
    let install_dir_ps = install_dir.to_string_lossy().replace('\'', "''");
    let payload_dir_ps = payload_dir.to_string_lossy().replace('\'', "''");
    let work_dir_ps = work_dir.to_string_lossy().replace('\'', "''");
    let exe_name = current_exe
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("antisky-dock.exe");
    let exe_path_ps = install_dir
        .join(exe_name)
        .to_string_lossy()
        .replace('\'', "''");

    let ps_content = format!(
        "$ErrorActionPreference = 'SilentlyContinue'\r\n\
        $ProgressPreference = 'SilentlyContinue'\r\n\
        Wait-Process -Id {pid} -Timeout 10\r\n\
        Stop-Process -Name 'antisky-watchdog' -Force -ErrorAction SilentlyContinue\r\n\
        Start-Sleep -Milliseconds 180\r\n\
        for ($try = 0; $try -lt 15; $try++) {{\r\n\
          try {{\r\n\
            Copy-Item -Path '{payload_dir_ps}\\*' -Destination '{install_dir_ps}' -Recurse -Force -ErrorAction Stop\r\n\
            $newExe = Get-ChildItem -Path '{payload_dir_ps}' -Filter '*.exe' | Select-Object -First 1\r\n\
            if ($newExe -and ($newExe.Name -ne '{exe_name}')) {{\r\n\
              Copy-Item -Path $newExe.FullName -Destination '{exe_path_ps}' -Force -ErrorAction Stop\r\n\
            }}\r\n\
            break\r\n\
          }} catch {{\r\n\
            Start-Sleep -Milliseconds 250\r\n\
          }}\r\n\
        }}\r\n\
        Start-Process -FilePath '{exe_path_ps}' -WorkingDirectory '{install_dir_ps}'\r\n\
        Start-Sleep -Seconds 1\r\n\
        Remove-Item -Path '{work_dir_ps}' -Recurse -Force -ErrorAction SilentlyContinue\r\n"
    );

    std::fs::write(&script_path, ps_content)
        .map_err(|e| format!("Không tạo được script cài đặt cập nhật: {e}"))?;

    // Cleanly release AppBar & Windows Taskbar BEFORE exiting for update
    crate::win::appbar::remove_appbar();
    if crate::win::taskbar::is_taskbar_hidden() {
        crate::win::taskbar::restore_windows_taskbar();
    }

    let mut runner = Command::new("powershell.exe");
    runner.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        script_path.to_string_lossy().as_ref(),
    ]);
    #[cfg(target_os = "windows")]
    runner.creation_flags(CREATE_NO_WINDOW);

    runner
        .spawn()
        .map_err(|e| format!("Không khởi chạy được tiến trình cập nhật: {e}"))?;

    app.exit(0);
    Ok(())
}
