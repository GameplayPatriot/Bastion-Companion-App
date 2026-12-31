//! Notices when Bastion's windows stop answering, and says why if it can.
//!
//! Every few seconds a small job is sent to the thread that runs the windows.
//! If it isn't picked up for a while, the windows are frozen: the log gets a
//! line naming the last thing that thread was asked to do, and a note is left
//! in the data folder. If Bastion has to be closed by hand, the next start
//! finds the note and lists it under recent problems (and so in bug reports).
//! Only Bastion's own requests are noted; nothing about the game or the PC.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::AppHandle;

/// How often the windows' thread is asked to answer.
const EVERY: Duration = Duration::from_secs(3);
/// No answer for this long: frozen.
const FROZEN_AFTER: u64 = 15;
/// The note left while frozen (gone again when the windows answer).
const NOTE: &str = "froze.txt";
/// Recent requests kept for the note.
const KEEP: usize = 12;

/// Seconds since 1970 when the windows' thread last answered.
static BEAT: AtomicU64 = AtomicU64::new(0);
/// The last few requests: (what, when, seconds since 1970).
static RECENT: Mutex<VecDeque<(String, u64)>> = Mutex::new(VecDeque::new());

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Note a request (a command from a page, a hotkey, a tray click).
pub fn note(what: &str) {
    // The overlay's "still alive" ping says nothing useful.
    if matches!(what, "overlay_ping" | "overlay_in_front") {
        return;
    }
    let what: String = what.chars().filter(|c| !c.is_control()).take(60).collect();
    let mut r = RECENT.lock().unwrap_or_else(|p| p.into_inner());
    // A page asking for the same thing over and over counts once.
    if r.back().is_some_and(|(w, _)| *w == what) {
        if let Some(last) = r.back_mut() {
            last.1 = now();
        }
        return;
    }
    r.push_back((what, now()));
    while r.len() > KEEP {
        r.pop_front();
    }
}

fn recent_text(now_s: u64) -> String {
    let r = RECENT.lock().unwrap_or_else(|p| p.into_inner());
    if r.is_empty() {
        return "nothing".into();
    }
    r.iter().rev().map(|(w, t)| format!("{w} ({}s before)", now_s.saturating_sub(*t))).collect::<Vec<_>>().join(", ")
}

fn note_path(dir: &std::path::Path) -> PathBuf {
    dir.join(NOTE)
}

/// At start-up: if the last run froze and was closed while frozen, say so.
pub fn check_last_run(dir: &std::path::Path) {
    let p = note_path(dir);
    let Ok(text) = std::fs::read_to_string(&p) else { return };
    let _ = std::fs::remove_file(&p);
    let text: String = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect::<Vec<_>>().join(" ");
    pi_core::problems::record("freeze", "Last run", &format!("Bastion's windows froze and it was closed while frozen. {text}"));
}

/// Start watching. Runs for the life of the app on its own thread.
pub fn start(app: &AppHandle, dir: PathBuf) {
    BEAT.store(now(), Relaxed);
    let app = app.clone();
    std::thread::Builder::new()
        .name("watchdog".into())
        .spawn(move || {
            let mut frozen_since: Option<u64> = None;
            let mut sent_at = Instant::now();
            loop {
                // Ask the windows' thread to answer; it notes the time when it does.
                let _ = app.run_on_main_thread(|| BEAT.store(now(), Relaxed));
                std::thread::sleep(EVERY);
                let (n, beat) = (now(), BEAT.load(Relaxed));
                // The PC was asleep: not a freeze.
                if sent_at.elapsed() > EVERY * 4 {
                    BEAT.store(n, Relaxed);
                    sent_at = Instant::now();
                    continue;
                }
                sent_at = Instant::now();
                let quiet = n.saturating_sub(beat);
                match frozen_since {
                    None if quiet >= FROZEN_AFTER => {
                        frozen_since = Some(beat);
                        let last = recent_text(beat);
                        pi_core::applog::error(&format!("Bastion's windows stopped answering {quiet}s ago. Last requests: {last}"));
                        let when = chrono::Local::now().format("%Y-%m-%d %H:%M:%S");
                        let _ = std::fs::write(note_path(&dir), format!("Stopped answering at about {when}.\nLast requests: {last}\n"));
                    }
                    Some(since) if quiet < FROZEN_AFTER => {
                        frozen_since = None;
                        pi_core::applog::warn(&format!("Bastion's windows are answering again after about {}s", n.saturating_sub(since)));
                        let _ = std::fs::remove_file(note_path(&dir));
                    }
                    _ => {}
                }
            }
        })
        .ok();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notes_requests_once_each_and_keeps_the_last_few() {
        for i in 0..20 {
            note(&format!("cmd{i}"));
            note(&format!("cmd{i}"));
        }
        let r = RECENT.lock().unwrap();
        assert_eq!(r.len(), KEEP);
        assert_eq!(r.back().unwrap().0, "cmd19");
        assert_eq!(r.iter().filter(|(w, _)| w == "cmd19").count(), 1);
    }

    #[test]
    fn a_left_note_becomes_a_problem_and_is_removed() {
        let dir = std::env::temp_dir().join(format!("bastion-wd-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(NOTE), "Stopped answering at about 2026-12-31 01:01:30.\nLast requests: hotkey dock (2s before)\n").unwrap();
        check_last_run(&dir);
        assert!(!dir.join(NOTE).exists());
        assert!(pi_core::problems::list().iter().any(|p| p.source == "freeze" && p.text.contains("hotkey dock")));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
