use crate::store::new_id;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OwnedShip {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub manufacturer: String,
    /// UEX vehicle id, when picked from the lookup list.
    #[serde(default)]
    pub uex_id: Option<i64>,
    /// "pledge", "in-game", "loaner" or "other"
    #[serde(default)]
    pub ownership: String,
    #[serde(default)]
    pub note: String,
    pub added_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SeenShip {
    pub name: String,
    pub last_seen: String,
    pub times: u32,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Fleet {
    pub owned: Vec<OwnedShip>,
    /// Ships you've sat in, from telemetry, so you can add them with one click.
    pub seen: Vec<SeenShip>,
}

impl Fleet {
    pub fn add(&mut self, mut ship: OwnedShip) -> OwnedShip {
        ship.id = new_id();
        ship.added_at = chrono::Utc::now().to_rfc3339();
        self.owned.push(ship.clone());
        ship
    }

    pub fn remove(&mut self, id: &str) {
        self.owned.retain(|s| s.id != id);
    }

    /// Returns true when the ship hadn't been seen before.
    pub fn saw(&mut self, name: &str) -> bool {
        let now = chrono::Utc::now().to_rfc3339();
        if let Some(s) = self.seen.iter_mut().find(|s| s.name == name) {
            s.last_seen = now;
            s.times += 1;
            false
        } else {
            self.seen.push(SeenShip { name: name.into(), last_seen: now, times: 1 });
            true
        }
    }
}
