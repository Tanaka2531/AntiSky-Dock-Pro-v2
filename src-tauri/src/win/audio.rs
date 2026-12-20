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

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioOutputDevice {
    pub id: String,
    pub name: String,
    pub is_default: bool,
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

/// Lists all active audio playback (render) devices using official Windows Core Audio COM API.
#[cfg(target_os = "windows")]
pub fn list_audio_output_devices() -> Vec<AudioOutputDevice> {
    use windows::core::GUID;
    use windows::Win32::Media::Audio::{
        eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_ALL, COINIT_MULTITHREADED,
        STGM_READ,
    };
    use windows::Win32::UI::Shell::PropertiesSystem::PROPERTYKEY;

    // PKEY_Device_FriendlyName = {a45c254e-df1c-4efd-8020-67d146a850e0}, pid 14
    const PKEY_DEVICE_FRIENDLY_NAME: PROPERTYKEY = PROPERTYKEY {
        fmtid: GUID::from_u128(0xa45c254e_df1c_4efd_8020_67d146a850e0),
        pid: 14,
    };

    let mut out = Vec::new();
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let Ok(enumerator): Result<IMMDeviceEnumerator, _> =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
        else {
            return out;
        };

        let default_id = enumerator
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .ok()
            .and_then(|d| {
                let p = d.GetId().ok()?;
                let s = p.to_string().ok();
                CoTaskMemFree(Some(p.0 as *const _));
                s
            })
            .unwrap_or_default();

        let Ok(coll) = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) else {
            return out;
        };
        let count = coll.GetCount().unwrap_or(0);
        for i in 0..count {
            let Ok(dev) = coll.Item(i) else {
                continue;
            };
            let id = match dev.GetId() {
                Ok(p) => {
                    let s = p.to_string().unwrap_or_default();
                    CoTaskMemFree(Some(p.0 as *const _));
                    s
                }
                Err(_) => continue,
            };
            let mut name = String::new();
            if let Ok(store) = dev.OpenPropertyStore(STGM_READ) {
                if let Ok(pv) = store.GetValue(&PKEY_DEVICE_FRIENDLY_NAME) {
                    name = pv.to_string();
                }
            }
            if name.trim().is_empty() {
                name = format!("Audio Output {}", i + 1);
            }
            let is_default = !default_id.is_empty() && id == default_id;
            out.push(AudioOutputDevice {
                id,
                name,
                is_default,
            });
        }
    }
    out
}

/// Switches the Windows default playback device using standard user-mode COM `IPolicyConfig`
/// (same approach as EarTrumpet / SoundSwitch; zero hooks, zero injection, Win10 & Win11 compatible).
#[cfg(target_os = "windows")]
pub fn set_default_audio_output(device_id: &str) -> Result<(), String> {
    use windows::core::{GUID, HRESULT, PCWSTR};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
    };

    const CLSID_POLICY_CONFIG: GUID = GUID::from_u128(0x870af99c_171d_4f9e_af0d_e63df40c2bc9);
    const IID_POLICY_CONFIG: GUID = GUID::from_u128(0xf8679f50_850a_41cf_9c72_430f290290c8);

    #[repr(C)]
    struct IPolicyConfigVtbl {
        // IUnknown (0..2)
        query_interface: usize,
        add_ref: usize,
        release: unsafe extern "system" fn(*mut core::ffi::c_void) -> u32,
        // IPolicyConfig (3..12)
        get_mix_format: usize,
        get_device_format: usize,
        reset_device_format: usize,
        set_device_format: usize,
        get_processing_period: usize,
        set_processing_period: usize,
        get_share_mode: usize,
        set_share_mode: usize,
        get_property_value: usize,
        set_property_value: usize,
        // slot 13: SetDefaultEndpoint(PCWSTR wszDeviceId, ERole role)
        set_default_endpoint:
            unsafe extern "system" fn(*mut core::ffi::c_void, PCWSTR, u32) -> HRESULT,
    }

    let wide: Vec<u16> = device_id.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let raw: windows::core::IUnknown =
            CoCreateInstance(&CLSID_POLICY_CONFIG, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
        let mut iface: *mut core::ffi::c_void = std::ptr::null_mut();
        let hr = windows::core::Interface::query(&raw, &IID_POLICY_CONFIG, &mut iface);
        if hr.is_err() || iface.is_null() {
            return Err("IPolicyConfig interface unavailable".to_string());
        }
        let vtbl = *(iface as *const *const IPolicyConfigVtbl);
        // Set for eConsole (0), eMultimedia (1), eCommunications (2)
        for role in 0u32..3u32 {
            let _ = ((*vtbl).set_default_endpoint)(iface, PCWSTR(wide.as_ptr()), role);
        }
        ((*vtbl).release)(iface);
    }
    Ok(())
}

#[cfg(target_os = "windows")]
pub fn open_sound_settings() -> Result<(), String> {
    use windows::core::w;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            w!("ms-settings:sound"),
            None,
            None,
            SW_SHOWNORMAL,
        );
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn list_audio_output_devices() -> Vec<AudioOutputDevice> {
    vec![]
}

#[cfg(not(target_os = "windows"))]
pub fn set_default_audio_output(_device_id: &str) -> Result<(), String> {
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn open_sound_settings() -> Result<(), String> {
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
