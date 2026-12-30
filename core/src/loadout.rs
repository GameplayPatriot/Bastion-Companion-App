//! Ship loadouts (Database › Loadouts): a ship's slots and stock parts, the
//! parts that fit each slot, and your saved loadouts. Slots, parts and their
//! stats come from the Star Citizen Wiki (api.star-citizen.wiki), prices from
//! UEX by way of the Wiki. Everything is trimmed to what the calculator needs
//! and kept on this PC for a week.

use crate::store::Store;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

pub const VEHICLES_URL: &str = "https://api.star-citizen.wiki/api/vehicles";
pub const ITEMS_URL: &str = "https://api.star-citizen.wiki/api/items";
const SHIPS_FILE: &str = "loadout_ships.json";
const ITEMS_FILE: &str = "loadout_items.json";
const SAVED_FILE: &str = "loadouts.json";
const MAX_AGE: i64 = 7 * 86400;
/// Ships kept on this PC at once; the least recently opened go first.
const MAX_SHIPS: usize = 40;
/// Saved loadouts kept.
pub const MAX_SAVED: usize = 200;
/// Part types whose lists can be fetched (what the slots take).
pub const PART_TYPES: &[&str] = &["WeaponGun", "WeaponMining", "Missile", "Shield", "PowerPlant", "Cooler", "QuantumDrive", "Radar", "MissileLauncher", "Turret", "TractorBeam", "SalvageHead"];

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}
fn key(name: &str) -> String {
    name.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

/// Copy only `keys` of an object (those that exist).
fn pick(v: &Value, keys: &[&str]) -> Value {
    let mut m = Map::new();
    if let Some(o) = v.as_object() {
        for k in keys {
            if let Some(x) = o.get(*k).filter(|x| !x.is_null()) {
                m.insert((*k).to_string(), x.clone());
            }
        }
    }
    Value::Object(m)
}

/// A part, trimmed to its name, size, grade and the stats the calculator uses.
pub fn trim_part(v: &Value) -> Value {
    if !v.is_object() {
        return Value::Null;
    }
    let mut p = pick(v, &["uuid", "name", "class_name", "type", "sub_type", "size", "grade", "class", "mass"]);
    let o = p.as_object_mut().unwrap();
    if let Some(m) = v.get("manufacturer") {
        let n = m.get("name").cloned().or_else(|| m.as_str().map(|s| Value::String(s.into())));
        if let Some(n) = n { o.insert("maker".into(), n); }
    }
    if let Some(w) = v.get("vehicle_weapon") {
        let mut wp = pick(w, &["type", "damage_per_shot", "rpm", "range", "damage", "capacity"]);
        if let Some(c) = w.get("capacitor") { wp["capacitor"] = pick(c, &["max_ammo_load", "regen_per_sec", "regeneration", "cooldown", "costs_per_shot"]); }
        o.insert("weapon".into(), wp);
    }
    if let Some(a) = v.get("ammunition") { o.insert("ammo".into(), pick(a, &["capacity", "speed", "range", "lifetime"])); }
    if let Some(s) = v.get("shield") { o.insert("shield".into(), pick(s, &["max_health", "regen_rate", "regen_time", "decay_ratio", "damaged_regen_delay", "downed_regen_delay"])); }
    if let Some(s) = v.get("power_plant") { o.insert("power_plant".into(), pick(s, &["power_segment_generation", "power_output"])); }
    if let Some(s) = v.get("cooler") { o.insert("cooler".into(), pick(s, &["coolant_segment_generation", "cooling_rate"])); }
    if let Some(q) = v.get("quantum_drive") {
        let mut qd = pick(q, &["quantum_fuel_requirement", "jump_range", "fuel_consumption_scu_per_gm"]);
        if let Some(sj) = q.get("standard_jump") { qd["standard_jump"] = pick(sj, &["drive_speed", "spool_up_time", "cooldown_time"]); }
        o.insert("quantum".into(), qd);
    }
    if let Some(m) = v.get("missile") { o.insert("missile".into(), pick(m, &["damage_total", "signal_type", "lock_time", "lock_range_max", "speed", "damage_map"])); }
    if let Some(r) = v.get("radar") { o.insert("radar".into(), Value::Bool(r.is_object())); }
    if let Some(u) = v.pointer("/resource_network/usage") {
        let g = |k: &str| u.pointer(&format!("/{k}/max")).and_then(|x| x.as_f64());
        o.insert("use".into(), json!({ "power": g("power"), "coolant": g("coolant") }));
    }
    if let Some(e) = v.get("emission") { o.insert("emission".into(), pick(e, &["ir", "em_min", "em_max"])); }
    if let Some(h) = v.pointer("/durability/health") { o.insert("health".into(), h.clone()); }
    // Where to buy: the cheapest few shops (UEX, through the Wiki).
    if let Some(list) = v.pointer("/uex_prices/purchase").and_then(|x| x.as_array()) {
        let mut buy: Vec<(f64, String)> = list.iter().filter_map(|e| {
            let price = e.get("price_buy").and_then(|x| x.as_f64()).filter(|p| *p > 0.0)?;
            let place = e.get("terminal_name").and_then(|x| x.as_str()).unwrap_or("").to_string();
            Some((price, place))
        }).collect();
        buy.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        buy.dedup_by(|a, b| a.1 == b.1);
        if !buy.is_empty() {
            o.insert("buy".into(), Value::Array(buy.into_iter().take(6).map(|(p, t)| json!([t, p])).collect()));
        }
    }
    p
}

/// A slot and the slots inside it, with what's fitted at the factory.
fn trim_port(p: &Value) -> Value {
    let mut out = pick(p, &["port_id", "type", "sub_type", "sizes", "editable", "compatible_types", "category_label"]);
    let name = ["port_display_name", "name", "part_name"].iter().find_map(|k| p.get(*k).and_then(|x| x.as_str()).filter(|s| !s.is_empty())).unwrap_or("");
    out["name"] = Value::String(name.to_string());
    if let Some(item) = p.get("equipped_item").filter(|x| x.is_object()) {
        out["item"] = trim_part(item);
    }
    let kids: Vec<Value> = p.get("ports").and_then(|x| x.as_array()).map(|a| a.iter().map(trim_port).collect()).unwrap_or_default();
    if !kids.is_empty() {
        out["ports"] = Value::Array(kids);
    }
    out
}

/// A ship: its own numbers (hull, speeds, quantum fuel…) and its slots.
pub fn trim_ship(d: &Value) -> Value {
    let mut s = pick(d, &["uuid", "slug", "name", "class_name", "health", "speed", "agility", "fuel", "quantum", "power", "cooling", "shield", "weaponry", "crew", "cargo_capacity", "size"]);
    if let Some(m) = d.pointer("/manufacturer/name") { s["maker"] = m.clone(); }
    if let Some(a) = d.get("armor") {
        s["armor"] = pick(a, &["health", "damage_physical", "damage_energy", "damage_distortion", "damage_thermal"]);
    }
    let ports: Vec<Value> = d.get("ports").and_then(|x| x.as_array()).map(|a| a.iter().map(trim_port).collect()).unwrap_or_default();
    s["ports"] = Value::Array(ports);
    s["fetched_at"] = json!(now());
    s
}

/// A saved loadout: which part goes in which slot (by slot id), plus copies of
/// those parts so it still shows without the internet.
pub fn clean_saved(v: &Value) -> anyhow::Result<Value> {
    let ship = v.get("ship").and_then(|x| x.as_str()).map(str::trim).filter(|s| !s.is_empty()).ok_or_else(|| anyhow::anyhow!("Which ship?"))?;
    let name: String = v.get("name").and_then(|x| x.as_str()).unwrap_or("").split_whitespace().collect::<Vec<_>>().join(" ").chars().take(60).collect();
    let mut changes = Map::new();
    let mut items = Map::new();
    if let Some(c) = v.get("changes").and_then(|x| x.as_object()) {
        for (port, uuid) in c.iter().take(200) {
            let Some(u) = uuid.as_str().filter(|u| !u.is_empty() && u.len() < 80) else { continue };
            if port.len() > 200 { continue; }
            changes.insert(port.clone(), Value::String(u.to_string()));
            // Already trimmed by the window; keep it only if it's a small object.
            if let Some(item) = v.get("items").and_then(|i| i.get(u)).filter(|x| x.is_object() && x.to_string().len() < 20_000) {
                items.insert(u.to_string(), item.clone());
            }
        }
    }
    Ok(json!({
        "id": v.get("id").and_then(|x| x.as_str()).filter(|s| !s.is_empty() && s.len() < 40).map(String::from).unwrap_or_else(crate::store::new_id),
        "ship": ship,
        "name": if name.is_empty() { "My loadout".to_string() } else { name },
        "changes": changes,
        "items": items,
        "updated_at": now(),
    }))
}

/// A ship from the Wiki by name or slug, straight from "/vehicles/<name>".
/// None when the Wiki doesn't know it by that name (or can't be reached).
pub async fn vehicle_by_name(http: &reqwest::Client, name: &str) -> Option<Value> {
    let mut url = reqwest::Url::parse(VEHICLES_URL).ok()?;
    url.path_segments_mut().ok()?.push(name.trim());
    let r = http.get(url).send().await.ok()?;
    if !r.status().is_success() {
        return None;
    }
    let v: Value = r.json().await.ok()?;
    let d = v.get("data").cloned().unwrap_or(v);
    d.get("name").is_some().then_some(d)
}

pub struct Loadouts {
    store: Store,
    http: reqwest::Client,
    ships: Mutex<HashMap<String, Value>>,
    items: Mutex<HashMap<String, Value>>,
}

impl Loadouts {
    pub fn new(store: Store) -> Self {
        Self {
            ships: Mutex::new(store.load(SHIPS_FILE)),
            items: Mutex::new(store.load(ITEMS_FILE)),
            http: reqwest::Client::builder().user_agent("Bastion (Star Citizen companion app)").timeout(Duration::from_secs(90)).build().unwrap_or_default(),
            store,
        }
    }

    /// A ship's slots and stock parts, from this PC if fetched in the last week.
    pub async fn ship(&self, name: &str, refresh: bool) -> anyhow::Result<Value> {
        let k = key(name);
        if !refresh {
            if let Some(v) = self.ships.lock().unwrap().get(&k).filter(|v| now() - v.get("fetched_at").and_then(|x| x.as_i64()).unwrap_or(0) < MAX_AGE) {
                return Ok(v.clone());
            }
        }
        let fetched = self.fetch_ship(name).await;
        match fetched {
            Ok(v) => {
                let mut m = self.ships.lock().unwrap();
                m.insert(k, v.clone());
                while m.len() > MAX_SHIPS {
                    let oldest = m.iter().min_by_key(|(_, v)| v.get("fetched_at").and_then(|x| x.as_i64()).unwrap_or(0)).map(|(k, _)| k.clone());
                    match oldest { Some(o) => { m.remove(&o); } None => break }
                }
                let _ = self.store.save(SHIPS_FILE, &*m);
                Ok(v)
            }
            // Offline: an older copy is better than nothing.
            Err(e) => self.ships.lock().unwrap().get(&k).cloned().ok_or(e),
        }
    }

    async fn fetch_ship(&self, name: &str) -> anyhow::Result<Value> {
        // The Wiki finds a ship by its name in the address ("/vehicles/Galaxy");
        // its name filter on the list has started answering 404.
        // Hangar names often start with the maker ("Drake Cutlass Black"); the Wiki names the ship without it.
        let mut tries = vec![name.to_string()];
        if let Some((_, rest)) = name.split_once(' ') {
            tries.push(rest.trim().to_string());
        }
        for n in &tries {
            if let Some(d) = vehicle_by_name(&self.http, n).await {
                return Ok(trim_ship(&d));
            }
        }
        let v: Value = self.http.get(VEHICLES_URL).query(&[("filter[name]", name), ("page[size]", "10")]).send().await?.error_for_status()
            .map_err(|_| anyhow::anyhow!("The Star Citizen Wiki has no ship called {name}"))?.json().await?;
        let list = v.get("data").and_then(|d| d.as_array()).cloned().unwrap_or_default();
        let want = key(name);
        let hit = list.iter().find(|x| x.get("name").and_then(|n| n.as_str()).is_some_and(|n| key(n) == want))
            .or_else(|| list.first())
            .ok_or_else(|| anyhow::anyhow!("The Star Citizen Wiki has no ship called {name}"))?;
        let id = hit.get("slug").or_else(|| hit.get("uuid")).and_then(|s| s.as_str()).ok_or_else(|| anyhow::anyhow!("no ship id"))?;
        let full: Value = self.http.get(format!("{VEHICLES_URL}/{id}")).send().await?.error_for_status()?.json().await?;
        let d = full.get("data").cloned().unwrap_or(full);
        Ok(trim_ship(&d))
    }

    /// Every part of a type (WeaponGun, Shield, Cooler…), trimmed.
    pub async fn parts(&self, ty: &str, refresh: bool) -> anyhow::Result<Value> {
        if !PART_TYPES.contains(&ty) {
            anyhow::bail!("Unknown part type {ty}");
        }
        if !refresh {
            if let Some(v) = self.items.lock().unwrap().get(ty).filter(|v| now() - v.get("at").and_then(|x| x.as_i64()).unwrap_or(0) < MAX_AGE) {
                return Ok(v.get("items").cloned().unwrap_or(Value::Array(vec![])));
            }
        }
        let mut all = Vec::new();
        let mut page = 1u32;
        let fetched: anyhow::Result<()> = async {
            loop {
                let v: Value = self.http.get(ITEMS_URL).query(&[("filter[type]", ty), ("page[size]", "100"), ("page[number]", &page.to_string())])
                    .send().await?.error_for_status()?.json().await?;
                for d in v.get("data").and_then(|d| d.as_array()).into_iter().flatten() {
                    let p = trim_part(d);
                    if p.get("uuid").is_some() && p.get("name").and_then(|n| n.as_str()).is_some_and(|n| !n.is_empty() && !n.contains("PLACEHOLDER")) {
                        all.push(p);
                    }
                }
                let last = v.pointer("/meta/last_page").and_then(|x| x.as_u64()).unwrap_or(1) as u32;
                if page >= last || page >= 30 { break; }
                page += 1;
            }
            Ok(())
        }.await;
        if let Err(e) = fetched {
            if let Some(v) = self.items.lock().unwrap().get(ty) {
                return Ok(v.get("items").cloned().unwrap_or(Value::Array(vec![])));
            }
            return Err(e);
        }
        let list = Value::Array(all);
        let mut m = self.items.lock().unwrap();
        m.insert(ty.to_string(), json!({ "at": now(), "items": list.clone() }));
        let _ = self.store.save(ITEMS_FILE, &*m);
        Ok(list)
    }

    /// One part by its id (for a shared loadout that uses a part not yet loaded).
    pub async fn part(&self, uuid: &str) -> anyhow::Result<Value> {
        let u = uuid.trim();
        if u.is_empty() || u.len() > 80 || !u.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
            anyhow::bail!("Bad part id");
        }
        let v: Value = self.http.get(format!("{ITEMS_URL}/{u}")).send().await?.error_for_status()?.json().await?;
        Ok(trim_part(&v.get("data").cloned().unwrap_or(v)))
    }

    pub fn saved(&self) -> Vec<Value> {
        self.store.load(SAVED_FILE)
    }

    pub fn save(&self, v: &Value) -> anyhow::Result<Value> {
        let clean = clean_saved(v)?;
        let mut list: Vec<Value> = self.store.load(SAVED_FILE);
        list.retain(|x| x.get("id") != clean.get("id"));
        list.insert(0, clean.clone());
        list.truncate(MAX_SAVED);
        self.store.save(SAVED_FILE, &list)?;
        Ok(clean)
    }

    pub fn delete(&self, id: &str) -> anyhow::Result<()> {
        let mut list: Vec<Value> = self.store.load(SAVED_FILE);
        list.retain(|x| x.get("id").and_then(|i| i.as_str()) != Some(id));
        self.store.save(SAVED_FILE, &list)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gun() -> Value {
        json!({"uuid": "g1", "name": "CF-337 Panther Repeater", "class_name": "KLWE_LaserRepeater_S3", "type": "WeaponGun", "sub_type": "Gun", "size": 3, "grade": "A",
            "manufacturer": {"name": "Klaus & Werner", "code": "KLWE"}, "description": "long text",
            "vehicle_weapon": {"damage_per_shot": 117.6, "rpm": 750, "range": 1924, "damage": {"burst": 1470.5, "sustained": 751.5, "alpha_total": 117.6}, "capacitor": {"max_ammo_load": 75, "cooldown": 0.74}, "modes": [{"x": 1}]},
            "resource_network": {"usage": {"power": {"min": 0, "max": 1}, "coolant": {"min": 0, "max": 1}}},
            "durability": {"health": 1500},
            "uex_prices": {"purchase": [
                {"price_buy": 42715, "terminal_name": "Ship Weapons - Stanton Gateway (Nyx)"},
                {"price_buy": 36308, "terminal_name": "Centermass - Area18"},
                {"price_buy": 0, "terminal_name": "Nowhere"},
                {"price_buy": 36308, "terminal_name": "Centermass - Area18"}]}})
    }

    #[test]
    fn trims_a_part_to_what_the_calculator_needs() {
        let p = trim_part(&gun());
        assert_eq!(p["maker"], "Klaus & Werner");
        assert_eq!(p["weapon"]["damage"]["burst"], 1470.5);
        assert!(p["weapon"].get("modes").is_none() && p.get("description").is_none());
        assert_eq!(p["use"]["power"], 1.0);
        assert_eq!(p["health"], 1500);
        // Cheapest first, free and repeated shops dropped.
        assert_eq!(p["buy"], json!([["Centermass - Area18", 36308.0], ["Ship Weapons - Stanton Gateway (Nyx)", 42715.0]]));
    }

    #[test]
    fn trims_a_ship_and_its_slots() {
        let d = json!({"name": "Gladius", "slug": "aegs-gladius", "manufacturer": {"name": "Aegis Dynamics"}, "health": 6110, "armor": {"health": 3036, "damage_energy": 0.6, "deflection": {}},
            "quantum": {"quantum_fuel_capacity": 0.6}, "description": "x",
            "ports": [{"port_id": "loadout.53", "port_display_name": "Nose gun", "type": "Turret", "sub_type": "GunTurret", "editable": false, "sizes": {"min": 3, "max": 3},
                "ports": [{"port_id": "loadout.53.loadout.0", "name": "hardpoint_weapon", "type": "WeaponGun", "editable": true, "sizes": {"min": 3, "max": 3},
                    "compatible_types": [{"type": "WeaponGun", "sub_types": []}], "equipped_item": gun()}]}]});
        let s = trim_ship(&d);
        assert_eq!(s["maker"], "Aegis Dynamics");
        assert_eq!(s["armor"]["health"], 3036);
        assert!(s.get("description").is_none());
        assert_eq!(s["ports"][0]["name"], "Nose gun");
        assert_eq!(s["ports"][0]["ports"][0]["item"]["name"], "CF-337 Panther Repeater");
        assert_eq!(s["ports"][0]["ports"][0]["port_id"], "loadout.53.loadout.0");
    }

    #[test]
    fn saved_loadouts_are_tidied() {
        assert!(clean_saved(&json!({"name": "x"})).is_err());
        let v = clean_saved(&json!({"ship": "Gladius", "name": "  Brawler\\n  build ", "changes": {"loadout.53.loadout.0": "g1", "bad": 5}, "items": {"g1": {"uuid": "g1", "name": "Gun"}}})).unwrap();
        assert_eq!(v["name"], "Brawler\\n build");
        assert_eq!(v["changes"], json!({"loadout.53.loadout.0": "g1"}));
        assert_eq!(v["items"]["g1"]["name"], "Gun");
        assert!(v["id"].as_str().is_some_and(|s| !s.is_empty()));
    }
}
