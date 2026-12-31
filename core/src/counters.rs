//! Your own counters ("Hauling run", "Bounty: VHRT"): tap + each time you
//! finish one. They live in Bastion only: nothing here reads or touches the
//! game. Each + keeps its time, so a counter can say how long one usually
//! takes and when the last one was.

use serde::{Deserialize, Serialize};

/// Most counters kept at once.
pub const MAX: usize = 30;
/// Times kept per counter (the newest).
pub const MAX_TAPS: usize = 200;
/// Highest goal.
pub const MAX_GOAL: u32 = 100_000;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Counter {
    pub id: String,
    pub name: String,
    pub count: i64,
    /// How many you're aiming for, if any ("10 of 25").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub goal: Option<u32>,
    /// When each + was tapped (Unix ms), oldest first, the newest MAX_TAPS.
    #[serde(default)]
    pub taps: Vec<i64>,
    pub created_at: i64,
}

/// Tidy a name: one line, at most 40 characters, "Counter" when empty.
pub fn clean_name(name: &str) -> String {
    let n: String = name.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(40).collect();
    if n.is_empty() { "Counter".into() } else { n }
}

fn clean_goal(goal: Option<u32>) -> Option<u32> {
    goal.filter(|g| *g > 0).map(|g| g.min(MAX_GOAL))
}

/// Make a new counter at 0, first in the list.
pub fn add(list: &mut Vec<Counter>, id: String, name: &str, goal: Option<u32>, now: i64) -> Result<Counter, String> {
    if list.len() >= MAX {
        return Err(format!("You can have up to {MAX} counters. Remove one first"));
    }
    let c = Counter { id, name: clean_name(name), count: 0, goal: clean_goal(goal), taps: vec![], created_at: now };
    list.insert(0, c.clone());
    Ok(c)
}

/// plus, minus, reset or remove. Minus takes back the last + (and its time).
pub fn act(list: &mut Vec<Counter>, id: &str, what: &str, now: i64) -> Result<(), String> {
    let i = list.iter().position(|c| c.id == id).ok_or("That counter is gone")?;
    let c = &mut list[i];
    match what {
        "plus" => {
            c.count = c.count.saturating_add(1);
            c.taps.push(now);
            if c.taps.len() > MAX_TAPS {
                let over = c.taps.len() - MAX_TAPS;
                c.taps.drain(..over);
            }
        }
        "minus" => {
            if c.count > 0 {
                c.count -= 1;
                c.taps.pop();
            }
        }
        "reset" => {
            c.count = 0;
            c.taps.clear();
        }
        "remove" => {
            list.remove(i);
        }
        _ => return Err(format!("Unknown counter action {what}")),
    }
    Ok(())
}

/// Rename a counter and set (or clear) its goal.
pub fn edit(list: &mut [Counter], id: &str, name: &str, goal: Option<u32>) -> Result<(), String> {
    let c = list.iter_mut().find(|c| c.id == id).ok_or("That counter is gone")?;
    c.name = clean_name(name);
    c.goal = clean_goal(goal);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counting_up_and_down() {
        let mut l = vec![];
        let c = add(&mut l, "a".into(), "  Hauling\nrun ", Some(0), 1).unwrap();
        assert_eq!((c.name.as_str(), c.goal, c.count), ("Hauling run", None, 0));
        act(&mut l, "a", "plus", 10).unwrap();
        act(&mut l, "a", "plus", 20).unwrap();
        assert_eq!((l[0].count, l[0].taps.clone()), (2, vec![10, 20]));
        act(&mut l, "a", "minus", 30).unwrap();
        assert_eq!((l[0].count, l[0].taps.clone()), (1, vec![10]));
        act(&mut l, "a", "minus", 30).unwrap();
        act(&mut l, "a", "minus", 30).unwrap();
        assert_eq!(l[0].count, 0, "never below 0");
        act(&mut l, "a", "plus", 40).unwrap();
        act(&mut l, "a", "reset", 50).unwrap();
        assert_eq!((l[0].count, l[0].taps.len()), (0, 0));
        edit(&mut l, "a", "", Some(500_000)).unwrap();
        assert_eq!((l[0].name.as_str(), l[0].goal), ("Counter", Some(MAX_GOAL)));
        act(&mut l, "a", "remove", 0).unwrap();
        assert!(l.is_empty());
        assert!(act(&mut l, "a", "plus", 0).is_err());
    }

    #[test]
    fn limits() {
        let mut l = vec![];
        for i in 0..MAX {
            add(&mut l, format!("c{i}"), "x", None, 0).unwrap();
        }
        assert!(add(&mut l, "z".into(), "x", None, 0).is_err());
        for t in 0..(MAX_TAPS as i64 + 5) {
            act(&mut l, "c0", "plus", t).unwrap();
        }
        let c = l.iter().find(|c| c.id == "c0").unwrap();
        assert_eq!(c.count, MAX_TAPS as i64 + 5);
        assert_eq!((c.taps.len(), c.taps[0]), (MAX_TAPS, 5));
    }
}
