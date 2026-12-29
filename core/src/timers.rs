//! Your own countdown timers ("Hangar mission", "Drink water"). They live in
//! Bastion only: nothing here reads or touches the game.
//!
//! A timer is running (it has `ends_at`), paused (it has `left_s`) or done
//! (its `ends_at` has passed). Times are Unix milliseconds so every window
//! counts down from the same moment.

use serde::{Deserialize, Serialize};

/// Most timers kept at once; the oldest finished ones go first.
pub const MAX: usize = 30;
/// Longest timer: 7 days.
pub const MAX_SECONDS: u64 = 7 * 24 * 3600;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Timer {
    pub id: String,
    pub name: String,
    /// The length it was set to, for Restart and the progress bar.
    pub total_s: u64,
    /// When it ends, while running.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ends_at: Option<i64>,
    /// Seconds left, while paused.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left_s: Option<u64>,
    pub created_at: i64,
}

impl Timer {
    pub fn done(&self, now: i64) -> bool {
        self.ends_at.is_some_and(|e| e <= now)
    }
}

/// Tidy a name: one line, at most 40 characters, "Timer" when empty.
pub fn clean_name(name: &str) -> String {
    let n: String = name.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(40).collect();
    if n.is_empty() { "Timer".into() } else { n }
}

/// Start a new timer now. Errors on a length of zero or over 7 days.
pub fn add(list: &mut Vec<Timer>, id: String, name: &str, seconds: u64, now: i64) -> Result<Timer, String> {
    if seconds == 0 || seconds > MAX_SECONDS {
        return Err("A timer can be from 1 second to 7 days".into());
    }
    let t = Timer { id, name: clean_name(name), total_s: seconds, ends_at: Some(now + seconds as i64 * 1000), left_s: None, created_at: now };
    list.insert(0, t.clone());
    // Over the limit: drop finished ones first, oldest first, then the oldest of the rest.
    while list.len() > MAX {
        let i = list.iter().rposition(|t| t.done(now)).unwrap_or(list.len() - 1);
        list.remove(i);
    }
    Ok(t)
}

/// pause, resume, restart, remove, or clear_done (removes every finished timer).
pub fn act(list: &mut Vec<Timer>, id: &str, what: &str, now: i64) -> Result<(), String> {
    if what == "clear_done" {
        list.retain(|t| !t.done(now));
        return Ok(());
    }
    let i = list.iter().position(|t| t.id == id).ok_or("That timer is gone")?;
    let t = &mut list[i];
    match what {
        "pause" => {
            if let Some(e) = t.ends_at.filter(|e| *e > now) {
                t.left_s = Some(((e - now) as u64).div_ceil(1000));
                t.ends_at = None;
            }
        }
        "resume" => {
            if let Some(l) = t.left_s.take() {
                t.ends_at = Some(now + l as i64 * 1000);
            }
        }
        "restart" => {
            t.left_s = None;
            t.ends_at = Some(now + t.total_s as i64 * 1000);
        }
        "remove" => {
            list.remove(i);
        }
        _ => return Err(format!("Unknown timer action {what}")),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pause_resume_restart() {
        let mut l = vec![];
        let t = add(&mut l, "a".into(), "  Hangar\nmission ", 300, 1_000).unwrap();
        assert_eq!(t.name, "Hangar mission");
        assert_eq!(t.ends_at, Some(301_000));
        act(&mut l, "a", "pause", 61_500).unwrap();
        assert_eq!((l[0].ends_at, l[0].left_s), (None, Some(240)));
        act(&mut l, "a", "resume", 100_000).unwrap();
        assert_eq!((l[0].ends_at, l[0].left_s), (Some(340_000), None));
        assert!(!l[0].done(339_999) && l[0].done(340_000));
        act(&mut l, "a", "restart", 400_000).unwrap();
        assert_eq!(l[0].ends_at, Some(700_000));
        act(&mut l, "a", "remove", 0).unwrap();
        assert!(l.is_empty());
        assert!(act(&mut l, "a", "pause", 0).is_err());
    }

    #[test]
    fn limits_and_clearing() {
        let mut l = vec![];
        assert!(add(&mut l, "z".into(), "", 0, 0).is_err());
        assert!(add(&mut l, "z".into(), "", MAX_SECONDS + 1, 0).is_err());
        assert_eq!(add(&mut l, "e".into(), "", 1, 0).unwrap().name, "Timer");
        // A finished one is the first to go when the list is full.
        for i in 0..MAX {
            add(&mut l, format!("t{i}"), "x", 1000, 5_000).unwrap();
        }
        assert_eq!(l.len(), MAX);
        assert!(l.iter().all(|t| t.id != "e"));
        add(&mut l, "d".into(), "done soon", 1, 10_000).unwrap();
        act(&mut l, "", "clear_done", 20_000).unwrap();
        assert!(l.iter().all(|t| t.id != "d"));
    }
}
