//! Tray icon, global hotkeys, the touch screen, ring dock and overlay windows, and what the X button does.

use pi_core::Engine;
use std::sync::Arc;
use tauri::menu::MenuBuilder;
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

pub const REPORT: &str = "report";
pub const OVERLAY: &str = "overlay";
pub const TOUCH: &str = "touch";
pub const DOCK: &str = "dock";

/// Hidden with the overlay hotkey (until pressed again).
static OVERLAY_HIDDEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Last heartbeat from the overlay page (seconds since 1970), and when it was
/// last shown. A page that stops answering while shown is reloaded.
static OVERLAY_PING: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);
static OVERLAY_SHOWN_AT: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);
/// Set while the overlay window is being made, so two ticks don't both make one.
static OVERLAY_MAKING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// The overlay page stops answering for this long while shown: reload it.
const OVERLAY_STALE_SECS: i64 = 30;

fn now_secs() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// The overlay page says it's alive (every few seconds while it's shown).
pub fn overlay_ping() {
    OVERLAY_PING.store(now_secs(), std::sync::atomic::Ordering::Relaxed);
}

/// Make the overlay window if the overlay is on and there isn't one yet. It's
/// made once and then only shown or hidden: turning the overlay off hides it
/// (closing and remaking it raced when switched off and on quickly, and the
/// new window could vanish). It covers the main screen, lets every click
/// through to the game and never takes focus.
pub fn sync_overlay(app: &AppHandle) -> Result<(), String> {
    use std::sync::atomic::Ordering::SeqCst;
    let on = engine(app).settings().overlay.on;
    if !on || app.get_webview_window(OVERLAY).is_some() {
        overlay_tick(app);
        return Ok(());
    }
    if OVERLAY_MAKING.swap(true, SeqCst) {
        return Ok(());
    }
    let made = WebviewWindowBuilder::new(app, OVERLAY, WebviewUrl::App("overlay.html".into()))
        .title("Bastion overlay")
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .build();
    OVERLAY_MAKING.store(false, SeqCst);
    let w = made.map_err(|e| {
        let m = format!("Couldn't open the overlay: {e}");
        pi_core::applog::error(&m);
        m
    })?;
    place_overlay(&w);
    let _ = w.set_focusable(false);
    let _ = w.set_ignore_cursor_events(true);
    crate::icon::apply(app);
    pi_core::applog::info("Overlay on");
    overlay_tick(app);
    Ok(())
}

fn place_overlay(w: &tauri::WebviewWindow) {
    if let Ok(Some(m)) = w.primary_monitor() {
        let _ = w.set_position(*m.position());
        let _ = w.set_size(*m.size());
    }
}

/// Show the overlay only when it's on, not hidden with the hotkey and (if
/// asked) while Star Citizen is the window in front. Runs every second. Also
/// remakes a missing window and reloads a page that has stopped answering.
pub fn overlay_tick(app: &AppHandle) {
    use std::sync::atomic::Ordering::Relaxed;
    let s = engine(app).settings().overlay;
    let Some(w) = app.get_webview_window(OVERLAY) else {
        if s.on && !OVERLAY_MAKING.load(Relaxed) {
            pi_core::applog::warn("Overlay window was missing; opening it again");
            let _ = sync_overlay(app);
        }
        return;
    };
    let show = s.on && !OVERLAY_HIDDEN.load(Relaxed) && (!s.game_front_only || game_in_front());
    let visible = w.is_visible().unwrap_or(false);
    if show && !visible {
        place_overlay(&w);
        let _ = w.show();
        let _ = w.set_always_on_top(true);
        let _ = w.set_ignore_cursor_events(true);
        OVERLAY_SHOWN_AT.store(now_secs(), Relaxed);
        // Catch up on anything missed while hidden (settings, session, place).
        let _ = app.emit_to(tauri::EventTarget::webview_window(OVERLAY), "core", serde_json::json!({ "kind": "resync" }));
    } else if !show && visible {
        let _ = w.hide();
    } else if show && visible {
        // Shown, but the page hasn't said it's alive for a while: reload it.
        let now = now_secs();
        let since = OVERLAY_PING.load(Relaxed).max(OVERLAY_SHOWN_AT.load(Relaxed));
        if since > 0 && now - since > OVERLAY_STALE_SECS {
            pi_core::applog::warn("Overlay stopped updating; reloading it");
            OVERLAY_SHOWN_AT.store(now, Relaxed);
            let _ = w.reload();
        }
    }
}

pub fn toggle_overlay_hidden(app: &AppHandle) {
    let was = OVERLAY_HIDDEN.fetch_xor(true, std::sync::atomic::Ordering::Relaxed);
    pi_core::applog::info(if was { "Overlay shown (hotkey)" } else { "Overlay hidden (hotkey)" });
    overlay_tick(app);
}

/// Is StarCitizen.exe the program in front? Reads only the foreground
/// window's process name, as Task Manager does.
#[cfg(windows)]
pub fn game_in_front() -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_null() {
            return false;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 {
            return false;
        }
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return false;
        }
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len) != 0;
        CloseHandle(h);
        ok && String::from_utf16_lossy(&buf[..len as usize]).to_ascii_lowercase().ends_with("\\starcitizen.exe")
    }
}

#[cfg(not(windows))]
pub fn game_in_front() -> bool {
    true
}

/// Seconds since the last key press or mouse movement anywhere on the PC.
/// Windows keeps this one number (GetLastInputInfo); it never says which key,
/// and nothing is hooked into the keyboard, the mouse or the game.
#[cfg(windows)]
pub fn idle_seconds() -> Option<u64> {
    use windows_sys::Win32::System::SystemInformation::GetTickCount;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    unsafe {
        let mut li = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
        if GetLastInputInfo(&mut li) == 0 {
            return None;
        }
        Some((GetTickCount().wrapping_sub(li.dwTime) / 1000) as u64)
    }
}

#[cfg(not(windows))]
pub fn idle_seconds() -> Option<u64> {
    None
}

/// AFK warning, every few seconds: the engine decides; a warning it can't put
/// on the overlay (alt-tabbed, or the overlay is off) becomes a Windows notification.
pub fn afk_tick(app: &AppHandle) {
    let Some(text) = engine(app).afk_tick(game_in_front(), idle_seconds()) else { return };
    use tauri_plugin_notification::NotificationExt;
    let title = pi_core::i18n::tr(engine(app).lang(), "Bastion: AFK warning", None);
    if let Err(e) = app.notification().builder().title(title).body(text).show() {
        pi_core::applog::warn(&format!("AFK notification couldn't show: {e}"));
    }
}

pub fn engine(app: &AppHandle) -> Arc<Engine> {
    app.state::<Arc<Engine>>().inner().clone()
}

pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

// ---------------------------------------------------------------------------
// Report a bug: its own window, so the player can click back to Bastion (or
// the game) to check something without losing what they've typed.
// ---------------------------------------------------------------------------
pub fn open_report(app: &AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(REPORT) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    WebviewWindowBuilder::new(app, REPORT, WebviewUrl::App("report.html".into()))
        .title("Bastion – Report a bug")
        .inner_size(1060.0, 780.0)
        .min_inner_size(720.0, 520.0)
        .resizable(true)
        .center()
        .build()
        .map_err(|e| {
            let m = format!("Couldn't open the bug report window: {e}");
            pi_core::applog::error(&m);
            m
        })?;
    crate::icon::apply(app);
    Ok(())
}

// ---------------------------------------------------------------------------
// Touch screen: a borderless, full-screen dashboard on the display the player
// picked. It never takes focus from the game, so tapping it doesn't pull the
// keyboard away from Star Citizen.
// ---------------------------------------------------------------------------

#[derive(serde::Serialize)]
pub struct MonitorInfo {
    pub id: String,
    pub label: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale: f64,
    pub primary: bool,
    /// Bastion's main window is on this display.
    pub main_here: bool,
}

pub(crate) fn monitor_id(m: &tauri::Monitor) -> String {
    let (p, s) = (m.position(), m.size());
    m.name().cloned().unwrap_or_else(|| format!("{}x{}@{},{}", s.width, s.height, p.x, p.y))
}

pub fn monitors(app: &AppHandle) -> Vec<MonitorInfo> {
    let Ok(list) = app.available_monitors() else { return vec![] };
    let at = |m: &tauri::Monitor| (m.position().x, m.position().y);
    let primary = app.primary_monitor().ok().flatten().map(|m| at(&m));
    let main = app.get_webview_window("main").and_then(|w| w.current_monitor().ok().flatten()).map(|m| at(&m));
    list.iter()
        .enumerate()
        .map(|(i, m)| MonitorInfo {
            id: monitor_id(m),
            label: format!("Display {}", i + 1),
            x: m.position().x,
            y: m.position().y,
            width: m.size().width,
            height: m.size().height,
            scale: m.scale_factor(),
            primary: primary == Some(at(m)),
            main_here: main == Some(at(m)),
        })
        .collect()
}

/// The display picked for the touch screen: by name, else by size.
fn touch_monitor(app: &AppHandle) -> Option<tauri::Monitor> {
    let t = engine(app).settings().touch;
    if t.monitor.is_empty() {
        return None;
    }
    let list = app.available_monitors().ok()?;
    list.iter()
        .find(|m| monitor_id(m) == t.monitor)
        .or_else(|| list.iter().find(|m| !t.monitor_size.is_empty() && format!("{}x{}", m.size().width, m.size().height) == t.monitor_size))
        .cloned()
}

fn place_touch(w: &tauri::WebviewWindow, m: &tauri::Monitor) {
    let (p, s) = (*m.position(), *m.size());
    // No drop shadow: on a borderless window Windows draws it in an invisible
    // ~8 px border, which moved the window off the display's edge.
    let _ = w.set_shadow(false);
    // Move first (the window may change scale on the new display), then size,
    // then move and size again so the display's own scale is the one used.
    let _ = w.set_position(tauri::PhysicalPosition::new(p.x, p.y));
    let _ = w.set_size(tauri::PhysicalSize::new(s.width, s.height));
    let _ = w.set_position(tauri::PhysicalPosition::new(p.x, p.y));
    let _ = w.set_size(tauri::PhysicalSize::new(s.width, s.height));
}

pub fn touch_open(app: &AppHandle) -> bool {
    app.get_webview_window(TOUCH).map(|w| w.is_visible().unwrap_or(false)).unwrap_or(false)
}

fn emit_touch(app: &AppHandle, open: bool) {
    let _ = app.emit("touch-changed", open);
}

/// Show or hide the touch screen. Async callers only (window creation).
pub fn set_touch(app: &AppHandle, on: bool) -> Result<(), String> {
    if !on {
        if let Some(w) = app.get_webview_window(TOUCH) {
            let _ = w.hide();
        }
        emit_touch(app, false);
        return Ok(());
    }
    let Some(m) = touch_monitor(app) else {
        return Err(if engine(app).settings().touch.monitor.is_empty() {
            "Pick which display the touch screen goes on first.".into()
        } else {
            "The display picked for the touch screen isn't connected. Pick another in Settings › Window & touch screen.".into()
        });
    };
    if let Some(w) = app.get_webview_window(TOUCH) {
        place_touch(&w, &m);
        let _ = w.show();
        let _ = w.set_focusable(false);
        emit_touch(app, true);
        return Ok(());
    }
    // Created hidden; the page calls `touch_ready` once it has drawn.
    WebviewWindowBuilder::new(app, TOUCH, WebviewUrl::App("touch.html".into()))
        .title("Bastion – Touch screen")
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .build()
        .map_err(|e| {
            let m = format!("Couldn't open the touch screen: {e}");
            pi_core::applog::error(&m);
            m
        })?;
    if let Some(w) = app.get_webview_window(TOUCH) {
        place_touch(&w, &m);
    }
    crate::icon::apply(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio_sleep(3000).await;
        if let Some(w) = app.get_webview_window(TOUCH) {
            if !w.is_visible().unwrap_or(false) {
                touch_ready(&app);
            }
        }
    });
    Ok(())
}

pub fn toggle_touch(app: &AppHandle) -> Result<(), String> {
    set_touch(app, !touch_open(app))
}

/// Called by the touch page once it has drawn itself.
pub fn touch_ready(app: &AppHandle) {
    let Some(w) = app.get_webview_window(TOUCH) else { return };
    if let Some(m) = touch_monitor(app) {
        place_touch(&w, &m);
    }
    let _ = w.show();
    let _ = w.set_focusable(false);
    emit_touch(app, true);
}

/// Open the touch screen at start-up if the player asked for that.
pub fn touch_at_start(app: &AppHandle) {
    if !engine(app).settings().touch.auto_open {
        return;
    }
    let h = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio_sleep(1500).await;
        if let Err(e) = set_touch(&h, true) {
            pi_core::applog::warn(&format!("Touch screen at start-up: {e}"));
        }
    });
}

// ---------------------------------------------------------------------------
// Ring dock: a slim bar of ring icons on the edge of a display, over the game.
// It never takes focus, except while its search box is being typed in.
// ---------------------------------------------------------------------------

/// The size the dock page last asked for, so a settings change can place it again.
static DOCK_SIZE: std::sync::Mutex<Option<DockSize>> = std::sync::Mutex::new(None);

#[derive(Clone, Copy, Debug, serde::Deserialize)]
pub struct DockSize {
    /// The window's size in CSS pixels.
    pub w: f64,
    pub h: f64,
    /// How long the bar is along its edge, and where it starts inside the
    /// window, so opening a section doesn't move the bar.
    pub bar: f64,
    pub off: f64,
}

fn dock_monitor(app: &AppHandle) -> Option<tauri::Monitor> {
    let id = engine(app).settings().dock.monitor;
    if !id.is_empty() {
        if let Some(m) = app.available_monitors().ok()?.into_iter().find(|m| monitor_id(m) == id) {
            return Some(m);
        }
    }
    app.primary_monitor().ok().flatten().or_else(|| app.available_monitors().ok()?.into_iter().next())
}

pub fn dock_open(app: &AppHandle) -> bool {
    app.get_webview_window(DOCK).map(|w| w.is_visible().unwrap_or(false)).unwrap_or(false)
}

/// Where the window goes: the bar keeps its place on the chosen edge, and the
/// window grows away from the edge (and along it) when a section is open.
pub fn dock_place(app: &AppHandle, size: Option<DockSize>) {
    if let Some(sz) = size {
        *DOCK_SIZE.lock().unwrap() = Some(sz);
    }
    let d = engine(app).settings().dock;
    // Before the page has said how big it is, place a bar of three rings, so
    // the window is never shown where Windows puts it (the top-left corner).
    let sz = DOCK_SIZE.lock().unwrap().unwrap_or(if d.edge == "top" || d.edge == "bottom" {
        DockSize { w: 230.0, h: 76.0, bar: 222.0, off: 4.0 }
    } else {
        DockSize { w: 70.0, h: 232.0, bar: 222.0, off: 4.0 }
    });
    let (Some(w), Some(m)) = (app.get_webview_window(DOCK), dock_monitor(app)) else { return };
    let sc = m.scale_factor();
    let (p, s) = (*m.position(), *m.size());
    let px = |v: f64| (v.max(0.0) * sc).round() as i32;
    let (ww, wh, bar, off, gap) = (px(sz.w).max(1), px(sz.h).max(1), px(sz.bar), px(sz.off), px(12.0));
    let horizontal = d.edge == "top" || d.edge == "bottom";
    let (total, len) = if horizontal { (s.width as i32, ww) } else { (s.height as i32, wh) };
    let bar_at = match d.align.as_str() {
        "start" => gap,
        "end" => total - bar - gap,
        _ => (total - bar) / 2,
    };
    let along = (bar_at - off).clamp(0, (total - len).max(0));
    let (x, y) = match d.edge.as_str() {
        "left" => (p.x + gap, p.y + along),
        "top" => (p.x + along, p.y + gap),
        "bottom" => (p.x + along, p.y + s.height as i32 - wh - gap),
        _ => (p.x + s.width as i32 - ww - gap, p.y + along),
    };
    let _ = w.set_size(tauri::PhysicalSize::new(ww as u32, wh as u32));
    let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
}

/// Show or hide the ring dock. Async callers only (window creation).
pub fn set_dock(app: &AppHandle, on: bool) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(DOCK) {
        if on {
            let _ = w.show();
            let _ = w.set_focusable(false);
            dock_place(app, None);
        } else {
            let _ = w.hide();
        }
        let _ = app.emit("dock-changed", on);
        return Ok(());
    }
    if !on {
        return Ok(());
    }
    // Created hidden and small; the page reports its size, then calls `dock_ready`.
    WebviewWindowBuilder::new(app, DOCK, WebviewUrl::App("dock.html".into()))
        .title("Bastion – Ring dock")
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .always_on_top(engine(app).settings().dock.on_top)
        .skip_taskbar(true)
        .focused(false)
        .inner_size(80.0, 420.0)
        .visible(false)
        .build()
        .map_err(|e| {
            let m = format!("Couldn't open the ring dock: {e}");
            pi_core::applog::error(&m);
            m
        })?;
    if let Some(w) = app.get_webview_window(DOCK) {
        let _ = w.set_focusable(false);
        let _ = w.set_zoom(1.0);
    }
    dock_place(app, None);
    crate::icon::apply(app);
    // Safety net: show it even if the page never reports in.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio_sleep(3000).await;
        if app.get_webview_window(DOCK).map(|w| !w.is_visible().unwrap_or(false)).unwrap_or(false) {
            dock_ready(&app);
        }
    });
    Ok(())
}

pub fn toggle_dock(app: &AppHandle) -> Result<(), String> {
    set_dock(app, !dock_open(app))
}

/// Called by the dock page once it has drawn itself and said how big it is.
pub fn dock_ready(app: &AppHandle) {
    let Some(w) = app.get_webview_window(DOCK) else { return };
    dock_place(app, None);
    let _ = w.show();
    let _ = w.set_focusable(false);
    let _ = app.emit("dock-changed", true);
}

/// Runs every second. Games can end up above other always-on-top windows when
/// they start, load or come back from alt-tab, so while Star Citizen is in front
/// the dock takes the top spot again (as the overlay does when it shows).
pub fn dock_tick(app: &AppHandle) {
    let Some(w) = app.get_webview_window(DOCK) else { return };
    if !w.is_visible().unwrap_or(false) || !engine(app).settings().dock.on_top || !game_in_front() {
        return;
    }
    raise_topmost(&w);
}

#[cfg(windows)]
fn raise_topmost(w: &tauri::WebviewWindow) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE};
    if let Ok(h) = w.hwnd() {
        // Only the stacking order changes: no move, no resize, no focus.
        unsafe {
            SetWindowPos(h.0 as _, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
        }
    }
}

#[cfg(not(windows))]
fn raise_topmost(w: &tauri::WebviewWindow) {
    let _ = w.set_always_on_top(true);
}

/// Let the dock take keyboard input (for its search box), or give it back to the game.
pub fn set_dock_typing(app: &AppHandle, on: bool) {
    if let Some(w) = app.get_webview_window(DOCK) {
        let _ = w.set_focusable(on);
        if on {
            let _ = w.set_focus();
        }
    }
}

/// Open the ring dock at start-up if the player asked for that.
pub fn dock_at_start(app: &AppHandle) {
    if !engine(app).settings().dock.open_at_start {
        return;
    }
    let h = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio_sleep(1500).await;
        if let Err(e) = set_dock(&h, true) {
            pi_core::applog::warn(&format!("Ring dock at start-up: {e}"));
        }
    });
}

fn same_key(setting: &str, shortcut: &tauri_plugin_global_shortcut::Shortcut) -> bool {
    setting.trim().parse::<tauri_plugin_global_shortcut::Shortcut>().map(|k| k.id() == shortcut.id()).unwrap_or(false)
}

async fn tokio_sleep(ms: u64) {
    tauri::async_runtime::spawn_blocking(move || std::thread::sleep(std::time::Duration::from_millis(ms)))
        .await
        .ok();
}

/// (Re)register the overlay and touch screen hotkeys from settings.
pub fn register_hotkey(app: &AppHandle) -> Result<(), String> {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    let s = engine(app).settings();
    *OVERLAY_HOTKEY_ERR.lock().unwrap() = None;
    register_overlay_hotkey(app, 0);
    let mut problem = None;
    let dk = s.dock.hotkey.trim().to_string();
    if !dk.is_empty() && !dk.eq_ignore_ascii_case(s.touch.hotkey.trim()) {
        match gs.register(dk.as_str()) {
            Ok(_) => pi_core::applog::info(&format!("Ring dock hotkey: {dk}")),
            Err(e) => {
                let m = format!("Couldn't use the ring dock hotkey \"{dk}\": {e}");
                pi_core::applog::warn(&m);
                problem = Some(m);
            }
        }
    }
    let sk = s.streamer.hotkey.trim().to_string();
    let taken = |k: &str| [s.touch.hotkey.trim(), s.dock.hotkey.trim(), s.overlay.hotkey.trim()].iter().any(|o| o.eq_ignore_ascii_case(k));
    if !sk.is_empty() && !taken(&sk) {
        match gs.register(sk.as_str()) {
            Ok(_) => pi_core::applog::info(&format!("Streamer mode hotkey: {sk}")),
            Err(e) => {
                let m = format!("Couldn't use the streamer mode hotkey \"{sk}\": {e}");
                pi_core::applog::warn(&m);
                problem = problem.or(Some(m));
            }
        }
    }
    let tk = s.touch.hotkey.trim().to_string();
    if !tk.is_empty() {
        match gs.register(tk.as_str()) {
            Ok(_) => pi_core::applog::info(&format!("Touch screen hotkey: {tk}")),
            Err(e) => {
                let m = format!("Couldn't use the touch screen hotkey \"{tk}\": {e}");
                pi_core::applog::warn(&m);
                return Err(m);
            }
        }
    }
    problem.map_or(Ok(()), Err)
}

/// Why the overlay hotkey couldn't be set up, if it couldn't (for Settings).
static OVERLAY_HOTKEY_ERR: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

pub fn overlay_hotkey_problem() -> Option<String> {
    OVERLAY_HOTKEY_ERR.lock().unwrap().clone()
}

/// Register the overlay hotkey. If something else holds it (often the last
/// Bastion still closing), try again after 5 and then 30 seconds.
fn register_overlay_hotkey(app: &AppHandle, attempt: u32) {
    let s = engine(app).settings();
    let ov = s.overlay.hotkey.trim().to_string();
    if !s.overlay.on || ov.is_empty() {
        *OVERLAY_HOTKEY_ERR.lock().unwrap() = None;
        return;
    }
    let gs = app.global_shortcut();
    if let Ok(k) = ov.parse::<tauri_plugin_global_shortcut::Shortcut>() {
        if gs.is_registered(k) {
            *OVERLAY_HOTKEY_ERR.lock().unwrap() = None;
            return;
        }
    }
    match gs.register(ov.as_str()) {
        Ok(_) => {
            *OVERLAY_HOTKEY_ERR.lock().unwrap() = None;
            pi_core::applog::info(&format!("Overlay hotkey: {ov}{}", if attempt > 0 { " (on a retry)" } else { "" }));
        }
        Err(e) => {
            let taken = e.to_string().to_ascii_lowercase().contains("already");
            let msg = if taken {
                format!("{ov} is being used by another program, so it can't show or hide the overlay. Pick another key.")
            } else {
                format!("{ov} isn't a key Bastion can use: {e}")
            };
            pi_core::applog::warn(&format!("Couldn't use the overlay hotkey \"{ov}\": {e}"));
            *OVERLAY_HOTKEY_ERR.lock().unwrap() = Some(msg);
            let wait = match attempt { 0 => 5, 1 => 30, _ => return };
            if taken {
                let h = app.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(wait));
                    register_overlay_hotkey(&h, attempt + 1);
                });
            }
        }
    }
}

pub fn apply_settings(app: &AppHandle) -> Result<(), String> {
    let _ = sync_overlay(app);
    if touch_open(app) {
        if let (Some(w), Some(m)) = (app.get_webview_window(TOUCH), touch_monitor(app)) {
            place_touch(&w, &m);
        }
    }
    if let Some(w) = app.get_webview_window(DOCK) {
        let _ = w.set_always_on_top(engine(app).settings().dock.on_top);
        dock_place(app, None);
        let _ = app.emit_to(tauri::EventTarget::webview_window(DOCK), "dock-settings", ());
    }
    register_hotkey(app)
}

pub fn global_shortcut_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, shortcut, event| {
            // The same press can also come from the in-game listener
            // (gamekeys.rs); fire() runs it once either way.
            if event.state != ShortcutState::Pressed {
                return;
            }
            let st = engine(app).settings();
            let action = if same_key(&st.touch.hotkey, shortcut) { "touch" }
                else if same_key(&st.dock.hotkey, shortcut) { "dock" }
                else if same_key(&st.streamer.hotkey, shortcut) { "streamer" }
                else if same_key(&st.overlay.hotkey, shortcut) { "overlay" }
                else { return };
            crate::gamekeys::fire(app, action);
        })
        .build()
}

fn tray_menu(app: &AppHandle, lang: &str) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let t = |k: &str| pi_core::i18n::tr(lang, k, None);
    MenuBuilder::new(app)
        .text("show", t("Open Bastion"))
        .text("overlay", t("Show / hide overlay"))
        .text("dock", t("Show / hide ring dock"))
        .text("touch", t("Show / hide touch screen"))
        .separator()
        .text("quit", t("Quit"))
        .build()
}

/// The tray menu in the language the windows show.
pub fn retitle_tray(app: &AppHandle, lang: &str) {
    let Some(tray) = app.tray_by_id("main") else { return };
    match tray_menu(app, lang) {
        Ok(menu) => {
            if let Err(e) = tray.set_menu(Some(menu)) {
                pi_core::applog::warn(&format!("Tray menu couldn't change language: {e}"));
            }
        }
        Err(e) => pi_core::applog::warn(&format!("Tray menu couldn't change language: {e}")),
    }
}

pub fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = tray_menu(app, engine(app).lang())?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip(crate::APP_NAME)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            let id = event.id().as_ref().to_string();
            crate::watchdog::note(&format!("tray {id}"));
            match id.as_str() {
                "show" => show_main(app),
                // These can make a window: not from this (the windows') thread.
                "overlay" => crate::gamekeys::run_action(app, "overlay"),
                "dock" => crate::gamekeys::run_action(app, "dock"),
                "touch" => crate::gamekeys::run_action(app, "touch"),
                "quit" => app.exit(0),
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// What happens when a window's X is clicked.
pub fn on_window_event(window: &tauri::Window, event: &WindowEvent) {
    let WindowEvent::CloseRequested { api, .. } = event else { return };
    let app = window.app_handle();
    if window.label() == TOUCH {
        api.prevent_close();
        let _ = window.hide();
        emit_touch(app, false);
        return;
    }
    if window.label() == DOCK {
        api.prevent_close();
        let _ = window.hide();
        let _ = app.emit("dock-changed", false);
        return;
    }
    if window.label() != "main" {
        return;
    }
    match engine(app).settings().close_action.as_str() {
        "minimize" => {
            api.prevent_close();
            let _ = window.minimize();
        }
        "tray" => {
            api.prevent_close();
            let _ = window.hide();
        }
        _ => app.exit(0),
    }
}

// ---------------------------------------------------------------------------
// Start with Windows: a value under HKCU\...\Run (this user only, no admin).
// ---------------------------------------------------------------------------
#[cfg(windows)]
const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
#[cfg(windows)]
const RUN_NAME: &str = crate::APP_NAME;
/// The name used before the app was renamed (removed when the setting changes).
#[cfg(windows)]
const OLD_RUN_NAME: &str = "Patriot Industries Companion";

#[cfg(windows)]
fn reg(args: &[&str]) -> std::io::Result<std::process::ExitStatus> {
    use std::os::windows::process::CommandExt;
    std::process::Command::new("reg")
        .args(args)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .creation_flags(0x0800_0000) // no console window
        .status()
}

pub fn autostart_on() -> bool {
    #[cfg(windows)]
    {
        reg(&["query", RUN_KEY, "/v", RUN_NAME]).map(|s| s.success()).unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        false
    }
}

pub fn set_autostart(on: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let cmd = format!("\"{}\" --minimized", exe.display());
        let _ = reg(&["delete", RUN_KEY, "/v", OLD_RUN_NAME, "/f"]);
        let st = if on {
            reg(&["add", RUN_KEY, "/v", RUN_NAME, "/t", "REG_SZ", "/d", cmd.as_str(), "/f"])
        } else if autostart_on() {
            reg(&["delete", RUN_KEY, "/v", RUN_NAME, "/f"])
        } else {
            return Ok(());
        };
        match st {
            Ok(s) if s.success() => Ok(()),
            _ => Err("Windows didn't accept the change".into()),
        }
    }
    #[cfg(not(windows))]
    {
        let _ = on;
        Err("Only available on Windows".into())
    }
}

// ---------------------------------------------------------------------------
// One time, when Bastion Admin and Bastion became one app: copy Bastion
// Admin's data (settings, history, pictures, layouts, installs) into this
// app's data folder, then remove the Bastion Admin install. Bastion Admin's
// data folder is left as it was, as a backup.
// ---------------------------------------------------------------------------
const ADMIN_DATA_ID: &str = "com.patriotindustries.companion";
const MERGED_FLAG: &str = "merged_admin_data";

/// Runs at start-up before anything opens files in the data folder. Returns
/// true when Bastion Admin's data was copied in.
pub fn merge_admin_data(data_dir: &std::path::Path) -> bool {
    use std::path::Path;
    fn copy_dir(from: &Path, to: &Path) {
        let _ = std::fs::create_dir_all(to);
        if let Ok(rd) = std::fs::read_dir(from) {
            for e in rd.flatten() {
                let (src, dst) = (e.path(), to.join(e.file_name()));
                if src.is_dir() {
                    copy_dir(&src, &dst);
                } else {
                    let _ = std::fs::copy(&src, &dst);
                }
            }
        }
    }
    if data_dir.join(MERGED_FLAG).exists() {
        return false;
    }
    let mark = || {
        let _ = std::fs::create_dir_all(data_dir);
        let _ = std::fs::write(data_dir.join(MERGED_FLAG), "1");
    };
    let Some(parent) = data_dir.parent() else { return false };
    let old = parent.join(ADMIN_DATA_ID);
    if old == data_dir || !old.join("settings.json").is_file() {
        mark();
        return false;
    }
    // This folder may hold the public test copy's data: keep it aside.
    let has_files = std::fs::read_dir(data_dir).map(|mut r| r.next().is_some()).unwrap_or(false);
    if has_files {
        let name = data_dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let aside = parent.join(format!("{name}-public-test"));
        let _ = std::fs::remove_dir_all(&aside);
        if std::fs::rename(data_dir, &aside).is_err() {
            copy_dir(data_dir, &aside);
        }
    }
    copy_dir(&old, data_dir);
    mark();
    true
}

/// Since 0.3.10 the program is bastion-companion.exe (Discord took
/// bastion.exe for the game of the same name). After updating from an older
/// version: point shortcuts and taskbar pins at the new file, move "Start with
/// Windows" over, and delete the old bastion.exe so nothing opens the old version.
#[cfg(windows)]
pub fn tidy_renamed_exe() {
    use std::os::windows::process::CommandExt;
    std::thread::spawn(|| {
        let Ok(exe) = std::env::current_exe() else { return };
        let Some(dir) = exe.parent() else { return };
        let old = dir.join("bastion.exe");
        if !old.is_file() || exe.file_name().map(|n| n.eq_ignore_ascii_case("bastion.exe")).unwrap_or(true) {
            return;
        }
        std::thread::sleep(std::time::Duration::from_secs(3));
        let q = |p: &std::path::Path| p.display().to_string().replace('\'', "''");
        let script = format!(
            r#"$old = '{old}'; $new = '{new}'
$w = New-Object -ComObject WScript.Shell
$dirs = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('StartMenu'), (Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned'))
foreach ($d in $dirs) {{ if (-not (Test-Path $d)) {{ continue }}
  Get-ChildItem -Path $d -Filter *.lnk -Recurse -ErrorAction SilentlyContinue | ForEach-Object {{
    $s = $w.CreateShortcut($_.FullName)
    if ($s.TargetPath -ieq $old) {{ $s.TargetPath = $new; if ($s.IconLocation -like "$old*") {{ $s.IconLocation = "$new,0" }}; $s.Save() }} }} }}"#,
            old = q(&old),
            new = q(&exe),
        );
        let _ = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &script])
            .creation_flags(0x0800_0000)
            .output();
        if autostart_on() {
            let _ = set_autostart(true);
        }
        match std::fs::remove_file(&old) {
            Ok(_) => pi_core::applog::info("Renamed to bastion-companion.exe: shortcuts moved over and the old bastion.exe removed"),
            Err(e) => pi_core::applog::warn(&format!("Couldn't remove the old bastion.exe yet ({e}); trying again next start")),
        }
    });
}

#[cfg(not(windows))]
pub fn tidy_renamed_exe() {}

/// Remove the Bastion Admin install (program files, shortcuts, Start with
/// Windows entry). Its data was copied by merge_admin_data first, and the
/// uninstaller keeps its data folder anyway.
#[cfg(windows)]
pub fn remove_admin_install() {
    use std::os::windows::process::CommandExt;
    use std::path::PathBuf;
    const OLD_NAME: &str = "Bastion Admin";
    std::thread::spawn(|| {
        let Some(local) = std::env::var_os("LOCALAPPDATA") else { return };
        let old_dir = PathBuf::from(local).join(OLD_NAME);
        let uninstaller = old_dir.join("uninstall.exe");
        if !uninstaller.is_file() {
            return;
        }
        if std::env::current_exe().map(|e| e.starts_with(&old_dir)).unwrap_or(true) {
            return; // we are Bastion Admin
        }
        std::thread::sleep(std::time::Duration::from_secs(4));
        pi_core::applog::info("Removing the Bastion Admin install: it's all in Bastion now (data was copied over)");
        let _ = std::process::Command::new("taskkill")
            .args(["/IM", "bastion-admin.exe", "/F"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .creation_flags(0x0800_0000)
            .status();
        std::thread::sleep(std::time::Duration::from_secs(1));
        let _ = std::process::Command::new(&uninstaller)
            .arg("/S")
            .arg(format!("_?={}", old_dir.display()))
            .creation_flags(0x0800_0000)
            .status();
        let _ = std::fs::remove_dir_all(&old_dir);
        // Start with Windows was on for Bastion Admin: move it to Bastion.
        if reg(&["query", RUN_KEY, "/v", OLD_NAME]).map(|s| s.success()).unwrap_or(false) {
            let _ = reg(&["delete", RUN_KEY, "/v", OLD_NAME, "/f"]);
            let _ = set_autostart(true);
        }
        pi_core::applog::info("Bastion Admin install removed");
    });
}

#[cfg(not(windows))]
pub fn remove_admin_install() {}


// ---------------------------------------------------------------------------
// Start-up screen: a small window shown while the main one loads (hidden until
// the UI calls app_ready). Shown for at least MIN_SPLASH so it doesn't flash;
// a failsafe shows the main window anyway if the UI never reports ready.
// ---------------------------------------------------------------------------
static STARTED_MINIMIZED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static READY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static ASKING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static SPLASH_AT: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);
/// Keep in step with MIN_MS in ui/splash.js.
const MIN_SPLASH: std::time::Duration = std::time::Duration::from_millis(1500);

/// Open the start-up window. `preview` opens it as a short preview from Settings.
pub fn open_splash(app: &AppHandle, style: &str, preview: bool) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window("splash") {
        let _ = w.destroy();
    }
    PREVIEWING.store(preview, std::sync::atomic::Ordering::Relaxed);
    let url = format!("splash.html?style={style}{}", if preview { "&preview=1" } else { "" });
    tauri::WebviewWindowBuilder::new(app, "splash", tauri::WebviewUrl::App(url.into()))
        .title(crate::APP_NAME)
        .inner_size(640.0, 400.0)
        .resizable(false)
        .maximizable(false)
        .decorations(false)
        .shadow(true)
        .center()
        .focused(true)
        .build()?;
    crate::icon::apply(app);
    if !preview {
        *SPLASH_AT.lock().unwrap() = Some(std::time::Instant::now());
    }
    Ok(())
}

/// Start-up: open the start-up screen (or the main window straight away), plus
/// the failsafe. Started with Windows: stay in the tray, no start-up screen.
/// `ask`: the org admin is starting Bastion, so the start-up screen (or the
/// main window, with the start-up screen off) asks "Admin or Public view?"
/// and the main window waits for the answer (choose_mode -> answered).
pub fn start_up(app: &AppHandle, splash: &str, ask: bool) {
    let minimized = std::env::args().any(|a| a == "--minimized");
    STARTED_MINIMIZED.store(minimized, std::sync::atomic::Ordering::Relaxed);
    if minimized {
        return; // started with Windows: keep the last choice
    }
    ASKING.store(ask, std::sync::atomic::Ordering::Relaxed);
    if ask {
        // Never wait forever: after two minutes open with the last choice.
        let h = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio_sleep(120_000).await;
            if asking() {
                pi_core::applog::info("No answer to Admin or Public view; opening with the last choice");
                answered(&h);
            }
        });
    }
    if splash == "off" || open_splash(app, splash, false).is_err() {
        show_main_now(app);
    }
    let h = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio_sleep(12_000).await;
        if !READY.load(std::sync::atomic::Ordering::Relaxed) {
            pi_core::applog::info("The main window didn't report ready in time; showing it anyway");
            app_ready(&h);
        }
    });
}

fn show_main_now(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// The main window has loaded: close the start-up screen and show it.
pub fn app_ready(app: &AppHandle) {
    if READY.swap(true, std::sync::atomic::Ordering::Relaxed) {
        return;
    }
    if STARTED_MINIMIZED.load(std::sync::atomic::Ordering::Relaxed) {
        return;
    }
    if asking() {
        return; // the start-up screen is asking; answered() opens the main window
    }
    finish_start_up(app);
}

/// Is the start-up screen asking "Admin or Public view?"
pub fn asking() -> bool {
    ASKING.load(std::sync::atomic::Ordering::Relaxed)
}

/// The admin picked a mode: open the main window if it's loaded (otherwise
/// app_ready will when it is).
pub fn answered(app: &AppHandle) {
    if !ASKING.swap(false, std::sync::atomic::Ordering::Relaxed) {
        return;
    }
    if READY.load(std::sync::atomic::Ordering::Relaxed) {
        finish_start_up(app);
    }
}

fn finish_start_up(app: &AppHandle) {
    let wait = SPLASH_AT.lock().unwrap().map(|t| MIN_SPLASH.saturating_sub(t.elapsed())).unwrap_or_default();
    let h = app.clone();
    tauri::async_runtime::spawn(async move {
        if !wait.is_zero() {
            tokio_sleep(wait.as_millis() as u64).await;
        }
        show_main_now(&h);
        SPLASH_DONE.store(true, std::sync::atomic::Ordering::Relaxed);
        close_splash(&h);
        touch_at_start(&h);
        dock_at_start(&h);
        // On a slow start the screen's page may still be loading, and a close
        // then can be lost: check a few times and close it again.
        for _ in 0..10 {
            tokio_sleep(1000).await;
            match h.get_webview_window("splash") {
                Some(_) if !PREVIEWING.load(std::sync::atomic::Ordering::Relaxed) => {
                    pi_core::applog::info("The start-up screen was still open; closing it again");
                    close_splash(&h);
                }
                _ => break,
            }
        }
    });
}

/// The main window is open (the start-up screen should be gone).
static SPLASH_DONE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// The start-up screen showing is a preview from Settings.
static PREVIEWING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
pub fn splash_done() -> bool {
    SPLASH_DONE.load(std::sync::atomic::Ordering::Relaxed) && !PREVIEWING.load(std::sync::atomic::Ordering::Relaxed)
}

/// Close the start-up screen (or a preview of it). Destroyed rather than
/// asked to close, so nothing can keep it open.
pub fn close_splash(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("splash") {
        PREVIEWING.store(false, std::sync::atomic::Ordering::Relaxed);
        if w.destroy().is_err() {
            let _ = w.close();
        }
    }
}
