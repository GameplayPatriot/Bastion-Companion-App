//! Real names for in-game items.
//!
//! Game.log uses internal class names (`rrs_specialist_heavy_core_05_01_01`).
//! A name is picked from, in order:
//!   1. your own rename (saved on your PC),
//!   2. the built-in list shipped with the app (`core/data/item_names.json`),
//!   3. the Star Citizen Wiki API (api.star-citizen.wiki), cached on your PC,
//!   4. a tidied-up version of the internal name.

use crate::store::Store;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Mutex;
use std::time::Duration;

pub const WIKI_ITEM_URL: &str = "https://api.star-citizen.wiki/api/items/";
const CACHE_FILE: &str = "wiki_items.json";
const RENAMES_FILE: &str = "item_renames.json";
const SHIPS_FILE: &str = "wiki_ships.json";
pub const WIKI_VEHICLES_URL: &str = "https://api.star-citizen.wiki/api/vehicles";
/// Cache entries from before pictures were saved get looked up once more.
const CACHE_VERSION: u8 = 3;
/// Retry items the wiki didn't know after this long (new patch items).
const RETRY_MISSING_SECS: i64 = 24 * 3600;

static BUILTIN_JSON: &str = include_str!("../data/item_names.json");

/// The Bastion team's item pictures (see `Names::set_overrides`).
const OVERRIDES_FILE: &str = "item_pictures.json";

/// A game item id: 8-4-4-4-12 hex digits.
pub fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36
        && b.iter().enumerate().all(|(i, c)| if [8, 13, 18, 23].contains(&i) { *c == b'-' } else { c.is_ascii_hexdigit() })
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WikiItem {
    pub name: String,
    #[serde(default)]
    pub manufacturer: String,
    #[serde(default)]
    pub kind: String,
    /// Picture address on the wiki, if it has one.
    #[serde(default)]
    pub image: String,
    /// Stats and details for the Database page (see `parse_details`).
    #[serde(default)]
    pub info: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct CacheEntry {
    item: Option<WikiItem>,
    fetched_at: i64,
    #[serde(default)]
    v: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct ShipEntry {
    image: Option<String>,
    fetched_at: i64,
}

fn is_picture_url(s: &str) -> bool {
    let l = s.to_ascii_lowercase();
    l.starts_with("https://")
        && [".webp", ".jpg", ".jpeg", ".png"].iter().any(|e| l.split('?').next().unwrap_or("").ends_with(e))
}

/// Find a picture in a wiki response: the `images` list first (thumbnail, then
/// original), then any other image-ish field.
pub fn pick_image(d: &serde_json::Value) -> String {
    if let Some(list) = d.get("images").and_then(|v| v.as_array()) {
        for im in list {
            for k in ["thumbnail_url", "original_url", "url"] {
                if let Some(u) = im.get(k).and_then(|u| u.as_str()).filter(|u| is_picture_url(u)) {
                    return u.to_string();
                }
            }
        }
    }
    fn walk(v: &serde_json::Value, depth: u8, imagey: bool) -> Option<String> {
        if depth > 4 {
            return None;
        }
        match v {
            serde_json::Value::String(s) if imagey && is_picture_url(s) => Some(s.clone()),
            serde_json::Value::Array(a) => a.iter().find_map(|x| walk(x, depth + 1, imagey)),
            serde_json::Value::Object(o) => o.iter().find_map(|(k, x)| {
                let k = k.to_ascii_lowercase();
                if k.contains("logo") || k.contains("manufacturer") {
                    return None;
                }
                walk(x, depth + 1, imagey || k.contains("image") || k.contains("thumb") || k.contains("media"))
            }),
            _ => None,
        }
    }
    walk(d, 0, false).unwrap_or_default()
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Resolved {
    pub name: String,
    pub manufacturer: String,
    /// "renamed", "built-in", "wiki" or "guess"
    pub source: &'static str,
}

pub fn key(class: &str) -> String {
    class.trim().to_ascii_lowercase()
}

/// Names the wiki sometimes has for items without a real one.
pub fn is_bad_name(name: &str) -> bool {
    let n = name.trim().to_ascii_lowercase();
    n.is_empty()
        || n == "null"
        || n == "none"
        || n == "undefined"
        || n.starts_with('@')
        || n.contains("placeholder")
        || n.starts_with("<=")
}

/// Pull the useful bits out of a wiki `/api/items/{class}` response.
pub fn parse_wiki_item(v: &serde_json::Value) -> Option<WikiItem> {
    let d = v.get("data").unwrap_or(v);
    let name = d.get("name")?.as_str()?.trim();
    if is_bad_name(name) {
        return None;
    }
    Some(WikiItem {
        name: name.to_string(),
        manufacturer: d
            .pointer("/manufacturer/name")
            .and_then(|m| m.as_str())
            .filter(|m| !m.to_ascii_lowercase().contains("unknown"))
            .unwrap_or("")
            .to_string(),
        kind: d.get("type_label").or_else(|| d.get("type")).and_then(|t| t.as_str()).unwrap_or("").to_string(),
        image: pick_image(d),
        info: parse_details(d),
    })
}

/// From a `/api/vehicles?filter[name]=…` answer, the picture of the ship with
/// exactly that name (or the only result).
pub fn pick_ship(v: &serde_json::Value, name: &str) -> Option<String> {
    let list: Vec<&serde_json::Value> = match v.get("data") {
        Some(serde_json::Value::Array(a)) => a.iter().collect(),
        Some(d @ serde_json::Value::Object(_)) => vec![d],
        _ => vec![],
    };
    let want = name.trim().to_ascii_lowercase();
    let same = |d: &&&serde_json::Value| {
        ["name", "name_full", "game_name"].iter().any(|k| d.get(*k).and_then(|n| n.as_str()).map(|n| n.trim().to_ascii_lowercase() == want).unwrap_or(false))
    };
    let pick = list.iter().find(same).or(if list.len() == 1 { list.first() } else { None })?;
    Some(pick_image(pick)).filter(|u| !u.is_empty())
}


fn s_of(v: Option<&serde_json::Value>) -> Option<String> {
    match v? {
        serde_json::Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
        serde_json::Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn num(v: Option<&serde_json::Value>) -> Option<f64> {
    v.and_then(|x| x.as_f64().or_else(|| x.as_str().and_then(|s| s.trim().parse().ok())))
}

fn fmt_num(n: f64) -> String {
    if (n - n.round()).abs() < 1e-9 {
        let i = n.round() as i64;
        let s = i.abs().to_string();
        let mut out = String::new();
        for (k, ch) in s.chars().enumerate() {
            if k > 0 && (s.len() - k) % 3 == 0 {
                out.push(',');
            }
            out.push(ch);
        }
        if i < 0 { format!("-{out}") } else { out }
    } else {
        format!("{:.2}", n).trim_end_matches('0').trim_end_matches('.').to_string()
    }
}

/// The in-game description without the "Manufacturer: …" header lines.
fn clean_description(d: &serde_json::Value) -> String {
    let raw = match d.get("description") {
        Some(serde_json::Value::String(s)) => s.clone(),
        Some(o @ serde_json::Value::Object(_)) => s_of(o.get("en_EN")).or_else(|| o.as_object().and_then(|m| m.values().find_map(|v| s_of(Some(v))))).unwrap_or_default(),
        _ => String::new(),
    };
    let raw = raw.replace("\\n", "\n");
    let blocks: Vec<&str> = raw.split("\n\n").map(str::trim).filter(|b| !b.is_empty()).collect();
    let body: Vec<&str> = blocks
        .iter()
        .copied()
        .filter(|b| !b.lines().all(|l| l.contains(':') && l.len() < 80))
        .collect();
    if body.is_empty() { blocks.last().copied().unwrap_or("").to_string() } else { body.join("\n\n") }
}

/// Stats, chips and details for one item, shaped for the Database page:
/// `{kind, desc, stats: [{label, value, hi}], chips: [{title, items}], details: [{k, v}], version}`.
pub fn parse_details(d: &serde_json::Value) -> serde_json::Value {
    use serde_json::json;
    let mut dd: Vec<(String, String)> = Vec::new();
    if let Some(a) = d.get("description_data").and_then(|v| v.as_array()) {
        for e in a {
            if let (Some(k), Some(v)) = (s_of(e.get("name")), s_of(e.get("value"))) {
                dd.push((k, v));
            }
        }
    }
    let ddv = |k: &str| dd.iter().find(|(n, _)| n.eq_ignore_ascii_case(k)).map(|(_, v)| v.clone());
    let mut stats: Vec<serde_json::Value> = Vec::new();
    let mut chips: Vec<serde_json::Value> = Vec::new();
    let mut details: Vec<serde_json::Value> = Vec::new();
    let mut used: Vec<&str> = vec!["Manufacturer"];
    let ty = s_of(d.get("type")).unwrap_or_default();
    let pw = d.get("personal_weapon").filter(|v| v.is_object());
    let is_armor = ty.starts_with("Char_Armor") || ty.starts_with("Char_Clothing") || d.get("suit_armor").map(|v| v.is_object()).unwrap_or(false);
    let kind = if pw.is_some() { "weapon" } else if is_armor { "armor" } else { "item" };

    if let Some(w) = pw {
        if let Some(dps) = num(d.pointer("/damage/dps_total")) {
            stats.push(json!({"label": "DPS", "value": fmt_num(dps), "hi": true}));
        }
        if let Some(x) = num(w.get("damage_per_shot")) {
            stats.push(json!({"label": "Damage per shot", "value": fmt_num(x)}));
        }
        if let Some(x) = num(w.get("rpm")).or_else(|| num(w.get("rof"))) {
            stats.push(json!({"label": "Rate of fire", "value": format!("{} rpm", fmt_num(x))}));
        }
        if let Some(x) = ddv("Effective Range") {
            stats.push(json!({"label": "Effective range", "value": x}));
            used.push("Effective Range");
        }
        if let Some(x) = num(w.get("magazine_size")).or_else(|| num(w.get("capacity"))).filter(|x| *x > 0.0) {
            stats.push(json!({"label": "Magazine", "value": fmt_num(x)}));
            used.push("Magazine Size");
        }
        used.push("Rate Of Fire");
        let modes: Vec<String> = w
            .get("modes")
            .and_then(|m| m.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|m| {
                        let n = s_of(m.get("localised")).or_else(|| s_of(m.get("name")))?;
                        let n = n.trim_matches(|c| c == '[' || c == ']').to_string();
                        Some(match n.to_ascii_lowercase().as_str() {
                            "auto" | "rapid" => "Auto".to_string(),
                            "semi" | "single" => "Semi".to_string(),
                            "burst" => "Burst".to_string(),
                            _ => n,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        if !modes.is_empty() {
            chips.push(json!({"title": "Fire modes", "items": modes}));
        }
        if let Some(x) = s_of(w.get("class")) {
            details.push(json!({"k": "Class", "v": x}));
            used.push("Class");
        }
        if let Some(x) = s_of(w.get("type")).or_else(|| ddv("Item Type")) {
            details.push(json!({"k": "Type", "v": x}));
            used.push("Item Type");
        }
    } else if is_armor {
        if let Some(x) = ddv("Damage Reduction") {
            stats.push(json!({"label": "Damage reduction", "value": x, "hi": true}));
            used.push("Damage Reduction");
        }
        if let Some(x) = s_of(d.get("sub_type_label")).filter(|x| !x.eq_ignore_ascii_case("undefined")) {
            stats.push(json!({"label": "Weight class", "value": x}));
        }
        if let Some(x) = ddv("Temperature Rating") {
            stats.push(json!({"label": "Temperature", "value": x}));
            used.push("Temperature Rating");
        }
        if let Some(x) = s_of(d.pointer("/clothing/slot")).or_else(|| s_of(d.pointer("/suit_armor/slot"))) {
            stats.push(json!({"label": "Slot", "value": x}));
        }
        if let Some(x) = ddv("Item Type") {
            details.push(json!({"k": "Item type", "v": x}));
            used.push("Item Type");
        }
    }
    if let Some(x) = ddv("Attachments") {
        let items: Vec<String> = x.split(',').map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).collect();
        if !items.is_empty() {
            chips.push(json!({"title": "Attachment slots", "items": items}));
        }
        used.push("Attachments");
    }
    // Anything else the game lists for it.
    for (k, v) in &dd {
        if !used.iter().any(|u| u.eq_ignore_ascii_case(k)) {
            details.push(json!({"k": k, "v": v}));
        }
    }
    if let Some(x) = num(d.get("size")) {
        details.push(json!({"k": "Size", "v": fmt_num(x)}));
    }
    if let Some(x) = num(d.get("mass")).filter(|x| *x > 0.0) {
        details.push(json!({"k": "Mass", "v": format!("{} kg", fmt_num(x))}));
    }
    if let Some(x) = num(d.pointer("/dimension/volume_converted")).filter(|x| *x > 0.0) {
        details.push(json!({"k": "Volume", "v": format!("{} µSCU", fmt_num(x))}));
    }
    if let Some(x) = s_of(d.get("rarity")) {
        details.push(json!({"k": "Rarity", "v": x}));
    }
    let bp = d.get("blueprint").map(|b| !b.is_null() && b.as_object().map(|o| !o.is_empty()).unwrap_or(true) && b.as_array().map(|a| !a.is_empty()).unwrap_or(true)).unwrap_or(false);
    if bp {
        details.push(json!({"k": "Crafting", "v": "Blueprint available"}));
    }
    if let Some(true) = d.get("is_lootable").and_then(|v| v.as_bool()) {
        details.push(json!({"k": "Lootable", "v": "Yes"}));
    }
    let version = s_of(d.get("version")).map(|v| v.split('.').take(3).collect::<Vec<_>>().join(".")).unwrap_or_default();
    json!({"kind": kind, "desc": clean_description(d), "stats": stats, "chips": chips, "details": details, "version": version})
}

pub struct Names {
    store: Store,
    cache: Mutex<HashMap<String, CacheEntry>>,
    renames: Mutex<BTreeMap<String, String>>,
    builtin: HashMap<String, String>,
    inflight: Mutex<HashSet<String>>,
    ships: Mutex<HashMap<String, ShipEntry>>,
    /// Pictures the Bastion team added for items the Wiki has none (or a poor
    /// one) for: item id (lower case) → picture address on Bastion's server.
    /// They win over the Wiki's picture.
    overrides: Mutex<HashMap<String, String>>,
    http: reqwest::Client,
    offline: std::sync::atomic::AtomicBool,
}

impl Names {
    pub fn new(store: Store) -> Self {
        let builtin: HashMap<String, String> = serde_json::from_str::<HashMap<String, String>>(BUILTIN_JSON)
            .unwrap_or_default()
            .into_iter()
            .map(|(k, v)| (key(&k), v))
            .collect();
        Self {
            cache: Mutex::new(store.load(CACHE_FILE)),
            renames: Mutex::new(store.load(RENAMES_FILE)),
            ships: Mutex::new(store.load(SHIPS_FILE)),
            overrides: Mutex::new(store.load(OVERRIDES_FILE)),
            builtin,
            inflight: Mutex::new(HashSet::new()),
            offline: std::sync::atomic::AtomicBool::new(false),
            http: reqwest::Client::builder()
                .user_agent("Bastion (Star Citizen companion app)")
                .timeout(Duration::from_secs(15))
                .build()
                .expect("http client"),
            store,
        }
    }

    pub fn resolve(&self, class: &str) -> Resolved {
        let k = key(class);
        let wiki = self.cache.lock().unwrap().get(&k).and_then(|e| e.item.clone()).filter(|w| !is_bad_name(&w.name));
        let maker = wiki.as_ref().map(|w| w.manufacturer.clone()).unwrap_or_default();
        if let Some(n) = self.renames.lock().unwrap().get(&k) {
            return Resolved { name: n.clone(), manufacturer: maker, source: "renamed" };
        }
        if let Some(n) = self.builtin.get(&k) {
            return Resolved { name: n.clone(), manufacturer: maker, source: "built-in" };
        }
        if let Some(w) = wiki {
            return Resolved { name: w.name, manufacturer: w.manufacturer, source: "wiki" };
        }
        Resolved { name: crate::places::gear_name(class), manufacturer: String::new(), source: "guess" }
    }

    /// Turn wiki lookups off (tests).
    pub fn set_offline(&self, off: bool) {
        self.offline.store(off, std::sync::atomic::Ordering::Relaxed);
    }

    /// Should we ask the wiki about this class?
    pub fn needs_lookup(&self, class: &str) -> bool {
        if self.offline.load(std::sync::atomic::Ordering::Relaxed) {
            return false;
        }
        let k = key(class);
        // Renamed and built-in items are still looked up once, for their picture.
        if k.is_empty() {
            return false;
        }
        if self.inflight.lock().unwrap().contains(&k) {
            return false;
        }
        match self.cache.lock().unwrap().get(&k) {
            Some(CacheEntry { item: Some(w), v, .. }) if !is_bad_name(&w.name) => *v < CACHE_VERSION,
            Some(e) => chrono::Utc::now().timestamp() - e.fetched_at > RETRY_MISSING_SECS,
            None => true,
        }
    }

    /// Fetch from the wiki. Returns true if a new name was learned.
    pub async fn lookup(&self, class: &str) -> bool {
        let k = key(class);
        if !self.inflight.lock().unwrap().insert(k.clone()) {
            return false;
        }
        let result = self.fetch(&k).await;
        self.inflight.lock().unwrap().remove(&k);
        let item = match result {
            Ok(i) => i,
            Err(e) => {
                crate::applog::warn(&format!("Wiki lookup failed for {k}: {e}"));
                return false; // network trouble: try again another time
            }
        };
        let found = item.is_some();
        self.remember(&k, item);
        found
    }

    async fn fetch(&self, k: &str) -> Result<Option<WikiItem>, reqwest::Error> {
        let resp = self.http.get(format!("{WIKI_ITEM_URL}{k}")).send().await?;
        if resp.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let v: serde_json::Value = resp.error_for_status()?.json().await?;
        Ok(parse_wiki_item(&v))
    }

    /// Fetch an item by its game GUID, for its picture. `Some(None)` = the wiki
    /// answered but doesn't know it; `None` = network trouble (try again later).
    pub async fn fetch_uuid_item(&self, guid: &str) -> Option<Option<WikiItem>> {
        if self.is_offline() || !guid.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
            return Some(None);
        }
        let flag = format!("uuid:{}", key(guid));
        if !self.inflight.lock().unwrap().insert(flag.clone()) {
            return None;
        }
        let r = async {
            let resp = self.http.get(format!("{WIKI_ITEM_URL}{}", guid.trim())).send().await.ok()?;
            if resp.status() == reqwest::StatusCode::NOT_FOUND {
                return Some(None);
            }
            let v: serde_json::Value = resp.error_for_status().ok()?.json().await.ok()?;
            let d = v.get("data").unwrap_or(&v);
            let same = d.get("uuid").and_then(|u| u.as_str()).map(|u| u.eq_ignore_ascii_case(guid.trim())).unwrap_or(false);
            Some(if same { parse_wiki_item(&v) } else { None })
        }
        .await;
        self.inflight.lock().unwrap().remove(&flag);
        r
    }

    /// Look an item up by its game GUID (as in shop purchase lines). Exact match only.
    pub async fn lookup_uuid(&self, guid: &str) -> Option<String> {
        let resp = self.http.get(format!("{WIKI_ITEM_URL}{}", guid.trim())).send().await.ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let v: serde_json::Value = resp.json().await.ok()?;
        let d = v.get("data").unwrap_or(&v);
        let same = d.get("uuid").and_then(|u| u.as_str()).map(|u| u.eq_ignore_ascii_case(guid.trim())).unwrap_or(false);
        if !same {
            return None;
        }
        parse_wiki_item(&v).map(|w| w.name)
    }

    pub fn is_offline(&self) -> bool {
        self.offline.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// Store a lookup result (also used by tests).
    pub fn remember(&self, class: &str, item: Option<WikiItem>) {
        let mut c = self.cache.lock().unwrap();
        c.insert(key(class), CacheEntry { item, fetched_at: chrono::Utc::now().timestamp(), v: CACHE_VERSION });
        let _ = self.store.save(CACHE_FILE, &*c);
    }

    /// The wiki picture for an item, or "" if we don't have one (yet).
    pub fn image(&self, class: &str) -> String {
        if let Some(id) = class.strip_prefix("uuid:") {
            if let Some(u) = self.overrides.lock().unwrap().get(&id.trim().to_ascii_lowercase()) {
                return u.clone();
            }
        }
        self.cache.lock().unwrap().get(&key(class)).and_then(|e| e.item.as_ref()).map(|w| w.image.clone()).unwrap_or_default()
    }

    /// The Bastion team's item pictures, as the server lists them (replaces all).
    pub fn set_overrides(&self, list: HashMap<String, String>) {
        let list: HashMap<String, String> = list
            .into_iter()
            .filter(|(id, url)| is_uuid(id) && crate::images::allowed(url))
            .map(|(id, url)| (id.to_ascii_lowercase(), url))
            .collect();
        let mut o = self.overrides.lock().unwrap();
        if *o != list {
            *o = list;
            let _ = self.store.save(OVERRIDES_FILE, &*o);
        }
    }

    /// One picture added (Some) or taken away (None) by the Bastion team.
    pub fn set_override(&self, uuid: &str, url: Option<String>) {
        let id = uuid.trim().to_ascii_lowercase();
        if !is_uuid(&id) {
            return;
        }
        let mut o = self.overrides.lock().unwrap();
        match url.filter(|u| crate::images::allowed(u)) {
            Some(u) => o.insert(id, u),
            None => o.remove(&id),
        };
        let _ = self.store.save(OVERRIDES_FILE, &*o);
    }

    /// Whether the Bastion team added a picture for this item.
    pub fn has_override(&self, uuid: &str) -> bool {
        self.overrides.lock().unwrap().contains_key(&uuid.trim().to_ascii_lowercase())
    }

    /// Store many lookups at once (one save), e.g. a catalog page.
    pub fn remember_many(&self, entries: Vec<(String, WikiItem)>) {
        let now = chrono::Utc::now().timestamp();
        let mut c = self.cache.lock().unwrap();
        for (k, item) in entries {
            c.insert(key(&k), CacheEntry { item: Some(item), fetched_at: now, v: CACHE_VERSION });
        }
        let _ = self.store.save(CACHE_FILE, &*c);
    }

    pub fn cached_count(&self) -> usize {
        self.cache.lock().unwrap().values().filter(|e| e.item.is_some()).count()
    }

    /// Item types to preload: personal weapons and armor (from the wiki's own
    /// filter list, with a built-in fallback).
    pub async fn catalog_types(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        if let Ok(r) = self.http.get(format!("{}filters", WIKI_ITEM_URL)).send().await {
            if let Ok(v) = r.json::<serde_json::Value>().await {
                fn walk(v: &serde_json::Value, out: &mut Vec<String>) {
                    match v {
                        serde_json::Value::String(s) if s == "WeaponPersonal" || s.starts_with("Char_Armor") => {
                            if !out.contains(s) {
                                out.push(s.clone());
                            }
                        }
                        serde_json::Value::Array(a) => a.iter().for_each(|x| walk(x, out)),
                        serde_json::Value::Object(o) => o.values().for_each(|x| walk(x, out)),
                        _ => {}
                    }
                }
                walk(&v, &mut out);
            }
        }
        if out.is_empty() {
            out = ["WeaponPersonal", "Char_Armor_Helmet", "Char_Armor_Torso", "Char_Armor_Arms", "Char_Armor_Legs", "Char_Armor_Backpack", "Char_Armor_Undersuit"]
                .iter()
                .map(|s| s.to_string())
                .collect();
        }
        out
    }

    /// One page of the wiki's item list for a type. Returns the items (keyed by
    /// "uuid:…" and by class name) and the number of pages.
    pub async fn catalog_page(&self, ty: &str, page: u32) -> anyhow::Result<(Vec<(String, WikiItem)>, u32)> {
        let resp = self
            .http
            .get(WIKI_ITEM_URL.trim_end_matches('/'))
            .query(&[("filter[type]", ty), ("page[size]", "100"), ("page[number]", &page.to_string())])
            .timeout(Duration::from_secs(60))
            .send()
            .await?
            .error_for_status()?;
        let v: serde_json::Value = resp.json().await?;
        let last = v.pointer("/meta/last_page").and_then(|x| x.as_u64()).unwrap_or(1) as u32;
        let mut out = Vec::new();
        for d in v.get("data").and_then(|d| d.as_array()).into_iter().flatten() {
            let Some(item) = parse_wiki_item(d) else { continue };
            if let Some(u) = d.get("uuid").and_then(|u| u.as_str()) {
                out.push((format!("uuid:{}", u.trim()), item.clone()));
            }
            if let Some(c) = d.get("class_name").and_then(|c| c.as_str()).filter(|c| !c.trim().is_empty()) {
                out.push((c.to_string(), item));
            }
        }
        Ok((out, last))
    }

    /// Items in the saved catalog whose name (or maker) has every word of
    /// `query`, best matches first: names starting with it, then shorter names.
    pub fn search(&self, query: &str, limit: usize) -> Vec<serde_json::Value> {
        let words: Vec<String> = query.split_whitespace().map(|w| w.to_lowercase()).collect();
        if words.is_empty() {
            return Vec::new();
        }
        let q = words.join(" ");
        let cache = self.cache.lock().unwrap();
        let mut seen = HashSet::new();
        let mut hits: Vec<(u8, usize, serde_json::Value)> = Vec::new();
        for (k, e) in cache.iter() {
            let Some(uuid) = k.strip_prefix("uuid:") else { continue };
            let Some(w) = e.item.as_ref().filter(|w| !is_bad_name(&w.name)) else { continue };
            let name = w.name.to_lowercase();
            let hay = format!("{} {}", name, w.manufacturer.to_lowercase());
            if !words.iter().all(|x| hay.contains(x.as_str())) {
                continue;
            }
            if !seen.insert((name.clone(), w.manufacturer.to_lowercase())) {
                continue;
            }
            let rank = if name.starts_with(&q) { 0 } else if name.contains(&q) { 1 } else { 2 };
            hits.push((rank, name.len(), serde_json::json!({
                "uuid": uuid, "name": w.name, "manufacturer": w.manufacturer, "kind": w.kind,
            })));
        }
        hits.sort_by(|a, b| (a.0, a.1).cmp(&(b.0, b.1)).then_with(|| a.2["name"].as_str().cmp(&b.2["name"].as_str())));
        hits.into_iter().take(limit).map(|h| h.2).collect()
    }

    /// Stats and details for an item (Null if we don't have them).
    pub fn info(&self, class: &str) -> serde_json::Value {
        self.cache.lock().unwrap().get(&key(class)).and_then(|e| e.item.as_ref()).map(|w| w.info.clone()).unwrap_or(serde_json::Value::Null)
    }

    /// The wiki picture for a ship, by its name, or "".
    /// Every item and ship picture address Bastion knows (from the item
    /// catalog and ships looked up so far), for "Download all pictures".
    pub fn picture_urls(&self) -> Vec<String> {
        let mut v: Vec<String> = self.cache.lock().unwrap().values().filter_map(|e| e.item.as_ref()).map(|w| w.image.clone()).filter(|u| !u.is_empty()).collect();
        v.extend(self.ships.lock().unwrap().values().filter_map(|e| e.image.clone()).filter(|u| !u.is_empty()));
        v.sort();
        v.dedup();
        v
    }

    pub fn ship_image(&self, name: &str) -> String {
        self.ships.lock().unwrap().get(&key(name)).and_then(|e| e.image.clone()).unwrap_or_default()
    }

    pub fn needs_ship_lookup(&self, name: &str) -> bool {
        let k = key(name);
        if k.is_empty() || self.is_offline() || self.inflight.lock().unwrap().contains(&format!("ship:{k}")) {
            return false;
        }
        match self.ships.lock().unwrap().get(&k) {
            Some(ShipEntry { image: Some(_), .. }) => false,
            Some(e) => chrono::Utc::now().timestamp() - e.fetched_at > RETRY_MISSING_SECS,
            None => true,
        }
    }

    /// Ask the wiki for a ship's picture. Returns true if one was found.
    pub async fn lookup_ship(&self, name: &str) -> bool {
        let k = key(name);
        let flag = format!("ship:{k}");
        if !self.inflight.lock().unwrap().insert(flag.clone()) {
            return false;
        }
        let result = self.fetch_ship(name.trim()).await;
        self.inflight.lock().unwrap().remove(&flag);
        let image = match result {
            Ok(i) => i,
            Err(e) => {
                crate::applog::warn(&format!("Wiki ship lookup failed for {name}: {e}"));
                return false;
            }
        };
        let found = image.is_some();
        self.remember_ship(name, image);
        found
    }

    pub fn remember_ship(&self, name: &str, image: Option<String>) {
        let mut m = self.ships.lock().unwrap();
        m.insert(key(name), ShipEntry { image, fetched_at: chrono::Utc::now().timestamp() });
        let _ = self.store.save(SHIPS_FILE, &*m);
    }

    /// Fleet names often start with the maker ("Drake Cutlass Black"); the wiki
    /// names the ship without it, so try both.
    async fn fetch_ship(&self, name: &str) -> Result<Option<String>, reqwest::Error> {
        let mut tries = vec![name.to_string()];
        if let Some((_, rest)) = name.split_once(' ') {
            tries.push(rest.trim().to_string());
        }
        for n in tries {
            // By name in the address first: the Wiki's name filter has started answering 404.
            if let Some(d) = crate::loadout::vehicle_by_name(&self.http, &n).await {
                let img = pick_image(&d);
                if !img.is_empty() {
                    return Ok(Some(img));
                }
            }
            let resp = self.http.get(WIKI_VEHICLES_URL).query(&[("filter[name]", n.as_str())]).send().await?;
            if resp.status() == reqwest::StatusCode::NOT_FOUND {
                continue;
            }
            let v: serde_json::Value = resp.error_for_status()?.json().await?;
            if let Some(img) = pick_ship(&v, &n) {
                return Ok(Some(img));
            }
        }
        Ok(None)
    }

    /// Set (or with `None`/empty, clear) your own name for an item.
    pub fn rename(&self, class: &str, name: Option<&str>) {
        let mut r = self.renames.lock().unwrap();
        match name.map(str::trim).filter(|n| !n.is_empty()) {
            Some(n) => {
                r.insert(key(class), n.to_string());
            }
            None => {
                r.remove(&key(class));
            }
        }
        let _ = self.store.save(RENAMES_FILE, &*r);
    }

    pub fn renames(&self) -> BTreeMap<String, String> {
        self.renames.lock().unwrap().clone()
    }

    /// Merge renames from an exported file. Returns how many were added/changed.
    pub fn import_renames(&self, json: &str) -> anyhow::Result<usize> {
        let incoming: BTreeMap<String, String> = serde_json::from_str(json)?;
        let mut r = self.renames.lock().unwrap();
        let mut n = 0;
        for (k, v) in incoming {
            let (k, v) = (key(&k), v.trim().to_string());
            if !k.is_empty() && !v.is_empty() && r.get(&k) != Some(&v) {
                r.insert(k, v);
                n += 1;
            }
        }
        self.store.save(RENAMES_FILE, &*r)?;
        Ok(n)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn team_pictures_win_over_the_wikis() {
        let dir = tempfile::tempdir().unwrap();
        let n = Names::new(Store::new(dir.path()).unwrap());
        let id = "9d2f06d6-44c7-49d9-a4d6-ee74bfcd299f";
        let ours = format!("{}{id}.webp?v=2", crate::images::ITEM_PICTURES);
        assert!(is_uuid(id) && !is_uuid("not-an-id") && !is_uuid(&id.replace('-', "x")));
        assert_eq!(n.image(&format!("uuid:{id}")), "");
        n.set_overrides([(id.to_uppercase(), ours.clone()), ("bad".into(), ours.clone()), (id.replace("9d", "8d"), "https://evil.example/x.webp".into())].into());
        assert_eq!(n.image(&format!("uuid:{id}")), ours, "case-insensitive id");
        assert!(n.has_override(id));
        assert_eq!(n.overrides.lock().unwrap().len(), 1, "bad ids and hosts are dropped");
        // Kept across restarts.
        let n2 = Names::new(Store::new(dir.path()).unwrap());
        assert_eq!(n2.image(&format!("uuid:{id}")), ours);
        n2.set_override(id, None);
        assert_eq!(n2.image(&format!("uuid:{id}")), "");
    }

    #[test]
    fn priority_and_persistence() {
        let dir = tempfile::tempdir().unwrap();
        let names = Names::new(Store::new(dir.path()).unwrap());
        let c = "rrs_specialist_heavy_core_05_01_01";
        assert_eq!(names.resolve(c).source, "guess");
        assert_eq!(names.resolve(c).name, "RRS Specialist Heavy Core");
        assert!(names.needs_lookup(c));

        let wiki = serde_json::json!({"data": {"name": "Morozov-SH-I Core Gideon", "class_name": c,
            "type": "Char_Armor_Torso", "type_label": "Torso (Armor)",
            "manufacturer": {"name": "Roussimoff Rehabilitation Systems", "code": "RRS"}}});
        names.remember(c, parse_wiki_item(&wiki));
        let r = names.resolve(c);
        assert_eq!((r.name.as_str(), r.source), ("Morozov-SH-I Core Gideon", "wiki"));
        assert_eq!(r.manufacturer, "Roussimoff Rehabilitation Systems");
        assert!(!names.needs_lookup(c));

        names.rename("RRS_Specialist_Heavy_Core_05_01_01", Some("My Morozov"));
        assert_eq!(names.resolve(c).name, "My Morozov");
        assert_eq!(names.resolve(c).source, "renamed");

        // Survives a restart.
        let again = Names::new(Store::new(dir.path()).unwrap());
        assert_eq!(again.resolve(c).name, "My Morozov");
        again.rename(c, None);
        assert_eq!(again.resolve(c).name, "Morozov-SH-I Core Gideon");

        // Unknown to the wiki: not asked again right away.
        again.remember("brand_new_item_01", None);
        assert!(!again.needs_lookup("brand_new_item_01"));

        // Export/import round trip.
        again.rename(c, Some("Shared Name"));
        let exported = serde_json::to_string(&again.renames()).unwrap();
        let other_dir = tempfile::tempdir().unwrap();
        let other = Names::new(Store::new(other_dir.path()).unwrap());
        assert_eq!(other.import_renames(&exported).unwrap(), 1);
        assert_eq!(other.resolve(c).name, "Shared Name");
    }

    #[test]
    fn pictures() {
        let v = serde_json::json!({"data": {"name": "DustUp Helmet Desert", "manufacturer": {"name": "Unknown", "logo": "https://x/logo.png"},
            "images": [{"source": "starcitizen.tools", "original_url": "https://media.starcitizen.tools/3/3c/DustUp.jpg?q9mze",
                "thumbnail_url": "https://media.starcitizen.tools/thumb/3/3c/DustUp.jpg/640px-DustUp.jpg.webp"}]}});
        let w = parse_wiki_item(&v).unwrap();
        assert!(w.image.ends_with("640px-DustUp.jpg.webp"));
        // No images list: any image-ish field, never a manufacturer logo.
        let v = serde_json::json!({"data": {"name": "X", "manufacturer": {"logo": "https://x/l.png"}, "media": {"store_image": "https://a/b.jpg"}}});
        assert_eq!(parse_wiki_item(&v).unwrap().image, "https://a/b.jpg");
        let ships = serde_json::json!({"data": [
            {"name": "Arrow Plus", "images": [{"thumbnail_url": "https://m/plus.webp"}]},
            {"name": "Arrow", "images": [{"thumbnail_url": "https://m/arrow.webp"}]}]});
        assert_eq!(pick_ship(&ships, "arrow").as_deref(), Some("https://m/arrow.webp"));
        assert_eq!(pick_ship(&ships, "Carrack"), None);

        // Old cache entries (no picture yet) are looked up once more.
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(CACHE_FILE), r#"{"c1": {"item": {"name": "Old"}, "fetched_at": 1}}"#).unwrap();
        let names = Names::new(Store::new(dir.path()).unwrap());
        assert!(names.needs_lookup("c1"));
        names.remember("c1", parse_wiki_item(&serde_json::json!({"name": "Old", "images": [{"thumbnail_url": "https://m/o.png"}]})));
        assert!(!names.needs_lookup("c1"));
        assert_eq!(names.image("C1"), "https://m/o.png");
    }

    #[test]
    fn catalog_search() {
        let dir = tempfile::tempdir().unwrap();
        let names = Names::new(Store::new(dir.path()).unwrap());
        let mk = |n: &str, m: &str| WikiItem { name: n.into(), manufacturer: m.into(), kind: "WeaponPersonal".into(), image: String::new(), info: serde_json::Value::Null };
        names.remember_many(vec![
            ("uuid:a1".into(), mk("P4-AR Rifle", "Behring")),
            ("P4AR_class".into(), mk("P4-AR Rifle", "Behring")),
            ("uuid:a2".into(), mk("P4-AR Rifle Boneyard", "Behring")),
            ("uuid:a3".into(), mk("Karna Rifle", "Kastak Arms")),
            ("uuid:a4".into(), mk("Behring Helmet P4", "Behring")),
        ]);
        let r = names.search("p4-ar", 10);
        assert_eq!(r.len(), 2);
        assert_eq!(r[0]["name"], "P4-AR Rifle");
        assert_eq!(r[0]["uuid"], "a1");
        assert_eq!(names.search("rifle kastak", 10)[0]["name"], "Karna Rifle");
        assert!(names.search("  ", 10).is_empty());
        assert_eq!(names.search("rifle", 1).len(), 1);
    }

    #[test]
    fn weapon_and_armor_details() {
        let rifle = serde_json::json!({"name": "P4-AR Rifle", "type": "WeaponPersonal", "size": 2, "mass": 2.65, "rarity": "Uncommon",
            "version": "4.10.3-LIVE.13165946", "blueprint": {"uuid": "x"}, "is_lootable": true,
            "description": {"en_EN": "Manufacturer: Behring\nItem Type: Assault Rifle\n\nThe P4-AR is a rifle."},
            "description_data": [{"name": "Class", "value": "Ballistic"}, {"name": "Effective Range", "value": "50 m"},
                {"name": "Item Type", "value": "Assault Rifle"}, {"name": "Magazine Size", "value": "40"},
                {"name": "Rate Of Fire", "value": "550 rpm"}, {"name": "Attachments", "value": "Optics (S2), Barrel (S2), Underbarrel (S2)"}],
            "personal_weapon": {"class": "Ballistic", "type": "Assault Rifle", "magazine_size": 40, "damage_per_shot": 12, "rpm": 810,
                "modes": [{"name": "Rapid", "localised": "[AUTO]"}, {"name": "Single", "localised": "[SEMI]"}]},
            "damage": {"dps_total": 162}, "dimension": {"volume_converted": 13000}});
        let i = parse_details(&rifle);
        assert_eq!(i["kind"], "weapon");
        assert_eq!(i["desc"], "The P4-AR is a rifle.");
        let st: Vec<String> = i["stats"].as_array().unwrap().iter().map(|s| format!("{}={}", s["label"].as_str().unwrap(), s["value"].as_str().unwrap())).collect();
        assert_eq!(st, ["DPS=162", "Damage per shot=12", "Rate of fire=810 rpm", "Effective range=50 m", "Magazine=40"]);
        assert_eq!(i["chips"][0]["items"], serde_json::json!(["Auto", "Semi"]));
        assert_eq!(i["chips"][1]["items"][2], "Underbarrel (S2)");
        let det = serde_json::to_string(&i["details"]).unwrap();
        assert!(det.contains("13,000 µSCU") && det.contains("2.65 kg") && det.contains("Blueprint available") && !det.contains("Rate Of Fire"));
        assert_eq!(i["version"], "4.10.3-LIVE");

        let helmet = serde_json::json!({"name": "DustUp Helmet Desert", "type": "Char_Armor_Helmet", "sub_type_label": "Medium",
            "clothing": {"slot": "Helmet"},
            "description_data": [{"name": "Damage Reduction", "value": "30%"}, {"name": "Item Type", "value": "Medium Armor"},
                {"name": "Temperature Rating", "value": "-60 / 90 °C"}]});
        let h = parse_details(&helmet);
        assert_eq!(h["kind"], "armor");
        let st: Vec<&str> = h["stats"].as_array().unwrap().iter().map(|s| s["value"].as_str().unwrap()).collect();
        assert_eq!(st, ["30%", "Medium", "-60 / 90 °C", "Helmet"]);
    }

    #[test]
    fn wikelo_list_is_valid() {
        let v: serde_json::Value = serde_json::from_str(include_str!("../data/wikelo_ships.json")).unwrap();
        let r = v["rewards"].as_array().unwrap();
        assert!(r.len() > 30);
        assert!(r.iter().all(|x| x["contract"].is_string() && x["reward"].is_string() && !x["ships"].as_array().unwrap().is_empty()));
    }

    #[test]
    fn placeholders_ignored() {
        assert_eq!(parse_wiki_item(&serde_json::json!({"data": {"name": "<= PLACEHOLDER =>"}})), None);
        assert_eq!(parse_wiki_item(&serde_json::json!({"data": {"name": "null"}})), None);
        assert_eq!(parse_wiki_item(&serde_json::json!({"data": {"name": "@item_NameFoo"}})), None);
    }
}
