//! Contracts you've taken, followed from Game.log's on-screen notices:
//! "Contract Accepted", "New Objective", "Objective Complete", "Contract
//! Complete / Failed / Abandoned". Used for the Dashboard's contract card
//! when the telemetry doesn't send one (Live today, and the PTU when a
//! contract isn't tracked).

use serde_json::{json, Value};

#[derive(Debug, Clone, PartialEq)]
pub struct Objective {
    pub text: String,
    pub done: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Contract {
    pub id: String,
    pub title: String,
    pub accepted_at: String,
    pub touched_at: String,
    pub objectives: Vec<Objective>,
}

#[derive(Debug, Default)]
pub struct Contracts {
    list: Vec<Contract>,
    /// Contracts you hid on the Dashboard (by id or title), until taken again.
    hidden: Vec<String>,
    /// Contracts that ended this session: (title, "Complete"/"Failed"/…, when).
    finished: Vec<(String, String, String)>,
}

/// "Deliver 12/24 SCU of X" and "Deliver 0/24 SCU of X" are the same objective.
fn key(text: &str) -> String {
    let mut out = String::new();
    let mut digits = false;
    for c in text.chars() {
        if c.is_ascii_digit() || (digits && (c == '/' || c == '.' || c == ',')) {
            if !digits {
                out.push('#');
            }
            digits = true;
        } else {
            digits = false;
            out.extend(c.to_lowercase());
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// "24 of 24" style counts in a hauling objective mean it's done.
fn count_full(text: &str) -> bool {
    let re = regex::Regex::new(r"(\d+(?:\.\d+)?)\s*/\s*(\d+(?:\.\d+)?)").unwrap();
    re.captures(text)
        .and_then(|c| Some((c[1].parse::<f64>().ok()?, c[2].parse::<f64>().ok()?)))
        .map(|(a, b)| b > 0.0 && a >= b)
        .unwrap_or(false)
}

impl Contracts {
    pub fn clear(&mut self) {
        self.list.clear();
        self.hidden.clear();
    }

    /// Hide a contract from the Dashboard (Bastion only; the game isn't touched).
    pub fn hide(&mut self, id: &str, title: &str) {
        for k in [id, title] {
            let k = k.trim().to_lowercase();
            if !k.is_empty() && !self.hidden.contains(&k) {
                self.hidden.push(k);
            }
        }
        self.list.retain(|c| c.id != id);
    }

    pub fn is_hidden(&self, id: &str, title: &str) -> bool {
        [id, title].iter().any(|k| !k.trim().is_empty() && self.hidden.contains(&k.trim().to_lowercase()))
    }

    pub fn accepted(&mut self, id: &str, title: &str, at: &str) {
        if id.is_empty() {
            return;
        }
        self.list.retain(|c| c.id != id);
        // Taking it again brings it back.
        let (i, t) = (id.to_lowercase(), title.trim().to_lowercase());
        self.hidden.retain(|h| *h != i && *h != t);
        self.list.push(Contract { id: id.into(), title: title.into(), accepted_at: at.into(), touched_at: at.into(), objectives: vec![] });
        // Keep it small: a player has at most a handful going.
        if self.list.len() > 12 {
            self.list.remove(0);
        }
    }

    pub fn ended(&mut self, id: &str) {
        self.list.retain(|c| c.id != id);
    }

    /// A contract ended in the game: note how, for the Contracts page.
    pub fn finished(&mut self, id: &str, title: &str, how: &str, at: &str) {
        let name = self.list.iter().find(|c| c.id == id).map(|c| c.title.clone()).unwrap_or_else(|| title.to_string());
        self.ended(id);
        if !name.is_empty() {
            self.finished.push((name, how.to_string(), at.to_string()));
            if self.finished.len() > 100 {
                self.finished.remove(0);
            }
        }
    }

    fn view(&self, c: &Contract) -> Value {
        let done = c.objectives.iter().filter(|o| o.done).count();
        json!({
            "id": c.id, "title": c.title, "accepted_at": c.accepted_at, "touched_at": c.touched_at,
            "objective": c.objectives.iter().find(|o| !o.done).map(|o| o.text.clone()),
            "done": done, "total": c.objectives.len(), "source": "gamelog",
            "objectives": c.objectives.iter().map(|o| json!({ "text": o.text, "done": o.done })).collect::<Vec<_>>(),
        })
    }

    /// Everything for the Contracts page: what you have going (newest first),
    /// and what ended this session.
    pub fn all(&self) -> Value {
        let mut active: Vec<&Contract> = self.list.iter().collect();
        active.sort_by(|a, b| b.touched_at.cmp(&a.touched_at));
        json!({
            "active": active.iter().map(|c| self.view(c)).collect::<Vec<_>>(),
            "finished": self.finished.iter().rev().map(|(t, h, at)| json!({ "title": t, "how": h, "at": at })).collect::<Vec<_>>(),
        })
    }

    /// A notice that belongs to a contract. Returns true if it changed anything.
    pub fn notice(&mut self, id: &str, phrase: &str, text: &str, at: &str) -> bool {
        let p = phrase.to_lowercase();
        if p.starts_with("contract") && ["fail", "abandon", "withdraw", "complete", "expire", "cancel"].iter().any(|w| p.contains(w)) {
            let had = self.list.len();
            let how = phrase.trim().trim_start_matches(|c: char| c.is_alphabetic()).trim();
            self.finished(id, text, if how.is_empty() { phrase } else { how }, at);
            return had != self.list.len();
        }
        if !p.contains("objective") {
            return false;
        }
        let Some(c) = self.list.iter_mut().find(|c| c.id == id) else { return false };
        c.touched_at = at.into();
        let k = key(text);
        let pos = c.objectives.iter().position(|o| key(&o.text) == k);
        if p.contains("fail") || p.contains("withdraw") || p.contains("remove") {
            if let Some(i) = pos {
                c.objectives.remove(i);
            }
            return true;
        }
        let done = p.contains("complete") || count_full(text);
        match pos {
            Some(i) => {
                c.objectives[i].text = text.into();
                c.objectives[i].done |= done;
            }
            None => c.objectives.push(Objective { text: text.into(), done }),
        }
        true
    }

    /// A contract with this title ended this session and hasn't been taken again.
    pub fn ended_title(&self, title: &str) -> bool {
        let t = title.trim().to_lowercase();
        !t.is_empty()
            && self.finished.iter().any(|(n, _, _)| n.trim().to_lowercase() == t)
            && !self.list.iter().any(|c| c.title.trim().to_lowercase() == t)
    }

    pub fn is_open(&self, id: &str) -> bool {
        self.list.iter().any(|c| c.id == id)
    }

    pub fn accepted_at(&self, title: &str) -> Option<String> {
        let t = title.trim().to_lowercase();
        self.list.iter().rev().find(|c| c.title.trim().to_lowercase() == t).map(|c| c.accepted_at.clone())
    }

    /// The contract you're most likely on: the one most recently touched.
    pub fn current(&self) -> Option<Value> {
        let c = self.list.iter().max_by(|a, b| a.touched_at.cmp(&b.touched_at))?;
        let done = c.objectives.iter().filter(|o| o.done).count();
        let next = c.objectives.iter().find(|o| !o.done).map(|o| o.text.clone());
        Some(json!({
            "id": c.id,
            "title": c.title,
            "giver": Value::Null,
            "objective": next,
            "done": done,
            "total": c.objectives.len(),
            "ends_at": Value::Null,
            "accepted_at": c.accepted_at,
            "objectives": c.objectives.iter().map(|o| json!({ "text": o.text, "done": o.done })).collect::<Vec<_>>(),
            "others": self.list.len() - 1,
            "source": "gamelog",
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hauling_contract_from_the_log() {
        let mut c = Contracts::default();
        assert!(c.current().is_none());
        c.accepted("m1", "Cargo Hauling Opportunity with Ling Hauling", "2026-12-18T10:40:15Z");
        for (t, s) in [("Deliver 0/24 SCU of Distilled Spirits to Stanton System", "a"), ("Deliver 0/12 SCU of Party Favors to Stanton System", "b")] {
            assert!(c.notice("m1", "New Objective", t, &format!("2026-12-18T10:40:1{}Z", if s == "a" { 5 } else { 6 })));
        }
        let v = c.current().unwrap();
        assert_eq!(v["title"], "Cargo Hauling Opportunity with Ling Hauling");
        assert_eq!(v["total"], 2);
        assert_eq!(v["done"], 0);
        assert_eq!(v["objective"], "Deliver 0/24 SCU of Distilled Spirits to Stanton System");
        // Progress replaces the same objective; a full count means done.
        c.notice("m1", "New Objective", "Deliver 24/24 SCU of Distilled Spirits to Stanton System", "2026-12-18T10:50:00Z");
        let v = c.current().unwrap();
        assert_eq!((v["total"].as_u64(), v["done"].as_u64()), (Some(2), Some(1)));
        assert_eq!(v["objective"], "Deliver 0/12 SCU of Party Favors to Stanton System");
        c.notice("m1", "Objective Complete", "Deliver 12/12 SCU of Party Favors to Stanton System", "2026-12-18T10:55:00Z");
        assert_eq!(c.current().unwrap()["done"], 2);
        // Notices for someone else's contract change nothing.
        assert!(!c.notice("zz", "New Objective", "Kill 5", "2026-12-18T11:00:00Z"));
        c.notice("m1", "Contract Complete", "Cargo Hauling Opportunity with Ling Hauling", "2026-12-18T11:00:00Z");
        assert!(c.current().is_none());
    }

    #[test]
    fn the_latest_touched_contract_is_current() {
        let mut c = Contracts::default();
        c.accepted("a", "First", "2026-12-18T10:00:00Z");
        c.accepted("b", "Second", "2026-12-18T10:05:00Z");
        assert_eq!(c.current().unwrap()["title"], "Second");
        assert_eq!(c.current().unwrap()["others"], 1);
        c.notice("a", "New Objective", "Go there", "2026-12-18T10:10:00Z");
        assert_eq!(c.current().unwrap()["title"], "First");
        c.notice("a", "Contract Failed", "First", "2026-12-18T10:11:00Z");
        assert_eq!(c.current().unwrap()["title"], "Second");
        let all = c.all();
        assert_eq!(all["active"].as_array().unwrap().len(), 1);
        assert_eq!(all["finished"][0]["title"], "First");
        assert_eq!(all["finished"][0]["how"], "Failed");
        assert_eq!(c.accepted_at("second").as_deref(), Some("2026-12-18T10:05:00Z"));
        // Hiding by hand: gone, and a telemetry contract with that title is hidden too.
        c.hide("b", "Second");
        assert!(c.current().is_none());
        assert!(c.is_hidden("", "second") && c.is_hidden("b", ""));
        c.accepted("b", "Second", "2026-12-18T10:20:00Z");
        assert!(!c.is_hidden("b", "Second"));
        assert_eq!(c.current().unwrap()["title"], "Second");
    }
}

#[cfg(test)]
mod real_log {
    /// Runs on a real Game.log when BASTION_TEST_GAMELOG points at one.
    #[test]
    fn real_game_log() {
        let Ok(p) = std::env::var("BASTION_TEST_GAMELOG") else { return };
        let text = String::from_utf8_lossy(&std::fs::read(p).unwrap()).to_string();
        let mut c = super::Contracts::default();
        for line in text.lines() {
            match crate::gamelog::parse_line(line) {
                Some(crate::gamelog::LogEvent::ContractAccepted { at, name, mission }) => c.accepted(&mission, &name, &at),
                Some(crate::gamelog::LogEvent::ContractNotice { at, mission, phrase, text }) => { c.notice(&mission, &phrase, &text, &at); }
                Some(crate::gamelog::LogEvent::ContractComplete { mission, .. }) => c.ended(&mission),
                _ => {}
            }
        }
        println!("{}", serde_json::to_string_pretty(&c.current()).unwrap());
    }
}
