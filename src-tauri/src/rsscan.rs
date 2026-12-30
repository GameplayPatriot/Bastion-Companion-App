//! RS scanning: the scan window.
//!
//! The player puts a frame over the HUD's signature readout once (per screen
//! size). While their seat is in Scanning and the ship is in NAV or SCM,
//! Bastion copies just that small rectangle of the screen a couple of times a
//! second and reads the digits with Windows' built-in text recognition
//! (Windows.Media.Ocr). Nothing else on screen is captured, nothing touches
//! the game's process or memory, and nothing is sent anywhere: the number goes
//! to `Engine::rs_scan`. Windows only; elsewhere these calls say so.

use pi_core::engine::Engine;
use pi_core::settings::ScanRegion;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

pub const PICK: &str = "rspick";

/// A still of one display, for picking the scan window. Only kept while the
/// picker is open.
struct Still {
    key: String,
    w: u32,
    h: u32,
    /// Top-down BGRA.
    bgra: Vec<u8>,
}

static STILL: Mutex<Option<Still>> = Mutex::new(None);

fn engine(app: &AppHandle) -> Arc<Engine> {
    app.state::<Arc<Engine>>().inner().clone()
}

/// "<display id>@<width>x<height>": a scan window belongs to one display at one size.
pub fn monitor_key(m: &tauri::Monitor) -> String {
    format!("{}@{}x{}", crate::windows::monitor_id(m), m.size().width, m.size().height)
}

/// The display to read and its saved frame. The saved name comes first; when
/// Windows has renamed the display since (\\.\DISPLAY1 can come back as
/// DISPLAY6 after sleep, a driver update or plugging in another screen), a
/// frame saved for a display of the same size is used instead, as long as only
/// one display has that size.
fn find_region(mons: &[tauri::Monitor], regions: &std::collections::BTreeMap<String, ScanRegion>) -> Option<(tauri::Monitor, ScanRegion, bool)> {
    let keys: Vec<String> = mons.iter().map(monitor_key).collect();
    let (i, k, exact) = pick_frame(&keys, regions.keys())?;
    Some((mons[i].clone(), regions[&k], exact))
}

/// Which display (by index) and which saved frame key; `true` when the names match.
fn pick_frame<'a>(displays: &[String], saved: impl Iterator<Item = &'a String> + Clone) -> Option<(usize, String, bool)> {
    if let Some(i) = displays.iter().position(|d| saved.clone().any(|k| k == d)) {
        return Some((i, displays[i].clone(), true));
    }
    let size = |k: &str| k.rsplit_once('@').map(|(_, s)| s.to_string()).unwrap_or_default();
    for (i, d) in displays.iter().enumerate() {
        let sz = size(d);
        if sz.is_empty() || displays.iter().filter(|o| size(o) == sz).count() != 1 {
            continue;
        }
        let same: Vec<&String> = saved.clone().filter(|k| size(k) == sz).collect();
        if same.len() == 1 {
            return Some((i, same[0].clone(), false));
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Screen copy and text recognition (Windows)
// ---------------------------------------------------------------------------

#[cfg(windows)]
mod win {
    use windows_sys::Win32::Graphics::Gdi::*;

    /// Copy a rectangle of the screen (virtual-screen pixels) as top-down BGRA.
    pub fn capture(x: i32, y: i32, w: u32, h: u32) -> Result<Vec<u8>, String> {
        if w == 0 || h == 0 || w > 10000 || h > 10000 {
            return Err("Bad size".into());
        }
        unsafe {
            let screen = GetDC(std::ptr::null_mut());
            if screen.is_null() {
                return Err("Couldn't read the screen".into());
            }
            let mem = CreateCompatibleDC(screen);
            let bmp = CreateCompatibleBitmap(screen, w as i32, h as i32);
            let old = SelectObject(mem, bmp as _);
            let ok = BitBlt(mem, 0, 0, w as i32, h as i32, screen, x, y, SRCCOPY | CAPTUREBLT) != 0;
            let mut out = vec![0u8; (w * h * 4) as usize];
            let mut info: BITMAPINFO = std::mem::zeroed();
            info.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
            info.bmiHeader.biWidth = w as i32;
            info.bmiHeader.biHeight = -(h as i32); // top-down
            info.bmiHeader.biPlanes = 1;
            info.bmiHeader.biBitCount = 32;
            info.bmiHeader.biCompression = BI_RGB;
            let lines = if ok { GetDIBits(mem, bmp, 0, h, out.as_mut_ptr() as _, &mut info, DIB_RGB_COLORS) } else { 0 };
            SelectObject(mem, old);
            DeleteObject(bmp as _);
            DeleteDC(mem);
            ReleaseDC(std::ptr::null_mut(), screen);
            if lines == 0 {
                return Err("Couldn't read the screen".into());
            }
            Ok(out)
        }
    }

    /// Read the text in a BGRA picture with Windows' own OCR.
    pub fn ocr(w: u32, h: u32, bgra: &[u8]) -> Result<String, String> {
        use ::windows::Graphics::Imaging::{BitmapAlphaMode, BitmapPixelFormat, SoftwareBitmap};
        use ::windows::Media::Ocr::OcrEngine;
        use ::windows::Security::Cryptography::CryptographicBuffer;
        let e = |x: ::windows::core::Error| x.message().to_string();
        // WinRT needs COM on this thread (already set up is fine).
        unsafe {
            windows_sys::Win32::System::Com::CoInitializeEx(std::ptr::null(), windows_sys::Win32::System::Com::COINIT_MULTITHREADED as u32);
        }
        let buf = CryptographicBuffer::CreateFromByteArray(bgra).map_err(e)?;
        let bmp = SoftwareBitmap::CreateCopyWithAlphaFromBuffer(&buf, BitmapPixelFormat::Bgra8, w as i32, h as i32, BitmapAlphaMode::Ignore).map_err(e)?;
        let engine = OcrEngine::TryCreateFromUserProfileLanguages().map_err(|_| "Windows text recognition isn't available. Add a language with text recognition in Windows Settings › Time & language › Language.".to_string())?;
        let res = engine.RecognizeAsync(&bmp).map_err(e)?.join().map_err(e)?;
        Ok(res.Text().map_err(e)?.to_string())
    }
}

/// Make small HUD digits easier to read: grey, dark text on light, 3× bigger.
fn prepare(w: u32, h: u32, bgra: &[u8]) -> (u32, u32, Vec<u8>) {
    let k = 3u32;
    let (nw, nh) = (w * k, h * k);
    let mut out = vec![255u8; (nw * nh * 4) as usize];
    for y in 0..nh {
        for x in 0..nw {
            let i = (((y / k) * w + (x / k)) * 4) as usize;
            let (b, g, r) = (bgra[i] as u32, bgra[i + 1] as u32, bgra[i + 2] as u32);
            let lum = (r * 3 + g * 6 + b) / 10;
            let v = 255 - lum.min(255) as u8;
            let o = ((y * nw + x) * 4) as usize;
            out[o] = v;
            out[o + 1] = v;
            out[o + 2] = v;
            out[o + 3] = 255;
        }
    }
    (nw, nh, out)
}

/// The HUD's signature number is small, coloured text on a dark, busy
/// background, which Windows' text recognition often can't read as it is.
/// Cleaner copies to try, best first: the brightest colour of each pixel
/// (the digits are the bright part), contrast stretched, dark on light,
/// enlarged smoothly to about 120 pixels tall with a white margin; the same
/// as pure black and white; and the plain 3× copy.
fn variants(w: u32, h: u32, bgra: &[u8]) -> Vec<(u32, u32, Vec<u8>)> {
    if w == 0 || h == 0 || bgra.len() < (w * h * 4) as usize {
        return vec![];
    }
    let bright: Vec<u8> = bgra.chunks_exact(4).take((w * h) as usize).map(|p| p[0].max(p[1]).max(p[2])).collect();
    // Stretch between the darkest and brightest 5%.
    let mut sorted = bright.clone();
    sorted.sort_unstable();
    let lo = sorted[sorted.len() * 5 / 100] as f32;
    let hi = (sorted[(sorted.len() * 95 / 100).min(sorted.len() - 1)] as f32).max(lo + 1.0);
    let stretched: Vec<u8> = bright.iter().map(|&v| (((v as f32 - lo) / (hi - lo)).clamp(0.0, 1.0) * 255.0) as u8).collect();
    let dark_on_light: Vec<u8> = stretched.iter().map(|v| 255 - v).collect();
    let cut = otsu(&stretched);
    let bw: Vec<u8> = stretched.iter().map(|&v| if v > cut { 0 } else { 255 }).collect();
    let k = ((120.0 / h as f32).ceil() as u32).clamp(3, 8);
    // Best first: the radar's bright bezel lines run straight through the
    // number, so take each row's usual brightness away (the lines go, the
    // digits stay), then enlarge and cut to black and white.
    let lum: Vec<f32> = bgra.chunks_exact(4).take((w * h) as usize).map(|p| p[2] as f32 * 0.3 + p[1] as f32 * 0.6 + p[0] as f32 * 0.1).collect();
    let maxc: Vec<f32> = bright.iter().map(|&v| v as f32).collect();
    let mut out = vec![lines_removed(w, h, &lum), lines_removed(w, h, &maxc)];
    out.push(big(w, h, &dark_on_light, k));
    out.push(big(w, h, &bw, k));
    out.push(prepare(w, h, bgra));
    out
}

/// Each row minus its median (horizontal HUD lines vanish), stretched,
/// enlarged smoothly, then cut at the best split: black digits on white with
/// a margin.
fn lines_removed(w: u32, h: u32, grey: &[f32]) -> (u32, u32, Vec<u8>) {
    let mut g = vec![0f32; (w * h) as usize];
    for y in 0..h as usize {
        let row = &grey[y * w as usize..(y + 1) * w as usize];
        let mut s = row.to_vec();
        s.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let med = s[s.len() / 2];
        for x in 0..w as usize {
            g[y * w as usize + x] = (row[x] - med).max(0.0);
        }
    }
    let mut s = g.clone();
    s.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let lo = s[s.len() * 5 / 100];
    let hi = s[(s.len() * 995 / 1000).min(s.len() - 1)].max(lo + 1.0);
    let stretched: Vec<u8> = g.iter().map(|&v| (((v - lo) / (hi - lo)).clamp(0.0, 1.0) * 255.0) as u8).collect();
    let k = (((60.0 / h as f32).ceil() as u32) * 2).clamp(3, 10);
    // Enlarge (text light on dark here), cut, then flip to dark on light.
    let (nw, nh, img) = big(w, h, &stretched, k);
    let grey_big: Vec<u8> = img.chunks_exact(4).map(|p| p[0]).collect();
    let pad = 16u32;
    let inner: Vec<u8> = (pad..nh - pad).flat_map(|y| (pad..nw - pad).map(move |x| (y, x))).map(|(y, x)| grey_big[(y * nw + x) as usize]).collect();
    let cut = otsu(&inner);
    let mut out = vec![255u8; (nw * nh * 4) as usize];
    for y in pad..nh - pad {
        for x in pad..nw - pad {
            let v = if grey_big[(y * nw + x) as usize] > cut { 0 } else { 255 };
            let o = ((y * nw + x) * 4) as usize;
            out[o] = v;
            out[o + 1] = v;
            out[o + 2] = v;
        }
    }
    (nw, nh, out)
}

/// The grey level that best splits text from background (Otsu's method).
fn otsu(px: &[u8]) -> u8 {
    let mut hist = [0u32; 256];
    for &v in px {
        hist[v as usize] += 1;
    }
    let total = px.len() as f64;
    let sum: f64 = hist.iter().enumerate().map(|(i, &c)| i as f64 * c as f64).sum();
    let (mut sum_b, mut w_b, mut best, mut cut) = (0.0, 0.0, 0.0, 127u8);
    for (i, &c) in hist.iter().enumerate() {
        w_b += c as f64;
        if w_b == 0.0 {
            continue;
        }
        let w_f = total - w_b;
        if w_f == 0.0 {
            break;
        }
        sum_b += i as f64 * c as f64;
        let (m_b, m_f) = (sum_b / w_b, (sum - sum_b) / w_f);
        let between = w_b * w_f * (m_b - m_f) * (m_b - m_f);
        if between > best {
            best = between;
            cut = i as u8;
        }
    }
    cut
}

/// A grey picture enlarged k times (smoothly) with a white margin, as BGRA.
fn big(w: u32, h: u32, grey: &[u8], k: u32) -> (u32, u32, Vec<u8>) {
    let pad = 16u32;
    let (sw, sh) = (w * k, h * k);
    let (nw, nh) = (sw + pad * 2, sh + pad * 2);
    let mut out = vec![255u8; (nw * nh * 4) as usize];
    let at = |x: i64, y: i64| grey[(y.clamp(0, h as i64 - 1) as u32 * w + x.clamp(0, w as i64 - 1) as u32) as usize] as f32;
    for y in 0..sh {
        let fy = (y as f32 + 0.5) / k as f32 - 0.5;
        let (y0, ty) = (fy.floor() as i64, fy - fy.floor());
        for x in 0..sw {
            let fx = (x as f32 + 0.5) / k as f32 - 0.5;
            let (x0, tx) = (fx.floor() as i64, fx - fx.floor());
            let v = at(x0, y0) * (1.0 - tx) * (1.0 - ty) + at(x0 + 1, y0) * tx * (1.0 - ty) + at(x0, y0 + 1) * (1.0 - tx) * ty + at(x0 + 1, y0 + 1) * tx * ty;
            let o = (((y + pad) * nw + x + pad) * 4) as usize;
            let v = v.round().clamp(0.0, 255.0) as u8;
            out[o] = v;
            out[o + 1] = v;
            out[o + 2] = v;
        }
    }
    (nw, nh, out)
}

/// Read the frame: what each cleaned-up copy reads as (empty ones left out).
/// All of them are read, since one copy often gets a digit another misses.
#[cfg(windows)]
fn read_pixels(w: u32, h: u32, bgra: &[u8]) -> Result<Vec<String>, String> {
    let (mut texts, mut err, mut any) = (Vec::new(), None, false);
    for (nw, nh, p) in variants(w, h, bgra) {
        match win::ocr(nw, nh, &p) {
            Ok(text) => {
                any = true;
                let t = text.trim().to_string();
                if !t.is_empty() && !texts.contains(&t) {
                    texts.push(t);
                }
            }
            Err(e) => err = err.or(Some(e)),
        }
    }
    match err {
        Some(e) if !any => Err(e),
        _ => Ok(texts),
    }
}

#[cfg(not(windows))]
fn read_pixels(w: u32, h: u32, bgra: &[u8]) -> Result<Vec<String>, String> {
    let _ = variants(w, h, bgra);
    Err("The scan window works on Windows only".into())
}

/// One frame from what its copies read: a clean known signature if any copy
/// has one; else the put-right values most copies agree on; else the first
/// plain number.
fn frame_reading(table: &pi_core::rs::Table, texts: &[String], tolerance: f64) -> Option<(pi_core::rs::Reading, String)> {
    use pi_core::rs::{resolve, Reading};
    let all: Vec<(Reading, &String)> = texts.iter().filter_map(|t| resolve(table, t, tolerance).map(|r| (r, t))).collect();
    if let Some((r, t)) = all.iter().find(|(r, _)| r.known && !r.fixed) {
        return Some((r.clone(), (*t).clone()));
    }
    let fixed: Vec<&(Reading, &String)> = all.iter().filter(|(r, _)| r.fixed).collect();
    if !fixed.is_empty() {
        let mut vals: Vec<u32> = fixed.iter().flat_map(|(r, _)| r.values.clone()).collect();
        vals.sort_unstable();
        vals.dedup();
        let n = |v: &u32| fixed.iter().filter(|(r, _)| r.values.contains(v)).count();
        let top = vals.iter().map(n).max().unwrap_or(0);
        let values: Vec<u32> = vals.into_iter().filter(|v| n(v) == top).take(6).collect();
        return Some((Reading { values, known: true, fixed: true }, fixed[0].1.clone()));
    }
    all.into_iter().next().map(|(r, t)| (r, t.clone()))
}

/// A few frames the scanner couldn't read cleanly, kept (only your scan
/// window, nothing else on screen) so a bug report can show what it saw.
const FRAMES_KEPT: usize = 6;
fn keep_frame(dir: &std::path::Path, slot: usize, w: u32, h: u32, bgra: &[u8], note: &str) {
    let dir = dir.join("rs_frames");
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let mut rgba = bgra[..(w * h * 4) as usize].to_vec();
    for px in rgba.chunks_exact_mut(4) {
        px.swap(0, 2);
        px[3] = 255;
    }
    let mut bytes = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut bytes, w, h);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let Ok(mut wr) = enc.write_header() else { return };
        if wr.write_image_data(&rgba).is_err() {
            return;
        }
    }
    let name = format!("frame-{}.png", slot + 1);
    let _ = std::fs::write(dir.join(&name), bytes);
    // An index: which frame read as what.
    let idx = dir.join("frames.txt");
    let mut lines: Vec<String> = std::fs::read_to_string(&idx).unwrap_or_default().lines().filter(|l| !l.starts_with(&format!("{name}:"))).map(String::from).collect();
    lines.push(format!("{name}: {} {}", chrono::Local::now().format("%Y-%m-%d %H:%M:%S"), note));
    lines.sort();
    let _ = std::fs::write(idx, lines.join("\n") + "\n");
}

#[cfg(windows)]
fn capture(x: i32, y: i32, w: u32, h: u32) -> Result<Vec<u8>, String> {
    win::capture(x, y, w, h)
}

#[cfg(not(windows))]
fn capture(_x: i32, _y: i32, _w: u32, _h: u32) -> Result<Vec<u8>, String> {
    Err("The scan window works on Windows only".into())
}

// ---------------------------------------------------------------------------
// Picking the scan window
// ---------------------------------------------------------------------------

fn pick_monitor(app: &AppHandle, id: &str) -> Option<tauri::Monitor> {
    let all = app.available_monitors().ok()?;
    if !id.is_empty() {
        if let Some(m) = all.iter().find(|m| crate::windows::monitor_id(m) == id) {
            return Some(m.clone());
        }
    }
    app.primary_monitor().ok().flatten().or_else(|| all.into_iter().next())
}

/// Take a still of a display and open the picker over it.
pub fn pick_start(app: &AppHandle, monitor: &str) -> Result<(), String> {
    let m = pick_monitor(app, monitor).ok_or("No display found")?;
    let (p, s) = (*m.position(), *m.size());
    let bgra = capture(p.x, p.y, s.width, s.height)?;
    *STILL.lock().unwrap() = Some(Still { key: monitor_key(&m), w: s.width, h: s.height, bgra });
    if let Some(w) = app.get_webview_window(PICK) {
        let _ = w.close();
    }
    let sc = m.scale_factor();
    WebviewWindowBuilder::new(app, PICK, WebviewUrl::App("rspick.html".into()))
        .title("Bastion – Pick the scan window")
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .position(p.x as f64 / sc, p.y as f64 / sc)
        .inner_size(s.width as f64 / sc, s.height as f64 / sc)
        .focused(true)
        .build()
        .map_err(|e| format!("Couldn't open the picker: {e}"))?;
    Ok(())
}

/// The still as a PNG data URL, its size, and the scan window saved for it.
pub fn pick_image(app: &AppHandle) -> Result<serde_json::Value, String> {
    let g = STILL.lock().unwrap();
    let st = g.as_ref().ok_or("The picture is gone: open the picker again")?;
    let mut rgba = st.bgra.clone();
    for px in rgba.chunks_exact_mut(4) {
        px.swap(0, 2);
        px[3] = 255;
    }
    let mut png_bytes = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut png_bytes, st.w, st.h);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        enc.set_compression(png::Compression::Fast);
        let mut wr = enc.write_header().map_err(|e| e.to_string())?;
        wr.write_image_data(&rgba).map_err(|e| e.to_string())?;
    }
    use base64::Engine as _;
    let url = format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(&png_bytes));
    let saved = engine(app).settings().rs_scan.regions.get(&st.key).copied();
    Ok(serde_json::json!({ "url": url, "w": st.w, "h": st.h, "region": saved }))
}

fn crop(st: &Still, r: &ScanRegion) -> Option<(u32, u32, Vec<u8>)> {
    let (x, y) = (r.x.max(0) as u32, r.y.max(0) as u32);
    if x >= st.w || y >= st.h {
        return None;
    }
    let (w, h) = (r.w.min(st.w - x), r.h.min(st.h - y));
    let mut out = Vec::with_capacity((w * h * 4) as usize);
    for row in y..y + h {
        let a = ((row * st.w + x) * 4) as usize;
        out.extend_from_slice(&st.bgra[a..a + (w * 4) as usize]);
    }
    Some((w, h, out))
}

/// What Bastion reads in a frame on the still (the picker's live preview).
pub fn pick_read(region: ScanRegion) -> serde_json::Value {
    let g = STILL.lock().unwrap();
    let Some(st) = g.as_ref() else { return serde_json::json!({ "error": "No picture" }) };
    let Some((w, h, px)) = crop(st, &region) else { return serde_json::json!({ "error": "The frame is off the screen" }) };
    drop(g);
    match read_pixels(w, h, &px) {
        Ok(texts) => {
            // The copy that gives a number, else what they all read.
            let hit = texts.iter().find_map(|t| pi_core::rs::digits(t).map(|v| (t.clone(), v)));
            match hit {
                Some((t, v)) => serde_json::json!({ "text": t, "value": v }),
                None => serde_json::json!({ "text": texts.join(" | "), "value": null }),
            }
        }
        Err(e) => serde_json::json!({ "error": e }),
    }
}

/// Save the frame for this display and size, and close the picker.
pub fn pick_save(app: &AppHandle, region: ScanRegion) -> Result<(), String> {
    let key = STILL.lock().unwrap().take().map(|s| s.key).ok_or("The picture is gone: open the picker again")?;
    let e = engine(app);
    let mut s = e.settings();
    s.rs_scan.regions.insert(key, region);
    s.rs_scan.read_screen = true;
    e.save_settings(s).map_err(|e| e.to_string())?;
    let _ = app.emit("rs-region-saved", ());
    if let Some(w) = app.get_webview_window(PICK) {
        let _ = w.close();
    }
    Ok(())
}

pub fn pick_cancel(app: &AppHandle) {
    *STILL.lock().unwrap() = None;
    if let Some(w) = app.get_webview_window(PICK) {
        let _ = w.close();
    }
}

// ---------------------------------------------------------------------------
// Reading while you scan
// ---------------------------------------------------------------------------

/// Runs for the life of the app: twice a second, and only while scanning in
/// NAV or SCM with the scan window on, read the saved frame.
pub fn start(app: AppHandle) {
    std::thread::Builder::new()
        .name("rs-scan".into())
        .spawn(move || {
            let (mut last_sent, mut sent_at) = (None::<u32>, std::time::Instant::now());
            // Recent readings (last few seconds), to vote: text recognition misreads now and then.
            let mut votes: std::collections::VecDeque<(std::time::Instant, pi_core::rs::Reading)> = std::collections::VecDeque::new();
            let (mut kept_slot, mut kept_at) = (0usize, None::<std::time::Instant>);
            // The signature values, reloaded every few seconds while scanning (a refresh can add more).
            let mut table: Option<(std::time::Instant, pi_core::rs::Table)> = None;
            let (mut scanning_since, mut read_any, mut warned) = (None::<std::time::Instant>, false, false);
            let mut seen_this: Option<Vec<String>> = None;
            let mut off_noted = false;
            loop {
                std::thread::sleep(std::time::Duration::from_millis(500));
                let e = engine(&app);
                let rs = e.settings().rs_scan;
                let scanning = e.rs_scanning();
                // Scanning with reading off or no frame picked: say so once, for bug reports.
                if scanning && (!rs.read_screen || rs.regions.is_empty()) && !off_noted {
                    off_noted = true;
                    pi_core::applog::info(if rs.read_screen { "RS scan: scanning, but no scan window is picked yet" } else { "RS scan: scanning, but \"Read the scan window\" is off in Settings › Mining" });
                }
                if !scanning {
                    off_noted = false;
                }
                if !rs.read_screen || rs.regions.is_empty() || !scanning {
                    if scanning_since.is_some() && seen_this.is_some() {
                        pi_core::applog::info(if read_any { "RS scan: stopped scanning" } else { "RS scan: stopped scanning; no number read this time" });
                    }
                    scanning_since = None;
                    seen_this = None;
                    votes.clear();
                    continue;
                }
                if scanning_since.is_none() {
                    // Scanning started: make sure the signature values are there
                    // (new places, and where you are now). Fresh ones are skipped.
                    let e2 = e.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Err(err) = e2.rs_refresh(false).await {
                            pi_core::applog::warn(&format!("RS signatures: {err}"));
                        }
                    });
                }
                let since = *scanning_since.get_or_insert_with(|| {
                    read_any = false;
                    warned = false;
                    std::time::Instant::now()
                });
                // The display whose size has a saved frame.
                let Ok(mons) = app.available_monitors() else { continue };
                let Some((m, r, exact)) = find_region(&mons, &rs.regions) else {
                    if !warned && since.elapsed().as_secs() > 20 {
                        warned = true;
                        let have: Vec<String> = mons.iter().map(monitor_key).collect();
                        let saved: Vec<&String> = rs.regions.keys().collect();
                        pi_core::applog::info(&format!("RS scan: no saved frame fits these displays {have:?} (saved for {saved:?})"));
                        e.rs_unreadable();
                    }
                    continue;
                };
                if seen_this.is_none() {
                    pi_core::applog::info(&format!("RS scan: scanning; reading {} ({}×{} at {},{}){}", monitor_key(&m), r.w, r.h, r.x, r.y,
                        if exact { "" } else { ", a frame saved under another name for this size" }));
                    seen_this = Some(Vec::new());
                }
                let p = *m.position();
                let px = capture(p.x + r.x, p.y + r.y, r.w, r.h);
                let read = px.as_ref().map_err(|e| e.clone()).and_then(|px| read_pixels(r.w, r.h, px));
                if table.as_ref().is_none_or(|(at, _)| at.elapsed().as_secs() > 10) {
                    table = Some((std::time::Instant::now(), e.rs_signatures()));
                }
                let empty = pi_core::rs::Table::default();
                let t = table.as_ref().map(|(_, t)| t).unwrap_or(&empty);
                // Misread digits (1 for 7, "0,s70" for 3,570…) are put right when that makes a known signature.
                let frame = read.as_ref().ok().and_then(|texts| frame_reading(t, texts, rs.tolerance));
                let shown_text = |texts: &Vec<String>| texts.join(" | ").chars().take(120).collect::<String>();
                if let (Some((rd, text)), Some(list)) = (frame.as_ref(), seen_this.as_mut()) {
                    let what = format!("read {:?}", rd.values);
                    if list.len() < 12 && !list.contains(&what) {
                        let how = if rd.known && rd.fixed { ", could be these known signatures" } else if rd.known { ", a known signature" } else { "" };
                        let vals = rd.values.iter().map(|v| v.to_string()).collect::<Vec<_>>().join(" or ");
                        pi_core::applog::info(&format!("RS scan: read {vals}{how} (from {:?})", text.chars().take(40).collect::<String>()));
                        list.push(what);
                    }
                }
                // What it read when that wasn't a number: the first few of each scan go to
                // the log (only the text in your frame), so a bug report shows why.
                if frame.is_none() {
                    if let Some(list) = seen_this.as_mut() {
                        if list.len() < 8 {
                            let what = match &read { Ok(t) => format!("text {:?}", shown_text(t)), Err(err) => format!("error {err}") };
                            if !list.contains(&what) {
                                pi_core::applog::info(&format!("RS scan: no number in the frame: {what}"));
                                list.push(what);
                            }
                        }
                    }
                }
                // Keep a picture of a frame that wasn't read cleanly, now and then.
                let clean = frame.as_ref().is_some_and(|(rd, _)| rd.known && !rd.fixed);
                if !clean && kept_at.is_none_or(|at: std::time::Instant| at.elapsed().as_secs() >= 3) {
                    if let (Ok(px), Ok(texts)) = (px.as_ref(), read.as_ref()) {
                        let note = match &frame { Some((rd, _)) => format!("read {:?} from {:?}", rd.values, shown_text(texts)), None => format!("no number: {:?}", shown_text(texts)) };
                        keep_frame(&e.data_dir(), kept_slot, r.w, r.h, px, &note);
                        kept_slot = (kept_slot + 1) % FRAMES_KEPT;
                        kept_at = Some(std::time::Instant::now());
                    }
                }
                match frame {
                    Some((rd, _)) => {
                        read_any = true;
                        let now = std::time::Instant::now();
                        votes.push_back((now, rd));
                        while votes.front().is_some_and(|(t, _)| now.duration_since(*t).as_millis() > 4000) {
                            votes.pop_front();
                        }
                        // How sure before showing it: a known signature read cleanly, at once; one
                        // put right, in two frames (more than any other); anything else, three.
                        let frames: Vec<pi_core::rs::Reading> = votes.iter().map(|(_, r)| r.clone()).collect();
                        if let Some((v, _)) = pi_core::rs::agree(&frames) {
                            if last_sent != Some(v) || sent_at.elapsed().as_secs() > 30 {
                                last_sent = Some(v);
                                sent_at = now;
                                e.rs_scan(v, "screen");
                            }
                        }
                    }
                    None => {
                        if !read_any && !warned && since.elapsed().as_secs() > 45 {
                            warned = true;
                            e.rs_unreadable();
                        }
                    }
                }
            }
        })
        .ok();
}

#[cfg(test)]
mod tests {
    #[test]
    fn renamed_display_still_finds_its_frame() {
        let k = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let saved = k(&["\\\\.\\DISPLAY6@2560x1440"]);
        // Same name: that one.
        assert_eq!(super::pick_frame(&k(&["\\\\.\\DISPLAY2@1920x1080", "\\\\.\\DISPLAY6@2560x1440"]), saved.iter()), Some((1, saved[0].clone(), true)));
        // Windows renamed it: the one display of that size.
        assert_eq!(super::pick_frame(&k(&["\\\\.\\DISPLAY1@2560x1440", "\\\\.\\DISPLAY2@1920x1080"]), saved.iter()), Some((0, saved[0].clone(), false)));
        // Two displays of that size: can't tell which, so none.
        assert_eq!(super::pick_frame(&k(&["\\\\.\\DISPLAY1@2560x1440", "\\\\.\\DISPLAY3@2560x1440"]), saved.iter()), None);
        // No display of that size.
        assert_eq!(super::pick_frame(&k(&["\\\\.\\DISPLAY1@1920x1080"]), saved.iter()), None);
    }

    #[test]
    fn makes_text_dark_on_light_and_bigger() {
        let px = [255u8, 255, 255, 255, 0, 0, 0, 255]; // a white and a black pixel
        let (w, h, out) = super::prepare(2, 1, &px);
        assert_eq!((w, h), (6, 3));
        assert_eq!(out[0], 0, "white text turns black");
        assert_eq!(out[3 * 4], 255, "black background turns white");
    }

    #[test]
    fn cleaner_copies_are_big_dark_on_light_with_a_margin() {
        // A 10×4 frame: dark brown background, one bright orange column of "text".
        let (w, h) = (10u32, 4u32);
        let mut px = Vec::new();
        for _y in 0..h {
            for x in 0..w {
                if x == 5 { px.extend_from_slice(&[40, 160, 240, 255]) } else { px.extend_from_slice(&[10, 25, 40, 255]) }
            }
        }
        let v = super::variants(w, h, &px);
        assert_eq!(v.len(), 5);
        let (nw, nh, img) = &v[2];
        let k = 8; // 120 / 4 rounds up past 8
        assert_eq!((*nw, *nh), (w * k + 32, h * k + 32));
        assert_eq!(img[0], 255, "white margin");
        let mid = |x: u32, y: u32| img[((y * nw + x) * 4) as usize];
        assert!(mid(16 + 5 * k + k / 2, 16 + 2 * k) < 60, "bright text turns dark");
        assert!(mid(16 + k / 2, 16 + 2 * k) > 200, "dark background turns light");
        assert!(super::otsu(&[0, 0, 0, 255, 255]) < 255);
    }

    #[test]
    fn horizontal_hud_lines_go_and_the_digits_stay() {
        // 12×6: rows 1 and 4 are bright bezel lines across the whole frame;
        // a short bright "digit" stroke sits in column 6, rows 1 to 4.
        let (w, h) = (12u32, 6u32);
        let mut g = vec![20f32; (w * h) as usize];
        for x in 0..w as usize { g[w as usize + x] = 170.0; g[4 * w as usize + x] = 170.0; }
        for y in 1..5usize { g[y * w as usize + 6] = 250.0; }
        let (nw, _nh, img) = super::lines_removed(w, h, &g);
        let k = 10; // (60/6) × 2, at most 10
        let px = |x: u32, y: u32| img[((y * nw + x) * 4) as usize];
        assert_eq!(px(16 + 6 * k + k / 2, 16 + k + k / 2), 0, "the digit, even on the line, is black");
        assert_eq!(px(16 + 2 * k + k / 2, 16 + k + k / 2), 255, "the line beside it is gone");
        assert_eq!(px(0, 0), 255, "white margin");
    }
}
