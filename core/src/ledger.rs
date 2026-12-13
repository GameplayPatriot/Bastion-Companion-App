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
        };
        self.entries.push(tx.clone());
        if self.entries.len() > MAX_ENTRIES {
            let extra = self.entries.len() - MAX_ENTRIES;
            self.entries.drain(..extra);
        }
        Some(tx)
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
}
