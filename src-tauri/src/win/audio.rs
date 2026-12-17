use serde::Serialize;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioState {
    pub volume: u32,
    pub muted: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppAudioSession {
    pub pid: u32,
    pub name: String,
    pub volume: u32,
    pub muted: bool,
}

#[cfg(target_os = "windows")]
fn with_endpoint_volume<F, R>(f: F) -> Result<R, String>
where
    F: FnOnce(&windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume) -> Result<R, String>,
{
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::Media::Audio::{
        eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
    };

    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
        let device = enumerator
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| e.to_string())?;
        let endpoint: IAudioEndpointVolume =
            device.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string())?;
        f(&endpoint)
    }
}

#[cfg(target_os = "windows")]
pub fn get_audio_state() -> AudioState {
    with_endpoint_volume(|ep| unsafe {
        let scalar = ep.GetMasterVolumeLevelScalar().map_err(|e| e.to_string())?;
        let muted = ep.GetMute().map_err(|e| e.to_string())?.as_bool();
        Ok(AudioState {
            volume: (scalar * 100.0).round().clamp(0.0, 100.0) as u32,
            muted,
        })
    })
    .unwrap_or(AudioState {
        volume: 65,
        muted: false,
    })
}

#[cfg(target_os = "windows")]
pub fn set_master_volume(volume: u32) -> Result<AudioState, String> {
    let clamped = volume.min(100);
    with_endpoint_volume(|ep| unsafe {
        let scalar = (clamped as f32) / 100.0;
        ep.SetMasterVolumeLevelScalar(scalar, std::ptr::null())
            .map_err(|e| e.to_string())?;
        ep.SetMute(false, std::ptr::null())
            .map_err(|e| e.to_string())?;
        Ok(AudioState {
            volume: clamped,
            muted: false,
        })
    })
}

#[cfg(target_os = "windows")]
pub fn toggle_mute() -> Result<AudioState, String> {
    with_endpoint_volume(|ep| unsafe {
        let cur_muted = ep.GetMute().map_err(|e| e.to_string())?.as_bool();
        let next_muted = !cur_muted;
        ep.SetMute(next_muted, std::ptr::null())
            .map_err(|e| e.to_string())?;
        let scalar = ep.GetMasterVolumeLevelScalar().map_err(|e| e.to_string())?;
        Ok(AudioState {
            volume: (scalar * 100.0).round().clamp(0.0, 100.0) as u32,
            muted: next_muted,
        })
    })
}

#[cfg(target_os = "windows")]
fn process_name_for_pid(pid: u32) -> Option<String> {
    use windows::core::PWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };

    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 512];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len)
            .is_ok();
        let _ = CloseHandle(h);
        if !ok || len == 0 {
            return None;
        }
        let full = String::from_utf16_lossy(&buf[..len as usize]);
        let stem = std::path::Path::new(&full)
            .file_stem()
            .and_then(|s| s.to_str())?
            .to_string();
        let lower = stem.to_ascii_lowercase();
        let pretty = match lower.as_str() {
            "browser" => "Cốc Cốc".to_string(),
            "chrome" => "Chrome".to_string(),
            "msedge" => "Edge".to_string(),
            "brave" => "Brave".to_string(),
            "zalo" => "Zalo".to_string(),
            "spotify" => "Spotify".to_string(),
            "discord" => "Discord".to_string(),
            _ => {
                let mut chs = stem.chars();
                match chs.next() {
                    Some(first) => first.to_uppercase().collect::<String>() + chs.as_str(),
                    None => stem,
                }
            }
        };
        Some(pretty)
    }
}

#[cfg(target_os = "windows")]
pub fn list_audio_sessions() -> Vec<AppAudioSession> {
    use std::collections::HashMap;
    use windows::core::Interface;
    use windows::Win32::Media::Audio::{
        eConsole, eRender, AudioSessionStateExpired, IAudioSessionControl2, IAudioSessionManager2,
        IMMDeviceEnumerator, ISimpleAudioVolume, MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
    };

    let mut by_name: HashMap<String, AppAudioSession> = HashMap::new();
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let Ok(enumerator): Result<IMMDeviceEnumerator, _> =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
        else {
            return vec![];
        };
        let Ok(device) = enumerator.GetDefaultAudioEndpoint(eRender, eConsole) else {
            return vec![];
        };
        let Ok(mgr): Result<IAudioSessionManager2, _> = device.Activate(CLSCTX_ALL, None) else {
            return vec![];
        };
        let Ok(list) = mgr.GetSessionEnumerator() else {
            return vec![];
        };
        let count = list.GetCount().unwrap_or(0);
        for i in 0..count {
            let Ok(ctrl) = list.GetSession(i) else {
                continue;
            };
            if ctrl.GetState().ok() == Some(AudioSessionStateExpired) {
                continue;
            }
            let Ok(ctrl2) = ctrl.cast::<IAudioSessionControl2>() else {
                continue;
            };
            if ctrl2.IsSystemSoundsSession().is_ok() {
                continue;
            }
            let pid = ctrl2.GetProcessId().unwrap_or(0);
            if pid == 0 {
                continue;
            }
            let Some(name) = process_name_for_pid(pid) else {
                continue;
            };
            let Ok(vol) = ctrl.cast::<ISimpleAudioVolume>() else {
                continue;
            };
            let scalar = vol.GetMasterVolume().unwrap_or(1.0);
            let muted = vol.GetMute().map(|b| b.as_bool()).unwrap_or(false);
            by_name.entry(name.clone()).or_insert(AppAudioSession {
                pid,
                name,
                volume: (scalar * 100.0).round().clamp(0.0, 100.0) as u32,
                muted,
            });
        }
    }
    let mut out: Vec<AppAudioSession> = by_name.into_values().collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

#[cfg(target_os = "windows")]
pub fn set_app_volume(app_name: &str, volume: u32, muted: Option<bool>) -> Result<(), String> {
    use windows::core::Interface;
    use windows::Win32::Media::Audio::{
        eConsole, eRender, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator,
        ISimpleAudioVolume, MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
    };

    let scalar = (volume.min(100) as f32) / 100.0;
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
        let device = enumerator
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| e.to_string())?;
        let mgr: IAudioSessionManager2 =
            device.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string())?;
        let list = mgr.GetSessionEnumerator().map_err(|e| e.to_string())?;
        let count = list.GetCount().unwrap_or(0);
        for i in 0..count {
            let Ok(ctrl) = list.GetSession(i) else {
                continue;
            };
            let Ok(ctrl2) = ctrl.cast::<IAudioSessionControl2>() else {
                continue;
            };
            let pid = ctrl2.GetProcessId().unwrap_or(0);
            if let Some(name) = process_name_for_pid(pid) {
                if name.eq_ignore_ascii_case(app_name) {
                    if let Ok(vol) = ctrl.cast::<ISimpleAudioVolume>() {
                        let _ = vol.SetMasterVolume(scalar, std::ptr::null());
                        if let Some(m) = muted {
                            let _ = vol.SetMute(m, std::ptr::null());
                        }
                    }
                }
            }
        }
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn list_audio_sessions() -> Vec<AppAudioSession> {
    vec![]
}

#[cfg(not(target_os = "windows"))]
pub fn set_app_volume(_app_name: &str, _volume: u32, _muted: Option<bool>) -> Result<(), String> {
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn get_audio_state() -> AudioState {
    AudioState {
        volume: 65,
        muted: false,
    }
}

#[cfg(not(target_os = "windows"))]
pub fn set_master_volume(volume: u32) -> Result<AudioState, String> {
    Ok(AudioState {
        volume: volume.min(100),
        muted: false,
    })
}

#[cfg(not(target_os = "windows"))]
pub fn toggle_mute() -> Result<AudioState, String> {
    Ok(AudioState {
        volume: 65,
        muted: true,
    })
}
