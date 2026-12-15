use std::path::PathBuf;

pub fn app_data_dir() -> PathBuf {
    let base = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("antiSky_dock")
}

pub fn media_dir() -> PathBuf {
    app_data_dir().join("media")
}

fn state_file_path() -> PathBuf {
    app_data_dir().join("state.json")
}

pub fn load_app_state() -> Option<serde_json::Value> {
    let raw = std::fs::read_to_string(state_file_path()).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn save_app_state(val: &serde_json::Value) -> Result<(), String> {
    let path = state_file_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    let json = serde_json::to_string_pretty(val).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, json).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn save_media_bytes(kind: &str, ext: &str, bytes: &[u8]) -> Result<String, String> {
    let dir = media_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let safe_ext: String = ext
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(8)
        .collect();
    let ext_final = if safe_ext.is_empty() {
        if kind == "video" { "mp4" } else { "png" }
    } else {
        safe_ext.as_str()
    };
    let filename = format!("bg_{kind}.{ext_final}");
    let full = dir.join(&filename);
    let tmp = dir.join(format!("bg_{kind}.{ext_final}.tmp"));
    std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &full).map_err(|e| e.to_string())?;
    Ok(filename)
}

fn copy_dir_recursive(src: &std::path::Path, dst: &std::path::Path) -> Result<(), String> {
    std::fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    let entries = std::fs::read_dir(src).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        let sp = entry.path();
        let dp = dst.join(entry.file_name());
        if sp.is_dir() {
            copy_dir_recursive(&sp, &dp)?;
        } else {
            std::fs::copy(&sp, &dp).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn find_model_json(dir: &std::path::Path, rel_prefix: &str) -> Option<String> {
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let p = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let rel = if rel_prefix.is_empty() {
            name.clone()
        } else {
            format!("{rel_prefix}/{name}")
        };
        if p.is_file() {
            let lower = name.to_ascii_lowercase();
            if lower.ends_with(".model3.json") || lower.ends_with(".model.json") {
                return Some(rel);
            }
        } else if p.is_dir() {
            if let Some(found) = find_model_json(&p, &rel) {
                return Some(found);
            }
        }
    }
    None
}

/// Opens a native Windows folder dialog, copies the chosen Live2D model folder into
/// `%APPDATA%\antiSky_dock\media\live2d\current`, and returns the relative `.model3.json` path.
pub fn pick_and_import_live2d_folder() -> Result<Option<String>, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let script = r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.Description = 'Chọn thư mục chứa model Live2D (.model3.json)'
if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
    Write-Output $dlg.SelectedPath
}
$owner.Dispose()
"#;
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-STA", "-Command", script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| e.to_string())?;

    let selected = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if selected.is_empty() {
        return Ok(None);
    }

    let src = std::path::PathBuf::from(&selected);
    let dst = media_dir().join("live2d").join("current");
    if dst.exists() {
        let _ = std::fs::remove_dir_all(&dst);
    }
    copy_dir_recursive(&src, &dst)?;

    let Some(rel_model) = find_model_json(&dst, "live2d/current") else {
        return Err("Không tìm thấy file .model3.json hoặc .model.json trong thư mục vừa chọn".into());
    };
    Ok(Some(rel_model))
}
