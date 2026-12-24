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

/// Where Bastion last saw a ship, from what happened while you played.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ShipWhere {
    /// The ship's name as Bastion saw it ("RSI Meteor").
    pub name: String,
    /// The place, most specific last ("Stanton", "Hurston", "Lorville").
    pub place: Vec<String>,
    /// "in_use" (you're in it), "parked" (you got out while landed),
    /// "left" (you got out in flight or in space), "destroyed",
    /// "claimed" (an insurance claim brought it out here).
    pub state: String,
    pub at: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Fleet {
    pub owned: Vec<OwnedShip>,
    /// Ships you've sat in, from telemetry, so you can add them with one click.
    pub seen: Vec<SeenShip>,
    /// Where each ship was last seen, keyed by `ship_key(name)`.
    #[serde(default)]
    pub locations: std::collections::BTreeMap<String, ShipWhere>,
}

/// "Drake Cutlass-Black" -> "drake cutlass black" (the UI matches the same way).
pub fn ship_key(name: &str) -> String {
    name.to_lowercase().split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

/// Two names for one ship: "RSI Ursa Medivac" and "Ursa Medivac" match
/// (the Hangar page matches the same way).
pub fn same_ship(a: &str, b: &str) -> bool {
    let (a, b) = (ship_key(a), ship_key(b));
    !a.is_empty() && !b.is_empty() && (a == b || a.ends_with(&format!(" {b}")) || b.ends_with(&format!(" {a}")))
}

fn parse_at(at: &str) -> Option<chrono::DateTime<chrono::Utc>> {
    chrono::DateTime::parse_from_rfc3339(at).ok().map(|d| d.with_timezone(&chrono::Utc))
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

    /// Forget that a ship was destroyed (you've added it again, so you have
    /// it; where it is now isn't known until you next use it).
    /// Returns true when it changed.
    pub fn forget_destroyed(&mut self, name: &str) -> bool {
        let before = self.locations.len();
        self.locations.retain(|_, w| !(w.state == "destroyed" && same_ship(&w.name, name)));
        self.locations.len() != before
    }

    /// Record where a ship is. Older news never replaces newer, and getting
    /// out of a ship doesn't hide that it was destroyed just before.
    /// Returns true when something changed.
    pub fn put_location(&mut self, name: &str, place: Vec<String>, state: &str, at: &str) -> bool {
        let key = ship_key(name);
        if key.is_empty() {
            return false;
        }
        let when = parse_at(at);
        if let Some(old) = self.locations.get(&key) {
            let old_at = parse_at(&old.at);
            if let (Some(n), Some(o)) = (when, old_at) {
                if n < o {
                    return false;
                }
                let leaving = state == "parked" || state == "left";
                if leaving && old.state == "destroyed" && (n - o).num_seconds() < 180 {
                    return false;
                }
            }
            // Keep the last known place when the new news doesn't have one.
            let place = if place.is_empty() { old.place.clone() } else { place };
            let new = ShipWhere { name: name.into(), place, state: state.into(), at: at.into() };
            if *old == new {
                return false;
            }
            self.locations.insert(key, new);
            return true;
        }
        self.locations.insert(key, ShipWhere { name: name.into(), place, state: state.into(), at: at.into() });
        true
    }

    /// Logging off: the ship you were using (in it, or left nearby) counts
    /// as stored where you were. Returns true when it changed.
    pub fn logged_off(&mut self, place: Vec<String>, at: &str) -> bool {
        let last = self.locations.values()
            .filter(|w| w.state == "in_use" || w.state == "left")
            .max_by(|a, b| a.at.cmp(&b.at))
            .map(|w| w.name.clone());
        match last {
            Some(name) => self.put_location(&name, place, "parked", at),
            None => false,
        }
    }

    /// Names saved by older versions with the maker's short code
    /// ("DRAK Vulture") get the maker's name ("Drake Vulture").
    /// Returns true when anything changed.
    pub fn tidy_names(&mut self) -> bool {
        let mut changed = false;
        for s in &mut self.seen {
            let n = crate::places::ship_name(&s.name);
            if n != s.name {
                s.name = n;
                changed = true;
            }
        }
        let old = std::mem::take(&mut self.locations);
        for (key, mut w) in old {
            let n = crate::places::ship_name(&w.name);
            let k = ship_key(&n);
            if n != w.name || k != key {
                w.name = n;
                changed = true;
            }
            // Keep the newer one if two old names now match.
            match self.locations.get(&k) {
                Some(cur) if cur.at >= w.at => {}
                _ => {
                    self.locations.insert(k, w);
                }
            }
        }
        changed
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

#[cfg(test)]
mod location_tests {
    use super::*;

    #[test]
    fn newest_wins_and_destroyed_sticks() {
        let mut f = Fleet::default();
        let p = |s: &str| vec!["Stanton".to_string(), s.to_string()];
        assert!(f.put_location("RSI Meteor", p("Levski"), "in_use", "2026-12-15T11:00:00Z"));
        assert!(f.put_location("RSI Meteor", p("Levski"), "parked", "2026-12-15T11:30:00Z"));
        // Older news is ignored.
        assert!(!f.put_location("RSI Meteor", p("Lorville"), "parked", "2026-12-15T10:00:00Z"));
        assert_eq!(f.locations["rsi meteor"].place.last().unwrap(), "Levski");
        // Destroyed, then the "got out" from the same moment doesn't hide it.
        assert!(f.put_location("RSI Meteor", vec![], "destroyed", "2026-12-15T12:00:00Z"));
        assert!(!f.put_location("RSI Meteor", p("Levski"), "left", "2026-12-15T12:00:05Z"));
        assert_eq!(f.locations["rsi meteor"].state, "destroyed");
        assert_eq!(f.locations["rsi meteor"].place.last().unwrap(), "Levski");
        // A claim brings it back somewhere else.
        assert!(f.put_location("RSI Meteor", p("Lorville"), "claimed", "2026-12-15T12:10:00Z"));
        assert_eq!(f.locations["rsi meteor"].state, "claimed");
        assert_eq!(ship_key("Drake Cutlass-Black"), "drake cutlass black");
        // Logging off with a ship out stores it where you were.
        f.put_location("Anvil Arrow", p("Port Tressler"), "left", "2026-12-15T13:00:00Z");
        assert!(f.logged_off(p("Port Tressler"), "2026-12-15T13:05:00Z"));
        assert_eq!(f.locations["anvil arrow"].state, "parked");
        assert!(!f.logged_off(p("Port Tressler"), "2026-12-15T13:06:00Z"));
        // Old names with a maker's code are tidied ("DRAK" -> "Drake").
        f.saw("DRAK Vulture");
        f.put_location("DRAK Vulture", p("Levski"), "parked", "2026-12-16T14:00:00Z");
        assert!(f.tidy_names());
        assert!(f.seen.iter().any(|s| s.name == "Drake Vulture"));
        assert_eq!(f.locations["drake vulture"].name, "Drake Vulture");
        assert!(!f.tidy_names());
    }

    #[test]
    fn adding_a_destroyed_ship_again_clears_destroyed() {
        let mut f = Fleet::default();
        f.put_location("RSI Ursa Medivac", vec!["Nyx".into()], "destroyed", "2026-12-21T05:33:41Z");
        f.put_location("Drake Clipper", vec![], "parked", "2026-12-21T06:00:00Z");
        assert!(f.forget_destroyed("RSI Ursa Medivac"));
        assert!(!f.locations.contains_key("rsi ursa medivac"));
        // A ship that isn't destroyed keeps where it is.
        assert!(!f.forget_destroyed("Drake Clipper"));
        // Added under a shorter name than the game uses.
        f.put_location("RSI Ursa Medivac", vec![], "destroyed", "2026-12-22T05:00:00Z");
        assert!(f.forget_destroyed("Ursa Medivac"));
        assert!(!f.locations.contains_key("rsi ursa medivac"));
        assert!(same_ship("Drake Cutlass-Black", "Cutlass Black") && !same_ship("RSI Ursa", "RSI Ursa Medivac"));
        assert_eq!(f.locations["drake clipper"].state, "parked");
    }
}
