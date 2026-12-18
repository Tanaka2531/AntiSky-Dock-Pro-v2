//! Dynamic Wallpaper Accent Color extractor (inspired by Seelen-UI).
//! Reads the active Windows wallpaper (PNG pixel sampling when available, plus Windows DWM
//! colorization fallback for JPG/Slideshow/Spotlight) and normalizes it to a vibrant accent hex.

#[cfg(target_os = "windows")]
fn rgb_to_vibrant_hex(r: u8, g: u8, b: u8) -> String {
    let rf = r as f64 / 255.0;
    let gf = g as f64 / 255.0;
    let bf = b as f64 / 255.0;
    let max = rf.max(gf).max(bf);
    let min = rf.min(gf).min(bf);
    let d = max - min;

    let mut h = if d < 1e-6 {
        0.0
    } else if (max - rf).abs() < 1e-6 {
        ((gf - bf) / d + if gf < bf { 6.0 } else { 0.0 }) / 6.0
    } else if (max - gf).abs() < 1e-6 {
        ((bf - rf) / d + 2.0) / 6.0
    } else {
        ((rf - gf) / d + 4.0) / 6.0
    };
    if h < 0.0 {
        h += 1.0;
    }

    let l_raw = (max + min) / 2.0;
    let s_raw = if d < 1e-6 {
        0.0
    } else {
        d / (1.0 - (2.0 * l_raw - 1.0).abs()).max(1e-6)
    };

    // Boost saturation & keep lightness in a legible vibrant band (62%..74%)
    let s = s_raw.clamp(0.48, 0.85);
    let l = l_raw.clamp(0.58, 0.72);

    let q = if l < 0.5 { l * (1.0 + s) } else { l + s - l * s };
    let p = 2.0 * l - q;
    let hue2rgb = |mut t: f64| -> f64 {
        if t < 0.0 {
            t += 1.0;
        }
        if t > 1.0 {
            t -= 1.0;
        }
        if t < 1.0 / 6.0 {
            return p + (q - p) * 6.0 * t;
        }
        if t < 0.5 {
            return q;
        }
        if t < 2.0 / 3.0 {
            return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
        }
        p
    };

    let nr = (hue2rgb(h + 1.0 / 3.0) * 255.0).round().clamp(0.0, 255.0) as u8;
    let ng = (hue2rgb(h) * 255.0).round().clamp(0.0, 255.0) as u8;
    let nb = (hue2rgb(h - 1.0 / 3.0) * 255.0).round().clamp(0.0, 255.0) as u8;
    format!("#{nr:02x}{ng:02x}{nb:02x}")
}

#[cfg(target_os = "windows")]
fn sample_png_wallpaper(path: &str) -> Option<(u8, u8, u8)> {
    let file = std::fs::File::open(path).ok()?;
    let decoder = png::Decoder::new(file);
    let mut reader = decoder.read_info().ok()?;
    let info = reader.info();
    // Guard against huge uncompressed buffers (> 40MB)
    if (info.width as u64) * (info.height as u64) > 10_000_000 {
        return None;
    }
    let mut buf = vec![0u8; reader.output_buffer_size()];
    let frame = reader.next_frame(&mut buf).ok()?;
    let bytes = &buf[..frame.buffer_size()];
    let stride = match frame.color_type {
        png::ColorType::Rgb => 3,
        png::ColorType::Rgba => 4,
        _ => return None,
    };

    let pixel_count = bytes.len() / stride;
    if pixel_count == 0 {
        return None;
    }
    let step = (pixel_count / 900).max(1);
    let mut sum_r = 0.0f64;
    let mut sum_g = 0.0f64;
    let mut sum_b = 0.0f64;
    let mut sum_w = 0.0f64;

    let mut idx = 0usize;
    while idx < pixel_count {
        let off = idx * stride;
        let r = bytes[off] as f64;
        let g = bytes[off + 1] as f64;
        let b = bytes[off + 2] as f64;
        let max = r.max(g).max(b);
        let min = r.min(g).min(b);
        let sat = if max > 1.0 { (max - min) / max } else { 0.0 };
        let luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0;
        // Favor saturated, non-black, non-white accent pixels
        if sat > 0.2 && luma > 0.12 && luma < 0.90 {
            let w = sat * sat + 0.1;
            sum_r += r * w;
            sum_g += g * w;
            sum_b += b * w;
            sum_w += w;
        }
        idx += step;
    }

    if sum_w < 1.0 {
        return None;
    }
    Some((
        (sum_r / sum_w).round().clamp(0.0, 255.0) as u8,
        (sum_g / sum_w).round().clamp(0.0, 255.0) as u8,
        (sum_b / sum_w).round().clamp(0.0, 255.0) as u8,
    ))
}

#[cfg(target_os = "windows")]
pub fn get_wallpaper_accent_hex() -> Option<String> {
    use windows::Win32::Foundation::BOOL;
    use windows::Win32::Graphics::Dwm::DwmGetColorizationColor;
    use windows::Win32::UI::WindowsAndMessaging::{
        SystemParametersInfoW, SPI_GETDESKWALLPAPER, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
    };

    // 1. Try sampling the current wallpaper directly if it's a PNG
    let mut path_buf = [0u16; 520];
    let ok = unsafe {
        SystemParametersInfoW(
            SPI_GETDESKWALLPAPER,
            path_buf.len() as u32,
            Some(path_buf.as_mut_ptr() as *mut _),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
        .is_ok()
    };
    if ok {
        let end = path_buf.iter().position(|&c| c == 0).unwrap_or(path_buf.len());
        let wp = String::from_utf16_lossy(&path_buf[..end]);
        if wp.to_ascii_lowercase().ends_with(".png") {
            if let Some((r, g, b)) = sample_png_wallpaper(&wp) {
                return Some(rgb_to_vibrant_hex(r, g, b));
            }
        }
    }

    // 2. Fallback to Windows DWM Colorization Color (tracks JPG/Slideshow/Accent automatically!)
    let mut color: u32 = 0;
    let mut opaque = BOOL(0);
    unsafe {
        if DwmGetColorizationColor(&mut color, &mut opaque).is_ok() && color != 0 {
            let r = ((color >> 16) & 0xFF) as u8;
            let g = ((color >> 8) & 0xFF) as u8;
            let b = (color & 0xFF) as u8;
            return Some(rgb_to_vibrant_hex(r, g, b));
        }
    }
    None
}

#[cfg(not(target_os = "windows"))]
pub fn get_wallpaper_accent_hex() -> Option<String> {
    None
}
