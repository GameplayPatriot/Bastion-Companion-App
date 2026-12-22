//! Play time. A game session is one Game.log: it runs from the log's first
//! timestamped line to its last. Sessions come from what Bastion sees live and
//! from the old logs the game keeps in `logbackups`, so the total also covers
//! sessions from before Bastion was installed (as far back as those logs go).
//! Each install (LIVE, PTU, …) keeps its own `playtime.json`.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

pub const FILE: &str = "playtime.json";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PlaySession {
    pub start: String,
    pub end: String,
    pub minutes: u32,
    /// "log" (read from a saved game log) or "live" (seen by Bastion).
    #[serde(default)]
    pub source: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PlayLog {
    pub sessions: Vec<PlaySession>,
    /// The player's own rough estimate of time played before the oldest saved
    /// log (added to the total, shown as approximate).
    #[serde(default)]
    pub estimate_minutes: u64,
    /// When they say they started playing, e.g. "2017" (optional, just shown).
    #[serde(default)]
    pub playing_since: String,
}

/// Most an estimate can be: 100,000 hours.
pub const MAX_ESTIMATE_MINUTES: u64 = 100_000 * 60;

fn key(ts: &str) -> &str {
    &ts[..ts.len().min(19)] // to the second
}

pub fn parse(ts: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(ts).ok().map(|d| d.with_timezone(&Utc))
}

pub fn minutes_between(start: &str, end: &str) -> Option<u32> {
    let (a, b) = (parse(start)?, parse(end)?);
    let m = (b - a).num_seconds() / 60;
    (m >= 0).then_some(m as u32)
}

impl PlayLog {
    /// Add a session, or lengthen one already there (same start). Sessions under
    /// a minute are ignored. Returns true if anything changed.
    pub fn add(&mut self, start: &str, end: &str, source: &str) -> bool {
        let Some(minutes) = minutes_between(start, end) else { return false };
        if minutes < 1 {
            return false;
        }
        if let Some(s) = self.sessions.iter_mut().find(|s| key(&s.start) == key(start)) {
            if minutes > s.minutes {
                s.end = end.to_string();
                s.minutes = minutes;
                return true;
            }
            return false;
        }
        self.sessions.push(PlaySession { start: start.to_string(), end: end.to_string(), minutes, source: source.to_string() });
        self.sessions.sort_by(|a, b| a.start.cmp(&b.start));
        true
    }

    /// Set (or clear, with 0) the estimate of time before the saved logs.
    pub fn set_estimate(&mut self, minutes: u64, since: &str) {
        self.estimate_minutes = minutes.min(MAX_ESTIMATE_MINUTES);
        self.playing_since = since.trim().chars().take(20).collect();
    }

    /// Minutes in all sessions except the one starting at `except` (the live
    /// one), plus the estimate.
    pub fn total_except(&self, except: Option<&str>) -> u64 {
        self.estimate_minutes + self.sessions.iter().filter(|s| except.map(|e| key(&s.start) != key(e)).unwrap_or(true)).map(|s| s.minutes as u64).sum::<u64>()
    }

    /// Totals and the recent sessions, for the Play time window. `live` is the
    /// session in progress (start, end so far), counted once.
    pub fn summary(&self, live: Option<(&str, &str)>, now: DateTime<Utc>) -> Value {
        let mut all = PlayLog { sessions: self.sessions.clone(), ..Default::default() };
        if let Some((s, e)) = live {
            all.add(s, e, "live");
        }
        let total: u64 = all.sessions.iter().map(|s| s.minutes as u64).sum();
        let within = |days: i64| -> u64 {
            let from = now - chrono::Duration::days(days);
            all.sessions.iter().filter(|s| parse(&s.start).map(|d| d >= from).unwrap_or(false)).map(|s| s.minutes as u64).sum::<u64>()
        };
        let longest = all.sessions.iter().max_by_key(|s| s.minutes).cloned();
        let n = all.sessions.len() as u64;
        let recent: Vec<&PlaySession> = all.sessions.iter().rev().take(100).collect();
        json!({
            "total_minutes": total + self.estimate_minutes,
            "counted_minutes": total,
            "estimate_minutes": self.estimate_minutes,
            "playing_since": self.playing_since,
            "sessions": n,
            "since": all.sessions.first().map(|s| s.start.clone()),
            "week_minutes": within(7),
            "month_minutes": within(30),
            "average_minutes": if n > 0 { total / n } else { 0 },
            "longest": longest,
            "recent": recent,
            "live_start": live.map(|l| l.0.to_string()),
        })
    }
}

/// The timestamp at the start of a Game.log line: `<2026-12-12T13:31:00.123Z> …`
pub fn ts_of(line: &str) -> Option<&str> {
    let rest = line.strip_prefix('<')?;
    let end = rest.find('>')?;
    let ts = &rest[..end];
    (end >= 19 && end <= 40 && ts.as_bytes()[0].is_ascii_digit() && ts.as_bytes().get(10) == Some(&b'T')).then_some(ts)
}

/// First and last timestamp in a log, reading only its start and end.
pub fn span_of(path: &Path) -> Option<(String, String)> {
    const HEAD: u64 = 256 * 1024;
    const TAIL: u64 = 512 * 1024;
    let mut f = std::fs::File::open(path).ok()?;
    let len = f.metadata().ok()?.len();
    let mut head = Vec::new();
    (&mut f).take(HEAD).read_to_end(&mut head).ok()?;
    let first = String::from_utf8_lossy(&head).lines().find_map(|l| ts_of(l).map(str::to_string))?;
    let from = len.saturating_sub(TAIL);
    f.seek(SeekFrom::Start(from)).ok()?;
    let mut tail = Vec::new();
    f.take(TAIL).read_to_end(&mut tail).ok()?;
    let last = String::from_utf8_lossy(&tail).lines().filter_map(|l| ts_of(l).map(str::to_string)).last()?;
    Some((first, last))
}

/// Game.log and every saved log in `logbackups` next to it.
pub fn log_files(game_log: &Path) -> Vec<PathBuf> {
    let mut files = vec![game_log.to_path_buf()];
    if let Some(dir) = game_log.parent().map(|d| d.join("logbackups")) {
        if let Ok(rd) = std::fs::read_dir(dir) {
            files.extend(rd.flatten().map(|e| e.path()).filter(|p| p.extension().and_then(|x| x.to_str()).map(|x| x.eq_ignore_ascii_case("log")).unwrap_or(false)));
        }
    }
    files
}

/// The RSI account a game log belongs to: the handle from its
/// "Login Success" line (read until found, at most the first 64 MB).
pub fn handle_of(path: &Path) -> Option<String> {
    use std::io::BufRead;
    let f = std::fs::File::open(path).ok()?;
    let mut r = std::io::BufReader::new(f.take(64 * 1024 * 1024));
    let mut buf = Vec::new();
    loop {
        buf.clear();
        if r.read_until(b'\n', &mut buf).ok()? == 0 {
            return None;
        }
        let line = String::from_utf8_lossy(&buf);
        if line.contains("Login Success") {
            if let Some(crate::gamelog::LogEvent::Login { handle }) = crate::gamelog::parse_line(line.trim_end()) {
                return Some(handle);
            }
        }
    }
}

/// Add every session found in an install's logs. Returns how many logs were read.
pub fn scan_into(log: &mut PlayLog, game_log: &Path) -> usize {
    scan_into_for(log, game_log, None)
}

/// The same, keeping only logs whose account `keep` accepts (by handle,
/// None when a log has no login). `keep` None = every log.
pub fn scan_into_for(log: &mut PlayLog, game_log: &Path, keep: Option<&dyn Fn(Option<&str>) -> bool>) -> usize {
    let mut read = 0;
    for f in log_files(game_log) {
        if let Some(k) = keep {
            if !k(handle_of(&f).as_deref()) {
                continue;
            }
        }
        if let Some((a, b)) = span_of(&f) {
            read += 1;
            log.add(&a, &b, "log");
        }
    }
    read
}

/// Is the game running? On Windows: is StarCitizen.exe in the process list
/// (just the list of program names; nothing is read from the game). Elsewhere,
/// or if that fails: was Game.log written in the last 15 minutes.
pub fn game_running(game_log: &Path) -> bool {
    #[cfg(windows)]
    if let Some(r) = process_running("StarCitizen.exe") {
        return r;
    }
    std::fs::metadata(game_log)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.elapsed().ok())
        .map(|age| age.as_secs() < 15 * 60)
        .unwrap_or(false)
}

#[cfg(windows)]
fn process_running(exe: &str) -> Option<bool> {
    use std::os::windows::process::CommandExt;
    let out = std::process::Command::new("tasklist")
        .args(["/FI", &format!("IMAGENAME eq {exe}"), "/NH", "/FO", "CSV"])
        .creation_flags(0x0800_0000)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).to_ascii_lowercase().contains(&exe.to_ascii_lowercase()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sessions_from_logs_are_counted_once() {
        let dir = tempfile::tempdir().unwrap();
        let live = dir.path().join("LIVE");
        std::fs::create_dir_all(live.join("logbackups")).unwrap();
        let log = |a: &str, b: &str| format!("header without a time\n<{a}> Log started\n<{a}> more\nno time here\n<{b}> last line\ntrailing\n");
        std::fs::write(live.join("logbackups").join("old.log"), log("2026-12-10T18:00:00.000Z", "2026-12-10T21:30:00.000Z")).unwrap();
        std::fs::write(live.join("logbackups").join("tiny.log"), log("2026-12-11T10:00:00.000Z", "2026-12-11T10:00:20.000Z")).unwrap();
        std::fs::write(live.join("Game.log"), log("2026-12-12T19:00:00.000Z", "2026-12-12T20:15:00.000Z")).unwrap();
        let mut pl = PlayLog::default();
        assert_eq!(scan_into(&mut pl, &live.join("Game.log")), 3);
        assert_eq!(pl.sessions.len(), 2); // the 20-second one doesn't count
        assert_eq!(pl.total_except(None), 210 + 75);
        // Scanning again adds nothing; the live session growing lengthens it.
        assert_eq!(scan_into(&mut pl, &live.join("Game.log")), 3);
        assert_eq!(pl.sessions.len(), 2);
        assert!(pl.add("2026-12-12T19:00:00.000Z", "2026-12-12T22:00:00.000Z", "live"));
        assert_eq!(pl.total_except(None), 210 + 180);
        // The live session is counted once in the summary.
        let now = parse("2026-12-13T12:00:00Z").unwrap();
        let s = pl.summary(Some(("2026-12-12T19:00:00.000Z", "2026-12-12T22:30:00.000Z")), now);
        assert_eq!(s["total_minutes"], 210 + 210);
        assert_eq!(s["sessions"], 2);
        assert_eq!(s["longest"]["minutes"], 210);
        assert_eq!(s["week_minutes"], 420);
        // An estimate for before the logs adds to the total, not to the stats.
        pl.set_estimate(1200 * 60, " 2017 ");
        let s = pl.summary(None, now);
        assert_eq!(s["counted_minutes"], 210 + 180);
        assert_eq!(s["total_minutes"], 1200 * 60 + 390);
        assert_eq!(s["playing_since"], "2017");
        assert_eq!(s["sessions"], 2);
        assert_eq!(pl.total_except(None), 1200 * 60 + 390);
        pl.set_estimate(u64::MAX, "");
        assert_eq!(pl.estimate_minutes, MAX_ESTIMATE_MINUTES);
    }

    #[test]
    fn reads_line_timestamps() {
        assert_eq!(ts_of("<2026-12-12T13:31:00.123Z> [Notice] x"), Some("2026-12-12T13:31:00.123Z"));
        assert_eq!(ts_of("<Init> something"), None);
        assert_eq!(ts_of("plain"), None);
    }
}
