//! Crafting blueprints from the Star Citizen Wiki API (api.star-citizen.wiki).
//!
//! - The full list (`/api/blueprints`, paged) is downloaded in the background
//!   and saved to disk; it's refreshed after a week or a game update.
//! - A blueprint's detail (`/api/blueprints/{uuid}`: requirements with minimum
//!   quality and quality modifiers, unlocking missions) is fetched when opened
//!   and kept on disk too.
//! - Which blueprints you own is saved locally. Default blueprints count as
//!   owned unless you say otherwise.

use crate::store::Store;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

pub const BLUEPRINTS_URL: &str = "https://api.star-citizen.wiki/api/blueprints";
const LIST_FILE: &str = "blueprints.json";
const DETAIL_FILE: &str = "blueprint_details.json";
const OWNED_FILE: &str = "blueprints_owned.json";
const RECEIVED_FILE: &str = "blueprints_received.json";
const ITEMS_FILE: &str = "blueprint_items.json";
pub const ITEMS_URL: &str = "https://api.star-citizen.wiki/api/items";

/// Drop the large parts of an item that the stats don't need.
pub fn trim_item(mut v: Value) -> Value {
    if let Some(m) = v.as_object_mut() {
        for k in ["ports", "shops", "images", "uex_prices", "variants", "interactions", "description", "description_data",
                  "manufacturer_description", "tags", "required_tags", "entity_tags", "entity_tag_map", "dimension", "links"] {
            m.remove(k);
        }
    }
    v
}

/// A "Received Blueprint" notification seen in Game.log.
#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Received {
    pub name: String,
    pub at: String,
}

/// Lower-case words only, for matching names from the log to the Wiki list.
fn norm(s: &str) -> String {
    s.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

/// Which blueprint (index) a received name means: an exact name match, else
/// the only blueprint whose name starts with it.
fn match_received(names: &[String], received: &str) -> Option<usize> {
    let r = norm(received);
    if r.is_empty() {
        return None;
    }
    if let Some(i) = names.iter().position(|n| norm(n) == r) {
        return Some(i);
    }
    let pre = format!("{r} ");
    let hits: Vec<usize> = names.iter().enumerate().filter(|(_, n)| norm(n).starts_with(&pre)).map(|(i, _)| i).collect();
    (hits.len() == 1).then(|| hits[0])
}
const MAX_AGE: i64 = 7 * 86400;

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ListFile {
    pub fetched_at: i64,
    pub game_version: String,
    pub items: Vec<Value>,
}

#[derive(Debug, Default, Clone, Serialize)]
pub struct Status {
    pub running: bool,
    pub count: usize,
    pub fetched_at: i64,
    pub error: String,
}

pub struct Blueprints {
    store: Store,
    http: reqwest::Client,
    list: Mutex<ListFile>,
    details: Mutex<HashMap<String, Value>>,
    owned: Mutex<HashMap<String, bool>>,
    received: Mutex<Vec<Received>>,
    items: Mutex<HashMap<String, Value>>,
    status: Mutex<Status>,
}

/// Keep what the app uses from a list entry (the API's entries are large).
pub fn compact(b: &Value) -> Option<Value> {
    let uuid = b.get("uuid")?.as_str()?.trim().to_string();
    if uuid.is_empty() {
        return None;
    }
    let out = b.get("output").cloned().unwrap_or(Value::Null);
    let name = b.get("output_name").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty())
        .or_else(|| out.get("name").and_then(|v| v.as_str()))
        .unwrap_or("")
        .to_string();
    let pick = |v: Option<&Value>, keys: &[&str]| -> Vec<Value> {
        v.and_then(|a| a.as_array()).map(|a| a.iter().map(|x| {
            let mut o = serde_json::Map::new();
            for k in keys {
                if let Some(val) = x.get(*k) { o.insert((*k).to_string(), val.clone()); }
            }
            Value::Object(o)
        }).collect()).unwrap_or_default()
    };
    Some(json!({
        "uuid": uuid,
        "name": name,
        "output_uuid": b.get("output_item_uuid").cloned().or_else(|| out.get("uuid").cloned()).unwrap_or(Value::Null),
        "class": b.get("output_class").cloned().or_else(|| out.get("class").cloned()).unwrap_or(Value::Null),
        "type": out.get("type_label").or_else(|| out.get("type")).cloned().unwrap_or(Value::Null),
        "grade": out.get("grade").cloned().unwrap_or(Value::Null),
        "craft_time_seconds": b.get("craft_time_seconds").cloned().unwrap_or(Value::Null),
        "craft_time_label": b.get("craft_time_label").cloned().unwrap_or(Value::Null),
        "default": b.get("is_available_by_default").and_then(|v| v.as_bool()).unwrap_or(false),
        "missions": b.get("unlocking_missions_count").cloned().unwrap_or(Value::Null),
        "ingredients": pick(b.get("ingredients"), &["name", "kind", "quantity_scu", "quantity", "resource_type_uuid", "item_uuid"]),
        "returns": pick(b.get("dismantle_returns"), &["name", "quantity_scu", "resource_type_uuid"]),
        "dismantle": b.get("dismantle").cloned().unwrap_or(Value::Null),
        "web_url": b.get("web_url").cloned().unwrap_or(Value::Null),
        "game_version": b.get("game_version").cloned().unwrap_or(Value::Null),
    }))
}

/// The API wraps single results as {"data": {...}}; lists as {"data": [...], "meta": {...}}.
fn unwrap_data(v: Value) -> Value {
    match v {
        Value::Object(mut m) if m.contains_key("data") => m.remove("data").unwrap_or(Value::Null),
        other => other,
    }
}

impl Blueprints {
    pub fn new(store: Store) -> Self {
        let list: ListFile = store.load(LIST_FILE);
        let details: HashMap<String, Value> = store.load(DETAIL_FILE);
        let owned: HashMap<String, bool> = store.load(OWNED_FILE);
        let received: Vec<Received> = store.load(RECEIVED_FILE);
        let items: HashMap<String, Value> = store.load(ITEMS_FILE);
        let status = Status { running: false, count: list.items.len(), fetched_at: list.fetched_at, error: String::new() };
        Self {
            store,
            http: reqwest::Client::builder()
                .user_agent("Bastion (Star Citizen companion app)")
                .timeout(Duration::from_secs(60))
                .build()
                .unwrap_or_default(),
            list: Mutex::new(list),
            details: Mutex::new(details),
            owned: Mutex::new(owned),
            received: Mutex::new(received),
            items: Mutex::new(items),
            status: Mutex::new(status),
        }
    }

    pub fn needs_refresh(&self, game_version: &str) -> bool {
        let l = self.list.lock().unwrap();
        let age = chrono::Utc::now().timestamp() - l.fetched_at;
        l.items.is_empty() || age > MAX_AGE || (!game_version.is_empty() && !l.game_version.is_empty() && l.game_version != game_version)
    }

    pub fn status(&self) -> Status {
        self.status.lock().unwrap().clone()
    }

    /// The list for the page, with owned filled in: your own switch first,
    /// then "Received Blueprint" lines from Game.log, then default blueprints.
    pub fn list(&self) -> Value {
        let l = self.list.lock().unwrap();
        let owned = self.owned.lock().unwrap();
        let received = self.received.lock().unwrap();
        let names: Vec<String> = l.items.iter().map(|b| b.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string()).collect();
        let mut from_log: HashMap<usize, String> = HashMap::new();
        let mut unmatched = Vec::new();
        for r in received.iter() {
            match match_received(&names, &r.name) {
                Some(i) => { from_log.entry(i).or_insert_with(|| r.at.clone()); }
                None => unmatched.push(r.name.clone()),
            }
        }
        let items: Vec<Value> = l.items.iter().enumerate().map(|(i, b)| {
            let mut b = b.clone();
            let uuid = b.get("uuid").and_then(|u| u.as_str()).unwrap_or("").to_string();
            let default = b.get("default").and_then(|d| d.as_bool()).unwrap_or(false);
            let (is, by) = match owned.get(&uuid) {
                Some(&v) => (v, "you"),
                None if from_log.contains_key(&i) => (true, "log"),
                None if default => (true, "default"),
                None => (false, ""),
            };
            b["owned"] = Value::Bool(is);
            b["owned_by"] = json!(by);
            if let Some(at) = from_log.get(&i) { b["received_at"] = json!(at); }
            b
        }).collect();
        let st = self.status();
        json!({ "items": items, "fetched_at": l.fetched_at, "running": st.running, "error": st.error,
                "received": received.len(), "unmatched": unmatched })
    }

    /// Remember a blueprint you received. True if it's new.
    pub fn add_received(&self, name: &str, at: &str) -> bool {
        let mut r = self.received.lock().unwrap();
        if r.iter().any(|x| norm(&x.name) == norm(name)) {
            return false;
        }
        r.push(Received { name: name.trim().to_string(), at: at.to_string() });
        let _ = self.store.save(RECEIVED_FILE, &*r);
        true
    }

    /// Read Game.log and every log in logbackups for "Received Blueprint" lines.
    pub fn scan_logs(&self, game_log: &std::path::Path) -> Value {
        let mut files: Vec<std::path::PathBuf> = vec![game_log.to_path_buf()];
        if let Some(dir) = game_log.parent().map(|d| d.join("logbackups")) {
            if let Ok(rd) = std::fs::read_dir(&dir) {
                files.extend(rd.flatten().map(|e| e.path()).filter(|p| p.extension().and_then(|x| x.to_str()).map(|x| x.eq_ignore_ascii_case("log")).unwrap_or(false)));
            }
        }
        let (mut read, mut found, mut added) = (0usize, Vec::new(), Vec::new());
        for f in files {
            let Ok(bytes) = std::fs::read(&f) else { continue };
            read += 1;
            for line in String::from_utf8_lossy(&bytes).lines() {
                if !line.contains("Received Blueprint:") { continue; }
                if let Some(crate::gamelog::LogEvent::BlueprintReceived { at, name }) = crate::gamelog::parse_line(line) {
                    if !found.contains(&name) { found.push(name.clone()); }
                    if self.add_received(&name, &at) { added.push(name); }
                }
            }
        }
        json!({ "logs": read, "found": found, "added": added })
    }

    pub fn set_owned(&self, uuid: &str, owned: bool) -> anyhow::Result<()> {
        let mut m = self.owned.lock().unwrap();
        m.insert(uuid.trim().to_string(), owned);
        self.store.save(OWNED_FILE, &*m)
    }

    /// Download every page of the list. Replaces the saved list only if it worked.
    pub async fn download(&self, game_version: &str) -> anyhow::Result<usize> {
        {
            let mut s = self.status.lock().unwrap();
            if s.running { return Ok(s.count); }
            s.running = true;
            s.error.clear();
        }
        let result = self.download_pages().await;
        let mut s = self.status.lock().unwrap();
        s.running = false;
        match result {
            Ok(items) => {
                let n = items.len();
                let file = ListFile { fetched_at: chrono::Utc::now().timestamp(), game_version: game_version.to_string(), items };
                self.store.save(LIST_FILE, &file)?;
                s.count = n;
                s.fetched_at = file.fetched_at;
                *self.list.lock().unwrap() = file;
                Ok(n)
            }
            Err(e) => {
                s.error = e.to_string();
                Err(e)
            }
        }
    }

    async fn download_pages(&self) -> anyhow::Result<Vec<Value>> {
        let mut all = Vec::new();
        let mut page = 1u32;
        loop {
            let v: Value = self.http.get(BLUEPRINTS_URL)
                .query(&[("page[size]", "100"), ("page[number]", &page.to_string())])
                .send().await?.error_for_status()?.json().await?;
            let last = v.pointer("/meta/last_page").and_then(|x| x.as_u64()).unwrap_or(1) as u32;
            for b in v.get("data").and_then(|d| d.as_array()).into_iter().flatten() {
                if let Some(c) = compact(b) { all.push(c); }
            }
            self.status.lock().unwrap().count = all.len();
            if page >= last || page >= 100 { break; }
            page += 1;
            tokio::time::sleep(Duration::from_millis(700)).await; // be gentle with the wiki
        }
        if all.is_empty() {
            anyhow::bail!("the Wiki returned no blueprints");
        }
        Ok(all)
    }

    /// The crafted item's own Wiki entry (base stats such as health and damage),
    /// kept on disk for a week.
    pub async fn item(&self, uuid: &str) -> anyhow::Result<Value> {
        let uuid = uuid.trim().to_string();
        if uuid.is_empty() {
            anyhow::bail!("no item");
        }
        if let Some(d) = self.items.lock().unwrap().get(&uuid) {
            if chrono::Utc::now().timestamp() - d.get("_fetched_at").and_then(|t| t.as_i64()).unwrap_or(0) < MAX_AGE {
                return Ok(d.clone());
            }
        }
        let v: Value = self.http.get(format!("{ITEMS_URL}/{uuid}")).send().await?.error_for_status()?.json().await?;
        let mut d = trim_item(unwrap_data(v));
        if !d.is_object() {
            anyhow::bail!("unexpected answer from the Wiki");
        }
        d["_fetched_at"] = json!(chrono::Utc::now().timestamp());
        let mut m = self.items.lock().unwrap();
        m.insert(uuid, d.clone());
        let _ = self.store.save(ITEMS_FILE, &*m);
        Ok(d)
    }

    /// Full detail for one blueprint (requirements, quality modifiers, missions).
    pub async fn detail(&self, uuid: &str) -> anyhow::Result<Value> {
        let uuid = uuid.trim().to_string();
        if let Some(d) = self.details.lock().unwrap().get(&uuid) {
            let fresh = chrono::Utc::now().timestamp() - d.get("_fetched_at").and_then(|t| t.as_i64()).unwrap_or(0) < MAX_AGE;
            if fresh { return Ok(d.clone()); }
        }
        let v: Value = self.http.get(format!("{BLUEPRINTS_URL}/{uuid}")).send().await?.error_for_status()?.json().await?;
        let mut d = unwrap_data(v);
        if !d.is_object() {
            anyhow::bail!("unexpected answer from the Wiki");
        }
        d["_fetched_at"] = json!(chrono::Utc::now().timestamp());
        let mut m = self.details.lock().unwrap();
        m.insert(uuid, d.clone());
        let _ = self.store.save(DETAIL_FILE, &*m);
        Ok(d)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Value {
        json!({
            "uuid": "bp-1", "output_item_uuid": "item-1", "output_name": "P4-AR Rifle", "output_class": "behr_rifle_ballistic_01",
            "craft_time_seconds": 300, "craft_time_label": "5m", "is_available_by_default": true, "unlocking_missions_count": 0,
            "ingredients": [{"name": "Iron", "kind": "resource", "quantity_scu": 0.5, "resource_type_uuid": "r-iron", "link": "x"}],
            "dismantle_returns": [{"name": "Iron", "quantity_scu": 0.25, "resource_type_uuid": "r-iron"}],
            "output": {"uuid": "item-1", "name": "P4-AR Rifle", "type_label": "Personal Weapon", "grade": "B"},
            "dismantle": {"time_seconds": 60, "time_label": "1m", "efficiency": 0.5},
            "requirement_groups": [{"big": "not kept in the list"}]
        })
    }

    #[test]
    fn compacts_list_entries() {
        let c = compact(&sample()).unwrap();
        assert_eq!(c["name"], "P4-AR Rifle");
        assert_eq!(c["type"], "Personal Weapon");
        assert_eq!(c["default"], true);
        assert_eq!(c["ingredients"][0]["quantity_scu"], 0.5);
        assert!(c["ingredients"][0].get("link").is_none());
        assert_eq!(c["returns"][0]["name"], "Iron");
        assert_eq!(c["dismantle"]["efficiency"], 0.5);
        assert!(c.get("requirement_groups").is_none());
        assert!(compact(&json!({"uuid": ""})).is_none());
    }

    #[test]
    fn owned_flags_and_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path()).unwrap();
        store.save(LIST_FILE, &ListFile { fetched_at: chrono::Utc::now().timestamp(), game_version: "4.10".into(),
            items: vec![compact(&sample()).unwrap(), json!({"uuid": "bp-2", "name": "Karna Rifle", "default": false})] }).unwrap();
        let b = Blueprints::new(store.clone());
        let l = b.list();
        assert_eq!(l["items"][0]["owned"], true); // default blueprint
        assert_eq!(l["items"][1]["owned"], false);
        b.set_owned("bp-2", true).unwrap();
        b.set_owned("bp-1", false).unwrap();
        let b2 = Blueprints::new(store); // saved to disk
        let l = b2.list();
        assert_eq!(l["items"][0]["owned"], false);
        assert_eq!(l["items"][1]["owned"], true);
        assert!(!b2.needs_refresh(""));
        assert!(b2.needs_refresh("4.11"));
    }

    #[test]
    fn received_from_logs() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path()).unwrap();
        store.save(LIST_FILE, &ListFile { fetched_at: chrono::Utc::now().timestamp(), game_version: String::new(), items: vec![
            json!({"uuid": "a", "name": "Spectre"}), json!({"uuid": "b", "name": "Karna Rifle"}), json!({"uuid": "c", "name": "Karna Rifle Firestorm"}),
            json!({"uuid": "d", "name": "Arrowhead Sniper Rifle"})]}).unwrap();
        let live = dir.path().join("LIVE");
        std::fs::create_dir_all(live.join("logbackups")).unwrap();
        let line = |t: &str, n: &str| format!("<{t}> [Notice] <SHUDEvent_OnNotification> Added notification \"Received Blueprint: {n}: \" [69] to queue.\n");
        std::fs::write(live.join("Game.log"), line("2026-12-10T01:00:00Z", "Arrowhead")).unwrap();
        std::fs::write(live.join("logbackups").join("old.log"), format!("{}{}{}", line("2026-12-09T19:03:25Z", "Spectre"), line("2026-12-09T19:04:00Z", "Spectre"), line("2026-12-09T20:00:00Z", "Mystery Thing"))).unwrap();
        let b = Blueprints::new(store);
        let r = b.scan_logs(&live.join("Game.log"));
        assert_eq!(r["logs"], 2);
        assert_eq!(r["added"].as_array().unwrap().len(), 3);
        let l = b.list();
        let by = |u: &str| l["items"].as_array().unwrap().iter().find(|x| x["uuid"] == u).unwrap().clone();
        assert_eq!(by("a")["owned"], true);
        assert_eq!(by("a")["owned_by"], "log");
        assert_eq!(by("d")["owned"], true); // "Arrowhead" -> the only name starting with it
        assert_eq!(by("b")["owned"], false);
        assert_eq!(l["unmatched"][0], "Mystery Thing");
        // A second scan adds nothing; your own switch still wins.
        assert_eq!(b.scan_logs(&live.join("Game.log"))["added"].as_array().unwrap().len(), 0);
        b.set_owned("a", false).unwrap();
        assert_eq!(b.list()["items"][0]["owned"], false);
        // "Karna" is ambiguous (two names start with it): not matched.
        assert_eq!(match_received(&["Karna Rifle".into(), "Karna Rifle Firestorm".into()], "Karna"), None);
        assert_eq!(match_received(&["Karna Rifle".into(), "Karna Rifle Firestorm".into()], "karna rifle"), Some(0));
    }

    #[test]
    fn trims_items() {
        let t = trim_item(json!({"name": "Omnisky III Cannon", "durability": {"health": 550}, "ports": [1, 2], "shops": [], "images": []}));
        assert_eq!(t["durability"]["health"], 550);
        assert!(t.get("ports").is_none() && t.get("shops").is_none());
    }

    #[test]
    fn unwraps_detail() {
        assert_eq!(unwrap_data(json!({"data": {"uuid": "x"}}))["uuid"], "x");
        assert_eq!(unwrap_data(json!({"uuid": "y"}))["uuid"], "y");
    }
}
