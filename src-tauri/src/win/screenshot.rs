//! Pure Win32 GDI Screenshot Capture + Clipboard DIB Copy + PNG Save (Lightshot-style).
//! 100% User-Mode, Zero hooks, Zero DLL injection, Anti-Cheat safe.

use std::sync::{Mutex, OnceLock};

static LATEST_CAPTURE: OnceLock<Mutex<String>> = OnceLock::new();

pub fn store_latest_capture(data_url: String) {
    let lock = LATEST_CAPTURE.get_or_init(|| Mutex::new(String::new()));
    if let Ok(mut guard) = lock.lock() {
        *guard = data_url;
    }
}

pub fn get_latest_capture() -> String {
    let lock = LATEST_CAPTURE.get_or_init(|| Mutex::new(String::new()));
    lock.lock().map(|g| g.clone()).unwrap_or_default()
}

pub fn clear_latest_capture() {
    let lock = LATEST_CAPTURE.get_or_init(|| Mutex::new(String::new()));
    if let Ok(mut guard) = lock.lock() {
        guard.clear();
        guard.shrink_to_fit();
    }
}

/// Fast ~0.3ms average perceived luminance (0..255) of a screen region using Win32 GDI StretchBlt.
/// Used by the Desktop Wallpaper Clock to auto-adapt text contrast (dark ink on bright wallpaper, light ink on dark wallpaper).
#[cfg(target_os = "windows")]
pub fn sample_region_luminance(x: i32, y: i32, w: i32, h: i32) -> u8 {
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
        ReleaseDC, SelectObject, SetStretchBltMode, StretchBlt, BITMAPINFO, BITMAPINFOHEADER,
        BI_RGB, DIB_RGB_COLORS, HALFTONE, HGDIOBJ, SRCCOPY,
    };

    if w <= 0 || h <= 0 {
        return 40;
    }
    const SW: i32 = 16;
    const SH: i32 = 16;

    unsafe {
        let screen_dc = GetDC(None);
        let mem_dc = CreateCompatibleDC(screen_dc);
        let hbm = CreateCompatibleBitmap(screen_dc, SW, SH);
        if hbm.0.is_null() {
            let _ = DeleteDC(mem_dc);
            let _ = ReleaseDC(None, screen_dc);
            return 40;
        }
        let old = SelectObject(mem_dc, HGDIOBJ(hbm.0));
        let _ = SetStretchBltMode(mem_dc, HALFTONE);
        let ok = StretchBlt(mem_dc, 0, 0, SW, SH, screen_dc, x, y, w, h, SRCCOPY).as_bool();
        let _ = SelectObject(mem_dc, old);

        let mut bi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: SW,
                biHeight: -SH,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut buf = [0u8; (SW * SH * 4) as usize];
        let lines = if ok {
            GetDIBits(
                mem_dc,
                hbm,
                0,
                SH as u32,
                Some(buf.as_mut_ptr() as *mut _),
                &mut bi,
                DIB_RGB_COLORS,
            )
        } else {
            0
        };
        let _ = DeleteObject(HGDIOBJ(hbm.0));
        let _ = DeleteDC(mem_dc);
        let _ = ReleaseDC(None, screen_dc);

        if lines <= 0 {
            return 40;
        }
        let mut sum_r = 0.0f64;
        let mut sum_g = 0.0f64;
        let mut sum_b = 0.0f64;
        let mut sum = 0.0f64;
        let count = (SW * SH) as f64;
        for px in buf.chunks_exact(4) {
            let b = px[0] as f64;
            let g = px[1] as f64;
            let r = px[2] as f64;
            sum_r += r;
            sum_g += g;
            sum_b += b;
            sum += 0.299 * r + 0.587 * g + 0.114 * b;
        }
        let _ = (sum_r, sum_g, sum_b);
        (sum / count).round().clamp(0.0, 255.0) as u8
    }
}

#[cfg(target_os = "windows")]
pub fn sample_region_color(x: i32, y: i32, w: i32, h: i32) -> (u8, u8, u8, u8) {
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
        ReleaseDC, SelectObject, SetStretchBltMode, StretchBlt, BITMAPINFO, BITMAPINFOHEADER,
        BI_RGB, DIB_RGB_COLORS, HALFTONE, HGDIOBJ, SRCCOPY,
    };

    if w <= 0 || h <= 0 {
        return (18, 22, 32, 22);
    }
    const SW: i32 = 16;
    const SH: i32 = 16;

    unsafe {
        let screen_dc = GetDC(None);
        let mem_dc = CreateCompatibleDC(screen_dc);
        let hbm = CreateCompatibleBitmap(screen_dc, SW, SH);
        if hbm.0.is_null() {
            let _ = DeleteDC(mem_dc);
            let _ = ReleaseDC(None, screen_dc);
            return (18, 22, 32, 22);
        }
        let old = SelectObject(mem_dc, HGDIOBJ(hbm.0));
        let _ = SetStretchBltMode(mem_dc, HALFTONE);
        let ok = StretchBlt(mem_dc, 0, 0, SW, SH, screen_dc, x, y, w, h, SRCCOPY).as_bool();
        let _ = SelectObject(mem_dc, old);

        let mut bi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: SW,
                biHeight: -SH,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut buf = [0u8; (SW * SH * 4) as usize];
        let lines = if ok {
            GetDIBits(
                mem_dc,
                hbm,
                0,
                SH as u32,
                Some(buf.as_mut_ptr() as *mut _),
                &mut bi,
                DIB_RGB_COLORS,
            )
        } else {
            0
        };
        let _ = DeleteObject(HGDIOBJ(hbm.0));
        let _ = DeleteDC(mem_dc);
        let _ = ReleaseDC(None, screen_dc);

        if lines <= 0 {
            return (18, 22, 32, 22);
        }
        let mut sum_r = 0.0f64;
        let mut sum_g = 0.0f64;
        let mut sum_b = 0.0f64;
        let mut sum_l = 0.0f64;
        let count = (SW * SH) as f64;
        for px in buf.chunks_exact(4) {
            let b = px[0] as f64;
            let g = px[1] as f64;
            let r = px[2] as f64;
            sum_r += r;
            sum_g += g;
            sum_b += b;
            sum_l += 0.299 * r + 0.587 * g + 0.114 * b;
        }
        (
            (sum_r / count).round().clamp(0.0, 255.0) as u8,
            (sum_g / count).round().clamp(0.0, 255.0) as u8,
            (sum_b / count).round().clamp(0.0, 255.0) as u8,
            (sum_l / count).round().clamp(0.0, 255.0) as u8,
        )
    }
}

#[cfg(not(target_os = "windows"))]
pub fn sample_region_color(_x: i32, _y: i32, _w: i32, _h: i32) -> (u8, u8, u8, u8) {
    (18, 22, 32, 22)
}

#[cfg(not(target_os = "windows"))]
pub fn sample_region_luminance(_x: i32, _y: i32, _w: i32, _h: i32) -> u8 {
    40
}

#[cfg(target_os = "windows")]
pub fn capture_monitor_png_data_url(x: i32, y: i32, w: i32, h: i32) -> Result<String, String> {
    use base64::Engine;
    use windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
        GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT,
        DIB_RGB_COLORS, HGDIOBJ, ROP_CODE, SRCCOPY,
    };

    if w <= 0 || h <= 0 {
        return Err("Invalid monitor dimensions".into());
    }

    unsafe {
        let screen_dc = GetDC(None);
        let mem_dc = CreateCompatibleDC(screen_dc);
        let hbm = CreateCompatibleBitmap(screen_dc, w, h);
        if hbm.0.is_null() {
            let _ = DeleteDC(mem_dc);
            let _ = ReleaseDC(None, screen_dc);
            return Err("CreateCompatibleBitmap failed".into());
        }
        let old = SelectObject(mem_dc, HGDIOBJ(hbm.0));
        let blt_ok = BitBlt(
            mem_dc,
            0,
            0,
            w,
            h,
            screen_dc,
            x,
            y,
            ROP_CODE(SRCCOPY.0 | CAPTUREBLT.0),
        )
        .is_ok();
        let _ = SelectObject(mem_dc, old);

        let mut bi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h, // top-down
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };

        let mut pixels = vec![0u8; (w as usize) * (h as usize) * 4];
        let lines = if blt_ok {
            GetDIBits(
                mem_dc,
                hbm,
                0,
                h as u32,
                Some(pixels.as_mut_ptr() as *mut _),
                &mut bi,
                DIB_RGB_COLORS,
            )
        } else {
            0
        };

        let _ = DeleteObject(HGDIOBJ(hbm.0));
        let _ = DeleteDC(mem_dc);
        let _ = ReleaseDC(None, screen_dc);

        if lines <= 0 {
            return Err("GetDIBits failed".into());
        }

        // Convert BGRA -> RGBA with opaque alpha
        for px in pixels.chunks_exact_mut(4) {
            px.swap(0, 2);
            px[3] = 255;
        }

        let mut png_bytes = Vec::with_capacity(pixels.len() / 3);
        {
            let mut enc = png::Encoder::new(&mut png_bytes, w as u32, h as u32);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            enc.set_compression(png::Compression::Fast);
            let mut writer = enc.write_header().map_err(|e| e.to_string())?;
            writer.write_image_data(&pixels).map_err(|e| e.to_string())?;
        }
        let b64 = base64::engine::general_purpose::STANDARD.encode(&png_bytes);
        Ok(format!("data:image/png;base64,{b64}"))
    }
}

/// Writes RGBA image bytes directly into the Windows Clipboard as CF_DIB (instant Ctrl+V in Zalo/Discord/etc.).
#[cfg(target_os = "windows")]
pub fn copy_rgba_to_clipboard(width: u32, height: u32, rgba: &[u8]) -> Result<(), String> {
    use windows::Win32::Foundation::{GlobalFree, HANDLE};
    use windows::Win32::Graphics::Gdi::{BITMAPINFOHEADER, BI_RGB};
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
    };
    use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};

    const CF_DIB: u32 = 8;
    let expected = (width as usize) * (height as usize) * 4;
    if width == 0 || height == 0 || rgba.len() < expected {
        return Err("Invalid RGBA buffer".into());
    }

    let hdr_size = std::mem::size_of::<BITMAPINFOHEADER>();
    let total_size = hdr_size + expected;

    unsafe {
        let hmem = GlobalAlloc(GMEM_MOVEABLE, total_size).map_err(|e| e.to_string())?;
        let ptr = GlobalLock(hmem) as *mut u8;
        if ptr.is_null() {
            let _ = GlobalFree(hmem);
            return Err("GlobalLock failed".into());
        }

        let hdr = BITMAPINFOHEADER {
            biSize: hdr_size as u32,
            biWidth: width as i32,
            biHeight: height as i32, // bottom-up DIB for maximum compatibility (Zalo, Discord, Paint, Word)
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            biSizeImage: expected as u32,
            ..Default::default()
        };
        std::ptr::copy_nonoverlapping(&hdr as *const _ as *const u8, ptr, hdr_size);

        let dst = std::slice::from_raw_parts_mut(ptr.add(hdr_size), expected);
        let row_bytes = (width as usize) * 4;
        for row in 0..(height as usize) {
            let src_row = (height as usize - 1 - row) * row_bytes;
            let dst_row = row * row_bytes;
            for x in 0..(width as usize) {
                let si = src_row + x * 4;
                let di = dst_row + x * 4;
                dst[di] = rgba[si + 2];     // B
                dst[di + 1] = rgba[si + 1]; // G
                dst[di + 2] = rgba[si];     // R
                dst[di + 3] = rgba[si + 3]; // A
            }
        }
        let _ = GlobalUnlock(hmem);

        if OpenClipboard(None).is_err() {
            let _ = GlobalFree(hmem);
            return Err("OpenClipboard failed".into());
        }
        let _ = EmptyClipboard();
        if SetClipboardData(CF_DIB, HANDLE(hmem.0)).is_err() {
            let _ = CloseClipboard();
            let _ = GlobalFree(hmem);
            return Err("SetClipboardData failed".into());
        }
        let _ = CloseClipboard();
    }
    Ok(())
}

pub fn save_screenshot_png(png_bytes: &[u8]) -> Result<String, String> {
    let base = std::env::var("USERPROFILE").unwrap_or_else(|_| ".".to_string());
    let dir = std::path::PathBuf::from(base).join("Pictures").join("Screenshots");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let path = dir.join(format!("antiSky_{ts}.png"));
    std::fs::write(&path, png_bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[cfg(not(target_os = "windows"))]
pub fn capture_monitor_png_data_url(_x: i32, _y: i32, _w: i32, _h: i32) -> Result<String, String> {
    Err("Unsupported OS".into())
}

#[cfg(not(target_os = "windows"))]
pub fn copy_rgba_to_clipboard(_width: u32, _height: u32, _rgba: &[u8]) -> Result<(), String> {
    Ok(())
}
