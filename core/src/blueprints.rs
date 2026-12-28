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
const WANTED_FILE: &str = "blueprints_wanted.json";
const MARKS_FILE: &str = "blueprints_marks.json";
const EXTRA_FILE: &str = "blueprints_extra.json";

/// How a blueprint came to be marked owned by hand: by you, or in an import.
#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Mark {
    /// "you" or "import"
    pub by: String,
    pub at: i64,
    /// The import it came in (for undo); empty when marked by you.
    pub batch: String,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ImportBatch {
    pub id: String,
    pub at: i64,
    pub count: usize,
}

/// What you've taught Bastion about unlock lines.
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Extra {
    /// A received name the list doesn't know -> the blueprint you said it is.
    pub aliases: HashMap<String, String>,
    /// Received names you said aren't blueprints.
    pub ignored: Vec<String>,
    /// The game's wording for "Received Blueprint" in other languages,
    /// learnt the first time a known blueprint name follows it.
    pub phrases: Vec<String>,
    pub imports: Vec<ImportBatch>,
}

const SLOTS: [&str; 13] = ["helmet", "core", "torso", "arms", "legs", "backpack", "undersuit", "jacket", "shirt", "pants", "boots", "gloves", "hat"];

/// "Morozov-SH Arms" -> ("Morozov-SH", "arms"); the same rule as the library page.
pub fn set_of(name: &str) -> Option<(String, String)> {
    let words: Vec<&str> = name.split_whitespace().collect();
    let i = words.iter().position(|w| SLOTS.contains(&w.to_lowercase().as_str()))?;
    if i == 0 {
        return None;
    }
    let mut rest: Vec<&str> = words[..i].to_vec();
    rest.extend_from_slice(&words[i + 1..]);
    Some((rest.join(" "), words[i].to_lowercase()))
}

/// Edit distance between two short strings (for "did you mean").
fn distance(a: &str, b: &str) -> usize {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    for i in 1..=a.len() {
        let mut cur = vec![i; b.len() + 1];
        for j in 1..=b.len() {
            let cost = if a[i - 1] == b[j - 1] { 0 } else { 1 };
            cur[j] = (prev[j] + 1).min(cur[j - 1] + 1).min(prev[j - 1] + cost);
        }
        prev = cur;
    }
    prev[b.len()]
}

/// Names out of pasted text or another tracker's export: one per line (or
/// comma/semicolon separated), or the "name" fields of a JSON file.
pub fn names_from_text(text: &str) -> Vec<String> {
    fn walk(v: &Value, out: &mut Vec<String>) {
        match v {
            Value::String(s) => out.push(s.clone()),
            Value::Array(a) => a.iter().for_each(|x| walk(x, out)),
            Value::Object(m) => {
                let named = ["name", "Name", "blueprint", "Blueprint", "item", "title"].iter().find_map(|k| m.get(*k).and_then(|x| x.as_str()));
                if let Some(n) = named {
                    out.push(n.to_string());
                } else if m.values().all(|x| x.is_object() || x.is_boolean() || x.is_number()) {
                    // {"Spectre": {...}, "Karna Rifle": true}: the keys are the names
                    m.keys().for_each(|k| out.push(k.clone()));
                } else {
                    m.values().for_each(|x| walk(x, out));
                }
            }
            _ => {}
        }
    }
    let mut out = Vec::new();
    match serde_json::from_str::<Value>(text.trim()) {
        Ok(v) if v.is_array() || v.is_object() => walk(&v, &mut out),
        _ => out = text.split(['\n', ',', ';']).map(|s| s.trim().trim_matches('"').to_string()).collect(),
    }
    let mut seen = std::collections::HashSet::new();
    out.into_iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty() && s.len() < 120 && seen.insert(norm(s))).collect()
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}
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

/// StarStrings (a community translation mod) puts a type, size and grade in
/// front of component names: "Mil/3/B Sedulity", "Ind/0/B BroadSpec-Go".
static STARSTRINGS_PREFIX: once_cell::sync::Lazy<regex::Regex> =
    once_cell::sync::Lazy::new(|| regex::Regex::new(r"^\s*[A-Za-z]{2,4}/\d{1,2}/[A-Za-z]\s+").unwrap());

/// Words that only say what kind of item it is. StarStrings and the game's own
/// messages sometimes leave them off ("Arclight" for "Arclight Pistol").
const TYPE_WORDS: &[&str] = &[
    "pistol", "rifle", "smg", "lmg", "hmg", "shotgun", "sniper", "laser", "ballistic", "energy", "railgun", "grenade",
    "launcher", "multi", "tool", "helmet", "armor", "core", "arms", "legs", "backpack", "undersuit", "knife", "gun",
];

/// Which blueprint (index) a received name means: an exact name match, else
/// the only blueprint whose name starts with it, else the plain one among
/// several (its name is the received name plus only type words).
fn match_received(names: &[String], received: &str) -> Option<usize> {
    let stripped = STARSTRINGS_PREFIX.replace(received, "");
    for candidate in [received, stripped.as_ref()] {
        let r = norm(candidate);
        if r.is_empty() {
            continue;
        }
        if let Some(i) = names.iter().position(|n| norm(n) == r) {
            return Some(i);
        }
        let pre = format!("{r} ");
        let hits: Vec<usize> = names.iter().enumerate().filter(|(_, n)| norm(n).starts_with(&pre)).map(|(i, _)| i).collect();
        if hits.len() == 1 {
            return Some(hits[0]);
        }
        // "Arclight" with "Arclight Pistol" and "Arclight \"Venom\" Pistol": the plain one.
        let plain: Vec<usize> = hits
            .iter()
            .copied()
            .filter(|&i| norm(&names[i])[pre.len()..].split(' ').all(|w| TYPE_WORDS.contains(&w)))
            .collect();
        if plain.len() == 1 {
            return Some(plain[0]);
        }
    }
    None
}
const MAX_AGE: i64 = 7 * 86400;
/// While the Wiki's list is older than the game you play, look again this often.
const BEHIND_AGE: i64 = 86400;

/// "4.10.3-LIVE.13165946", "sc-alpha-5.0.0", "4.10.201.48085" -> (major, minor).
pub fn major_minor(s: &str) -> Option<(u32, u32)> {
    let b = s.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i].is_ascii_digit() && (i == 0 || !b[i - 1].is_ascii_digit()) {
            let mut j = i;
            while j < b.len() && b[j].is_ascii_digit() { j += 1; }
            if j + 1 < b.len() && b[j] == b'.' && b[j + 1].is_ascii_digit() {
                let mut k = j + 1;
                while k < b.len() && b[k].is_ascii_digit() { k += 1; }
                return Some((s[i..j].parse().ok()?, s[j + 1..k].parse().ok()?));
            }
            i = j;
        } else {
            i += 1;
        }
    }
    None
}

/// The newest game version any entry in the Wiki's list says it's from.
fn wiki_version_of(items: &[Value]) -> String {
    let mut best: Option<((u32, u32), String)> = None;
    for b in items {
        let Some(v) = b.get("game_version").and_then(|v| v.as_str()) else { continue };
        let Some(mm) = major_minor(v) else { continue };
        if best.as_ref().map(|(m, s)| mm > *m || (mm == *m && v > s.as_str())).unwrap_or(true) {
            best = Some((mm, v.to_string()));
        }
    }
    best.map(|(_, s)| s).unwrap_or_default()
}

/// Is the Wiki's list from an older game version than the one you play?
fn wiki_behind(wiki: &str, game: &str) -> bool {
    matches!((major_minor(wiki), major_minor(game)), (Some(w), Some(g)) if w < g)
}

/// A guess at the kind of item a blueprint name the Wiki doesn't list yet is,
/// so it lands under a sensible tab.
pub fn guess_type(name: &str) -> &'static str {
    let n = name.to_lowercase();
    let has = |w: &[&str]| w.iter().any(|x| n.contains(x));
    if has(&["battery", "magazine", "ammo", "cartridge", " cap)"]) { "Ammo" }
    else if has(&["mining gadget", "gadget"]) { "Mining gadget" }
    else if has(&["refill", "canister", "medpen", "medgun"]) { "Medical" }
    else if has(&["tractor beam", "multitool", "multi-tool"]) { "Tool" }
    else if has(&["scope", "red dot", "sight", "compensator", "suppressor", "flash hider", "laser pointer", "flashlight"]) { "Weapon attachment" }
    else if has(&["pistol"]) { "Pistol" }
    else if has(&["rifle", "lmg", "smg", "shotgun", "sniper", "launcher", "knife"]) { "Weapon" }
    else if has(&[" helmet", " core", " arms", " legs", " backpack"]) { "Armor" }
    else if has(&["undersuit", "jacket", "pants", "shirt", "boots", "gloves", " hat"]) { "Clothing" }
    else { "" }
}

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
    /// Shared: the blueprint list, details and items.
    store: Store,
    /// This RSI account's own: owned, received, wanted, marks, extra.
    mine: std::sync::RwLock<Store>,
    http: reqwest::Client,
    list: Mutex<ListFile>,
    details: Mutex<HashMap<String, Value>>,
    owned: Mutex<HashMap<String, bool>>,
    received: Mutex<Vec<Received>>,
    items: Mutex<HashMap<String, Value>>,
    status: Mutex<Status>,
    wanted: Mutex<HashMap<String, bool>>,
    marks: Mutex<HashMap<String, Mark>>,
    extra: Mutex<Extra>,
    /// The game version you're playing (from Game.log), to tell when the Wiki is behind.
    game: Mutex<String>,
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
        // The Wiki's own type code and size ("WeaponPersonal", "Small"), for the filters inside each tab.
        "type_code": out.get("type").cloned().unwrap_or(Value::Null),
        "sub_type": out.get("sub_type").or_else(|| out.get("subtype")).cloned().unwrap_or(Value::Null),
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
        Self::with_player(store.clone(), store)
    }

    /// `mine` holds this RSI account's own blueprints (the main account's is
    /// the data folder itself, as before alts existed).
    pub fn with_player(store: Store, mine: Store) -> Self {
        let list: ListFile = store.load(LIST_FILE);
        let details: HashMap<String, Value> = store.load(DETAIL_FILE);
        let owned: HashMap<String, bool> = mine.load(OWNED_FILE);
        let received: Vec<Received> = mine.load(RECEIVED_FILE);
        let items: HashMap<String, Value> = store.load(ITEMS_FILE);
        let status = Status { running: false, count: list.items.len(), fetched_at: list.fetched_at, error: String::new() };
        let wanted: HashMap<String, bool> = mine.load(WANTED_FILE);
        let marks: HashMap<String, Mark> = mine.load(MARKS_FILE);
        let extra: Extra = mine.load(EXTRA_FILE);
        Self {
            mine: std::sync::RwLock::new(mine),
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
            wanted: Mutex::new(wanted),
            marks: Mutex::new(marks),
            extra: Mutex::new(extra),
            game: Mutex::new(String::new()),
        }
    }

    fn mine(&self) -> Store {
        self.mine.read().unwrap().clone()
    }

    /// Switch to another RSI account's blueprints (owned, received, wanted, marks).
    pub fn set_player(&self, mine: Store) {
        *self.owned.lock().unwrap() = mine.load(OWNED_FILE);
        *self.received.lock().unwrap() = mine.load(RECEIVED_FILE);
        *self.wanted.lock().unwrap() = mine.load(WANTED_FILE);
        *self.marks.lock().unwrap() = mine.load(MARKS_FILE);
        *self.extra.lock().unwrap() = mine.load(EXTRA_FILE);
        *self.mine.write().unwrap() = mine;
    }

    /// The game version you're playing, from Game.log.
    pub fn set_game_version(&self, v: &str) {
        if !v.trim().is_empty() {
            *self.game.lock().unwrap() = v.trim().to_string();
        }
    }

    /// The game version the Wiki's list is from (the newest any entry says).
    pub fn wiki_version(&self) -> String {
        wiki_version_of(&self.list.lock().unwrap().items)
    }

    /// Download again when the list is missing or a week old; while the
    /// Wiki's list is from an older game version than yours, every day; and
    /// when you've moved to another game version since the last download.
    pub fn needs_refresh(&self, game_version: &str) -> bool {
        let l = self.list.lock().unwrap();
        let age = chrono::Utc::now().timestamp() - l.fetched_at;
        if l.items.is_empty() || age > MAX_AGE {
            return true;
        }
        // Saved by a Bastion from before the tab filters: no type codes yet.
        if l.items.iter().any(|b| b.get("pending").is_none()) && !l.items.iter().any(|b| b.get("type_code").is_some()) {
            return true;
        }
        if wiki_behind(&wiki_version_of(&l.items), game_version) {
            return age > BEHIND_AGE;
        }
        match (major_minor(game_version), major_minor(&l.game_version)) {
            (Some(g), Some(saved)) => g != saved,
            _ => false,
        }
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
        let extra = self.extra.lock().unwrap();
        let wanted = self.wanted.lock().unwrap();
        let marks = self.marks.lock().unwrap();
        let mut from_log: HashMap<usize, String> = HashMap::new();
        let mut unmatched = Vec::new();
        for r in received.iter() {
            match self.index_of(&l.items, &names, &extra, &r.name) {
                Some(i) => { from_log.entry(i).or_insert_with(|| r.at.clone()); }
                None if extra.ignored.contains(&norm(&r.name)) => {}
                None => unmatched.push(json!({ "name": r.name, "at": r.at })),
            }
        }
        let items: Vec<Value> = l.items.iter().enumerate().map(|(i, b)| {
            let mut b = b.clone();
            let uuid = b.get("uuid").and_then(|u| u.as_str()).unwrap_or("").to_string();
            let default = b.get("default").and_then(|d| d.as_bool()).unwrap_or(false);
            let mark = marks.get(&uuid);
            let (is, by) = match owned.get(&uuid) {
                Some(&v) => (v, mark.map(|m| if m.by == "import" { "import" } else { "you" }).unwrap_or("you")),
                None if from_log.contains_key(&i) => (true, "log"),
                None if default => (true, "default"),
                None => (false, ""),
            };
            b["owned"] = Value::Bool(is);
            b["owned_by"] = json!(by);
            b["wanted"] = json!(!is && wanted.get(&uuid).copied().unwrap_or(false));
            if let Some(at) = from_log.get(&i) { b["received_at"] = json!(at); }
            if let (true, Some(m)) = (is, mark) { b["marked_at"] = json!(m.at); }
            b
        }).collect();
        let st = self.status();
        let wiki_version = wiki_version_of(&l.items);
        let game = self.game.lock().unwrap().clone();
        let behind = wiki_behind(&wiki_version, &game);
        let mut items = items;
        let mut pending = 0;
        if behind {
            // The Wiki hasn't caught up with your game: a blueprint it doesn't
            // list yet is most likely new. Show it as owned until the Wiki adds
            // it (then it matches by name like any other).
            for u in std::mem::take(&mut unmatched) {
                let name = u["name"].as_str().unwrap_or("").to_string();
                let uuid = format!("pending:{}", norm(&name));
                if items.iter().any(|b| b["uuid"] == uuid.as_str()) { continue; }
                let is = owned.get(&uuid).copied().unwrap_or(true);
                items.push(json!({ "uuid": uuid, "name": name, "type": guess_type(&name), "pending": true,
                    "owned": is, "owned_by": if owned.contains_key(&uuid) { "you" } else { "log" }, "wanted": false,
                    "received_at": u["at"], "default": false, "ingredients": [], "returns": [] }));
                pending += 1;
            }
        }
        json!({ "items": items, "fetched_at": l.fetched_at, "running": st.running, "error": st.error,
                "received": received.len(), "unmatched": unmatched,
                "wiki_version": wiki_version, "game_version": game, "behind": behind, "pending": pending })
    }

    /// Which list entry a received name means: one you've pointed it at, an
    /// exact name, or the only name it starts.
    fn index_of(&self, items: &[Value], names: &[String], extra: &Extra, received: &str) -> Option<usize> {
        if let Some(uuid) = extra.aliases.get(&norm(received)) {
            if let Some(i) = items.iter().position(|b| b.get("uuid").and_then(|u| u.as_str()) == Some(uuid.as_str())) {
                return Some(i);
            }
        }
        match_received(names, received)
    }

    /// Before an unlock is saved: was the blueprint it names on your wanted list?
    pub fn is_wanted(&self, received: &str) -> bool {
        let l = self.list.lock().unwrap();
        let names: Vec<String> = l.items.iter().map(|b| b.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string()).collect();
        let extra = self.extra.lock().unwrap();
        let Some(i) = self.index_of(&l.items, &names, &extra, received) else { return false };
        let uuid = l.items[i].get("uuid").and_then(|u| u.as_str()).unwrap_or("");
        self.wanted.lock().unwrap().get(uuid).copied().unwrap_or(false)
    }

    /// After an unlock: its set (armor and clothing) and how much of it you own.
    pub fn set_progress(&self, received: &str) -> Option<(String, usize, usize)> {
        let list = self.list();
        let items = list["items"].as_array()?;
        let me = items.iter().find(|b| b.get("received_at").is_some() && b["name"].as_str().map(|n| norm(n) == norm(received) || norm(n).starts_with(&norm(received))).unwrap_or(false))?;
        let (set, _) = set_of(me["name"].as_str()?)?;
        let pieces: Vec<&Value> = items.iter().filter(|b| b["name"].as_str().and_then(set_of).map(|(s, _)| norm(&s) == norm(&set)).unwrap_or(false)).collect();
        if pieces.len() < 2 {
            return None;
        }
        let have = pieces.iter().filter(|b| b["owned"] == true).count();
        Some((set, have, pieces.len()))
    }

    /// Is this the name of a blueprint in the list (or one you've pointed at one)?
    pub fn knows(&self, name: &str) -> bool {
        let l = self.list.lock().unwrap();
        let names: Vec<String> = l.items.iter().map(|b| b.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string()).collect();
        let extra = self.extra.lock().unwrap();
        self.index_of(&l.items, &names, &extra, name).is_some()
    }

    /// A "<phrase>: <name>: " notice: an unlock if the name is a known
    /// blueprint (and then the phrase is learnt), or if the phrase is one
    /// learnt before (an unknown name then shows under Couldn't match).
    pub fn named_notice(&self, phrase: &str, name: &str) -> bool {
        let p = norm(phrase);
        if p.is_empty() {
            return false;
        }
        if self.knows(name) {
            let mut e = self.extra.lock().unwrap();
            if !e.phrases.contains(&p) && p != "received blueprint" {
                e.phrases.push(p);
                let _ = self.mine().save(EXTRA_FILE, &*e);
            }
            return true;
        }
        self.extra.lock().unwrap().phrases.contains(&p)
    }

    pub fn set_wanted(&self, uuid: &str, on: bool) -> anyhow::Result<()> {
        let mut w = self.wanted.lock().unwrap();
        if on { w.insert(uuid.trim().to_string(), true); } else { w.remove(uuid.trim()); }
        self.mine().save(WANTED_FILE, &*w)
    }

    /// A name from "Couldn't match": point it at a blueprint, or ignore it.
    pub fn resolve_unmatched(&self, name: &str, uuid: Option<&str>) -> anyhow::Result<()> {
        let mut e = self.extra.lock().unwrap();
        let k = norm(name);
        match uuid.filter(|u| !u.trim().is_empty()) {
            Some(u) => { e.aliases.insert(k.clone(), u.trim().to_string()); e.ignored.retain(|x| x != &k); }
            None => { if !e.ignored.contains(&k) { e.ignored.push(k); } }
        }
        self.mine().save(EXTRA_FILE, &*e)
    }

    /// What pasted names would do, without changing anything: to add, already
    /// owned, to check (with suggestions), or not found.
    pub fn import_preview(&self, text: &str) -> Value {
        let l = self.list.lock().unwrap().clone();
        let owned_now: HashMap<String, bool> = self.list().get("items").and_then(|i| i.as_array()).map(|a| a.iter().filter_map(|b| Some((b.get("uuid")?.as_str()?.to_string(), b.get("owned")?.as_bool()?))).collect()).unwrap_or_default();
        let names: Vec<String> = l.items.iter().map(|b| b.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string()).collect();
        let extra = self.extra.lock().unwrap().clone();
        let (mut add, mut already, mut check, mut unknown) = (vec![], vec![], vec![], vec![]);
        let mut seen = std::collections::HashSet::new();
        for input in names_from_text(text) {
            let entry = |i: usize| json!({ "input": input, "uuid": l.items[i]["uuid"], "name": l.items[i]["name"], "type": l.items[i]["type"] });
            if let Some(i) = self.index_of(&l.items, &names, &extra, &input) {
                let uuid = l.items[i]["uuid"].as_str().unwrap_or("").to_string();
                if !seen.insert(uuid.clone()) { continue; }
                if owned_now.get(&uuid).copied().unwrap_or(false) { already.push(entry(i)); } else { add.push(entry(i)); }
                continue;
            }
            let ni = norm(&input);
            let mut near: Vec<(usize, usize)> = names.iter().enumerate()
                .map(|(i, n)| { let nn = norm(n); (if nn.contains(&ni) || ni.contains(&nn) { 1 } else { distance(&ni, &nn) }, i) })
                .filter(|(d, i)| *d <= 2.max(ni.len() / 4) && !names[*i].is_empty())
                .collect();
            near.sort();
            near.truncate(4);
            if near.is_empty() {
                unknown.push(json!(input));
            } else {
                check.push(json!({ "input": input, "suggestions": near.iter().map(|(_, i)| json!({ "uuid": l.items[*i]["uuid"], "name": l.items[*i]["name"] })).collect::<Vec<_>>() }));
            }
        }
        json!({ "add": add, "already": already, "check": check, "unknown": unknown })
    }

    /// Mark blueprints owned as one import. Returns its id (for undo).
    pub fn import_apply(&self, uuids: &[String]) -> anyhow::Result<String> {
        let id = format!("import-{}", now());
        let at = now();
        let mut n = 0;
        {
            let mut owned = self.owned.lock().unwrap();
            let mut marks = self.marks.lock().unwrap();
            for u in uuids.iter().map(|u| u.trim()).filter(|u| !u.is_empty()) {
                if owned.get(u).copied().unwrap_or(false) { continue; }
                owned.insert(u.to_string(), true);
                marks.insert(u.to_string(), Mark { by: "import".into(), at, batch: id.clone() });
                n += 1;
            }
            self.mine().save(OWNED_FILE, &*owned)?;
            self.mine().save(MARKS_FILE, &*marks)?;
        }
        let mut e = self.extra.lock().unwrap();
        e.imports.push(ImportBatch { id: id.clone(), at, count: n });
        self.mine().save(EXTRA_FILE, &*e)?;
        Ok(id)
    }

    /// Take back everything one import added.
    pub fn import_undo(&self, id: &str) -> anyhow::Result<usize> {
        let mut owned = self.owned.lock().unwrap();
        let mut marks = self.marks.lock().unwrap();
        let gone: Vec<String> = marks.iter().filter(|(_, m)| m.batch == id).map(|(u, _)| u.clone()).collect();
        for u in &gone { owned.remove(u); marks.remove(u); }
        self.mine().save(OWNED_FILE, &*owned)?;
        self.mine().save(MARKS_FILE, &*marks)?;
        let mut e = self.extra.lock().unwrap();
        e.imports.retain(|b| b.id != id);
        self.mine().save(EXTRA_FILE, &*e)?;
        Ok(gone.len())
    }

    /// Every blueprint added, newest first: from the game, marked by you, or imported.
    pub fn history(&self) -> Value {
        let list = self.list();
        let items = list["items"].as_array().cloned().unwrap_or_default();
        let by_uuid: HashMap<String, Value> = items.iter().filter_map(|b| Some((b.get("uuid")?.as_str()?.to_string(), b.clone()))).collect();
        let mut out: Vec<Value> = Vec::new();
        for b in &items {
            if let Some(at) = b.get("received_at").and_then(|a| a.as_str()) {
                out.push(json!({ "at": at, "uuid": b["uuid"], "name": b["name"], "type": b["type"], "source": "log" }));
            }
        }
        let imports: HashMap<String, ImportBatch> = self.extra.lock().unwrap().imports.iter().map(|b| (b.id.clone(), b.clone())).collect();
        let mut batches_done = std::collections::HashSet::new();
        for (uuid, m) in self.marks.lock().unwrap().iter() {
            let Some(b) = by_uuid.get(uuid) else { continue };
            if b["owned"] != true { continue; }
            let at = chrono::DateTime::from_timestamp(m.at, 0).map(|d| d.to_rfc3339()).unwrap_or_default();
            if m.by == "import" {
                if batches_done.insert(m.batch.clone()) {
                    let n = imports.get(&m.batch).map(|x| x.count).unwrap_or(1);
                    out.push(json!({ "at": at, "name": format!("{n} blueprint{}", if n == 1 { "" } else { "s" }), "source": "import", "batch": m.batch }));
                }
            } else if b.get("received_at").is_none() {
                out.push(json!({ "at": at, "uuid": uuid, "name": b["name"], "type": b["type"], "source": "you" }));
            }
        }
        out.sort_by(|a, b| b["at"].as_str().unwrap_or("").cmp(a["at"].as_str().unwrap_or("")));
        json!({ "events": out, "unmatched": list["unmatched"] })
    }

    /// Remember a blueprint you received. True if it's new.
    pub fn add_received(&self, name: &str, at: &str) -> bool {
        let mut r = self.received.lock().unwrap();
        if r.iter().any(|x| norm(&x.name) == norm(name)) {
            return false;
        }
        r.push(Received { name: name.trim().to_string(), at: at.to_string() });
        let _ = self.mine().save(RECEIVED_FILE, &*r);
        true
    }

    /// Read Game.log and every log in logbackups for "Received Blueprint" lines.
    pub fn scan_logs(&self, game_log: &std::path::Path) -> Value {
        self.scan_logs_for(game_log, None)
    }

    /// The same, counting only blueprints received while an account that
    /// `keep` accepts was logged in (by handle; None before any login).
    pub fn scan_logs_for(&self, game_log: &std::path::Path, keep: Option<&dyn Fn(Option<&str>) -> bool>) -> Value {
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
            let mut who: Option<String> = None;
            for line in String::from_utf8_lossy(&bytes).lines() {
                if line.contains("Login Success") {
                    if let Some(crate::gamelog::LogEvent::Login { handle }) = crate::gamelog::parse_line(line) {
                        who = Some(handle);
                    }
                    continue;
                }
                if !line.contains("Added notification") { continue; }
                if let Some(k) = keep {
                    if !k(who.as_deref()) { continue; }
                }
                let hit = match crate::gamelog::parse_line(line) {
                    Some(crate::gamelog::LogEvent::BlueprintReceived { at, name, .. }) => Some((at, name)),
                    Some(crate::gamelog::LogEvent::NamedNotice { at, phrase, name, .. }) if self.named_notice(&phrase, &name) => Some((at, name)),
                    _ => None,
                };
                if let Some((at, name)) = hit {
                    if !found.contains(&name) { found.push(name.clone()); }
                    if self.add_received(&name, &at) { added.push(name); }
                }
            }
        }
        json!({ "logs": read, "found": found, "added": added })
    }

    pub fn set_owned(&self, uuid: &str, owned: bool) -> anyhow::Result<()> {
        let uuid = uuid.trim().to_string();
        {
            let mut marks = self.marks.lock().unwrap();
            if owned { marks.insert(uuid.clone(), Mark { by: "you".into(), at: now(), batch: String::new() }); } else { marks.remove(&uuid); }
            self.mine().save(MARKS_FILE, &*marks)?;
        }
        let mut m = self.owned.lock().unwrap();
        m.insert(uuid, owned);
        self.mine().save(OWNED_FILE, &*m)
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
        if uuid.starts_with("pending:") {
            return Ok(json!({ "pending": true }));
        }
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
        assert_eq!(l["unmatched"][0]["name"], "Mystery Thing");
        assert_eq!(l["unmatched"][0]["at"], "2026-12-09T20:00:00Z");
        // A second scan adds nothing; your own switch still wins.
        assert_eq!(b.scan_logs(&live.join("Game.log"))["added"].as_array().unwrap().len(), 0);
        b.set_owned("a", false).unwrap();
        assert_eq!(b.list()["items"][0]["owned"], false);
        // "Karna" with a plain "Karna Rifle" and a "Karna Rifle Firestorm" skin: the plain one.
        assert_eq!(match_received(&["Karna Rifle".into(), "Karna Rifle Firestorm".into()], "Karna"), Some(0));
        // Two skins and no plain one: not matched.
        assert_eq!(match_received(&["Karna Rifle Ember".into(), "Karna Rifle Firestorm".into()], "Karna"), None);
        assert_eq!(match_received(&["Karna Rifle".into(), "Karna Rifle Firestorm".into()], "karna rifle"), Some(0));
    }

    fn three() -> (tempfile::TempDir, Blueprints) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path()).unwrap();
        store.save(LIST_FILE, &ListFile { fetched_at: chrono::Utc::now().timestamp(), game_version: String::new(), items: vec![
            json!({"uuid": "a", "name": "Spectre"}), json!({"uuid": "b", "name": "Karna Rifle"}), json!({"uuid": "c", "name": "Morozov-SH Helmet"})]}).unwrap();
        let b = Blueprints::new(store);
        (dir, b)
    }

    #[test]
    fn reads_names_from_text_and_exports() {
        assert_eq!(names_from_text("Spectre\nKarna Rifle, spectre ; \n\n"), vec!["Spectre", "Karna Rifle"]);
        assert_eq!(names_from_text(r#"[{"name":"Spectre","owned":true},{"name":"Karna Rifle"}]"#), vec!["Spectre", "Karna Rifle"]);
        assert_eq!(names_from_text(r#"{"blueprints":["Spectre"]}"#), vec!["Spectre"]);
        assert_eq!(names_from_text(r#"{"Spectre":true,"Karna Rifle":{"n":1}}"#).len(), 2);
    }

    #[test]
    fn import_preview_apply_and_undo() {
        let (_d, b) = three();
        b.set_owned("a", true).unwrap();
        let p = b.import_preview("Spectre\nkarna rifle\nMorozov Helmet\nNothing Like It");
        assert_eq!(p["already"][0]["uuid"], "a");
        assert_eq!(p["add"][0]["uuid"], "b");
        assert_eq!(p["check"][0]["suggestions"][0]["uuid"], "c"); // close enough to suggest
        assert_eq!(p["unknown"][0], "Nothing Like It");
        // Preview changes nothing.
        assert_eq!(b.list()["items"][1]["owned"], false);
        let id = b.import_apply(&["b".into(), "c".into(), "a".into()]).unwrap();
        let l = b.list();
        assert_eq!(l["items"][1]["owned_by"], "import");
        assert_eq!(l["items"][0]["owned_by"], "you"); // already yours: not taken over
        let h = b.history();
        assert!(h["events"].as_array().unwrap().iter().any(|e| e["source"] == "import" && e["name"] == "2 blueprints"));
        assert_eq!(b.import_undo(&id).unwrap(), 2);
        let l = b.list();
        assert_eq!(l["items"][1]["owned"], false);
        assert_eq!(l["items"][2]["owned"], false);
        assert_eq!(l["items"][0]["owned"], true);
    }

    #[test]
    fn starstrings_names_match() {
        let names: Vec<String> = ["Sedulity", "BroadSpec-Go", "QuadraCell MT", "Arclight Pistol", "Arclight \"Venom\" Pistol", "Coda Pistol",
            "Zenith Laser Sniper Rifle", "BR-2 Shotgun", "BR-2 \"Blackout\" Shotgun", "Demeco LMG", "Vendetta HMG", "Vendetta \"Snow Camo\" HMG"]
            .iter().map(|s| s.to_string()).collect();
        let at = |r: &str| match_received(&names, r).map(|i| names[i].as_str());
        assert_eq!(at("Mil/3/B Sedulity"), Some("Sedulity"));
        assert_eq!(at("Ind/0/B BroadSpec-Go"), Some("BroadSpec-Go"));
        assert_eq!(at("Mil/2/A QuadraCell MT"), Some("QuadraCell MT"));
        assert_eq!(at("Arclight"), Some("Arclight Pistol"));
        assert_eq!(at("Coda"), Some("Coda Pistol"));
        assert_eq!(at("Zenith"), Some("Zenith Laser Sniper Rifle"));
        assert_eq!(at("BR-2"), Some("BR-2 Shotgun"));
        assert_eq!(at("Demeco"), Some("Demeco LMG"));
        assert_eq!(at("Vendetta"), Some("Vendetta HMG"));
        assert_eq!(at("Vendetta \"Snow Camo\" HMG"), Some("Vendetta \"Snow Camo\" HMG"));
        assert_eq!(at("Mystery Thing"), None);
    }

    #[test]
    fn wanted_and_unmatched_fixes() {
        let (_d, b) = three();
        b.set_wanted("b", true).unwrap();
        assert_eq!(b.list()["items"][1]["wanted"], true);
        b.set_owned("b", true).unwrap();
        assert_eq!(b.list()["items"][1]["wanted"], false); // owned: no longer wanted
        b.add_received("Morozov Hlm", "2026-12-12T10:00:00Z");
        b.add_received("Junk Name", "2026-12-12T10:01:00Z");
        assert_eq!(b.list()["unmatched"].as_array().unwrap().len(), 2);
        b.resolve_unmatched("Morozov Hlm", Some("c")).unwrap();
        b.resolve_unmatched("Junk Name", None).unwrap();
        let l = b.list();
        assert_eq!(l["unmatched"].as_array().unwrap().len(), 0);
        assert_eq!(l["items"][2]["owned_by"], "log");
    }

    #[test]
    fn sets_and_alerts() {
        assert_eq!(set_of("Morozov-SH Arms"), Some(("Morozov-SH".into(), "arms".into())));
        assert_eq!(set_of("Morozov-SH-I Helmet Gideon"), Some(("Morozov-SH-I Gideon".into(), "helmet".into())));
        assert_eq!(set_of("Helmet"), None);
        assert_eq!(set_of("Spectre"), None);
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path()).unwrap();
        store.save(LIST_FILE, &ListFile { fetched_at: 1, game_version: String::new(), items: vec![
            json!({"uuid": "h", "name": "ADP Helmet"}), json!({"uuid": "a", "name": "ADP Arms"}), json!({"uuid": "l", "name": "ADP Legs"})]}).unwrap();
        let b = Blueprints::new(store);
        b.set_wanted("a", true).unwrap();
        b.set_owned("h", true).unwrap();
        assert!(b.is_wanted("ADP Arms"));
        b.add_received("ADP Arms", "2026-12-12T10:00:00Z");
        assert_eq!(b.set_progress("ADP Arms"), Some(("ADP".into(), 2, 3)));
    }

    #[test]
    fn learns_other_language_wording() {
        let (_d, b) = three();
        assert!(!b.named_notice("Gerichtsbarkeit", "Irgendwas")); // unknown phrase and name
        assert!(b.named_notice("Bauplan erhalten", "Spectre")); // known name: wording learnt
        assert!(b.named_notice("Bauplan erhalten", "Neuer Name")); // now any name counts
        assert!(!b.named_notice("Something Else", "Neuer Name"));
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

    #[test]
    fn versions() {
        assert_eq!(major_minor("4.10.3-LIVE.13165946"), Some((4, 10)));
        assert_eq!(major_minor("sc-alpha-5.0.0-13459838"), Some((5, 0)));
        assert_eq!(major_minor("4.10.201.48085"), Some((4, 10)));
        assert_eq!(major_minor("LIVE"), None);
        assert!(wiki_behind("4.10.3-LIVE.13165946", "5.0.0.13459838"));
        assert!(!wiki_behind("4.10.3-LIVE.13165946", "4.10.201.48085"));
        assert!(!wiki_behind("", "5.0.0"));
        assert_eq!(wiki_version_of(&[json!({"game_version": "4.9.0-LIVE.1"}), json!({"game_version": "4.10.3-LIVE.13165946"}), json!({})]), "4.10.3-LIVE.13165946");
    }

    #[test]
    fn guesses_new_kinds() {
        assert_eq!(guess_type("Model-K2 Rifle Battery (40 cap)"), "Ammo");
        assert_eq!(guess_type("RD-1 Jaeger (1x Red Dot)"), "Weapon attachment");
        assert_eq!(guess_type("Waveshift Mining Gadget"), "Mining gadget");
        assert_eq!(guess_type("ParaMed Refill"), "Medical");
        assert_eq!(guess_type("Cambio SRT Canister"), "Medical");
        assert_eq!(guess_type("MaxLift Tractor Beam"), "Tool");
        assert_eq!(guess_type("LH86 \"Voyager\" Pistol"), "Pistol");
        assert_eq!(guess_type("Model-K2"), "");
    }

    /// 5.0: the Wiki's list is still 4.10.3, so unlocks it doesn't know are
    /// kept as owned until it catches up, then match like any other.
    #[test]
    fn wiki_behind_keeps_new_unlocks() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path()).unwrap();
        let old = |at: i64| ListFile { fetched_at: at, game_version: "4.10.201.48085".into(), items: vec![
            json!({"uuid": "t", "name": "Testudo Core Earthshake", "game_version": "4.10.3-LIVE.13165946", "type_code": "Char_Armor_Torso"}),
            json!({"uuid": "d", "name": "Demeco LMG Battery (100 cap)", "game_version": "4.10.3-LIVE.13165946"})]};
        store.save(LIST_FILE, &old(chrono::Utc::now().timestamp())).unwrap();
        let b = Blueprints::new(store.clone());
        for (at, n) in [("2026-12-19T18:52:23Z", "Demeco LMG Battery (100 cap)"), ("2026-12-21T04:46:00Z", "Model-K2"),
                        ("2026-12-21T09:05:51Z", "Model-K2 Rifle Battery (40 cap)"), ("2026-12-21T20:51:02Z", "RD-1 Jaeger (1x Red Dot)")] {
            b.add_received(n, at);
        }
        // Not knowing the game version yet: as before, unknown names are unmatched.
        let l = b.list();
        assert_eq!(l["behind"], false);
        assert_eq!(l["unmatched"].as_array().unwrap().len(), 3);
        // On 5.0 the Wiki is behind: they show as owned, pending, with a guessed tab.
        b.set_game_version("5.0.0.13459838");
        let l = b.list();
        assert_eq!(l["behind"], true);
        assert_eq!(l["wiki_version"], "4.10.3-LIVE.13165946");
        assert_eq!(l["pending"], 3);
        assert_eq!(l["unmatched"].as_array().unwrap().len(), 0);
        let items = l["items"].as_array().unwrap();
        let k2 = items.iter().find(|x| x["name"] == "Model-K2 Rifle Battery (40 cap)").unwrap();
        assert_eq!(k2["owned"], true);
        assert_eq!(k2["pending"], true);
        assert_eq!(k2["type"], "Ammo");
        assert_eq!(items.iter().find(|x| x["uuid"] == "d").unwrap()["owned_by"], "log");
        // You can switch a pending one off.
        let id = k2["uuid"].as_str().unwrap().to_string();
        b.set_owned(&id, false).unwrap();
        assert_eq!(b.list()["items"].as_array().unwrap().iter().find(|x| x["uuid"] == id.as_str()).unwrap()["owned"], false);
        // A list saved before the tab filters (no type codes): download again once.
        let mut pre = old(chrono::Utc::now().timestamp());
        for i in pre.items.iter_mut() { i.as_object_mut().unwrap().remove("type_code"); }
        let dir2 = tempfile::tempdir().unwrap();
        let s2 = Store::new(dir2.path()).unwrap();
        s2.save(LIST_FILE, &pre).unwrap();
        assert!(Blueprints::new(s2).needs_refresh("4.10.201.48085"));
        // Behind and a day old: look again. Fresh: don't.
        assert!(!b.needs_refresh("5.0.0.13459838"));
        store.save(LIST_FILE, &old(chrono::Utc::now().timestamp() - 2 * 86400)).unwrap();
        assert!(Blueprints::new(store.clone()).needs_refresh("5.0.0.13459838"));
        assert!(!Blueprints::new(store.clone()).needs_refresh("4.10.201.48085"));
        // The Wiki catches up: the new names match real entries, nothing pending.
        let mut new = old(chrono::Utc::now().timestamp());
        new.items.push(json!({"uuid": "k2", "name": "Model-K2 Rifle", "game_version": "5.0.0-LIVE.13459838"}));
        new.items.push(json!({"uuid": "kb", "name": "Model-K2 Rifle Battery (40 cap)", "game_version": "5.0.0-LIVE.13459838"}));
        new.items.push(json!({"uuid": "rd", "name": "RD-1 Jaeger (1x Red Dot)", "game_version": "5.0.0-LIVE.13459838"}));
        store.save(LIST_FILE, &new).unwrap();
        let b = Blueprints::new(store);
        b.set_game_version("5.0.0.13459838");
        let l = b.list();
        assert_eq!(l["behind"], false);
        assert_eq!(l["pending"], 0);
        let by = |u: &str| l["items"].as_array().unwrap().iter().find(|x| x["uuid"] == u).unwrap().clone();
        assert_eq!(by("k2")["owned"], true); // "Model-K2" -> the only name starting with it
        assert_eq!(by("rd")["owned_by"], "log");
        assert_eq!(by("kb")["received_at"], "2026-12-21T09:05:51Z");
    }
}
