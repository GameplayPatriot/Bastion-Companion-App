#![cfg_attr(not(windows), allow(dead_code))]
//! Bastion's hotkeys while Star Citizen is in front.
//!
//! Windows' normal hotkeys (RegisterHotKey, what the global-shortcut plugin
//! uses) don't reach Bastion while the game has focus: the game reads the
//! keyboard directly and turns other programs' hotkeys off. So while the game
//! is in front, a keyboard listener (the same kind voice chat apps use for
//! push-to-talk) watches for Bastion's own key combinations.
//!
//! It runs in Bastion's own process: nothing is put into the game, and keys
//! are never changed, blocked, stored or sent anywhere. Each key press is only
//! compared with the hotkeys in Settings, and only while the game is in front.

/// A hotkey as Windows sees it: modifiers plus one virtual key code.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Combo {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub win: bool,
    pub vk: u32,
}

/// "Alt+Shift+P", "Ctrl+F9", "Alt+PageDown" → a combo. None for keys it doesn't know.
pub fn parse(s: &str) -> Option<Combo> {
    let mut c = Combo { ctrl: false, alt: false, shift: false, win: false, vk: 0 };
    for part in s.split('+').map(|p| p.trim()).filter(|p| !p.is_empty()) {
        let l = part.to_ascii_lowercase();
        match l.as_str() {
            "ctrl" | "control" | "commandorcontrol" | "cmdorctrl" => c.ctrl = true,
            "alt" | "option" => c.alt = true,
            "shift" => c.shift = true,
            "win" | "super" | "meta" | "cmd" | "command" => c.win = true,
            _ => {
                if c.vk != 0 { return None; }
                c.vk = vk(&l)?;
            }
        }
    }
    (c.vk != 0).then_some(c)
}

fn vk(k: &str) -> Option<u32> {
    let k = k.strip_prefix("key").filter(|r| r.len() == 1).unwrap_or(k);
    let k = k.strip_prefix("digit").filter(|r| r.len() == 1).unwrap_or(k);
    if k.len() == 1 {
        let ch = k.chars().next()?.to_ascii_uppercase();
        if ch.is_ascii_alphanumeric() {
            return Some(ch as u32);
        }
    }
    if let Some(n) = k.strip_prefix('f').and_then(|n| n.parse::<u32>().ok()).filter(|n| (1..=24).contains(n)) {
        return Some(0x70 + n - 1);
    }
    if let Some(n) = k.strip_prefix("numpad").and_then(|n| n.parse::<u32>().ok()).filter(|n| *n <= 9) {
        return Some(0x60 + n);
    }
    Some(match k {
        "pageup" | "prior" => 0x21,
        "pagedown" | "next" => 0x22,
        "end" => 0x23,
        "home" => 0x24,
        "left" | "arrowleft" => 0x25,
        "up" | "arrowup" => 0x26,
        "right" | "arrowright" => 0x27,
        "down" | "arrowdown" => 0x28,
        "insert" => 0x2D,
        "delete" | "del" => 0x2E,
        "space" => 0x20,
        "tab" => 0x09,
        "enter" | "return" => 0x0D,
        "backspace" => 0x08,
        "escape" | "esc" => 0x1B,
        "pause" => 0x13,
        "scrolllock" => 0x91,
        "`" | "backquote" => 0xC0,
        "-" | "minus" => 0xBD,
        "=" | "equal" => 0xBB,
        "[" | "bracketleft" => 0xDB,
        "]" | "bracketright" => 0xDD,
        "\\" | "backslash" => 0xDC,
        ";" | "semicolon" => 0xBA,
        "'" | "quote" => 0xDE,
        "," | "comma" => 0xBC,
        "." | "period" => 0xBE,
        "/" | "slash" => 0xBF,
        _ => return None,
    })
}

/// The same action from both routes (Windows' hotkey and this listener)
/// within this long counts once.
const SAME_PRESS_MS: u128 = 350;

/// Run a hotkey's action once, even if both routes report the same press.
pub fn fire(app: &tauri::AppHandle, action: &'static str) {
    use std::collections::HashMap;
    use std::sync::Mutex;
    use std::time::Instant;
    static LAST: Mutex<Option<HashMap<&'static str, Instant>>> = Mutex::new(None);
    {
        let mut g = LAST.lock().unwrap_or_else(|p| p.into_inner());
        let m = g.get_or_insert_with(HashMap::new);
        if m.get(action).is_some_and(|t| t.elapsed().as_millis() < SAME_PRESS_MS) {
            return;
        }
        m.insert(action, Instant::now());
    }
    crate::watchdog::note(&format!("hotkey {action}"));
    run_action(app, action);
}

/// Run a hotkey or tray action away from the windows' own thread: opening the
/// dock, touch screen or overlay makes a window, and on Windows making one
/// from that thread (in a hotkey or tray handler) can freeze Bastion for good.
pub fn run_action(app: &tauri::AppHandle, action: &'static str) {
    let h = app.clone();
    tauri::async_runtime::spawn(async move {
        match action {
            "touch" => { if let Err(e) = crate::windows::toggle_touch(&h) { pi_core::applog::warn(&e); } }
            "dock" => { if let Err(e) = crate::windows::toggle_dock(&h) { pi_core::applog::warn(&e); } }
            "streamer" => crate::streamer::toggle(&h, "hotkey"),
            "overlay" => crate::windows::toggle_overlay_hidden(&h),
            _ => {}
        }
    });
}

/// Which action a combo is, from the current settings.
fn action_for(app: &tauri::AppHandle, c: Combo) -> Option<&'static str> {
    let s = crate::windows::engine(app).settings();
    let is = |k: &str| parse(k) == Some(c);
    if is(&s.touch.hotkey) { return Some("touch"); }
    if is(&s.dock.hotkey) { return Some("dock"); }
    if is(&s.streamer.hotkey) { return Some("streamer"); }
    if s.overlay.on && is(&s.overlay.hotkey) { return Some("overlay"); }
    None
}

#[cfg(windows)]
mod hook {
    use super::*;
    use std::sync::OnceLock;
    use windows_sys::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    use windows_sys::Win32::UI::WindowsAndMessaging::{CallNextHookEx, GetMessageW, SetWindowsHookExW, KBDLLHOOKSTRUCT, MSG, WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN, WM_SYSKEYUP};

    static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
    // The key last pressed, so holding it down (auto-repeat) counts once.
    static HELD: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

    fn down(vk: i32) -> bool {
        unsafe { (GetAsyncKeyState(vk) as u16 & 0x8000) != 0 }
    }

    unsafe extern "system" fn proc_(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 && lparam != 0 {
            let k = &*(lparam as *const KBDLLHOOKSTRUCT);
            let msg = wparam as u32;
            if msg == WM_KEYUP || msg == WM_SYSKEYUP {
                if HELD.load(std::sync::atomic::Ordering::Relaxed) == k.vkCode {
                    HELD.store(0, std::sync::atomic::Ordering::Relaxed);
                }
            } else if (msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN) && HELD.swap(k.vkCode, std::sync::atomic::Ordering::Relaxed) != k.vkCode {
                // Modifier keys on their own are never a hotkey.
                let modifier = matches!(k.vkCode, 0x10 | 0x11 | 0x12 | 0x5B | 0x5C | 0xA0..=0xA5);
                if !modifier {
                    let c = Combo { ctrl: down(0x11), alt: down(0x12), shift: down(0x10), win: down(0x5B) || down(0x5C), vk: k.vkCode };
                    if c.ctrl || c.alt || c.shift || c.win || (0x70..=0x87).contains(&c.vk) {
                        if let Some(app) = APP.get() {
                            // Only while the game is in front: elsewhere Windows' own hotkeys work.
                            if crate::windows::game_in_front() {
                                if let Some(a) = action_for(app, c) {
                                    fire(app, a);
                                }
                            }
                        }
                    }
                }
            }
        }
        // Always pass the key on: the game gets every key as usual.
        CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
    }

    pub fn start(app: &tauri::AppHandle) {
        if APP.set(app.clone()).is_err() {
            return;
        }
        std::thread::Builder::new().name("game-hotkeys".into()).spawn(|| unsafe {
            let h = SetWindowsHookExW(WH_KEYBOARD_LL, Some(proc_), std::ptr::null_mut(), 0);
            if h.is_null() {
                pi_core::applog::warn("In-game hotkeys: Windows didn't allow the keyboard listener; Bastion's hotkeys may not work while the game is in front");
                return;
            }
            pi_core::applog::info("In-game hotkeys: listening while Star Citizen is in front");
            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {}
        }).ok();
    }
}

/// Start listening for Bastion's hotkeys while the game is in front.
pub fn start(app: &tauri::AppHandle) {
    #[cfg(windows)]
    hook::start(app);
    #[cfg(not(windows))]
    let _ = app;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_hotkeys_from_settings() {
        assert_eq!(parse("Alt+Shift+P"), Some(Combo { ctrl: false, alt: true, shift: true, win: false, vk: 'P' as u32 }));
        assert_eq!(parse("Alt+PageDown").map(|c| (c.alt, c.vk)), Some((true, 0x22)));
        assert_eq!(parse("Ctrl+F9").map(|c| (c.ctrl, c.vk)), Some((true, 0x78)));
        assert_eq!(parse("Alt+Shift+KeyT").map(|c| c.vk), Some('T' as u32));
        assert_eq!(parse("Ctrl+Digit5").map(|c| c.vk), Some('5' as u32));
        assert_eq!(parse(""), None);
        assert_eq!(parse("Alt+P+Q"), None);
        assert_eq!(parse("Alt+Weird"), None);
    }
}
