use crate::core::window_manager::enforce_z_order;
use crate::storage;
use crate::win;
use crate::win::audio::{AppAudioSession, AudioOutputDevice, AudioState};
use crate::win::media::MediaState;
use tauri::{AppHandle, Emitter, Manager};

#[tauri::command]
pub async fn get_media_state() -> MediaState {
    tauri::async_runtime::spawn_blocking(win::media::get_media_state)
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn media_control(
    app: AppHandle,
    cmd: String,
    seek_secs: Option<u64>,
) -> Result<(), String> {
    let state = tauri::async_runtime::spawn_blocking(move || -> Result<MediaState, String> {
        win::media::media_command(&cmd, seek_secs)?;
        std::thread::sleep(std::time::Duration::from_millis(75));
        Ok(win::media::get_media_state())
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("media:sync", &state);
    Ok(())
}

#[tauri::command]
pub async fn get_audio_state() -> AudioState {
    tauri::async_runtime::spawn_blocking(win::audio::get_audio_state)
        .await
        .unwrap_or(AudioState {
            volume: 65,
            muted: false,
        })
}

#[tauri::command]
pub async fn set_master_volume(app: AppHandle, volume: u32) -> Result<AudioState, String> {
    let st = tauri::async_runtime::spawn_blocking(move || win::audio::set_master_volume(volume))
        .await
        .map_err(|e| e.to_string())??;
    let _ = app.emit("audio:sync", &st);
    Ok(st)
}

#[tauri::command]
pub async fn toggle_mute(app: AppHandle) -> Result<AudioState, String> {
    let st = tauri::async_runtime::spawn_blocking(win::audio::toggle_mute)
        .await
        .map_err(|e| e.to_string())??;
    let _ = app.emit("audio:sync", &st);
    Ok(st)
}

#[tauri::command]
pub async fn list_audio_sessions() -> Vec<AppAudioSession> {
    tauri::async_runtime::spawn_blocking(win::audio::list_audio_sessions)
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn set_app_volume(
    app_name: String,
    volume: u32,
    muted: Option<bool>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || win::audio::set_app_volume(&app_name, volume, muted))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn list_audio_output_devices() -> Vec<AudioOutputDevice> {
    tauri::async_runtime::spawn_blocking(win::audio::list_audio_output_devices)
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn set_default_audio_output(app: AppHandle, device_id: String) -> Result<Vec<AudioOutputDevice>, String> {
    let devices = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<AudioOutputDevice>, String> {
        win::audio::set_default_audio_output(&device_id)?;
        Ok(win::audio::list_audio_output_devices())
    })
    .await
    .map_err(|e| e.to_string())??;
    let st = tauri::async_runtime::spawn_blocking(win::audio::get_audio_state)
        .await
        .ok();
    if let Some(audio) = st {
        let _ = app.emit("audio:sync", &audio);
    }
    Ok(devices)
}

#[tauri::command]
pub async fn open_sound_settings() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(win::audio::open_sound_settings)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_brightness() -> u32 {
    tauri::async_runtime::spawn_blocking(win::brightness::get_brightness)
        .await
        .unwrap_or(100)
}

#[tauri::command]
pub async fn set_brightness(percent: u32) -> Result<u32, String> {
    tauri::async_runtime::spawn_blocking(move || win::brightness::set_brightness(percent))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn list_brightness_monitors() -> Vec<win::brightness::MonitorBrightnessInfo> {
    tauri::async_runtime::spawn_blocking(win::brightness::list_monitors_brightness)
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn set_monitor_brightness(monitor_id: String, percent: u32) -> Result<u32, String> {
    tauri::async_runtime::spawn_blocking(move || {
        win::brightness::set_monitor_brightness(&monitor_id, percent)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_media_file(kind: String, ext: String, bytes: Vec<u8>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || storage::config::save_media_bytes(&kind, &ext, &bytes))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn import_live2d_folder(app: AppHandle) -> Result<Option<String>, String> {
    if let Some(dock) = app.get_webview_window("dock") {
        let _ = dock.set_always_on_top(false);
    }
    let res = tauri::async_runtime::spawn_blocking(storage::config::pick_and_import_live2d_folder)
        .await
        .map_err(|e| e.to_string())?;
    if let Some(dock) = app.get_webview_window("dock") {
        let _ = dock.set_always_on_top(true);
        enforce_z_order(&app);
    }
    res
}
