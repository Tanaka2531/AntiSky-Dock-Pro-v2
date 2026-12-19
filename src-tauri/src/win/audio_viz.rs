//! Lightweight real-time WASAPI Loopback Audio Spectrum Visualizer (10 logarithmic bands).
//! Uses zero extra crates, sleeps completely when silent or in Eco mode, and runs at ~24fps when audio plays.

use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

use crate::core::state::{
    is_dock_off, is_eco_mode, AUDIO_VIZ_ON, DYNAMIC_ISLAND_ON, WIDGET_MEDIA_ON,
};

const BAND_FREQS_HZ: [f32; 10] = [
    65.0, 125.0, 250.0, 450.0, 800.0, 1400.0, 2400.0, 4000.0, 6500.0, 10000.0,
];

/// Computes 10 normalized (0..100) frequency bands from mono f32 samples using Goertzel filters.
fn compute_bands(samples: &[f32], sample_rate: f32) -> [u8; 10] {
    let n = samples.len();
    if n < 32 || sample_rate <= 1000.0 {
        return [0; 10];
    }
    let nf = n as f32;
    let mut out = [0u8; 10];

    for (bi, &freq) in BAND_FREQS_HZ.iter().enumerate() {
        let omega = 2.0 * std::f32::consts::PI * freq / sample_rate;
        let coeff = 2.0 * omega.cos();
        let mut s1 = 0.0f32;
        let mut s2 = 0.0f32;

        for (i, &x) in samples.iter().enumerate() {
            // Cheap Hann-like triangular window to reduce spectral leakage
            let w = 1.0 - ((2.0 * i as f32 / nf) - 1.0).abs();
            let s0 = x * w + coeff * s1 - s2;
            s2 = s1;
            s1 = s0;
        }
        let power = (s1 * s1 + s2 * s2 - coeff * s1 * s2).max(0.0);
        let mag = power.sqrt() / (nf * 0.25);
        // Logarithmic perceptual scaling
        let db_boost = (1.0 + mag * 18.0).ln() / (1.0f32 + 18.0).ln();
        let val = (db_boost * 100.0).clamp(0.0, 100.0).round() as u8;
        out[bi] = val;
    }
    out
}

#[cfg(target_os = "windows")]
pub fn run_audio_visualizer_loop(app: AppHandle) {
    use windows::Win32::Media::Audio::{
        eConsole, eRender, IAudioCaptureClient, IAudioClient, IMMDeviceEnumerator,
        MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED,
        AUDCLNT_STREAMFLAGS_LOOPBACK, WAVEFORMATEX,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
        COINIT_MULTITHREADED,
    };

    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }

    let mut smoothed = [0.0f32; 10];
    let mut was_active = false;

    loop {
        let island_on = DYNAMIC_ISLAND_ON.load(Ordering::Relaxed);
        let enabled = AUDIO_VIZ_ON.load(Ordering::Relaxed)
            && (WIDGET_MEDIA_ON.load(Ordering::Relaxed) || island_on)
            && (!is_dock_off() || island_on)
            && !is_eco_mode();
        if !enabled {
            if was_active {
                was_active = false;
                smoothed = [0.0; 10];
                let _ = app.emit("audio:spectrum", [0u8; 10]);
            }
            std::thread::sleep(Duration::from_millis(600));
            continue;
        }

        // Open default render endpoint in WASAPI Loopback mode
        let session_res: Result<(), ()> = unsafe {
            let Ok(enumerator): Result<IMMDeviceEnumerator, _> =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
            else {
                return;
            };
            let Ok(device) = enumerator.GetDefaultAudioEndpoint(eRender, eConsole) else {
                std::thread::sleep(Duration::from_millis(1500));
                continue;
            };
            let Ok(audio_client) = device.Activate::<IAudioClient>(CLSCTX_ALL, None) else {
                std::thread::sleep(Duration::from_millis(1500));
                continue;
            };
            let Ok(wf_ptr) = audio_client.GetMixFormat() else {
                std::thread::sleep(Duration::from_millis(1500));
                continue;
            };

            let wf: WAVEFORMATEX = *wf_ptr;
            let sample_rate = wf.nSamplesPerSec.max(8000) as f32;
            let channels = wf.nChannels.max(1) as usize;
            let bits = wf.wBitsPerSample;

            // 100ms buffer (1_000_000 100-ns units)
            let init_ok = audio_client
                .Initialize(
                    AUDCLNT_SHAREMODE_SHARED,
                    AUDCLNT_STREAMFLAGS_LOOPBACK,
                    1_000_000,
                    0,
                    wf_ptr,
                    None,
                )
                .is_ok();
            CoTaskMemFree(Some(wf_ptr as *const _));

            if !init_ok {
                std::thread::sleep(Duration::from_millis(1500));
                continue;
            }

            let Ok(capture) = audio_client.GetService::<IAudioCaptureClient>() else {
                std::thread::sleep(Duration::from_millis(1500));
                continue;
            };
            if audio_client.Start().is_err() {
                std::thread::sleep(Duration::from_millis(1500));
                continue;
            }

            let mut mono_buf: Vec<f32> = Vec::with_capacity(1024);
            let mut silent_ticks = 0u32;

            loop {
                let island_on = DYNAMIC_ISLAND_ON.load(Ordering::Relaxed);
                let still_enabled = AUDIO_VIZ_ON.load(Ordering::Relaxed)
                    && (WIDGET_MEDIA_ON.load(Ordering::Relaxed) || island_on)
                    && (!is_dock_off() || island_on)
                    && !is_eco_mode();
                if !still_enabled {
                    break;
                }

                std::thread::sleep(Duration::from_millis(42));
                mono_buf.clear();

                loop {
                    let Ok(pkt_len) = capture.GetNextPacketSize() else {
                        break;
                    };
                    if pkt_len == 0 {
                        break;
                    }
                    let mut data_ptr = std::ptr::null_mut();
                    let mut frames = 0u32;
                    let mut flags = 0u32;
                    if capture
                        .GetBuffer(&mut data_ptr, &mut frames, &mut flags, None, None)
                        .is_err()
                    {
                        break;
                    }

                    if (flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32) == 0
                        && !data_ptr.is_null()
                        && frames > 0
                        && mono_buf.len() < 1024
                    {
                        let count = (frames as usize).min(1024 - mono_buf.len());
                        if bits == 32 {
                            let fslice =
                                std::slice::from_raw_parts(data_ptr as *const f32, count * channels);
                            for i in 0..count {
                                let mut s = 0.0f32;
                                for c in 0..channels {
                                    s += fslice[i * channels + c];
                                }
                                mono_buf.push(s / channels as f32);
                            }
                        } else if bits == 16 {
                            let islice =
                                std::slice::from_raw_parts(data_ptr as *const i16, count * channels);
                            for i in 0..count {
                                let mut s = 0.0f32;
                                for c in 0..channels {
                                    s += islice[i * channels + c] as f32 / 32768.0;
                                }
                                mono_buf.push(s / channels as f32);
                            }
                        }
                    }

                    let _ = capture.ReleaseBuffer(frames);
                }

                let raw = if mono_buf.len() >= 64 {
                    compute_bands(&mono_buf, sample_rate)
                } else {
                    [0u8; 10]
                };

                let mut peak = 0u8;
                let mut out = [0u8; 10];
                for i in 0..10 {
                    let target = raw[i] as f32;
                    // Fast attack, smooth decay
                    smoothed[i] = if target > smoothed[i] {
                        smoothed[i] * 0.35 + target * 0.65
                    } else {
                        smoothed[i] * 0.72 + target * 0.28
                    };
                    let v = smoothed[i].round().clamp(0.0, 100.0) as u8;
                    out[i] = v;
                    if v > peak {
                        peak = v;
                    }
                }

                if peak > 2 {
                    silent_ticks = 0;
                    was_active = true;
                    let _ = app.emit("audio:spectrum", out);
                } else {
                    silent_ticks = silent_ticks.saturating_add(1);
                    if was_active && silent_ticks <= 4 {
                        let _ = app.emit("audio:spectrum", out);
                    } else if was_active {
                        was_active = false;
                        smoothed = [0.0; 10];
                        let _ = app.emit("audio:spectrum", [0u8; 10]);
                    }
                    if silent_ticks > 20 {
                        std::thread::sleep(Duration::from_millis(220));
                    }
                }
            }

            let _ = audio_client.Stop();
            Ok(())
        };

        if session_res.is_err() {
            std::thread::sleep(Duration::from_millis(1500));
        }
    }

    #[allow(unreachable_code)]
    unsafe {
        CoUninitialize();
    }
}

#[cfg(not(target_os = "windows"))]
pub fn run_audio_visualizer_loop(_app: AppHandle) {}
