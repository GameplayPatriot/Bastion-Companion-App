//! aUEC ledger. Telemetry gives the live balance but no purchase events, so
//! every change in balance is recorded as a transaction with where you were.

use crate::events::Transaction;
use crate::store::new_id;
use serde::{Deserialize, Serialize};

const MAX_ENTRIES: usize = 5000;

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Ledger {
    pub entries: Vec<Transaction>,
    pub last_balance: Option<i64>,
    /// First balance seen since the app started.
    #[serde(skip)]
    pub session_start: Option<i64>,
}

impl Ledger {
    /// Feed a balance reading. Returns a new transaction if it changed.
    pub fn observe(&mut self, balance: i64, location: &str, vehicle: Option<&str>) -> Option<Transaction> {
        let first_this_run = self.session_start.is_none();
        if first_this_run {
            self.session_start = Some(balance);
        }
        let prev = self.last_balance.replace(balance)?;
        if prev == balance {
            return None;
        }
        let tx = Transaction {
            id: new_id(),
            at: chrono::Utc::now().to_rfc3339(),
            delta: balance - prev,
            balance,
            location: location.to_string(),
            vehicle: vehicle.map(str::to_string),
            note: if first_this_run {
                "Change since the app last ran".into()
            } else {
                String::new()
            },
            kind: String::new(),
            source: String::new(),
        };
        self.entries.push(tx.clone());
        if self.entries.len() > MAX_ENTRIES {
            let extra = self.entries.len() - MAX_ENTRIES;
            self.entries.drain(..extra);
        }
        Some(tx)
    }

    /// Label an entry and say what kind it is (see `Transaction::kind`).
    pub fn label(&mut self, id: &str, note: &str, kind: &str) -> Option<Transaction> {
        let e = self.entries.iter_mut().find(|e| e.id == id)?;
        e.note = note.to_string();
        e.kind = kind.to_string();
        Some(e.clone())
    }

    /// A transaction you add yourself, for one Bastion missed. It never
    /// changes the balance Bastion tracks.
    pub fn add_manual(&mut self, delta: i64, note: &str, location: &str, at: &str) -> Transaction {
        let tx = Transaction {
            id: new_id(),
            at: at.to_string(),
            delta,
            balance: 0,
            location: location.to_string(),
            vehicle: None,
            note: note.to_string(),
            kind: "manual".into(),
            source: String::new(),
        };
        // Keep the list in time order.
        let pos = self.entries.iter().position(|e| e.at.as_str() > at).unwrap_or(self.entries.len());
        self.entries.insert(pos, tx.clone());
        tx
    }

    /// An entry from a Game.log line while telemetry is paused: a shop
    /// purchase or sale (with its price), or a finished mission (amount 0
    /// until you add it). There's no balance to go with it.
    pub fn add_from_log(&mut self, delta: i64, note: &str, kind: &str, location: &str, at: &str) -> Transaction {
        let tx = Transaction {
            id: new_id(),
            at: at.to_string(),
            delta,
            balance: 0,
            location: location.to_string(),
            vehicle: None,
            note: note.to_string(),
            kind: kind.to_string(),
            source: "gamelog".into(),
        };
        let pos = self.entries.iter().position(|e| e.at.as_str() > at).unwrap_or(self.entries.len());
        self.entries.insert(pos, tx.clone());
        if self.entries.len() > MAX_ENTRIES {
            let extra = self.entries.len() - MAX_ENTRIES;
            self.entries.drain(..extra);
        }
        tx
    }

    /// Set the amount of a Game.log entry (a mission reward the log didn't say).
    pub fn set_amount(&mut self, id: &str, delta: i64) -> Option<Transaction> {
        let e = self.entries.iter_mut().find(|e| e.id == id && e.source == "gamelog")?;
        e.delta = delta;
        Some(e.clone())
    }

    /// Remove an entry you added yourself, or one made from Game.log
    /// (ones from the balance stay).
    pub fn remove_manual(&mut self, id: &str) -> bool {
        let before = self.entries.len();
        self.entries.retain(|e| !(e.id == id && (e.kind == "manual" || e.source == "gamelog")));
        self.entries.len() != before
    }

    pub fn annotate(&mut self, id: &str, note: &str) -> bool {
        match self.entries.iter_mut().find(|e| e.id == id) {
            Some(e) => {
                e.note = note.to_string();
                true
            }
            None => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_changes() {
        let mut l = Ledger::default();
        assert!(l.observe(1000, "Lorville", None).is_none());
        assert!(l.observe(1000, "Lorville", None).is_none());
        let t = l.observe(750, "Lorville", Some("Cutlass")).unwrap();
        assert_eq!(t.delta, -250);
        let t = l.observe(5750, "Area18", None).unwrap();
        assert_eq!(t.delta, 5000);
        assert_eq!(l.entries.len(), 2);
        assert!(l.annotate(&t.id, "Sold Laranite"));
    }

    #[test]
    fn manual_entries_dont_touch_the_balance() {
        let mut l = Ledger::default();
        l.observe(1000, "Lorville", None);
        l.observe(900, "Lorville", None);
        let m = l.add_manual(-500, "Paid an escort", "Area18", "2000-01-01T00:00:00Z");
        assert_eq!(l.entries[0].id, m.id, "kept in time order");
        assert_eq!(l.last_balance, Some(900));
        assert!(l.observe(900, "Lorville", None).is_none());
        let first = l.entries[1].id.clone();
        assert!(!l.remove_manual(&first), "game entries can't be removed");
        assert!(l.remove_manual(&m.id));
        assert_eq!(l.entries.len(), 1);
        let t = l.label(&first, "Ship services at Lorville", "services").unwrap();
        assert_eq!(t.kind, "services");
    }
}
