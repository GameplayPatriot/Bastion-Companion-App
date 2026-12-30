//! Cargo grids: each ship's grid sizes from the Star Citizen Wiki
//! (/api/vehicles: cargo_grids, cargo_limits) plus layouts that place the grids
//! where they really sit in the ship.
//!
//! Layouts come from two places:
//! - built in (`core/data/cargo_layouts.json`, shipped with the app, made by the
//!   admin with the builder and exported);
//! - the admin's drafts on this PC (`cargo_layouts_local.json`), made with the
//!   builder. Only the admin sees and uses drafts; Export writes them all to one
//!   file to be built into the next version.

use crate::store::Store;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

pub const VEHICLES_URL: &str = "https://api.star-citizen.wiki/api/vehicles";
/// The only handle that sees the layout builder.
pub const ADMIN_HANDLE: &str = "GameplayPatriot";
const SHIPS_FILE: &str = "cargo_ships.json";
const LOCAL_FILE: &str = "cargo_layouts_local.json";
const MAX_AGE: i64 = 7 * 86400;
/// 1 SCU is a 1.25 m cube.
pub const CELL_M: f64 = 1.25;

fn builtin() -> HashMap<String, Value> {
    let v: Value = serde_json::from_str(include_str!("../data/cargo_layouts.json")).unwrap_or(Value::Null);
    v.get("layouts").and_then(|l| l.as_object()).map(|m| m.iter().filter(|(_, v)| is_cell_layout(v)).map(|(k, v)| (key(k), v.clone())).collect()).unwrap_or_default()
}

/// Ships are matched by name, ignoring case and punctuation.
pub fn key(name: &str) -> String {
    name.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

/// Is this the admin? Only handles the game reported (Game.log login or telemetry) count.
pub fn is_admin(game_handle: Option<&str>) -> bool {
    game_handle.map(|h| h.trim().eq_ignore_ascii_case(ADMIN_HANDLE)).unwrap_or(false)
}

/// The cargo part of a Wiki vehicle entry, with grid sizes in 1 SCU cells.
pub fn cargo_of(v: &Value) -> Value {
    let cells = |m: Option<f64>| m.map(|x| ((x / CELL_M).round() as i64).max(1)).unwrap_or(1);
    let grids: Vec<Value> = v.get("cargo_grids").and_then(|g| g.as_array()).map(|a| a.iter().map(|g| {
        let f = |k: &str| g.get(k).and_then(|x| x.as_f64());
        json!({
            "w": cells(f("width")), "l": cells(f("length")), "h": cells(f("height")),
            "w_m": f("width"), "l_m": f("length"), "h_m": f("height"),
            "scu": g.get("scu").cloned().unwrap_or(Value::Null),
            "open": g.get("open").cloned().unwrap_or(Value::Null),
            "external": g.get("external").cloned().unwrap_or(Value::Null),
        })
    }).collect()).unwrap_or_default();
    let limits = v.get("cargo_limits").cloned().unwrap_or(Value::Null);
    json!({
        "name": v.get("name").cloned().unwrap_or(Value::Null),
        "slug": v.get("slug").cloned().unwrap_or(Value::Null),
        "manufacturer": v.pointer("/manufacturer/name").or_else(|| v.get("manufacturer")).cloned().unwrap_or(Value::Null),
        "scu": v.get("cargo_capacity").cloned().unwrap_or(Value::Null),
        "max_box": limits.get("max_scu_box").cloned().unwrap_or(Value::Null),
        "grids": grids,
        "_fetched_at": chrono::Utc::now().timestamp(),
    })
}

/// Layouts are built by hand from 1 SCU cells (format version 2). Older
/// layouts made of whole boxes (version 1) are dropped.
pub const LAYOUT_VERSION: u64 = 2;
const MAX_CELLS: usize = 20_000;

fn is_cell_layout(v: &Value) -> bool {
    v.get("v").and_then(|x| x.as_u64()) == Some(LAYOUT_VERSION)
}

/// Check a layout before saving: each grid is a list of whole [x, y, z]
/// cells, and no cell may belong to two grids.
pub fn clean_layout(ship: &str, v: &Value) -> anyhow::Result<Value> {
    let grids = v.get("grids").and_then(|g| g.as_array()).ok_or_else(|| anyhow::anyhow!("layout has no grids"))?;
    if grids.len() > 200 {
        anyhow::bail!("too many grids");
    }
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for g in grids {
        let cells = g.get("cells").and_then(|c| c.as_array()).ok_or_else(|| anyhow::anyhow!("grid has no cells"))?;
        let mut clean = Vec::new();
        for c in cells {
            let a = c.as_array().filter(|a| a.len() == 3).ok_or_else(|| anyhow::anyhow!("a cell needs x, y and z"))?;
            let mut p = [0i64; 3];
            for (i, n) in a.iter().enumerate() {
                let n = n.as_f64().ok_or_else(|| anyhow::anyhow!("a cell needs x, y and z"))?.round() as i64;
                if !(-200..=200).contains(&n) { anyhow::bail!("a cell is too far out"); }
                p[i] = n;
            }
            if !seen.insert(p) { anyhow::bail!("cell {}, {}, {} is in two grids", p[0], p[1], p[2]); }
            clean.push(json!(p));
        }
        if seen.len() > MAX_CELLS { anyhow::bail!("too many cells"); }
        if clean.is_empty() { continue; }
        out.push(json!({
            "name": g.get("name").and_then(|n| n.as_str()).unwrap_or("").chars().take(40).collect::<String>(),
            "cells": clean,
        }));
    }
    Ok(json!({
        "v": LAYOUT_VERSION,
        "ship": ship.trim(),
        "grids": out,
        "max_box": v.get("max_box").and_then(|x| x.as_u64()).filter(|n| [1, 2, 4, 8, 16, 24, 32].contains(n)),
        "updated_at": chrono::Utc::now().to_rfc3339(),
    }))
}

pub struct Cargo {
    store: Store,
    http: reqwest::Client,
    ships: Mutex<HashMap<String, Value>>,
    local: Mutex<HashMap<String, Value>>,
    builtin: HashMap<String, Value>,
}

impl Cargo {
    pub fn new(store: Store) -> Self {
        let ships: HashMap<String, Value> = store.load(SHIPS_FILE);
        let builtin = builtin();
        let mut local: HashMap<String, Value> = store.load(LOCAL_FILE);
        let before = local.len();
        // Drop old box-based drafts, and drafts that are now built in unchanged.
        local.retain(|k, v| is_cell_layout(v) && builtin.get(k).map(|b| b.get("grids") != v.get("grids") || b.get("max_box") != v.get("max_box")).unwrap_or(true));
        if local.len() != before {
            let _ = store.save(LOCAL_FILE, &local);
        }
        Self {
            store,
            http: reqwest::Client::builder()
                .user_agent("Bastion (Star Citizen companion app)")
                .timeout(Duration::from_secs(60))
                .build()
                .unwrap_or_default(),
            ships: Mutex::new(ships),
            local: Mutex::new(local),
            builtin,
        }
    }

    /// Ships with a layout (built in, plus your drafts when you're the admin).
    pub fn layouts(&self, admin: bool) -> Value {
        let mut m: serde_json::Map<String, Value> = self.builtin.iter().map(|(k, v)| (k.clone(), json!({"source": "builtin", "layout": v}))).collect();
        if admin {
            for (k, v) in self.local.lock().unwrap().iter() {
                m.insert(k.clone(), json!({"source": "draft", "layout": v}));
            }
        }
        Value::Object(m)
    }

    /// A ship's grids from the Wiki (kept for a week) and its layout.
    pub async fn ship(&self, name: &str, admin: bool) -> anyhow::Result<Value> {
        let k = key(name);
        let cached = self.ships.lock().unwrap().get(&k).cloned();
        let fresh = cached.as_ref().map(|c| chrono::Utc::now().timestamp() - c.get("_fetched_at").and_then(|t| t.as_i64()).unwrap_or(0) < MAX_AGE).unwrap_or(false);
        let data = match (cached, fresh) {
            (Some(c), true) => c,
            (cached, _) => match self.fetch(name).await {
                Ok(d) => {
                    let mut m = self.ships.lock().unwrap();
                    m.insert(k.clone(), d.clone());
                    let _ = self.store.save(SHIPS_FILE, &*m);
                    d
                }
                Err(e) => match cached { Some(c) => c, None => return Err(e) },
            },
        };
        let (layout, source) = match (admin, self.local.lock().unwrap().get(&k).cloned()) {
            (true, Some(l)) => (l, "draft"),
            _ => match self.builtin.get(&k) { Some(l) => (l.clone(), "builtin"), None => (Value::Null, "") },
        };
        Ok(json!({ "ship": data, "layout": layout, "layout_source": source, "builtin_layout": self.builtin.get(&k).cloned().unwrap_or(Value::Null) }))
    }

    async fn fetch(&self, name: &str) -> anyhow::Result<Value> {
        // By name in the address first: the Wiki's name filter has started answering 404.
        if let Some(d) = crate::loadout::vehicle_by_name(&self.http, name).await {
            return Ok(cargo_of(&d));
        }
        let v: Value = self.http.get(VEHICLES_URL).query(&[("filter[name]", name), ("page[size]", "10")])
            .send().await?.error_for_status()?.json().await?;
        let list = v.get("data").and_then(|d| d.as_array()).cloned().unwrap_or_default();
        let want = key(name);
        let hit = list.iter().find(|x| x.get("name").and_then(|n| n.as_str()).map(|n| key(n) == want).unwrap_or(false))
            .or_else(|| list.first())
            .ok_or_else(|| anyhow::anyhow!("the Wiki has no ship called {name}"))?;
        if hit.get("cargo_grids").is_some() {
            return Ok(cargo_of(hit));
        }
        let id = hit.get("slug").or_else(|| hit.get("uuid")).and_then(|s| s.as_str()).ok_or_else(|| anyhow::anyhow!("no ship id"))?;
        let full: Value = self.http.get(format!("{VEHICLES_URL}/{id}")).send().await?.error_for_status()?.json().await?;
        let d = full.get("data").cloned().unwrap_or(full);
        Ok(cargo_of(&d))
    }

    pub fn save_layout(&self, ship: &str, layout: &Value) -> anyhow::Result<Value> {
        let clean = clean_layout(ship, layout)?;
        let mut m = self.local.lock().unwrap();
        m.insert(key(ship), clean.clone());
        self.store.save(LOCAL_FILE, &*m)?;
        Ok(clean)
    }

    pub fn delete_layout(&self, ship: &str) -> anyhow::Result<()> {
        let mut m = self.local.lock().unwrap();
        m.remove(&key(ship));
        self.store.save(LOCAL_FILE, &*m)
    }

    /// Every layout (built in, with your drafts on top) in the built-in file format.
    pub fn export(&self) -> Value {
        let mut all: serde_json::Map<String, Value> = self.builtin.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
        for (k, v) in self.local.lock().unwrap().iter() {
            all.insert(k.clone(), v.clone());
        }
        json!({ "format": "bastion-cargo-layouts", "version": LAYOUT_VERSION, "exported_at": chrono::Utc::now().to_rfc3339(), "layouts": all })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cells_from_wiki_metres() {
        let v = json!({"name": "Carrack", "cargo_capacity": 456, "cargo_limits": {"max_scu_box": 16},
            "cargo_grids": [{"width": 5, "height": 5, "length": 5, "scu": 64, "open": true}, {"width": 5, "height": 2.5, "length": 3.75, "scu": 24}]});
        let c = cargo_of(&v);
        assert_eq!(c["scu"], 456);
        assert_eq!(c["max_box"], 16);
        assert_eq!((c["grids"][0]["w"].as_i64(), c["grids"][0]["l"].as_i64(), c["grids"][0]["h"].as_i64()), (Some(4), Some(4), Some(4)));
        assert_eq!((c["grids"][1]["w"].as_i64(), c["grids"][1]["l"].as_i64(), c["grids"][1]["h"].as_i64()), (Some(4), Some(3), Some(2)));
        assert!(cargo_of(&json!({"name": "C2 Hercules", "cargo_capacity": 696}))["grids"].as_array().unwrap().is_empty());
    }

    #[test]
    fn builtin_layouts_load() {
        let b = builtin();
        assert!(b.len() >= 90, "built-in layouts: {}", b.len());
        let carrack = &b["carrack"];
        let cells: usize = carrack["grids"].as_array().unwrap().iter().map(|g| g["cells"].as_array().unwrap().len()).sum();
        assert_eq!((cells, carrack["max_box"].as_u64()), (456, Some(16)));
        // Every built-in layout passes the same checks as a saved one.
        for (k, v) in &b {
            clean_layout(k, v).unwrap_or_else(|e| panic!("{k}: {e}"));
        }
    }

    #[test]
    fn drafts_matching_builtin_are_dropped() {
        let dir = tempfile::tempdir().unwrap();
        let b = builtin();
        let mut changed = b["carrack"].clone();
        changed["max_box"] = json!(8);
        std::fs::write(dir.path().join(LOCAL_FILE), serde_json::to_string(&json!({"cutlass black": b["cutlass black"], "carrack": changed})).unwrap()).unwrap();
        let c = Cargo::new(Store::new(dir.path()).unwrap());
        let l = c.layouts(true);
        assert_eq!(l["cutlass black"]["source"], "builtin");
        assert_eq!(l["carrack"]["source"], "draft");
    }

    #[test]
    fn admin_only_by_game_handle() {
        assert!(is_admin(Some("GameplayPatriot")));
        assert!(is_admin(Some(" gameplaypatriot ")));
        assert!(!is_admin(Some("SomeoneElse")));
        assert!(!is_admin(None));
    }

    #[test]
    fn layouts_save_and_export() {
        let dir = tempfile::tempdir().unwrap();
        // An old box-based draft is dropped on load.
        std::fs::write(dir.path().join(LOCAL_FILE), r#"{"test hauler": {"ship": "Test Hauler", "grids": [{"w": 4, "l": 4, "h": 4, "x": 0, "y": 0, "z": 0}]}}"#).unwrap();
        let c = Cargo::new(Store::new(dir.path()).unwrap());
        assert!(c.layouts(true).get("test hauler").is_none());
        assert!(c.save_layout("Test Hauler", &json!({"grids": [{"cells": [[0, 0, 0], [1, 0]]}]})).is_err());
        assert!(c.save_layout("Test Hauler", &json!({"grids": [{"cells": [[0, 0, 0]]}, {"cells": [[0, 0, 0]]}]})).is_err()); // shared cell
        let saved = c.save_layout("Test Hauler", &json!({"grids": [{"name": "Rear left", "cells": [[0, 0, 0], [1.2, 0, 0], [0, 1, 0]]}, {"cells": []}], "max_box": 16})).unwrap();
        assert_eq!(saved["v"], 2);
        assert_eq!(saved["grids"].as_array().unwrap().len(), 1); // the empty grid is dropped
        assert_eq!(saved["grids"][0]["cells"][1], json!([1, 0, 0]));
        assert!(c.layouts(true).get("test hauler").is_some());
        assert!(c.layouts(false).get("test hauler").is_none()); // drafts are the admin's only
        let e = c.export();
        assert_eq!((e["format"].as_str(), e["version"].as_u64()), (Some("bastion-cargo-layouts"), Some(2)));
        assert_eq!(e["layouts"]["test hauler"]["grids"][0]["name"], "Rear left");
        // Saved to disk.
        let c2 = Cargo::new(Store::new(dir.path()).unwrap());
        assert!(c2.layouts(true).get("test hauler").is_some());
        c2.delete_layout("TEST HAULER").unwrap();
        assert!(c2.layouts(true).get("test hauler").is_none());
    }
}
