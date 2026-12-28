//! Streamer mode: whether Bastion is hiding things right now, and why.
//!
//! It's on when the streamer turns it on (button or hotkey), when Bastion
//! starts with "Start in streamer mode", or while streaming software is
//! running (only the list of running programs is looked at; nothing is read
//! from them). When it turns off by itself it keeps hiding for 30 seconds so
//! nothing flashes up while the stream ends. Every window gets a "streamer"
//! event and hides things itself.

use crate::windows::engine;
use serde_json::json;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const GRACE: Duration = Duration::from_secs(30);

struct State {
    /// Turned on by the streamer (button, hotkey or at start).
    manual: bool,
    /// Streaming software is running.
    obs: bool,
    /// Turned off by hand while streaming software runs: stays off until it closes.
    obs_dismissed: bool,
    /// Still hiding until then, after turning off by itself.
    grace_until: Option<Instant>,
    /// What the windows were last told.
    last: Option<(bool, &'static str)>,
}

static STATE: Mutex<State> = Mutex::new(State { manual: false, obs: false, obs_dismissed: false, grace_until: None, last: None });

fn current(s: &State, auto_obs: bool) -> (bool, &'static str) {
    if s.manual {
        return (true, "manual");
    }
    if auto_obs && s.obs && !s.obs_dismissed {
        return (true, "obs");
    }
    if s.grace_until.is_some_and(|t| Instant::now() < t) {
        return (true, "grace");
    }
    (false, "")
}

/// What the windows need: on or off, why, and the settings.
pub fn status(app: &AppHandle) -> serde_json::Value {
    let st = engine(app).settings().streamer;
    let s = STATE.lock().unwrap();
    let (on, why) = current(&s, st.auto_obs);
    let grace_s = s.grace_until.map(|t| t.saturating_duration_since(Instant::now()).as_secs()).unwrap_or(0);
    json!({ "on": on, "why": why, "obs": s.obs, "grace_s": if why == "grace" { grace_s } else { 0 }, "settings": st })
}

fn tell(app: &AppHandle, by: &str) {
    let mut v = status(app);
    v["by"] = json!(by);
    let _ = app.emit("streamer", v);
}

/// Work out the state again and tell the windows if it changed (or always, with `force`).
fn update(app: &AppHandle, by: &str, force: bool) {
    let st = engine(app).settings().streamer;
    let changed = {
        let mut s = STATE.lock().unwrap();
        let before = s.last.unwrap_or((false, ""));
        let (mut on, mut why) = current(&s, st.auto_obs);
        // Turned off by itself (streaming software closed): keep hiding a little longer.
        if before.0 && !on && before.1 == "obs" && st.grace && by == "watch" {
            s.grace_until = Some(Instant::now() + GRACE);
            (on, why) = current(&s, st.auto_obs);
        }
        let now = (on, why);
        let changed = s.last != Some(now);
        s.last = Some(now);
        changed
    };
    if changed || force {
        if changed {
            let (on, why) = STATE.lock().unwrap().last.unwrap_or((false, ""));
            pi_core::applog::info(&format!("Streamer mode {} ({})", if on { "on" } else { "off" }, if why.is_empty() { by } else { why }));
        }
        tell(app, by);
    }
}

/// Turn it on or off by hand.
pub fn set(app: &AppHandle, on: bool, by: &str) -> serde_json::Value {
    {
        let mut s = STATE.lock().unwrap();
        s.manual = on;
        s.grace_until = None;
        // Off while streaming software runs: stay off until it closes.
        s.obs_dismissed = !on && s.obs;
    }
    update(app, by, true);
    status(app)
}

pub fn toggle(app: &AppHandle, by: &str) {
    let on = status(app)["on"].as_bool().unwrap_or(false);
    set(app, !on, by);
}

/// Settings changed: the windows need the new choices even if on/off didn't change.
pub fn settings_changed(app: &AppHandle) {
    update(app, "settings", true);
}

/// At start: "Start in streamer mode", then look for streaming software every 5 seconds.
pub fn start(app: &AppHandle) {
    if engine(app).settings().streamer.start_on {
        STATE.lock().unwrap().manual = true;
    }
    let app = app.clone();
    std::thread::spawn(move || loop {
        let auto = engine(&app).settings().streamer.auto_obs;
        let running = auto && streaming_software_running();
        {
            let mut s = STATE.lock().unwrap();
            if s.obs && !running {
                s.obs_dismissed = false;
            }
            s.obs = running;
        }
        update(&app, "watch", false);
        std::thread::sleep(Duration::from_secs(5));
    });
}

/// Program names of streaming software (lower case).
#[cfg_attr(not(windows), allow(dead_code))]
const STREAMING_APPS: [&str; 7] = ["obs64.exe", "obs32.exe", "obs.exe", "streamlabs obs.exe", "streamlabs desktop.exe", "xsplit.core.exe", "xsplitbroadcaster.exe"];

#[cfg_attr(not(windows), allow(dead_code))]
fn is_streaming_app(exe: &str) -> bool {
    let e = exe.to_ascii_lowercase();
    STREAMING_APPS.contains(&e.as_str())
}

/// Whether one of them is running. Only the names of running programs are looked at.
#[cfg(windows)]
fn streaming_software_running() -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return false;
        }
        let mut e: PROCESSENTRY32W = std::mem::zeroed();
        e.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut found = false;
        let mut ok = Process32FirstW(snap, &mut e) != 0;
        while ok {
            let len = e.szExeFile.iter().position(|&c| c == 0).unwrap_or(e.szExeFile.len());
            if is_streaming_app(&String::from_utf16_lossy(&e.szExeFile[..len])) {
                found = true;
                break;
            }
            ok = Process32NextW(snap, &mut e) != 0;
        }
        CloseHandle(snap);
        found
    }
}

#[cfg(not(windows))]
fn streaming_software_running() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_streaming_apps_by_name() {
        assert!(is_streaming_app("obs64.exe"));
        assert!(is_streaming_app("OBS64.EXE"));
        assert!(is_streaming_app("Streamlabs OBS.exe"));
        assert!(!is_streaming_app("StarCitizen.exe"));
        assert!(!is_streaming_app("obs-browser-page.exe"));
    }

    #[test]
    fn manual_wins_and_dismissed_obs_stays_off() {
        let mut s = State { manual: false, obs: true, obs_dismissed: false, grace_until: None, last: None };
        assert_eq!(current(&s, true), (true, "obs"));
        assert_eq!(current(&s, false), (false, ""));
        s.obs_dismissed = true;
        assert_eq!(current(&s, true), (false, ""));
        s.manual = true;
        assert_eq!(current(&s, true), (true, "manual"));
        s.manual = false;
        s.grace_until = Some(Instant::now() + GRACE);
        assert_eq!(current(&s, true), (true, "grace"));
    }
}
