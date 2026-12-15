use serde::Serialize;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioState {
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
