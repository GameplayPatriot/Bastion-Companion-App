//! "Where's my stuff": item counts per inventory (station storage, worn
//! containers), built from the moves the game logs.
//!
//! The game only logs *moves*, not full inventory listings, so stashes fill in
//! as you play. Items can also be added by hand. Game.log is re-read from the
//! start each time the app opens, so every applied move is remembered by its
//! log time + request number and never counted twice.

use crate::store::new_id;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};

const MAX_HISTORY: usize = 1000;
const MAX_APPLIED: usize = 20_000;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Inventory {
    /// "location" (station/city storage) or "container" (backpack, core, …)
    pub kind: String,
    /// Location id or container instance id from the log.
    pub id: String,
    /// Item class -> count, from logged moves.
    pub items: BTreeMap<String, i64>,
    /// Items you added by hand: display name -> count.
    #[serde(default)]
    pub manual: BTreeMap<String, i64>,
    /// Total items the game said were there at the last store (ItemsCount).
    pub game_count: Option<i64>,
    pub updated_at: String,
    /// Of `items`, how many were added from a purchase and not yet seen
    /// moved or equipped (they may have gone straight into your hands).
    #[serde(default)]
    pub unconfirmed: BTreeMap<String, i64>,
    /// Extra info, e.g. where and when a "lost on death" record happened.
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MoveRecord {
    pub id: String,
    pub at: String,
    /// "stored", "moved", "equipped", "added", "removed"
    pub kind: String,
    pub class: String,
    pub count: i64,
    pub from: Option<String>,
    pub to: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Stash {
    /// Key: "loc:<id>" or "box:<id>"
    pub inventories: BTreeMap<String, Inventory>,
    pub history: Vec<MoveRecord>,
    #[serde(default)]
    applied: VecDeque<String>,
    /// Location inventory id -> location code (e.g. RR_MIC_LEO).
    pub location_codes: BTreeMap<String, String>,
    /// Location inventory id -> readable place, learned from where you were.
    #[serde(default)]
    pub location_guess: BTreeMap<String, Vec<String>>,
    /// Container id -> item class (e.g. your backpack's class).
    pub containers: BTreeMap<String, String>,

    /// Your home ("primary") location, as an inventory key.
    pub home: Option<String>,
    /// Game version these stashes belong to.
    pub game_version: Option<String>,
    /// A newer patch was detected; waiting for you to keep or clear.
    pub pending_version: Option<String>,
}


/// A move ready to apply.
#[derive(Debug, Clone, PartialEq)]
pub struct Op {
    pub at: String,
    pub req: u64,
    /// "Store", "Move", "Interaction"
    pub kind: String,
    pub from: Option<String>,
    pub to: Option<String>,
    pub class: String,
    pub amount: i64,
    pub game_count: Option<i64>,
}

/// A rough type for an item class, for filtering the Inventory page:
/// "weapons", "armor", "tools", "ammo", "consumables" or "other".
pub fn item_type(class: &str) -> &'static str {
    let c = class.to_ascii_lowercase();
    let has = |xs: &[&str]| xs.iter().any(|x| c.contains(x));
    if has(&["_mag_", "_magazine", "_mag", "ammo", "battery_"]) && !has(&["magnet"]) {
        "ammo"
    } else if has(&["medpen", "_consumable_", "food", "drink", "_bar_", "burrito", "water_bottle", "oxypen", "hemozal", "stims"]) {
        "consumables"
    } else if has(&["medgun", "paramed", "multitool", "multi_tool", "tractor", "salvage", "mining_attach", "grenade_launcher_tool", "_tool_", "flare", "glowstick", "cambio", "lumin"]) {
        "tools"
    } else if has(&["_helmet", "_core", "_arms", "_legs", "backpack", "undersuit", "_armor", "armour", "_suit", "_jacket", "_pants", "_shirt", "_boots", "_hat", "_gloves"]) {
        "armor"
    } else if has(&["rifle", "pistol", "smg", "shotgun", "sniper", "_lmg", "lmg_", "railgun", "launcher", "grenade", "knife", "_melee", "weapon", "_gun_"]) {
        "weapons"
    } else {
        "other"
    }
}

/// "204727352568:Location:2147648880" -> "loc:2147648880"
/// "976728617725:Container:0" -> "box:976728617725"
pub fn inventory_key(raw: &str) -> Option<String> {
    let parts: Vec<&str> = raw.trim().split(':').collect();
    match parts.as_slice() {
        [_, kind, id] if kind.eq_ignore_ascii_case("Location") && !id.is_empty() => Some(format!("loc:{id}")),
        [id, kind, _] if kind.eq_ignore_ascii_case("Container") && *id != "0" && !id.is_empty() => Some(format!("box:{id}")),
        _ => None,
    }
}

/// Major.minor of "4.10.201.48085" -> "4.10"
pub fn major_minor(v: &str) -> String {
    v.split('.').take(2).collect::<Vec<_>>().join(".")
}

impl Stash {
    fn inv(&mut self, key: &str, at: &str) -> &mut Inventory {
        let inv = self.inventories.entry(key.to_string()).or_insert_with(|| Inventory {
            kind: if key.starts_with("loc:") || key.starts_with("code:") {
                "location".into()
            } else if key.starts_with("lost:") {
                "lost".into()
            } else {
                "container".into()
            },
            id: key.split_once(':').map(|(_, id)| id.to_string()).unwrap_or_default(),
            ..Default::default()
        });
        inv.updated_at = at.to_string();
        inv
    }

    fn take(&mut self, key: &str, class: &str, n: i64, at: &str) {
        let inv = self.inv(key, at);
        if let Some(c) = inv.items.get_mut(class) {
            *c -= n;
            if *c <= 0 {
                inv.items.remove(class);
            }
        }
        // Moving/equipping it confirms it was really there.
        if let Some(u) = inv.unconfirmed.get_mut(class) {
            *u -= n;
            if *u <= 0 || !inv.items.contains_key(class) {
                inv.unconfirmed.remove(class);
            }
        }
        // Not tracked yet (it was there before the app saw it): nothing to subtract.
    }

    fn put(&mut self, key: &str, class: &str, n: i64, at: &str) {
        *self.inv(key, at).items.entry(class.to_string()).or_insert(0) += n;
    }

    /// A container that isn't one of yours (a loot box or crate): tracked
    /// containers are ones the game opened for you (`containers`) that are
    /// something you wear (backpack, core, arms, legs). Until Bastion has seen
    /// any of yours, every container counts, as before.
    fn foreign(&self, key: &str) -> bool {
        let Some(id) = key.strip_prefix("box:") else { return false };
        if self.containers.is_empty() {
            return false;
        }
        match self.containers.get(id) {
            Some(class) => !matches!(crate::places::gear_slot("", class), Some("Backpack" | "Core" | "Arms" | "Legs")),
            None => true,
        }
    }

    /// Apply a completed move. Returns the history record, or None if it was
    /// already applied (Game.log replay) or isn't something we track.
    pub fn apply(&mut self, op: &Op) -> Option<MoveRecord> {
        let dedupe = format!("{}|{}|{}", op.at, op.req, op.class);
        if self.applied.contains(&dedupe) || op.class.is_empty() {
            return None;
        }
        // Loot containers aren't yours: moves in and out of them only count on your side.
        let op = &Op {
            from: op.from.clone().filter(|k| !self.foreign(k)),
            to: op.to.clone().filter(|k| !self.foreign(k)),
            ..op.clone()
        };
        let n = op.amount.max(1);
        let kind = match op.kind.as_str() {
            "Store" => {
                let to = op.to.clone()?;
                self.put(&to, &op.class, n, &op.at);
                if let Some(c) = op.game_count {
                    self.inv(&to, &op.at).game_count = Some(c);
                }
                "stored"
            }
            "Move" => {
                if op.from.is_none() && op.to.is_none() {
                    return None;
                }
                if let Some(f) = &op.from {
                    self.take(f, &op.class, n, &op.at);
                }
                if let Some(t) = &op.to {
                    self.put(t, &op.class, n, &op.at);
                }
                "moved"
            }
            // Bought at a shop: lands in that station's storage (probably).
            "Bought" => {
                let to = op.to.clone()?;
                self.put(&to, &op.class, n, &op.at);
                *self.inv(&to, &op.at).unconfirmed.entry(op.class.clone()).or_insert(0) += n;
                "bought"
            }
            "Sold" => {
                let from = op.from.clone()?;
                self.take(&from, &op.class, n, &op.at);
                "sold"
            }
            // Equipping straight from a storage.
            "Interaction" => {
                let from = op.from.clone()?;
                self.take(&from, &op.class, n, &op.at);
                "equipped"
            }
            _ => return None,
        };
        self.applied.push_back(dedupe);
        while self.applied.len() > MAX_APPLIED {
            self.applied.pop_front();
        }
        let rec = MoveRecord {
            id: new_id(),
            at: op.at.clone(),
            kind: kind.into(),
            class: op.class.clone(),
            count: n,
            from: op.from.clone(),
            to: op.to.clone(),
        };
        self.push_history(rec.clone());
        Some(rec)
    }

    fn push_history(&mut self, rec: MoveRecord) {
        self.history.push(rec);
        if self.history.len() > MAX_HISTORY {
            let extra = self.history.len() - MAX_HISTORY;
            self.history.drain(..extra);
        }
    }

    /// Add (positive) or remove (negative) a hand-entered item.
    pub fn manual(&mut self, key: &str, name: &str, delta: i64) {
        let name = name.trim();
        if name.is_empty() || delta == 0 {
            return;
        }
        let at = chrono::Utc::now().to_rfc3339();
        let inv = self.inv(key, &at);
        let c = inv.manual.entry(name.to_string()).or_insert(0);
        *c += delta;
        if *c <= 0 {
            inv.manual.remove(name);
        }
        self.push_history(MoveRecord {
            id: new_id(),
            at,
            kind: if delta > 0 { "added".into() } else { "removed".into() },
            class: name.to_string(),
            count: delta.abs(),
            from: if delta < 0 { Some(key.to_string()) } else { None },
            to: if delta > 0 { Some(key.to_string()) } else { None },
        });
    }

    /// Remove a whole place (a container, a lost-on-death record or a storage)
    /// and its history lines. Returns whether it was there.
    pub fn delete(&mut self, key: &str) -> bool {
        let had = self.inventories.remove(key).is_some();
        if had {
            self.history.retain(|h| h.from.as_deref() != Some(key) && h.to.as_deref() != Some(key));
            if self.home.as_deref() == Some(key) {
                self.home = None;
            }
        }
        had
    }

    /// Containers that aren't yours (loot boxes read by older versions), with
    /// nothing you added by hand: removed. Returns how many.
    pub fn drop_loot(&mut self) -> usize {
        let loot: Vec<String> = self.inventories.iter()
            .filter(|(k, inv)| self.foreign(k) && inv.manual.is_empty())
            .map(|(k, _)| k.clone()).collect();
        for k in &loot {
            self.delete(k);
        }
        loot.len()
    }

    /// Remove a logged item by hand (e.g. it was sold or lost).
    pub fn remove_item(&mut self, key: &str, class: &str) {
        let at = chrono::Utc::now().to_rfc3339();
        self.take(key, class, 1, &at);
    }

    /// A station's storage id became known: merge anything recorded under its
    /// location code (purchases made before the id was seen).
    pub fn link_code(&mut self, id: &str, code: &str) {
        let from = format!("code:{code}");
        let to = format!("loc:{id}");
        if let Some(old) = self.inventories.remove(&from) {
            let at = old.updated_at.clone();
            {
                let inv = self.inv(&to, &at);
                for (c, n) in old.items {
                    *inv.items.entry(c).or_insert(0) += n;
                }
                for (c, n) in old.unconfirmed {
                    *inv.unconfirmed.entry(c).or_insert(0) += n;
                }
                for (c, n) in old.manual {
                    *inv.manual.entry(c).or_insert(0) += n;
                }
            }
            for h in &mut self.history {
                for k in [&mut h.from, &mut h.to] {
                    if k.as_deref() == Some(from.as_str()) {
                        *k = Some(to.clone());
                    }
                }
            }
        }
        if self.home.as_deref() == Some(from.as_str()) {
            self.home = Some(to);
        }
    }

    /// You died: move what's tracked in your worn containers to a
    /// "Lost on death" record. Returns its key if anything was there.
    pub fn lose(&mut self, worn: &[String], place: &str, at: &str) -> Option<String> {
        let mut lost: BTreeMap<String, i64> = BTreeMap::new();
        for key in worn {
            if let Some(inv) = self.inventories.get_mut(key) {
                for (c, n) in std::mem::take(&mut inv.items) {
                    *lost.entry(c).or_insert(0) += n;
                }
                inv.unconfirmed.clear();
            }
        }
        if lost.is_empty() {
            return None;
        }
        let key = format!("lost:{at}");
        let total: i64 = lost.values().sum();
        {
            let inv = self.inv(&key, at);
            inv.items = lost;
            inv.note = place.to_string();
        }
        self.push_history(MoveRecord {
            id: new_id(),
            at: at.to_string(),
            kind: "lost".into(),
            class: format!("{total} item{}", if total == 1 { "" } else { "s" }),
            count: total,
            from: None,
            to: Some(key.clone()),
        });
        Some(key)
    }

    /// Clear a "Lost on death" record (recovered or given up).
    pub fn dismiss(&mut self, key: &str) {
        if key.starts_with("lost:") {
            self.inventories.remove(key);
        }
    }

    /// Note the running game version. Returns true if a new patch needs a decision.
    pub fn see_version(&mut self, version: &str) -> bool {
        if version.is_empty() {
            return false;
        }
        match &self.game_version {
            None => {
                self.game_version = Some(version.to_string());
                false
            }
            Some(v) if major_minor(v) == major_minor(version) => {
                self.game_version = Some(version.to_string());
                false
            }
            Some(_) => {
                let changed = self.pending_version.as_deref() != Some(version);
                self.pending_version = Some(version.to_string());
                changed
            }
        }
    }

    /// Answer the "new patch" question.
    pub fn resolve_version(&mut self, clear: bool) {
        if let Some(v) = self.pending_version.take() {
            if clear {
                for inv in self.inventories.values_mut() {
                    inv.items.clear();
                    inv.manual.clear();
                    inv.game_count = None;
                }
                self.history.clear();
            }
            self.game_version = Some(v);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn op(at: &str, req: u64, kind: &str, from: Option<&str>, to: Option<&str>) -> Op {
        Op {
            at: at.into(),
            req,
            kind: kind.into(),
            from: from.map(String::from),
            to: to.map(String::from),
            class: "rrs_specialist_heavy_helmet_05_01_01".into(),
            amount: 1,
            game_count: None,
        }
    }

    #[test]
    fn keys() {
        assert_eq!(inventory_key("204727352568:Location:2147648880").as_deref(), Some("loc:2147648880"));
        assert_eq!(inventory_key("976728617725:Container:0").as_deref(), Some("box:976728617725"));
    }

    #[test]
    fn loot_containers_are_not_tracked() {
        let mut s = Stash::default();
        // No containers known yet: every container counts, as before.
        assert!(!s.foreign("box:999"));
        s.containers.insert("111".into(), "rrs_combat_heavy_backpack_05_01_01".into());
        // A loot crate the game opened for you isn't wearable: not yours.
        s.containers.insert("888".into(), "lootbox_small_01".into());
        assert!(s.foreign("box:888") && !s.foreign("box:111"));
        let op = |req, from: Option<&str>, to: Option<&str>| Op { at: "2026-12-28T10:00:00Z".into(), req, kind: "Move".into(),
            from: from.map(String::from), to: to.map(String::from), class: "medpen".into(), amount: 1, game_count: None };
        // From a loot box into your backpack: only your side counts, no loot box appears.
        assert!(s.apply(&op(1, Some("box:999"), Some("box:111"))).is_some());
        assert_eq!(s.inventories.get("box:111").unwrap().items["medpen"], 1);
        assert!(!s.inventories.contains_key("box:999"));
        // Between two loot boxes: nothing.
        assert!(s.apply(&op(2, Some("box:998"), Some("box:997"))).is_none());
        assert!(s.inventories.keys().all(|k| k == "box:111"));
        // Old loot boxes go; yours and hand-added ones stay; a container can be deleted.
        s.inventories.insert("box:555".into(), Inventory { kind: "container".into(), ..Default::default() });
        let mut kept = Inventory { kind: "container".into(), ..Default::default() };
        kept.manual.insert("Rations".into(), 2);
        s.inventories.insert("box:556".into(), kept);
        assert_eq!(s.drop_loot(), 1);
        assert!(s.inventories.contains_key("box:556") && s.inventories.contains_key("box:111"));
        assert!(s.delete("box:556"));
        assert!(!s.delete("box:556"));
        assert_eq!(inventory_key("0:ClientOnly:1"), None);
        assert_eq!(inventory_key("INVALID"), None);
        assert_eq!(major_minor("4.10.201.48085"), "4.10");
        assert_eq!(item_type("behr_rifle_ballistic_01"), "weapons");
        assert_eq!(item_type("behr_rifle_ballistic_01_mag"), "ammo");
        assert_eq!(item_type("rrs_specialist_heavy_helmet_05_01_01"), "armor");
        assert_eq!(item_type("crlf_consumable_healing_01"), "consumables");
        assert_eq!(item_type("crlf_medgun_01"), "tools");
        assert_eq!(item_type("grin_multitool_01"), "tools");
    }

    #[test]
    fn store_move_equip_and_replay() {
        let mut s = Stash::default();
        let station = "loc:2147648880";
        let pack = "box:976728617725";
        s.containers.insert("976728617725".into(), "rrs_combat_heavy_backpack_05_01_01".into());
        let helmet = "rrs_specialist_heavy_helmet_05_01_01";
        // Store at the station
        assert!(s.apply(&Op { game_count: Some(17), ..op("t1", 29, "Store", None, Some(station)) }).is_some());
        assert_eq!(s.inventories[station].items[helmet], 1);
        assert_eq!(s.inventories[station].game_count, Some(17));
        // Move station -> backpack
        s.apply(&op("t2", 37, "Move", Some(station), Some(pack)));
        assert!(!s.inventories[station].items.contains_key(helmet));
        assert_eq!(s.inventories[pack].items[helmet], 1);
        // Equip from backpack
        s.apply(&op("t3", 38, "Interaction", Some(pack), None));
        assert!(!s.inventories[pack].items.contains_key(helmet));
        // Replaying the same log lines changes nothing.
        assert!(s.apply(&op("t1", 29, "Store", None, Some(station))).is_none());
        assert!(s.apply(&op("t2", 37, "Move", Some(station), Some(pack))).is_none());
        assert!(!s.inventories[station].items.contains_key(helmet));
        assert_eq!(s.history.len(), 3);
        // Taking something the app never saw stored doesn't go negative.
        s.apply(&op("t4", 40, "Interaction", Some(station), None));
        assert!(!s.inventories[station].items.contains_key(helmet));
    }

    #[test]
    fn purchases_sales_and_death() {
        let mut s = Stash::default();
        let shop_op = |kind: &str, from: Option<&str>, to: Option<&str>, at: &str| Op {
            at: at.into(), req: 0, kind: kind.into(), from: from.map(String::from), to: to.map(String::from),
            class: "cds_helmet_01".into(), amount: 1, game_count: None,
        };
        s.containers.insert("9".into(), "rrs_combat_heavy_backpack_05_01_01".into());
        // Bought before the station's storage id is known.
        s.apply(&shop_op("Bought", None, Some("code:RR_HUR_LEO"), "t1"));
        assert_eq!(s.inventories["code:RR_HUR_LEO"].unconfirmed["cds_helmet_01"], 1);
        // Later the id is learned: merged.
        s.link_code("555", "RR_HUR_LEO");
        assert!(!s.inventories.contains_key("code:RR_HUR_LEO"));
        assert_eq!(s.inventories["loc:555"].items["cds_helmet_01"], 1);
        assert_eq!(s.history[0].to.as_deref(), Some("loc:555"));
        // Moving it to the backpack confirms it.
        s.apply(&Op { kind: "Move".into(), from: Some("loc:555".into()), to: Some("box:9".into()), ..shop_op("Move", None, None, "t2") });
        assert!(s.inventories["loc:555"].unconfirmed.is_empty());
        // Selling another one that was never there doesn't go negative.
        s.apply(&shop_op("Sold", Some("loc:555"), None, "t3"));
        // Death: backpack contents become a lost record.
        let lost = s.lose(&["box:9".into()], "Everus Harbor", "t4").unwrap();
        assert_eq!(s.inventories[&lost].items["cds_helmet_01"], 1);
        assert!(s.inventories["box:9"].items.is_empty());
        assert_eq!(s.inventories[&lost].kind, "lost");
        assert!(s.lose(&["box:9".into()], "x", "t5").is_none());
        s.dismiss(&lost);
        assert!(!s.inventories.contains_key(&lost));
    }

    #[test]
    fn manual_items_and_patches() {
        let mut s = Stash::default();
        s.manual("loc:1", "Kiba Mask Greed", 2);
        s.manual("loc:1", "Kiba Mask Greed", -1);
        assert_eq!(s.inventories["loc:1"].manual["Kiba Mask Greed"], 1);
        assert!(!s.see_version("4.10.201.48085"));
        assert!(!s.see_version("4.10.300.1"));
        assert!(s.see_version("4.11.0.1"));
        assert_eq!(s.pending_version.as_deref(), Some("4.11.0.1"));
        s.resolve_version(true);
        assert!(s.inventories["loc:1"].manual.is_empty());
        assert_eq!(s.game_version.as_deref(), Some("4.11.0.1"));
    }
}
