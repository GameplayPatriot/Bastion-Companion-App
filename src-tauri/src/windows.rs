//! Pop-out window, tray icon, global hotkey and what the X button does.

use pi_core::Engine;
use std::sync::Arc;
use tauri::menu::MenuBuilder;
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

pub const MINI: &str = "mini";
pub const OVERLAY: &str = "overlay";

/// Hidden with the overlay hotkey (until pressed again).
static OVERLAY_HIDDEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Open or close the overlay to match settings. It covers the main screen,
/// lets every click through to the game and never takes focus.
pub fn sync_overlay(app: &AppHandle) -> Result<(), String> {
    let on = engine(app).settings().overlay.on;
    let existing = app.get_webview_window(OVERLAY);
    match (on, existing) {
        (false, Some(w)) => {
            let _ = w.destroy();
            Ok(())
        }
        (true, None) => {
            let w = WebviewWindowBuilder::new(app, OVERLAY, WebviewUrl::App("overlay.html".into()))
                .title("Bastion overlay")
                .transparent(true)
                .decorations(false)
                .shadow(false)
                .resizable(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .focused(false)
                .visible(false)
                .build()
                .map_err(|e| {
                    let m = format!("Couldn't open the overlay: {e}");
                    pi_core::applog::error(&m);
                    m
                })?;
            if let Ok(Some(m)) = w.primary_monitor() {
                let _ = w.set_position(*m.position());
                let _ = w.set_size(*m.size());
            }
            let _ = w.set_focusable(false);
            let _ = w.set_ignore_cursor_events(true);
            crate::icon::apply(app);
            pi_core::applog::info("Overlay on");
            Ok(())
        }
        _ => Ok(()),
    }
}

/// Show the overlay only when it's on, not hidden with the hotkey and (if
/// asked) while Star Citizen is the window in front. Runs every second.
pub fn overlay_tick(app: &AppHandle) {
    let Some(w) = app.get_webview_window(OVERLAY) else { return };
    let s = engine(app).settings().overlay;
    let show = !OVERLAY_HIDDEN.load(std::sync::atomic::Ordering::Relaxed) && (!s.game_front_only || game_in_front());
    let visible = w.is_visible().unwrap_or(false);
    if show && !visible {
        let _ = w.show();
        let _ = w.set_always_on_top(true);
        let _ = w.set_ignore_cursor_events(true);
    } else if !show && visible {
        let _ = w.hide();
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

fn engine(app: &AppHandle) -> Arc<Engine> {
    app.state::<Arc<Engine>>().inner().clone()
}

pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Show or hide the pop-out. It opens without taking focus from the game.
/// Must not be called from a synchronous command (window creation would
/// deadlock on Windows); the command wrappers are async.
pub fn toggle_mini(app: &AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(MINI) {
        if w.is_visible().unwrap_or(false) {
            let _ = w.hide();
        } else {
            let _ = w.show();
            keep_on_screen(&w);
            if engine(app).settings().mini_no_focus {
                let _ = w.set_focusable(false);
            }
        }
        return Ok(());
    }
    let on_top = engine(app).settings().mini_on_top;
    // Created hidden so it doesn't flash; the page calls `mini_ready` once it
    // has drawn, and only then is the window shown and made non-focusable.
    WebviewWindowBuilder::new(app, MINI, WebviewUrl::App("mini.html".into()))
        .title("Patriot Industries – Quick info")
        .inner_size(340.0, 560.0)
        .min_inner_size(280.0, 240.0)
        .decorations(false)
        .resizable(true)
        .always_on_top(on_top)
        .skip_taskbar(true)
        .visible(false)
        .build()
        .map_err(|e| {
            let m = format!("Couldn't open the pop-out: {e}");
            pi_core::applog::error(&m);
            m
        })?;
    crate::icon::apply(app);
    // Safety net: show it even if the page never reports in.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio_sleep(3000).await;
        if let Some(w) = app.get_webview_window(MINI) {
            if !w.is_visible().unwrap_or(false) {
                let _ = w.show();
                keep_on_screen(&w);
            }
        }
    });
    Ok(())
}

async fn tokio_sleep(ms: u64) {
    tauri::async_runtime::spawn_blocking(move || std::thread::sleep(std::time::Duration::from_millis(ms)))
        .await
        .ok();
}

/// If a remembered position is off every monitor (e.g. a screen was
/// unplugged), put the window back in the middle of the main screen.
fn keep_on_screen(w: &tauri::WebviewWindow) {
    let (Ok(pos), Ok(size), Ok(monitors)) = (w.outer_position(), w.outer_size(), w.available_monitors()) else { return };
    let cx = pos.x + size.width as i32 / 2;
    let cy = pos.y + size.height as i32 / 2;
    let visible = monitors.iter().any(|m| {
        let (mp, ms) = (m.position(), m.size());
        cx >= mp.x && cx < mp.x + ms.width as i32 && cy >= mp.y && cy < mp.y + ms.height as i32
    });
    if !visible {
        let _ = w.center();
    }
}

/// Called by the pop-out page once it has drawn itself.
pub fn mini_ready(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MINI) {
        if !w.is_visible().unwrap_or(false) {
            let _ = w.show();
        }
        keep_on_screen(&w);
        if engine(app).settings().mini_no_focus {
            let _ = w.set_focusable(false);
        }
    }
}

/// Let the pop-out take keyboard input (for its search box), or give it back.
pub fn set_mini_interactive(app: &AppHandle, on: bool) {
    if let Some(w) = app.get_webview_window(MINI) {
        let _ = w.set_focusable(on || !engine(app).settings().mini_no_focus);
        if on {
            let _ = w.set_focus();
        }
    }
}

/// (Re)register the pop-out hotkey from settings. Returns an error message
/// if the hotkey isn't valid or is taken by another program.
pub fn register_hotkey(app: &AppHandle) -> Result<(), String> {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    let s = engine(app).settings();
    let ov = s.overlay.hotkey.trim().to_string();
    if s.overlay.on && !ov.is_empty() {
        match gs.register(ov.as_str()) {
            Ok(_) => pi_core::applog::info(&format!("Overlay hotkey: {ov}")),
            Err(e) => pi_core::applog::warn(&format!("Couldn't use the overlay hotkey \"{ov}\": {e}")),
        }
    }
    let key = s.mini_hotkey.trim().to_string();
    if key.is_empty() {
        return Ok(());
    }
    gs.register(key.as_str())
        .map(|_| pi_core::applog::info(&format!("Pop-out hotkey: {key}")))
        .map_err(|e| {
            let m = format!("Couldn't use the hotkey \"{key}\": {e}");
            pi_core::applog::warn(&m);
            m
        })
}

pub fn apply_settings(app: &AppHandle) -> Result<(), String> {
    let _ = sync_overlay(app);
    if let Some(w) = app.get_webview_window(MINI) {
        let s = engine(app).settings();
        let _ = w.set_always_on_top(s.mini_on_top);
        let _ = w.set_focusable(!s.mini_no_focus);
    }
    register_hotkey(app)
}

pub fn global_shortcut_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, shortcut, event| {
            let ov = engine(app).settings().overlay.hotkey;
            let is_overlay = ov.trim().parse::<tauri_plugin_global_shortcut::Shortcut>().map(|k| k.id() == shortcut.id()).unwrap_or(false);
            if is_overlay {
                if event.state == ShortcutState::Pressed {
                    toggle_overlay_hidden(app);
                }
                return;
            }
            if event.state == ShortcutState::Pressed {
                if let Err(e) = toggle_mini(app) {
                    eprintln!("{e}");
                }
            }
        })
        .build()
}

pub fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = MenuBuilder::new(app)
        .text("show", "Open Bastion")
        .text("mini", "Show / hide pop-out")
        .text("overlay", "Show / hide overlay")
        .separator()
        .text("quit", "Quit")
        .build()?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip(crate::APP_NAME)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main(app),
            "mini" => {
                let _ = toggle_mini(app);
            }
            "overlay" => toggle_overlay_hidden(app),
            "quit" => app.exit(0),
            _ => {}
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
    if window.label() == MINI {
        api.prevent_close();
        let _ = window.hide();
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
        let _ = w.close();
    }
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
        if let Some(w) = h.get_webview_window("splash") {
            let _ = w.close();
        }
    });
}

/// Close a preview of the start-up screen.
pub fn close_splash(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("splash") {
        let _ = w.close();
    }
}
