//! Recent problems: every error Bastion showed you or ran into, with a short
//! code (like E7F3A) that's also on the error message and in the log, so a
//! problem can be pointed at. Kept in memory (the last 30) and written to the
//! app log; nothing is sent anywhere unless you send a bug report.

use serde::Serialize;
use std::collections::VecDeque;
use std::sync::Mutex;

pub const MAX: usize = 30;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Problem {
    pub code: String,
    /// Local time, "2026-12-29 19:55:02".
    pub at: String,
    /// "ui" (an error message), "command" (a request that failed), "crash" (the page broke).
    pub source: String,
    /// The page or window it happened on.
    pub place: String,
    pub text: String,
    /// The same problem again within a minute: counted, not listed twice.
    pub count: u32,
}

static LIST: Mutex<VecDeque<Problem>> = Mutex::new(VecDeque::new());

fn one_line(s: &str, max: usize) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(max).collect()
}

/// A short code from the time and the text: "E" and four hex digits.
fn code_for(text: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    text.hash(&mut h);
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0).hash(&mut h);
    format!("E{:04X}", h.finish() & 0xFFFF)
}

/// Note a problem; returns its code. The same text from the same place within
/// a minute keeps its first code and is counted.
pub fn record(source: &str, place: &str, text: &str) -> String {
    let source = one_line(source, 20);
    let place = one_line(place, 60);
    let text = one_line(text, 400);
    if text.is_empty() {
        return String::new();
    }
    let now = chrono::Local::now();
    let mut l = LIST.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(p) = l.iter_mut().find(|p| p.text == text && p.place == place) {
        let recent = chrono::NaiveDateTime::parse_from_str(&p.at, "%Y-%m-%d %H:%M:%S")
            .map(|t| (now.naive_local() - t).num_seconds() < 60).unwrap_or(false);
        if recent {
            p.count += 1;
            return p.code.clone();
        }
    }
    let code = code_for(&format!("{place}{text}"));
    crate::applog::warn(&format!("Problem {code} [{source}] on {}: {text}", if place.is_empty() { "?" } else { &place }));
    l.push_front(Problem { code: code.clone(), at: now.format("%Y-%m-%d %H:%M:%S").to_string(), source, place, text, count: 1 });
    l.truncate(MAX);
    code
}

pub fn list() -> Vec<Problem> {
    LIST.lock().unwrap_or_else(|p| p.into_inner()).iter().cloned().collect()
}

pub fn clear() {
    LIST.lock().unwrap_or_else(|p| p.into_inner()).clear();
}

/// For the top of a bug report: the recent problems, newest first.
pub fn summary() -> String {
    let l = list();
    if l.is_empty() {
        return "Recent problems: none since Bastion started.\n".into();
    }
    let mut s = format!("Recent problems ({}), newest first:\n", l.len());
    for p in l {
        s.push_str(&format!("  {} {} [{}] on {}{}: {}\n", p.code, p.at, p.source, if p.place.is_empty() { "?" } else { &p.place }, if p.count > 1 { format!(" (×{})", p.count) } else { String::new() }, p.text));
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_counts_repeats_and_keeps_thirty() {
        clear();
        let a = record("command", "shop", "UEX error:   rate\nlimit");
        assert!(a.starts_with('E') && a.len() == 5);
        assert_eq!(record("ui", "shop", "UEX error: rate limit"), a);
        let l = list();
        assert_eq!((l.len(), l[0].count, l[0].text.as_str()), (1, 2, "UEX error: rate limit"));
        for i in 0..40 {
            record("ui", "x", &format!("problem {i}"));
        }
        assert_eq!(list().len(), MAX);
        assert!(summary().contains("problem 39"));
        assert_eq!(record("ui", "x", "  "), "");
        clear();
    }
}
