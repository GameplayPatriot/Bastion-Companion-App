//! Ties the services together and owns all app state.

use crate::events::{CoreEvent, GearItem, GearSlot, KillRecord, Snapshot, SourceState, Status, Transaction};
use crate::gamelog::{self, is_npc, LogEvent};
use crate::ledger::Ledger;
use crate::schema;
use crate::settings::Settings;
use crate::ships::{Fleet, OwnedShip};
use crate::store::{new_id, Store};
use crate::telemetry::{self, TelemetryMsg};
use crate::applog;
use crate::uex::Uex;
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

const SETTINGS: &str = "settings.json";
const LEDGER: &str = "ledger.json";
const KILLS: &str = "kills.json";
const FLEET: &str = "fleet.json";
const STASH: &str = "stash.json";
const SCHEMA: &str = "telemetry.protoset";
const MAX_KILLS: usize = 2000;

#[derive(Debug, Clone, Default)]
struct LogLocation {
    hierarchy: Vec<String>,
    at: Option<String>,
    jurisdiction: Option<String>,
    armistice: Option<bool>,
}

/// This game session (one Game.log), for the dashboard: when it started,
/// the places visited and the blueprints received.
#[derive(Debug, Clone, Default, serde::Serialize)]
struct SessionInfo {
    started_at: Option<String>,
    places: Vec<String>,
    blueprints: Vec<String>,
}

impl SessionInfo {
    fn seen(&mut self, at: &str) {
        if self.started_at.is_none() && !at.is_empty() {
            self.started_at = Some(at.to_string());
        }
    }
    fn visit(&mut self, at: &str, place: Option<&String>) {
        self.seen(at);
        if let Some(p) = place {
            if !p.is_empty() && !self.places.contains(p) {
                self.places.push(p.clone());
            }
        }
    }
}

/// Where an install's history is kept: the data folder for LIVE (as before),
/// channels/<CHANNEL> for the others.
fn history_store(store: &Store, channel: &str) -> Result<Store> {
    if channel == "LIVE" {
        Ok(store.clone())
    } else {
        Store::new(store.dir().join("channels").join(channel))
    }
}

/// The install to follow at start-up: the one chosen in Settings, else the one
/// being played, else the one played last, else LIVE.
fn initial_channel(s: &Settings, installs: &[crate::channels::Install]) -> String {
    let has = |c: &str| installs.iter().any(|i| i.channel == c);
    if s.channel_mode != "auto" && has(&s.channel_mode) {
        return s.channel_mode.clone();
    }
    crate::channels::active(installs, std::time::SystemTime::now())
        .or_else(|| crate::channels::latest(installs))
        .unwrap_or_else(|| "LIVE".into())
}

fn jurisdiction_planet(j: &str) -> Option<&'static str> {
    let j = j.to_ascii_lowercase();
    Some(if j.contains("microtech") {
        "microTech"
    } else if j.contains("hurston") {
        "Hurston"
    } else if j.contains("crusader") {
        "Crusader"
    } else if j.contains("arccorp") {
        "ArcCorp"
    } else {
        return None;
    })
}

/// Is a Game.log timestamp within `secs` of now? (Old lines are replayed
/// when the app starts, and must not label new purchases.)
fn is_recent(at: &str, secs: i64) -> bool {
    chrono::DateTime::parse_from_rfc3339(at)
        .map(|t| (chrono::Utc::now() - t.with_timezone(&chrono::Utc)).num_seconds().abs() <= secs)
        .unwrap_or(false)
}

type Sink = Box<dyn Fn(CoreEvent) + Send + Sync>;

const CATALOG: &str = "wiki_catalog.json";
const UPDATE_STATUS: &str = "update_status.json";
const REFINERY_JOBS: &str = "refinery_jobs.json";
const REFINERY_QUOTES: &str = "refinery_quotes.json";

#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
struct CatalogState {
    #[serde(default)]
    game_version: String,
    #[serde(default)]
    fetched_at: i64,
    #[serde(default)]
    items: usize,
    #[serde(skip)]
    running: bool,
}

pub struct Engine {
    store: Store,
    settings: RwLock<Settings>,
    ledger: Mutex<Ledger>,
    kills: Mutex<Vec<KillRecord>>,
    fleet: Mutex<Fleet>,
    raw: Mutex<Value>,
    /// Telemetry-only snapshot, before Game.log info is added.
    tele_snap: Mutex<Snapshot>,
    /// What the user sees: telemetry plus Game.log location etc.
    snapshot: Mutex<Snapshot>,
    log_loc: Mutex<LogLocation>,
    session: Mutex<SessionInfo>,
    /// The install being followed ("LIVE", "PTU", …) and where its history
    /// (wallet, transactions, kills, inventory) is kept: the data folder for
    /// LIVE, channels/<CHANNEL> for the others.
    channel: RwLock<String>,
    hist: RwLock<Store>,
    installs: Mutex<Vec<crate::channels::Install>>,
    pending_shop: Mutex<Option<(std::time::Instant, String)>>,
    /// Equipped gear: attachment port (or "worn:<slot>") -> (slot, class, log time).
    gear: Mutex<BTreeMap<String, (String, String, String)>>,
    names: crate::names::Names,
    images: crate::images::Images,
    catalog: Mutex<CatalogState>,
    blueprints: crate::blueprints::Blueprints,
    cargo: crate::cargo::Cargo,
    stash: Mutex<crate::stash::Stash>,
    /// Recent health readings (time, percent) for telling backspaces from deaths.
    health: Mutex<std::collections::VecDeque<(std::time::Instant, f64)>>,
    last_downed: Mutex<Option<std::time::Instant>>,
    pending_ops: Mutex<std::collections::HashMap<u64, crate::stash::Op>>,
    last_loc_request: Mutex<Option<(String, String)>>,
    game_version: Mutex<(String, String, String)>,
    /// Item GUID -> proper name from UEX.
    item_names: Mutex<std::collections::HashMap<String, String>>,
    last_emit: Mutex<std::time::Instant>,
    statuses: Mutex<BTreeMap<String, Status>>,
    log_handle: Mutex<Option<String>>,
    uex: Uex,
    sink: Sink,
    services: Mutex<Option<CancellationToken>>,
    /// True while catching up on old Game.log lines: no per-event UI updates.
    replaying: std::sync::atomic::AtomicBool,
    catchup_started: Mutex<Option<std::time::Instant>>,
    /// Tokio runtime to run services on, remembered the first time we start
    /// from inside one, so later restarts work from any thread (e.g. the UI thread).
    rt: Mutex<Option<tokio::runtime::Handle>>,
}

impl Engine {
    pub fn new(data_dir: impl Into<PathBuf>, sink: impl Fn(CoreEvent) + Send + Sync + 'static) -> Result<Arc<Self>> {
        let store = Store::new(data_dir)?;
        applog::init(&store.dir().join("logs"));
        let settings: Settings = store.load(SETTINGS);
        let installs = crate::channels::detect(std::path::Path::new(settings.sc_path.trim()));
        let channel = initial_channel(&settings, &installs);
        let hist = history_store(&store, &channel)?;
        if channel != "LIVE" {
            applog::info(&format!("Following {channel}"));
        }
        Ok(Arc::new(Self {
            ledger: Mutex::new(hist.load(LEDGER)),
            kills: Mutex::new(hist.load(KILLS)),
            fleet: Mutex::new(store.load(FLEET)),
            raw: Mutex::new(json!({})),
            tele_snap: Mutex::new(Snapshot::default()),
            snapshot: Mutex::new(Snapshot::default()),
            log_loc: Mutex::new(LogLocation::default()),
            session: Mutex::new(SessionInfo::default()),
            channel: RwLock::new(channel),
            hist: RwLock::new(hist.clone()),
            installs: Mutex::new(installs),
            settings: RwLock::new(settings),
            pending_shop: Mutex::new(None),
            item_names: Mutex::new(std::collections::HashMap::new()),
            gear: Mutex::new(BTreeMap::new()),
            names: crate::names::Names::new(store.clone()),
            images: crate::images::Images::new(store.path("images")),
            catalog: Mutex::new(CatalogState::default()),
            blueprints: crate::blueprints::Blueprints::new(store.clone()),
            cargo: crate::cargo::Cargo::new(store.clone()),
            stash: Mutex::new(hist.load(STASH)),
            health: Mutex::new(std::collections::VecDeque::new()),
            last_downed: Mutex::new(None),
            pending_ops: Mutex::new(std::collections::HashMap::new()),
            last_loc_request: Mutex::new(None),
            game_version: Mutex::new(Default::default()),
            last_emit: Mutex::new(std::time::Instant::now()),
            statuses: Mutex::new(BTreeMap::new()),
            log_handle: Mutex::new(None),
            uex: Uex::default(),
            sink: Box::new(sink),
            services: Mutex::new(None),
            replaying: std::sync::atomic::AtomicBool::new(false),
            catchup_started: Mutex::new(None),
            rt: Mutex::new(tokio::runtime::Handle::try_current().ok()),
            store,
        }))
    }

    fn emit(&self, ev: CoreEvent) {
        if let CoreEvent::Status(s) = &ev {
            let prev = self.statuses.lock().unwrap().insert(s.source.clone(), s.clone());
            if prev.as_ref() != Some(s) {
                let line = format!("{} is {:?}: {}", s.source, s.state, s.detail);
                if s.state == SourceState::Error { applog::error(&line) } else { applog::info(&line) }
            }
        }
        match &ev {
            CoreEvent::Transaction(t) => applog::info(&format!("Balance {:+} → {} at {} {}", t.delta, t.balance, t.location, t.note)),
            CoreEvent::Kill(k) => applog::info(&format!("Combat: {} ({} → {}, {})", k.kind, k.killer, k.victim, k.source)),
            CoreEvent::ShipSeen { name } => applog::info(&format!("New ship seen: {name}")),
            _ => {}
        }
        // While catching up on old log lines, skip the flood of updates; the UI
        // gets one Resync at the end instead.
        if self.is_replaying() && !matches!(ev, CoreEvent::Status(_) | CoreEvent::Resync) {
            return;
        }
        (self.sink)(ev);
    }

    pub fn is_replaying(&self) -> bool {
        self.replaying.load(std::sync::atomic::Ordering::Relaxed)
    }

    fn set_status(&self, source: &str, state: SourceState, detail: impl Into<String>) {
        self.emit(CoreEvent::Status(Status { source: source.into(), state, detail: detail.into() }));
    }

    pub fn schema_path(&self) -> PathBuf {
        let s = self.settings.read().unwrap();
        if s.schema_path.trim().is_empty() {
            // Each install can have its own (a PTU build may differ); else LIVE's.
            let own = self.hist().path(SCHEMA);
            if own.exists() { own } else { self.store.path(SCHEMA) }
        } else {
            PathBuf::from(s.schema_path.trim())
        }
    }

    /// (Re)start the telemetry and Game.log services. Must run inside Tokio.
    pub fn start_services(self: &Arc<Self>) {
        let rt = match tokio::runtime::Handle::try_current() {
            Ok(h) => {
                *self.rt.lock().unwrap() = Some(h.clone());
                h
            }
            Err(_) => match self.rt.lock().unwrap().clone() {
                Some(h) => h,
                None => {
                    self.set_status("telemetry", SourceState::Error, "Internal error: no async runtime");
                    return;
                }
            },
        };
        let _guard = rt.enter();
        if let Some(old) = self.services.lock().unwrap().take() {
            old.cancel();
        }
        let cancel = CancellationToken::new();
        *self.services.lock().unwrap() = Some(cancel.clone());
        let settings = self.settings.read().unwrap().clone();
        applog::info(&format!(
            "Starting services: Game.log={} ({}), telemetry={} at {}",
            self.game_log().display(),
            if settings.gamelog_enabled { "on" } else { "off" },
            if settings.telemetry_enabled { "on" } else { "off" },
            settings.grpc_addr
        ));

        // Game.log
        if settings.gamelog_enabled {
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
            tokio::spawn(gamelog::run(self.game_log(), tx, cancel.clone()));
            let me = Arc::clone(self);
            tokio::spawn(async move {
                while let Some(ev) = rx.recv().await {
                    me.on_log_event(ev);
                }
            });
        } else {
            self.set_status("gamelog", SourceState::Disabled, "Turned off in Settings");
        }

        // Telemetry
        if !settings.telemetry_enabled {
            self.set_status("telemetry", SourceState::Disabled, "Turned off in Settings");
            return;
        }
        let path = self.schema_path();
        if !path.exists() {
            self.set_status(
                "telemetry",
                SourceState::Error,
                "Telemetry isn't set up yet. Go to Settings and click \"Set up telemetry\".",
            );
            return;
        }
        let method = match schema::load_protoset(&path).and_then(|p| schema::find_stream_method(&p)) {
            Ok(m) => m,
            Err(e) => {
                self.set_status("telemetry", SourceState::Error, format!("{e:#}"));
                return;
            }
        };
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        tokio::spawn(telemetry::run(settings.grpc_addr.clone(), method, tx, cancel.clone()));
        let me = Arc::clone(self);
        tokio::spawn(async move {
            while let Some(msg) = rx.recv().await {
                match msg {
                    TelemetryMsg::Status(s) => me.emit(CoreEvent::Status(s)),
                    TelemetryMsg::Message(v) => me.on_telemetry(v),
                }
            }
        });
    }

    pub fn stop_services(&self) {
        if let Some(c) = self.services.lock().unwrap().take() {
            c.cancel();
        }
    }

    // --- telemetry ----------------------------------------------------------

    pub fn on_telemetry(self: &Arc<Self>, mut msg: Value) {
        let events = telemetry::take_events(&mut msg);
        let base = {
            let mut raw = self.raw.lock().unwrap();
            crate::json::deep_merge(&mut raw, &msg);
            telemetry::snapshot_from_state(&raw)
        };
        if let Some(h) = base.vitals.as_ref().and_then(|v| v.get("health")) {
            let (cur, max) = (h["current"].as_f64(), h["max"].as_f64());
            if let (Some(c), Some(m)) = (cur, max) {
                if m > 0.0 {
                    let mut q = self.health.lock().unwrap();
                    q.push_back((std::time::Instant::now(), 100.0 * c / m));
                    while q.len() > 200 {
                        q.pop_front();
                    }
                }
            }
        }
        *self.tele_snap.lock().unwrap() = base;
        self.publish();

        for t in events {
            self.emit(CoreEvent::GameEvent { event_type: t.clone(), at: chrono::Utc::now().to_rfc3339() });
            if t.contains("ACTOR_DOWNED") {
                *self.last_downed.lock().unwrap() = Some(std::time::Instant::now());
            }
            if t.contains("ACTOR_DEAD") {
                self.lose_worn();
                self.telemetry_death_fallback();
            }
        }
    }

    /// Ask UEX for the item's proper name, then swap it into the label.
    fn lookup_item_name(self: &Arc<Self>, guid: String, fallback: String, desc: String) {
        if self.is_replaying() {
            return;
        }
        let Ok(rt) = tokio::runtime::Handle::try_current() else { return };
        let me = Arc::clone(self);
        rt.spawn(async move {
            if me.names.is_offline() {
                return;
            }
            // The wiki looks items up by their exact game id.
            let mut name = me.names.lookup_uuid(&guid).await;
            if name.is_none() {
                // UEX prices filtered by the item's game id. A properly filtered
                // answer is one item at several shops; reject anything mixed.
                let params = vec![("uuid".to_string(), guid.clone())];
                if let Ok(Value::Array(rows)) = me.uex("items_prices", params).await {
                    name = crate::uex::single_item_name(&rows);
                }
            }
            let Some(name) = name.filter(|n| !crate::names::is_bad_name(n)) else { return };
            me.item_names.lock().unwrap().insert(guid, name.clone());
            let better = desc.replacen(&fallback, &name, 1);
            if better == desc {
                return;
            }
            {
                let mut p = me.pending_shop.lock().unwrap();
                if let Some((_, d)) = p.as_mut() {
                    if *d == desc {
                        *d = better.clone();
                        return;
                    }
                }
            }
            let hit = {
                let mut l = me.ledger.lock().unwrap();
                let found = l.entries.iter().rev().take(10).find(|t| t.note == desc).map(|t| t.id.clone());
                found.and_then(|id| {
                    l.annotate(&id, &better);
                    l.entries.iter().find(|t| t.id == id).cloned()
                })
            };
            if let Some(t) = hit {
                me.save_ledger();
                me.emit(CoreEvent::Transaction(t));
            }
        });
    }

    fn is_me(&self, player: &str) -> bool {
        self.handle().map(|h| h.eq_ignore_ascii_case(player)).unwrap_or(true)
    }

    /// Equipped gear, grouped by slot in a sensible order.
    pub fn gear(&self) -> Vec<GearSlot> {
        const ORDER: [&str; 11] = [
            "Helmet", "Headwear", "Eyewear", "Core", "Arms", "Legs", "Backpack", "Undersuit", "Weapon", "Utility", "Magazines",
        ];
        let g = self.gear.lock().unwrap();
        ORDER
            .iter()
            .filter_map(|slot| {
                // Count identical items (e.g. 5 magazines of one kind).
                let mut counts: BTreeMap<String, u32> = BTreeMap::new();
                for (s, c, _) in g.values() {
                    if s == slot {
                        *counts.entry(crate::names::key(c)).or_default() += 1;
                    }
                }
                if counts.is_empty() {
                    return None;
                }
                let mut items: Vec<GearItem> = counts
                    .into_iter()
                    .map(|(class, count)| {
                        let r = self.names.resolve(&class);
                        GearItem { name: r.name, manufacturer: r.manufacturer, source: r.source.into(), image: self.names.image(&class), class, count }
                    })
                    .collect();
                items.sort_by(|a, b| a.name.cmp(&b.name));
                Some(GearSlot { slot: slot.to_string(), items })
            })
            .collect()
    }

    /// Storage key for a location code: the real id if known, else a placeholder.
    fn station_key(st: &crate::stash::Stash, code: &str) -> String {
        st.location_codes
            .iter()
            .find(|(_, c)| c.as_str() == code)
            .map(|(id, _)| format!("loc:{id}"))
            .unwrap_or_else(|| format!("code:{code}"))
    }

    /// Shop purchases go into the station's storage; sales come out of it.
    fn shop_to_stash(self: &Arc<Self>, shop: &crate::gamelog::ShopLine) {
        let c = shop.class.to_ascii_lowercase();
        let consumable = c.starts_with("food") || c.starts_with("drink") || c.contains("_drink_") || c.contains("_food_");
        if shop.commodity || c.is_empty() || consumable {
            return;
        }
        let Some((code, _)) = self.last_loc_request.lock().unwrap().clone() else { return };
        let applied = {
            let mut st = self.stash.lock().unwrap();
            let key = Self::station_key(&st, &code);
            let amount = shop.quantity.trim().parse::<f64>().map(|q| q.max(1.0) as i64).unwrap_or(1);
            let buy = shop.kind == "buy";
            let op = crate::stash::Op {
                at: shop.at.clone(),
                req: 0,
                kind: if buy { "Bought".into() } else { "Sold".into() },
                from: if buy { None } else { Some(key.clone()) },
                to: if buy { Some(key) } else { None },
                class: shop.class.clone(),
                amount,
                game_count: None,
            };
            let rec = st.apply(&op);
            if rec.is_some() {
                let _ = self.hist().save(STASH, &*st);
            }
            rec.is_some()
        };
        if applied {
            self.lookup_names(vec![shop.class.clone()]);
            self.emit(CoreEvent::InventoryChanged);
        }
    }

    /// You died: what the app knows is in your worn backpack/core/legs is left
    /// on your body. Record it as "Lost on death".
    fn lose_worn(&self) {
        let worn_classes: Vec<String> = self.gear.lock().unwrap().values().map(|(_, c, _)| crate::names::key(c)).collect();
        let place = self.snapshot.lock().unwrap().location.join(" › ");
        let at = chrono::Utc::now().to_rfc3339();
        let lost = {
            let mut st = self.stash.lock().unwrap();
            let worn: Vec<String> = st
                .containers
                .iter()
                .filter(|(_, class)| worn_classes.contains(&crate::names::key(class)))
                .map(|(id, _)| format!("box:{id}"))
                .collect();
            let k = st.lose(&worn, &place, &at);
            if k.is_some() {
                let _ = self.hist().save(STASH, &*st);
            }
            k
        };
        if let Some(k) = &lost {
            applog::info(&format!("Died: worn container contents recorded as {k}"));
            self.emit(CoreEvent::InventoryChanged);
        }
    }

    pub fn dismiss_lost(&self, key: &str) -> Result<()> {
        let mut st = self.stash.lock().unwrap();
        st.dismiss(key);
        self.hist().save(STASH, &*st)?;
        drop(st);
        self.emit(CoreEvent::InventoryChanged);
        Ok(())
    }

    /// Look up real names for gear we haven't named yet (one at a time, politely).
    fn lookup_gear_names(self: &Arc<Self>) {
        let classes: Vec<String> = self.gear.lock().unwrap().values().map(|(_, c, _)| c.clone()).collect();
        self.lookup_names(classes);
    }

    /// Ask the wiki about any of these item classes we can't name yet.
    pub fn lookup_names(self: &Arc<Self>, mut classes: Vec<String>) {
        if self.is_replaying() {
            return;
        }
        let Ok(rt) = tokio::runtime::Handle::try_current() else { return };
        classes.sort();
        classes.dedup();
        classes.retain(|c| self.names.needs_lookup(c));
        if classes.is_empty() {
            return;
        }
        let me = Arc::clone(self);
        rt.spawn(async move {
            for c in classes {
                if me.names.lookup(&c).await {
                    me.emit_gear();
                    me.emit(CoreEvent::InventoryChanged);
                }
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
        });
    }

    fn inventory_title(&self, st: &crate::stash::Stash, key: &str) -> (String, String) {
        if let Some(id) = key.strip_prefix("loc:") {
            if let Some(code) = st.location_codes.get(id) {
                let p = crate::places::resolve(code);
                let mut path = vec![p.system.clone()];
                path.extend(p.planet.clone());
                return (p.name, path.join(" › "));
            }
            if let Some(h) = st.location_guess.get(id) {
                let name = h.last().cloned().unwrap_or_default();
                return (name, h[..h.len().saturating_sub(1)].join(" › "));
            }
            return (format!("Storage #{}", &id[id.len().saturating_sub(4)..]), "Station storage (location not known yet)".into());
        }
        if let Some(code) = key.strip_prefix("code:") {
            let p = crate::places::resolve(code);
            let mut path = vec![p.system.clone()];
            path.extend(p.planet.clone());
            return (p.name, path.join(" › "));
        }
        if key.starts_with("lost:") {
            let note = st.inventories.get(key).map(|i| i.note.clone()).unwrap_or_default();
            return ("Lost on death".into(), note);
        }
        if let Some(id) = key.strip_prefix("box:") {
            if let Some(class) = st.containers.get(id) {
                let slot = crate::places::gear_slot("", class).unwrap_or("Container");
                return (slot.to_string(), self.names.resolve(class).name);
            }
            return ("Container".into(), format!("#{}", &id[id.len().saturating_sub(4)..]));
        }
        (key.to_string(), String::new())
    }

    /// Everything the Inventory page shows.
    pub fn inventory(self: &Arc<Self>) -> Value {
        let st = self.stash.lock().unwrap().clone();
        let mut classes = Vec::new();
        let invs: Vec<Value> = st
            .inventories
            .iter()
            .filter(|(_, inv)| !inv.items.is_empty() || !inv.manual.is_empty() || inv.game_count.is_some())
            .map(|(key, inv)| {
                let (title, subtitle) = self.inventory_title(&st, key);
                let mut items: Vec<Value> = inv
                    .items
                    .iter()
                    .map(|(class, count)| {
                        classes.push(class.clone());
                        let r = self.names.resolve(class);
                        let bought = inv.unconfirmed.get(class).copied().unwrap_or(0);
                        json!({"class": class, "name": r.name, "manufacturer": r.manufacturer, "source": r.source, "count": count, "manual": false, "bought": bought})
                    })
                    .chain(inv.manual.iter().map(|(name, count)| {
                        json!({"class": null, "name": name, "manufacturer": "", "source": "manual", "count": count, "manual": true})
                    }))
                    .collect();
                items.sort_by(|a, b| a["name"].as_str().unwrap_or("").cmp(b["name"].as_str().unwrap_or("")));
                let tracked: i64 = inv.items.values().sum::<i64>() + inv.manual.values().sum::<i64>();
                json!({
                    "key": key, "kind": inv.kind, "title": title, "subtitle": subtitle,
                    "home": st.home.as_deref() == Some(key.as_str()),
                    "items": items, "tracked": tracked, "game_count": inv.game_count, "updated_at": inv.updated_at,
                })
            })
            .collect();
        let history: Vec<Value> = st
            .history
            .iter()
            .rev()
            .take(150)
            .map(|h| {
                let name = if ["added", "removed", "lost"].contains(&h.kind.as_str()) { h.class.clone() } else { self.names.resolve(&h.class).name };
                let t = |k: &Option<String>| k.as_ref().map(|k| self.inventory_title(&st, k).0);
                json!({"at": h.at, "kind": h.kind, "name": name, "count": h.count, "from": t(&h.from), "to": t(&h.to)})
            })
            .collect();
        self.lookup_names(classes);
        let gv = self.game_version.lock().unwrap().clone();
        json!({
            "inventories": invs,
            "history": history,
            "home": st.home,
            "game_version": if gv.0.is_empty() { st.game_version.clone() } else { Some(gv.0) },
            "branch": gv.1,
            "pending_version": st.pending_version,
            "known_locations": st.location_codes.iter().map(|(id, code)| {
                let p = crate::places::resolve(code);
                json!({"key": format!("loc:{id}"), "title": p.name})
            }).collect::<Vec<_>>(),
        })
    }

    pub fn inventory_manual(&self, key: &str, name: &str, delta: i64) -> Result<()> {
        let mut st = self.stash.lock().unwrap();
        st.manual(key, name, delta);
        self.hist().save(STASH, &*st)?;
        drop(st);
        self.emit(CoreEvent::InventoryChanged);
        Ok(())
    }

    pub fn inventory_remove(&self, key: &str, class: &str) -> Result<()> {
        let mut st = self.stash.lock().unwrap();
        st.remove_item(key, class);
        self.hist().save(STASH, &*st)?;
        drop(st);
        self.emit(CoreEvent::InventoryChanged);
        Ok(())
    }

    pub fn set_home(&self, key: Option<String>) -> Result<()> {
        let mut st = self.stash.lock().unwrap();
        st.home = key;
        self.hist().save(STASH, &*st)
    }

    pub fn resolve_patch(&self, clear: bool) -> Result<()> {
        let mut st = self.stash.lock().unwrap();
        st.resolve_version(clear);
        self.hist().save(STASH, &*st)?;
        drop(st);
        self.emit(CoreEvent::InventoryChanged);
        Ok(())
    }

    pub fn rename_item(&self, class: &str, name: Option<&str>) {
        self.names.rename(class, name);
        self.emit_gear();
    }

    pub fn export_renames(&self) -> String {
        serde_json::to_string_pretty(&self.names.renames()).unwrap_or_else(|_| "{}".into())
    }

    pub fn import_renames(&self, json: &str) -> Result<usize> {
        let n = self.names.import_renames(json)?;
        self.emit_gear();
        Ok(n)
    }

    pub fn names(&self) -> &crate::names::Names {
        &self.names
    }

    fn emit_gear(&self) {
        self.emit(CoreEvent::Gear { slots: self.gear() });
    }

    /// Telemetry plus what Game.log knows (LIVE telemetry has no location).
    fn compose(&self) -> Snapshot {
        let mut s = self.tele_snap.lock().unwrap().clone();
        let l = self.log_loc.lock().unwrap().clone();
        if s.location.is_empty() {
            if !l.hierarchy.is_empty() {
                s.location = l.hierarchy;
                s.location_source = Some("gamelog".into());
                s.location_at = l.at;
            }
        } else {
            s.location_source = Some("telemetry".into());
        }
        if s.jurisdiction.is_none() {
            s.jurisdiction = l.jurisdiction;
        }
        if s.armistice.is_none() {
            s.armistice = l.armistice;
        }
        if s.player_name.is_none() {
            s.player_name = self.log_handle.lock().unwrap().clone();
        }
        if s.updated_at.is_empty() {
            s.updated_at = chrono::Utc::now().to_rfc3339();
        }
        s
    }

    /// Recompute the snapshot, update the ledger/fleet and notify the UI.
    fn publish(&self) {
        let snap = self.compose();
        let prev = self.snapshot.lock().unwrap().clone();

        if let Some(balance) = snap.uec_balance {
            if prev.uec_balance != Some(balance) {
                let loc = snap.location.join(" › ");
                let tx = self.ledger.lock().unwrap().observe(balance, &loc, snap.vehicle.as_deref());
                if let Some(mut tx) = tx {
                    if let Some((when, desc)) = self.pending_shop.lock().unwrap().take() {
                        if when.elapsed() < Duration::from_secs(30) {
                            tx.note = desc;
                            self.ledger.lock().unwrap().annotate(&tx.id, &tx.note);
                        }
                    }
                    self.save_ledger();
                    self.emit(CoreEvent::Transaction(tx));
                }
            }
        }
        if let Some(v) = &snap.vehicle {
            if prev.vehicle.as_ref() != Some(v) {
                let new = self.fleet.lock().unwrap().saw(v);
                let _ = self.store.save(FLEET, &*self.fleet.lock().unwrap());
                if new {
                    self.emit(CoreEvent::ShipSeen { name: v.clone() });
                }
            }
        }

        let strip = |s: &Snapshot| {
            let mut s = s.clone();
            s.updated_at.clear();
            s.vitals = None;
            s.environment = None;
            s
        };
        let important = strip(&prev) != strip(&snap);
        let vitals_changed = prev.vitals != snap.vitals || prev.environment != snap.environment;
        *self.snapshot.lock().unwrap() = snap.clone();
        let mut last = self.last_emit.lock().unwrap();
        if important || (vitals_changed && last.elapsed() >= Duration::from_secs(1)) {
            *last = std::time::Instant::now();
            drop(last);
            self.emit(CoreEvent::Telemetry(snap));
        }
    }

    /// Telemetry death events carry no names. If Game.log doesn't report the
    /// death within a few seconds, log it as "killed by unknown".
    /// Backspace or real death? Telemetry doesn't say. A backspace usually
    /// happens at (near) full health and without being downed first.
    pub fn guess_death_kind(&self) -> &'static str {
        let now = std::time::Instant::now();
        let downed = self
            .last_downed
            .lock()
            .unwrap()
            .map(|t| now.duration_since(t) < Duration::from_secs(90))
            .unwrap_or(false);
        // Last reading from before the death message itself.
        let before = self
            .health
            .lock()
            .unwrap()
            .iter()
            .rev()
            .find(|(t, _)| now.duration_since(*t) >= Duration::from_millis(300))
            .map(|(_, h)| *h);
        match before {
            Some(h) if h >= 95.0 && !downed => "backspace",
            _ => "death",
        }
    }

    /// Telemetry death events carry no names. If Game.log doesn't report the
    /// death within a few seconds, record it with a guessed kind.
    fn telemetry_death_fallback(self: &Arc<Self>) {
        let guess = self.guess_death_kind();
        applog::info(&format!("Telemetry: died (guessed {guess})"));
        *self.last_downed.lock().unwrap() = None;
        let me = Arc::clone(self);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(6)).await;
            let now = chrono::Utc::now();
            let recent = me.kills.lock().unwrap().iter().rev().take(20).any(|k| {
                (k.kind == "death" || k.kind == "suicide" || k.kind == "backspace")
                    && chrono::DateTime::parse_from_rfc3339(&k.at)
                        .map(|t| (now - t.with_timezone(&chrono::Utc)).num_seconds().abs() < 30)
                        .unwrap_or(false)
            });
            if !recent {
                let rec = KillRecord {
                    id: new_id(),
                    at: now.to_rfc3339(),
                    killer: if guess == "backspace" { me.handle().unwrap_or_else(|| "You".into()) } else { "Unknown".into() },
                    victim: me.handle().unwrap_or_else(|| "You".into()),
                    weapon: String::new(),
                    damage_type: String::new(),
                    zone: me.snapshot.lock().unwrap().location.join(" › "),
                    kind: guess.into(),
                    killer_npc: false,
                    victim_npc: false,
                    source: "telemetry".into(),
                    guessed: true,
                };
                me.push_kill(rec);
            }
        });
    }

    /// Correct a death/backspace by hand.
    pub fn set_kill_kind(&self, id: &str, kind: &str) -> Result<KillRecord> {
        if !["death", "backspace"].contains(&kind) {
            return Err(anyhow!("Unknown kind"));
        }
        let me = self.handle().unwrap_or_else(|| "You".into());
        let mut kills = self.kills.lock().unwrap();
        let k = kills.iter_mut().find(|k| k.id == id).ok_or_else(|| anyhow!("Not found"))?;
        k.kind = kind.into();
        k.guessed = false;
        if k.source == "telemetry" {
            k.killer = if kind == "backspace" { me } else { "Unknown".into() };
        }
        let rec = k.clone();
        self.hist().save(KILLS, &*kills)?;
        Ok(rec)
    }

    // --- Game.log -----------------------------------------------------------

    pub fn handle(&self) -> Option<String> {
        let s = self.settings.read().unwrap().handle.trim().to_string();
        if !s.is_empty() {
            return Some(s);
        }
        self.snapshot
            .lock()
            .unwrap()
            .player_name
            .clone()
            .or_else(|| self.log_handle.lock().unwrap().clone())
    }

    fn classify(&self, killer: &str, victim: &str, damage_type: &str) -> String {
        let me = self.handle();
        let is_me = |n: &str| me.as_deref().map(|m| m.eq_ignore_ascii_case(n)).unwrap_or(false);
        if killer == victim || damage_type.eq_ignore_ascii_case("suicide") {
            if is_me(victim) { "backspace" } else { "other" }
        } else if is_me(victim) {
            "death"
        } else if is_me(killer) {
            "kill"
        } else {
            "other"
        }
        .into()
    }

    pub fn on_log_event(self: &Arc<Self>, ev: LogEvent) {
        match ev {
            LogEvent::Status(s) => self.emit(CoreEvent::Status(s)),
            LogEvent::CatchUp(on) => {
                self.replaying.store(on, std::sync::atomic::Ordering::Relaxed);
                if on {
                    *self.catchup_started.lock().unwrap() = Some(std::time::Instant::now());
                    applog::info("Catching up on Game.log…");
                } else {
                    let took = self.catchup_started.lock().unwrap().take().map(|t| t.elapsed().as_secs_f32()).unwrap_or(0.0);
                    applog::info(&format!("Caught up on Game.log in {took:.1}s"));
                }
                if !on {
                    // One round of name lookups and one UI refresh for the whole backlog.
                    self.lookup_gear_names();
                    let classes: Vec<String> = self
                        .stash
                        .lock()
                        .unwrap()
                        .inventories
                        .values()
                        .flat_map(|i| i.items.keys().cloned().collect::<Vec<_>>())
                        .collect();
                    self.lookup_names(classes);
                    self.emit(CoreEvent::Resync);
                }
            }
            LogEvent::NewSession => {
                *self.log_loc.lock().unwrap() = LogLocation::default();
                *self.session.lock().unwrap() = SessionInfo::default();
                self.gear.lock().unwrap().clear();
                self.pending_ops.lock().unwrap().clear();
                self.emit_gear();
                self.set_status("gamelog", SourceState::Connected, "New game session");
                self.publish();
            }
            LogEvent::Location { at, player, code } => {
                {
                    let mut h = self.log_handle.lock().unwrap();
                    if h.is_none() {
                        *h = Some(player);
                    }
                }
                *self.last_loc_request.lock().unwrap() = Some((code.clone(), at.clone()));
                let place = crate::places::resolve(&code);
                self.session.lock().unwrap().visit(&at, place.hierarchy().last());
                {
                    let mut l = self.log_loc.lock().unwrap();
                    l.hierarchy = place.hierarchy();
                    l.at = Some(at);
                }
                self.publish();
            }
            LogEvent::Jurisdiction { at, name } => {
                self.session.lock().unwrap().seen(&at);
                {
                    let mut l = self.log_loc.lock().unwrap();
                    // Crossed into another planet's space: the old spot is out of date.
                    if let Some(planet) = jurisdiction_planet(&name) {
                        let same = l.hierarchy.get(1).map(|p| p.starts_with(planet)).unwrap_or(false);
                        if !same {
                            l.hierarchy = vec!["Stanton".into(), planet.into()];
                            l.at = Some(at);
                        }
                    }
                    l.jurisdiction = Some(name);
                }
                self.publish();
            }
            LogEvent::Armistice { at, inside } => {
                self.session.lock().unwrap().seen(&at);
                if !inside {
                    // Left the station/city: purchases can't be placed there any more.
                    *self.last_loc_request.lock().unwrap() = None;
                }
                {
                    let mut l = self.log_loc.lock().unwrap();
                    l.armistice = Some(inside);
                    // Leaving a station/city's armistice zone: keep only system + planet.
                    if !inside && l.hierarchy.len() > 2 {
                        l.hierarchy.truncate(2);
                        l.at = Some(at);
                    }
                }
                self.publish();
            }
            LogEvent::Attach { at, player, class, port } => {
                if !self.is_me(&player) {
                    return;
                }
                {
                    let mut g = self.gear.lock().unwrap();
                    // The head is attached when the character (re)loads, in the middle of
                    // a burst of attachments: drop gear from before that burst only.
                    if port.eq_ignore_ascii_case("Head_ItemPort") {
                        if let Ok(head) = chrono::DateTime::parse_from_rfc3339(&at) {
                            let cutoff = head - chrono::Duration::seconds(3);
                            g.retain(|_, (_, _, t)| {
                                chrono::DateTime::parse_from_rfc3339(t).map(|t| t >= cutoff).unwrap_or(false)
                            });
                        }
                    }
                    if let Some(slot) = crate::places::gear_slot(&port, &class) {
                        g.retain(|k, (s, _, _)| !(k.starts_with("worn:") && s == slot));
                        g.insert(port, (slot.to_string(), class, at));
                    }
                }
                self.emit_gear();
                self.lookup_gear_names();
            }
            LogEvent::Detach { player, port } => {
                if self.is_me(&player) && self.gear.lock().unwrap().remove(&port).is_some() {
                    self.emit_gear();
                }
            }
            LogEvent::WornContainer { at, player, class, id } => {
                if !self.is_me(&player) {
                    return;
                }
                {
                    let mut st = self.stash.lock().unwrap();
                    if st.containers.get(&id) != Some(&class) {
                        st.containers.insert(id.clone(), class.clone());
                        let _ = self.hist().save(STASH, &*st);
                    }
                }
                let Some(slot) = crate::places::gear_slot("", &class) else { return };
                if !["Core", "Arms", "Legs", "Backpack", "Helmet"].contains(&slot) {
                    return;
                }
                {
                    let mut g = self.gear.lock().unwrap();
                    let known = g.iter().any(|(k, (s, c, _))| !k.starts_with("worn:") && s == slot && *c == class);
                    if known {
                        return;
                    }
                    g.insert(format!("worn:{slot}"), (slot.to_string(), class, at));
                }
                self.emit_gear();
                self.lookup_gear_names();
            }
            LogEvent::InvRequest(r) => {
                if !self.is_me(&r.player) {
                    return;
                }
                use crate::stash::inventory_key as key;
                let (from, to) = match r.kind.as_str() {
                    // For stores the log puts the destination in SourceInventory.
                    "Store" => (None, key(&r.source).or_else(|| key(&r.target))),
                    "Move" => (key(&r.source), key(&r.target)),
                    "Interaction" if r.caller.contains("AttachItem") => (key(&r.source), None),
                    _ => return,
                };
                if r.kind == "Store" && r.detached {
                    // Taken off your body: drop it from the gear card.
                    let k = crate::names::key(&r.class);
                    let removed = {
                        let mut g = self.gear.lock().unwrap();
                        let before = g.len();
                        g.retain(|_, (_, c, _)| crate::names::key(c) != k);
                        before != g.len()
                    };
                    if removed {
                        self.emit_gear();
                    }
                }
                self.pending_ops.lock().unwrap().insert(
                    r.req,
                    crate::stash::Op { at: r.at, req: r.req, kind: r.kind, from, to, class: r.class, amount: 1, game_count: None },
                );
            }
            LogEvent::InvAmount { req, amount } => {
                if let Some(op) = self.pending_ops.lock().unwrap().get_mut(&req) {
                    if amount > 0 {
                        op.amount = amount;
                    }
                }
            }
            LogEvent::InvStoreCount { req, count } => {
                if let Some(op) = self.pending_ops.lock().unwrap().get_mut(&req) {
                    op.game_count = Some(count);
                }
            }
            LogEvent::InvDone { req, player, ok, .. } => {
                if !self.is_me(&player) {
                    return;
                }
                let Some(op) = self.pending_ops.lock().unwrap().remove(&req) else { return };
                if !ok {
                    return;
                }
                let here = self.log_loc.lock().unwrap().hierarchy.clone();
                let applied = {
                    let mut st = self.stash.lock().unwrap();
                    let rec = st.apply(&op);
                    if rec.is_some() {
                        // Remember which station a storage belongs to from where you are.
                        for k in [&op.from, &op.to].into_iter().flatten() {
                            if let Some(id) = k.strip_prefix("loc:") {
                                if !st.location_codes.contains_key(id) && !here.is_empty() {
                                    st.location_guess.entry(id.to_string()).or_insert(here.clone());
                                }
                            }
                        }
                        let _ = self.hist().save(STASH, &*st);
                    }
                    rec.is_some()
                };
                if applied {
                    if !self.is_replaying() {
                        applog::info(&format!("Inventory: {} {} ({:?} → {:?})", op.kind, op.class, op.from, op.to));
                    }
                    self.lookup_names(vec![op.class.clone()]);
                    self.emit(CoreEvent::InventoryChanged);
                }
            }
            LogEvent::InvQuery { at, inventory } => {
                // Right after "requested inventory for Location[CODE]" the game
                // queries that location's storage: learn its id.
                let Some(id) = crate::stash::inventory_key(&inventory).and_then(|k| k.strip_prefix("loc:").map(String::from)) else { return };
                let recent = self.last_loc_request.lock().unwrap().clone();
                if let Some((code, req_at)) = recent {
                    let close = match (chrono::DateTime::parse_from_rfc3339(&req_at), chrono::DateTime::parse_from_rfc3339(&at)) {
                        (Ok(a), Ok(b)) => (b - a).num_seconds().abs() <= 3,
                        _ => false,
                    };
                    if close {
                        let mut st = self.stash.lock().unwrap();
                        if st.location_codes.get(&id) != Some(&code) {
                            st.link_code(&id, &code);
                            st.location_codes.insert(id, code);
                            let _ = self.hist().save(STASH, &*st);
                            drop(st);
                            self.emit(CoreEvent::InventoryChanged);
                        }
                    }
                }
            }
            LogEvent::BlueprintReceived { at, name } => {
                {
                    let mut se = self.session.lock().unwrap();
                    se.seen(&at);
                    se.blueprints.push(name.clone());
                }
                if self.channel() == "LIVE" && self.blueprints.add_received(&name, &at) {
                    applog::info(&format!("Blueprint received: {name}"));
                    self.emit(CoreEvent::BlueprintReceived { name });
                    self.emit(CoreEvent::BlueprintsChanged);
                }
            }
            LogEvent::GameVersion { version, branch, build } => {
                {
                    let mut g = self.game_version.lock().unwrap();
                    if !version.is_empty() { g.0 = version.clone(); }
                    if !branch.is_empty() { g.1 = branch; }
                    if !build.is_empty() { g.2 = build; }
                }
                if !version.is_empty() {
                    applog::info(&format!("Game version {version}"));
                    let changed = {
                        let mut st = self.stash.lock().unwrap();
                        let c = st.see_version(&version);
                        let _ = self.hist().save(STASH, &*st);
                        c
                    };
                    if changed {
                        applog::warn(&format!("New game patch {version}: asking whether stashes were wiped"));
                        self.emit(CoreEvent::InventoryChanged);
                    }
                }
            }
            LogEvent::Shop(shop) => {
                self.shop_to_stash(&shop);
                if !is_recent(&shop.at, 120) {
                    return;
                }
                let verb = if shop.kind == "buy" { "Bought" } else { "Sold" };
                let qty = match shop.quantity.parse::<f64>() {
                    Ok(q) if q > 1.0 => format!("{q} × "),
                    _ => String::new(),
                };
                let at_shop = if shop.shop.is_empty() { String::new() } else { format!(" at {}", shop.shop) };
                let cached = shop.guid.as_ref().and_then(|g| self.item_names.lock().unwrap().get(g).cloned());
                let item = cached.clone().unwrap_or_else(|| shop.item.clone());
                let desc = format!("{verb} {qty}{item}{at_shop}");
                if cached.is_none() {
                    if let Some(g) = shop.guid.clone() {
                        self.lookup_item_name(g, shop.item.clone(), desc.clone());
                    }
                }
                // If the balance already changed in the last 30s, label that entry.
                let recent = {
                    let l = self.ledger.lock().unwrap();
                    l.entries.last().filter(|t| t.note.is_empty() && is_recent(&t.at, 30)).cloned()
                };
                match recent {
                    Some(mut t) => {
                        t.note = desc;
                        self.ledger.lock().unwrap().annotate(&t.id, &t.note);
                        self.save_ledger();
                        self.emit(CoreEvent::Transaction(t));
                    }
                    None => *self.pending_shop.lock().unwrap() = Some((std::time::Instant::now(), desc)),
                }
            }
            LogEvent::Login { handle } => {
                *self.log_handle.lock().unwrap() = Some(handle);
                // Re-check kills recorded before we knew who you are.
                let mut kills = self.kills.lock().unwrap();
                let updates: Vec<(usize, String)> = kills
                    .iter()
                    .enumerate()
                    .filter(|(_, k)| k.kind == "other" && k.source == "gamelog")
                    .map(|(i, k)| (i, self.classify(&k.killer, &k.victim, &k.damage_type)))
                    .collect();
                for (i, kind) in updates {
                    kills[i].kind = kind;
                }
            }
            LogEvent::Death(d) => {
                let rec = KillRecord {
                    id: new_id(),
                    kind: self.classify(&d.killer, &d.victim, &d.damage_type),
                    killer_npc: is_npc(&d.killer),
                    victim_npc: is_npc(&d.victim),
                    at: d.at,
                    killer: d.killer,
                    victim: d.victim,
                    weapon: d.weapon,
                    damage_type: d.damage_type,
                    zone: d.zone,
                    source: "gamelog".into(),
                    guessed: false,
                };
                self.push_kill(rec);
            }
        }
    }

    fn push_kill(&self, rec: KillRecord) {
        {
            let mut kills = self.kills.lock().unwrap();
            // Game.log is re-read from the start when the app launches.
            if kills.iter().any(|k| k.at == rec.at && k.killer == rec.killer && k.victim == rec.victim) {
                return;
            }
            kills.push(rec.clone());
            if kills.len() > MAX_KILLS {
                let extra = kills.len() - MAX_KILLS;
                kills.drain(..extra);
            }
            let _ = self.hist().save(KILLS, &*kills);
        }
        self.emit(CoreEvent::Kill(rec));
    }

    fn save_ledger(&self) {
        let _ = self.hist().save(LEDGER, &*self.ledger.lock().unwrap());
    }

    // --- API used by the UI ---------------------------------------------------

    /// Zip up logs, settings (token removed), a summary and the end of
    /// Game.log onto the Desktop. Returns the zip's path.
    pub fn export_diagnostics(&self, app_version: &str) -> Result<std::path::PathBuf> {
        let settings = self.settings();
        let mut sj = serde_json::to_value(&settings)?;
        if !settings.uex_token.trim().is_empty() {
            sj["uex_token"] = json!("(removed)");
        }
        let st = self.stash.lock().unwrap().clone();
        let gv = self.game_version.lock().unwrap().clone();
        let summary = json!({
            "statuses": *self.statuses.lock().unwrap(),
            "snapshot": self.snapshot.lock().unwrap().clone(),
            "handle": self.handle(),
            "gear": self.gear(),
            "kills": self.kills.lock().unwrap().len(),
            "transactions": self.ledger.lock().unwrap().entries.len(),
            "stash": {
                "inventories": st.inventories.iter().map(|(k, i)| json!({"key": k, "kind": i.kind, "items": i.items.len(), "manual": i.manual.len(), "game_count": i.game_count})).collect::<Vec<_>>(),
                "location_codes": st.location_codes,
                "history": st.history.len(),
                "game_version": st.game_version,
                "pending_version": st.pending_version,
            },
            "schema_ready": self.schema_path().exists(),
            "game_branch": gv.1,
            "game_build": gv.2,
        });
        let dir = dirs::desktop_dir()
            .or_else(crate::updater::downloads_dir)
            .unwrap_or_else(|| self.store.dir().to_path_buf());
        let out = dir.join(format!("bastion-diagnostics-{}.zip", chrono::Local::now().format("%Y%m%d-%H%M")));
        let path = crate::diagnostics::export(
            &crate::diagnostics::Inputs {
                data_dir: self.store.dir(),
                game_log: self.game_log(),
                app_version: app_version.into(),
                game_version: gv.0,
                settings_json: sj,
                summary,
            },
            &out,
        )?;
        applog::info(&format!("Diagnostics exported to {}", path.display()));
        Ok(path)
    }

    pub fn logs_dir(&self) -> std::path::PathBuf {
        self.store.dir().join("logs")
    }

    pub fn settings(&self) -> Settings {
        self.settings.read().unwrap().clone()
    }

    /// Switch the theme. Saved straight away; nothing else restarts.
    pub fn set_theme(&self, theme: &str) -> Result<String> {
        let theme = if crate::settings::THEMES.contains(&theme) { theme } else { "default" }.to_string();
        let s = {
            let mut s = self.settings.write().unwrap();
            s.theme = theme.clone();
            s.clone()
        };
        self.store.save(SETTINGS, &s)?;
        self.emit(CoreEvent::ThemeChanged { theme: theme.clone() });
        Ok(theme)
    }

    /// Choose the start-up screen. Saved straight away.
    pub fn set_splash(&self, splash: &str) -> Result<String> {
        let splash = if crate::settings::SPLASHES.contains(&splash) { splash } else { "shield" }.to_string();
        let s = {
            let mut s = self.settings.write().unwrap();
            s.splash = splash.clone();
            s.clone()
        };
        self.store.save(SETTINGS, &s)?;
        Ok(splash)
    }

    /// The first-start welcome is done (so it doesn't show again).
    pub fn finish_welcome(&self) -> Result<()> {
        let s = {
            let mut s = self.settings.write().unwrap();
            s.welcome_done = true;
            s.clone()
        };
        self.store.save(SETTINGS, &s)?;
        Ok(())
    }

    pub fn save_settings(self: &Arc<Self>, s: Settings) -> Result<()> {
        self.store.save(SETTINGS, &s)?;
        applog::info("Settings saved");
        *self.settings.write().unwrap() = s;
        self.start_services();
        Ok(())
    }

    /// The installed game version (from Game.log) and which install it is
    /// (LIVE, PTU, EPTU or TECH-PREVIEW, from the Game.log folder name).
    pub fn game_info(&self) -> Value {
        let gv = self.game_version.lock().unwrap().clone();
        let version = if gv.0.is_empty() { self.stash.lock().unwrap().game_version.clone().unwrap_or_default() } else { gv.0 };
        json!({
            "version": version,
            "patch": patch_from_branch(&gv.1),
            "branch": gv.1,
            "build": gv.2,
            "channel": self.channel(),
        })
    }

    pub fn state(&self) -> Value {
        let ledger = self.ledger.lock().unwrap();
        let snap = self.snapshot.lock().unwrap().clone();
        let session_net = match (ledger.session_start, snap.uec_balance) {
            (Some(a), Some(b)) => Some(b - a),
            _ => None,
        };
        json!({
            "snapshot": snap,
            "statuses": *self.statuses.lock().unwrap(),
            "handle": self.handle(),
            "session_net": session_net,
            "session": *self.session.lock().unwrap(),
            "org_name": self.settings.read().unwrap().org_name,
            "schema_ready": self.schema_path().exists(),
            "gear": self.gear(),
            "game": self.game_info(),
            "game_version_set": self.settings.read().unwrap().game_version,
            "theme": self.settings.read().unwrap().theme,
            "splash": self.settings.read().unwrap().splash,
            "welcome_done": self.settings.read().unwrap().welcome_done,
            "edition": self.edition(),
            "admin_allowed": self.admin_allowed(),
            "admin_mode": self.settings.read().unwrap().admin_mode,
            "admin_ask": self.settings.read().unwrap().admin_ask,
            "channel": self.channel(),
            "channel_mode": self.settings.read().unwrap().channel_mode,
            "installs": self.installs.lock().unwrap().iter().map(|i| json!({
                "channel": i.channel, "dir": i.dir,
                "playing": crate::channels::active(std::slice::from_ref(i), std::time::SystemTime::now()).is_some(),
            })).collect::<Vec<_>>(),
            "history_channels": self.channels_with_history(),
        })
    }

    pub fn raw_telemetry(&self) -> Value {
        self.raw.lock().unwrap().clone()
    }

    pub fn kills(&self) -> Vec<KillRecord> {
        self.kills.lock().unwrap().clone()
    }

    pub fn clear_kills(&self) -> Result<()> {
        let mut k = self.kills.lock().unwrap();
        k.clear();
        self.hist().save(KILLS, &*k)
    }

    pub fn transactions(&self) -> Vec<Transaction> {
        self.ledger.lock().unwrap().entries.clone()
    }

    pub fn annotate_transaction(&self, id: &str, note: &str) -> Result<()> {
        if !self.ledger.lock().unwrap().annotate(id, note) {
            return Err(anyhow!("Transaction not found"));
        }
        self.save_ledger();
        Ok(())
    }

    pub fn clear_transactions(&self) {
        self.ledger.lock().unwrap().entries.clear();
        self.save_ledger();
    }

    /// Your fleet, with a wiki picture address on each ship we have one for.
    pub fn fleet(self: &Arc<Self>) -> Value {
        let mut v = serde_json::to_value(&*self.fleet.lock().unwrap()).unwrap_or(Value::Null);
        let mut missing = Vec::new();
        for list in ["owned", "seen"] {
            if let Some(a) = v.get_mut(list).and_then(|a| a.as_array_mut()) {
                for s in a {
                    let name = s.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string();
                    let img = self.names.ship_image(&name);
                    if img.is_empty() {
                        missing.push(name);
                    }
                    s["image"] = Value::String(img);
                }
            }
        }
        self.lookup_ships(missing);
        v
    }

    /// Ask the wiki for pictures of these ships (one at a time, gently).
    pub fn lookup_ships(self: &Arc<Self>, mut names: Vec<String>) {
        let Ok(rt) = tokio::runtime::Handle::try_current() else { return };
        names.sort();
        names.dedup();
        names.retain(|n| self.names.needs_ship_lookup(n));
        if names.is_empty() {
            return;
        }
        let me = Arc::clone(self);
        rt.spawn(async move {
            let mut any = false;
            for n in names {
                any |= me.names.lookup_ship(&n).await;
                tokio::time::sleep(Duration::from_millis(400)).await;
            }
            if any {
                me.emit(CoreEvent::FleetChanged);
            }
        });
    }

    /// Picture address of a ship by name, looking it up first if needed ("" if none).
    pub async fn ship_image(&self, name: &str) -> String {
        let img = self.names.ship_image(name);
        if !img.is_empty() || !self.names.needs_ship_lookup(name) {
            return img;
        }
        self.names.lookup_ship(name).await;
        self.names.ship_image(name)
    }

    /// Picture address of a market item by its game id (from UEX), looking it up if needed.
    pub async fn item_image_by_uuid(&self, uuid: &str) -> String {
        let key = format!("uuid:{}", uuid.trim());
        if uuid.trim().is_empty() {
            return String::new();
        }
        if self.names.needs_lookup(&key) {
            let item = self.names.fetch_uuid_item(uuid).await;
            if let Some(found) = item {
                self.names.remember(&key, found);
            }
        }
        self.names.image(&key)
    }

    /// Picture, stats and details of an item by its game id, for the Database page.
    /// Search the saved item catalog by name (for Ctrl K search).
    pub fn search_items(&self, query: &str, limit: usize) -> Value {
        Value::Array(self.names.search(query, limit.clamp(1, 50)))
    }

    pub async fn item_info(&self, uuid: &str) -> Value {
        let image = self.item_image_by_uuid(uuid).await;
        let key = format!("uuid:{}", uuid.trim());
        serde_json::json!({"image": image, "info": self.names.info(&key)})
    }

    /// Download the wiki's weapon and armor list in pages (stats and picture
    /// addresses), so the Database doesn't look each item up one by one.
    /// Runs in the background a few seconds after start; refreshes when the
    /// game version changes or the list is a week old.
    // ---- Cargo grids ----

    /// The handle the game reported (Game.log login or telemetry), never the
    /// one typed in Settings.
    fn game_handle(&self) -> Option<String> {
        self.snapshot.lock().unwrap().player_name.clone().or_else(|| self.log_handle.lock().unwrap().clone())
    }

    /// The admin (the layout builder) is only the game-reported GameplayPatriot.
    /// Remembered once seen, and dropped if anyone else logs in on this PC.
    // ----------------------------------------------------------------------
    // Installs (LIVE, PTU, …): follow the one being played, keep each one's
    // history apart. LIVE's history stays in the data folder.
    // ----------------------------------------------------------------------
    fn hist(&self) -> Store {
        self.hist.read().unwrap().clone()
    }

    pub fn channel(&self) -> String {
        self.channel.read().unwrap().clone()
    }

    fn install_dir(&self, channel: &str) -> Option<PathBuf> {
        self.installs.lock().unwrap().iter().find(|i| i.channel == channel).map(|i| i.dir.clone())
    }

    /// The folder of the install being followed (falls back to the game folder setting).
    pub fn game_dir(&self) -> PathBuf {
        self.install_dir(&self.channel()).unwrap_or_else(|| PathBuf::from(self.settings.read().unwrap().sc_path.trim()))
    }

    /// The Game.log being read: a custom one from Settings, else the followed install's.
    pub fn game_log(&self) -> PathBuf {
        let s = self.settings.read().unwrap();
        if !s.game_log_path.trim().is_empty() {
            return PathBuf::from(s.game_log_path.trim());
        }
        drop(s);
        self.game_dir().join("Game.log")
    }

    /// Look for installs again (cheap: a folder listing and a few file dates).
    pub fn refresh_installs(&self) -> Vec<crate::channels::Install> {
        let sc = self.settings.read().unwrap().sc_path.clone();
        let found = crate::channels::detect(std::path::Path::new(sc.trim()));
        *self.installs.lock().unwrap() = found.clone();
        found
    }

    /// The install that should be followed now, given the setting.
    fn wanted_channel(&self) -> String {
        let installs = self.refresh_installs();
        let mode = self.settings.read().unwrap().channel_mode.clone();
        if mode != "auto" && installs.iter().any(|i| i.channel == mode) {
            return mode;
        }
        // Auto: switch when another install's Game.log is being written; otherwise stay.
        crate::channels::active(&installs, std::time::SystemTime::now()).unwrap_or_else(|| self.channel())
    }

    /// Follow another install: save this one's history, load the other's,
    /// forget what was live (location, session, gear) and reread its Game.log.
    pub fn switch_channel(self: &Arc<Self>, channel: &str) -> Result<()> {
        if channel == self.channel() {
            return Ok(());
        }
        let new_hist = history_store(&self.store, channel)?;
        {
            let old = self.hist();
            let _ = old.save(LEDGER, &*self.ledger.lock().unwrap());
            let _ = old.save(KILLS, &*self.kills.lock().unwrap());
            let _ = old.save(STASH, &*self.stash.lock().unwrap());
        }
        *self.ledger.lock().unwrap() = new_hist.load(LEDGER);
        *self.kills.lock().unwrap() = new_hist.load(KILLS);
        *self.stash.lock().unwrap() = new_hist.load(STASH);
        *self.hist.write().unwrap() = new_hist;
        let from = std::mem::replace(&mut *self.channel.write().unwrap(), channel.to_string());
        *self.log_loc.lock().unwrap() = LogLocation::default();
        *self.session.lock().unwrap() = SessionInfo::default();
        self.gear.lock().unwrap().clear();
        *self.game_version.lock().unwrap() = Default::default();
        *self.log_handle.lock().unwrap() = None;
        applog::info(&format!("Now following {channel} (was {from})"));
        self.start_services();
        self.emit(CoreEvent::ChannelChanged { channel: channel.to_string(), from });
        self.emit(CoreEvent::Resync);
        Ok(())
    }

    /// Check every few seconds which install to follow. Runs for the app's life.
    pub fn start_channel_watch(self: &Arc<Self>) {
        let me = Arc::clone(self);
        let Ok(rt) = tokio::runtime::Handle::try_current() else { return };
        rt.spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                let want = me.wanted_channel();
                if want != me.channel() {
                    if let Err(e) = me.switch_channel(&want) {
                        applog::info(&format!("Couldn't switch to {want}: {e:#}"));
                    }
                }
            }
        });
    }

    /// "auto" or a channel: saved, and followed straight away.
    pub fn set_channel_mode(self: &Arc<Self>, mode: &str) -> Result<String> {
        let mode = if mode == "auto" || crate::channels::CHANNELS.contains(&mode) { mode } else { "auto" }.to_string();
        let s = {
            let mut s = self.settings.write().unwrap();
            s.channel_mode = mode.clone();
            s.clone()
        };
        self.store.save(SETTINGS, &s)?;
        let want = self.wanted_channel();
        self.switch_channel(&want)?;
        Ok(mode)
    }

    /// Another install's history, read from its files (for looking it up
    /// while following a different one).
    fn history_of(&self, channel: &str) -> Option<Store> {
        if channel == self.channel() {
            return None;
        }
        let dir = if channel == "LIVE" { self.store.dir().to_path_buf() } else { self.store.dir().join("channels").join(channel) };
        dir.is_dir().then(|| Store::new(dir).ok()).flatten()
    }

    pub fn transactions_of(&self, channel: Option<&str>) -> Vec<Transaction> {
        match channel.and_then(|c| self.history_of(c)) {
            Some(st) => st.load::<Ledger>(LEDGER).entries,
            None if channel.map_or(true, |c| c == self.channel()) => self.transactions(),
            None => Vec::new(),
        }
    }

    pub fn kills_of(&self, channel: Option<&str>) -> Vec<KillRecord> {
        match channel.and_then(|c| self.history_of(c)) {
            Some(st) => st.load(KILLS),
            None if channel.map_or(true, |c| c == self.channel()) => self.kills(),
            None => Vec::new(),
        }
    }

    /// Installs with any saved history (LIVE always).
    pub fn channels_with_history(&self) -> Vec<String> {
        let mut out = vec!["LIVE".to_string()];
        for c in crate::channels::CHANNELS.iter().skip(1) {
            let d = self.store.dir().join("channels").join(c);
            if d.join(LEDGER).exists() || d.join(KILLS).exists() || *c == self.channel() {
                out.push(c.to_string());
            }
        }
        out
    }

    /// What the app shows: "admin" (admin tools, Social Tools preview) or
    /// "public" (what everyone else sees). One app for everyone: admin only
    /// when the org admin is logged in and has admin mode on.
    pub fn edition(&self) -> &'static str {
        if self.is_admin() { "admin" } else { "public" }
    }

    pub fn is_public(&self) -> bool {
        !self.is_admin()
    }

    pub fn is_admin(&self) -> bool {
        self.admin_allowed() && self.settings.read().unwrap().admin_mode
    }

    /// Turn admin mode on or off (the org admin only).
    pub fn set_admin_mode(&self, on: bool) -> Result<()> {
        if !self.admin_allowed() {
            anyhow::bail!("Admin mode is only for the org admin");
        }
        let s = {
            let mut s = self.settings.write().unwrap();
            s.admin_mode = on;
            s.clone()
        };
        self.store.save(SETTINGS, &s)?;
        applog::info(if on { "Admin mode on" } else { "Admin mode off (public view)" });
        self.emit(CoreEvent::Resync);
        Ok(())
    }

    /// Ask which mode to use at start-up, or always use the last one.
    pub fn set_admin_ask(&self, on: bool) -> Result<()> {
        let s = {
            let mut s = self.settings.write().unwrap();
            s.admin_ask = on;
            s.clone()
        };
        self.store.save(SETTINGS, &s)?;
        Ok(())
    }

    /// Should the start-up screen ask "Admin or Public view?"
    pub fn ask_admin_mode(&self) -> bool {
        self.admin_allowed() && self.settings.read().unwrap().admin_ask
    }

    /// May this PC switch to admin mode? Only when the game itself (Game.log
    /// login or telemetry) says GameplayPatriot is playing; a handle typed in
    /// Settings doesn't count. Remembered once seen, so it works before the
    /// game starts, and dropped as soon as anyone else logs in here.
    /// Game.log is a plain file, so this hides the switch, it doesn't lock it:
    /// once sign-in exists, the account decides instead.
    pub fn admin_allowed(&self) -> bool {
        let flag = self.store.path("admin_seen");
        match self.game_handle() {
            Some(h) if crate::cargo::is_admin(Some(&h)) => {
                let _ = std::fs::write(&flag, "1");
                true
            }
            Some(_) => {
                let _ = std::fs::remove_file(&flag);
                false
            }
            None => flag.exists(),
        }
    }

    pub fn cargo_layouts(&self) -> Value {
        json!({ "admin": self.is_admin(), "layouts": self.cargo.layouts(self.is_admin()) })
    }

    pub async fn cargo_ship(&self, name: &str) -> anyhow::Result<Value> {
        let admin = self.is_admin();
        let mut v = self.cargo.ship(name, admin).await?;
        v["admin"] = json!(admin);
        Ok(v)
    }

    pub fn cargo_save_layout(&self, ship: &str, layout: &Value) -> anyhow::Result<Value> {
        if !self.is_admin() {
            anyhow::bail!("Only the admin can edit cargo layouts");
        }
        self.cargo.save_layout(ship, layout)
    }

    pub fn cargo_delete_layout(&self, ship: &str) -> anyhow::Result<()> {
        if !self.is_admin() {
            anyhow::bail!("Only the admin can edit cargo layouts");
        }
        self.cargo.delete_layout(ship)
    }

    /// Write every layout to one file on the Desktop, to be built into the app.
    pub fn cargo_export(&self) -> anyhow::Result<std::path::PathBuf> {
        if !self.is_admin() {
            anyhow::bail!("Only the admin can export cargo layouts");
        }
        let dir = dirs::desktop_dir().or_else(crate::updater::downloads_dir).unwrap_or_else(|| self.store.dir().to_path_buf());
        let out = dir.join(format!("bastion-cargo-layouts-{}.json", chrono::Local::now().format("%Y%m%d-%H%M")));
        std::fs::write(&out, serde_json::to_string_pretty(&self.cargo.export())?)?;
        applog::info(&format!("Cargo layouts exported to {}", out.display()));
        Ok(out)
    }

    // ---- Crafting blueprints (Star Citizen Wiki) ----

    /// Download the blueprint list in the background when it's missing, a week
    /// old, or the game was updated.
    pub fn start_blueprints(self: &Arc<Self>, force: bool) {
        let Ok(rt) = tokio::runtime::Handle::try_current().or_else(|_| self.rt.lock().unwrap().clone().ok_or(())) else { return };
        if self.names.is_offline() {
            return;
        }
        // Once: pick up blueprints received before Bastion watched for them.
        let flag = self.store.path("blueprints_scanned_v1");
        if !flag.exists() {
            let me = Arc::clone(self);
            rt.spawn_blocking(move || {
                me.scan_blueprint_logs();
                let _ = std::fs::write(&flag, "1");
            });
        }
        let me = Arc::clone(self);
        rt.spawn(async move {
            if !force {
                tokio::time::sleep(Duration::from_secs(20)).await;
            }
            let gv = me.game_version.lock().unwrap().0.clone();
            if !force && !me.blueprints.needs_refresh(&gv) {
                return;
            }
            applog::info("Blueprints: downloading the list from the Star Citizen Wiki");
            match me.blueprints.download(&gv).await {
                Ok(n) => applog::info(&format!("Blueprints: {n} saved")),
                Err(e) => applog::warn(&format!("Blueprints: download failed: {e}")),
            }
            me.emit(CoreEvent::BlueprintsChanged);
        });
    }

    /// Look through Game.log and its backups for blueprints you've received.
    pub fn scan_blueprint_logs(&self) -> Value {
        // Blueprints are a LIVE thing: always scan LIVE's logs.
        let log = self.install_dir("LIVE").map(|d| d.join("Game.log")).unwrap_or_else(|| self.settings.read().unwrap().game_log());
        let r = self.blueprints.scan_logs(&log);
        applog::info(&format!("Blueprints: scanned {} logs, {} new", r["logs"], r["added"].as_array().map(|a| a.len()).unwrap_or(0)));
        self.emit(CoreEvent::BlueprintsChanged);
        r
    }

    pub fn blueprints(&self) -> Value {
        self.blueprints.list()
    }

    pub async fn blueprint_detail(&self, uuid: &str) -> anyhow::Result<Value> {
        self.blueprints.detail(uuid).await
    }

    pub async fn blueprint_item(&self, uuid: &str) -> anyhow::Result<Value> {
        self.blueprints.item(uuid).await
    }

    pub fn set_blueprint_owned(&self, uuid: &str, owned: bool) -> anyhow::Result<()> {
        self.blueprints.set_owned(uuid, owned)
    }

    pub fn start_catalog(self: &Arc<Self>) {
        let Ok(rt) = tokio::runtime::Handle::try_current().or_else(|_| self.rt.lock().unwrap().clone().ok_or(())) else { return };
        if self.names.is_offline() || self.catalog.lock().unwrap().running {
            return;
        }
        let me = Arc::clone(self);
        rt.spawn(async move {
            tokio::time::sleep(Duration::from_secs(8)).await;
            let gv = me.game_version.lock().unwrap().0.clone();
            let saved: CatalogState = me.store.load(CATALOG);
            let age = chrono::Utc::now().timestamp() - saved.fetched_at;
            if saved.fetched_at > 0 && age < 7 * 86400 && (gv.is_empty() || gv == saved.game_version) {
                *me.catalog.lock().unwrap() = CatalogState { running: false, ..saved };
                return;
            }
            me.catalog.lock().unwrap().running = true;
            applog::info("Wiki catalog: downloading weapon and armor list");
            let mut total = 0usize;
            let mut failed = false;
            for ty in me.names.catalog_types().await {
                let mut page = 1;
                loop {
                    match me.names.catalog_page(&ty, page).await {
                        Ok((items, last)) => {
                            total += items.len();
                            me.names.remember_many(items);
                            me.catalog.lock().unwrap().items = total;
                            if page >= last || page >= 200 {
                                break;
                            }
                            page += 1;
                        }
                        Err(e) => {
                            applog::warn(&format!("Wiki catalog: {ty} page {page} failed: {e}"));
                            failed = true;
                            break;
                        }
                    }
                    tokio::time::sleep(Duration::from_millis(700)).await; // be gentle with the wiki
                }
            }
            let st = CatalogState {
                game_version: gv,
                fetched_at: if failed { 0 } else { chrono::Utc::now().timestamp() },
                items: total,
                running: false,
            };
            let _ = me.store.save(CATALOG, &st);
            *me.catalog.lock().unwrap() = st;
            applog::info(&format!("Wiki catalog: {total} entries saved{}", if failed { " (some pages failed; will retry next start)" } else { "" }));
            me.emit_gear();
        });
    }

    pub fn catalog_status(&self) -> Value {
        let c = self.catalog.lock().unwrap().clone();
        serde_json::json!({"running": c.running, "items": c.items, "fetched_at": c.fetched_at, "cached": self.names.cached_count()})
    }

    /// Make sure a wiki picture is on disk; returns its file name.
    pub async fn picture_file(&self, url: &str) -> Option<String> {
        self.images.ensure(url).await
    }

    /// A saved picture by file name, for the window's picture addresses.
    pub fn saved_picture(&self, name: &str) -> Option<(Vec<u8>, &'static str)> {
        self.images.read_saved(name)
    }

    /// Refinery jobs you're tracking (newest first).
    pub fn refinery_jobs(&self) -> Value {
        let jobs: Vec<Value> = self.store.load(REFINERY_JOBS);
        Value::Array(jobs)
    }

    /// Start tracking a refinery job. The window sends what it knows (station,
    /// method, materials, minutes); an id and the start time are added here.
    pub fn add_refinery_job(&self, mut job: Value) -> Result<Value> {
        let mut jobs: Vec<Value> = self.store.load(REFINERY_JOBS);
        if let Value::Object(o) = &mut job {
            o.insert("id".into(), Value::String(crate::store::new_id()));
            o.insert("started_at".into(), Value::from(chrono::Utc::now().timestamp()));
        } else {
            return Err(anyhow!("Bad job"));
        }
        jobs.insert(0, job.clone());
        jobs.truncate(50);
        self.store.save(REFINERY_JOBS, &jobs)?;
        applog::info(&format!("Tracking refinery job: {}", job.get("summary").and_then(|s| s.as_str()).unwrap_or("")));
        Ok(job)
    }

    pub fn remove_refinery_job(&self, id: &str) -> Result<()> {
        let mut jobs: Vec<Value> = self.store.load(REFINERY_JOBS);
        jobs.retain(|j| j.get("id").and_then(|v| v.as_str()) != Some(id));
        self.store.save(REFINERY_JOBS, &jobs)
    }

    /// Real refinery terminal quotes you've saved (the main data for estimates).
    /// Starts with the quotes from your stream and a full nine-method sweep at
    /// Levski; those are added once, and stay removed if you remove them.
    pub fn refinery_quotes(&self) -> Value {
        let mut all: Vec<Value> = self.store.load(REFINERY_QUOTES);
        let flag = self.store.path("refinery_seeded_v2");
        if !flag.exists() {
            let now = chrono::Utc::now().timestamp();
            let mut seeds = vec![serde_json::json!({
                "id": "seed-stream-1", "method": "Pyrometric Chromalysis", "material": "Construction Material Salvage",
                "id_commodity": null, "terminal": "Levski", "id_terminal": null, "bonus": null, "quality": 0,
                "quantity": 41600, "yield": 6739, "cost": 19967, "minutes": 277,
                "note": "From a stream screenshot (Levski)", "saved_at": now,
            })];
            // Levski, Construction Pieces, quality 0, 800 cSCU, refinery at extreme workload.
            for (m, y, c, min) in [
                ("Dinyx Solventation", 160, 63, 48.0), ("Ferron Exchange", 160, 127, 16.0), ("Pyrometric Chromalysis", 160, 383, 8.0),
                ("Thermonatic Deposition", 136, 63, 12.0), ("Electrostarolysis", 136, 127, 4.0), ("Gaskin Process", 136, 383, 2.0),
                ("Kazen Winnowing", 112, 63, 3.0), ("Cormack Method", 112, 127, 1.0), ("XCR Reaction", 112, 383, 0.5),
            ] {
                seeds.push(serde_json::json!({
                    "id": format!("seed-levski-{}", m.split(' ').next().unwrap_or(m).to_lowercase()),
                    "method": m, "material": "Construction Pieces", "id_commodity": null,
                    "terminal": "Levski", "id_terminal": null, "bonus": 8, "quality": 0,
                    "quantity": 800, "yield": y, "cost": c, "minutes": min,
                    "note": "Levski sweep (refinery at extreme workload)", "saved_at": now,
                }));
            }
            for sd in seeds {
                let id = sd.get("id").cloned();
                if !all.iter().any(|q| q.get("id") == id.as_ref()) {
                    all.push(sd);
                }
            }
            let _ = self.store.save(REFINERY_QUOTES, &all);
            let _ = std::fs::write(&flag, "1");
        }
        // 0.1.39: your Corundum order (Pyrometric, two lots, refinery not shown).
        let cor = self.store.path("refinery_seed_corundum");
        if !cor.exists() {
            if !all.iter().any(|q| q.get("id").and_then(|v| v.as_str()) == Some("seed-corundum-1")) {
                all.push(serde_json::json!({
                    "id": "seed-corundum-1", "method": "Pyrometric Chromalysis", "material": "Corundum (Raw)",
                    "id_commodity": null, "terminal": "HUR-L2", "id_terminal": null, "bonus": null, "quality": null,
                    "quantity": 1377, "yield": 625, "cost": 537, "minutes": 17.0 + 23.0 / 60.0,
                    "note": "Two lots: quality 504 (911 to 414) and 793 (466 to 211); 122 inert not refined",
                    "saved_at": chrono::Utc::now().timestamp(),
                }));
                let _ = self.store.save(REFINERY_QUOTES, &all);
            }
            let _ = std::fs::write(&cor, "1");
        }
        // 0.1.40: the Corundum order was at HUR-L2 (0.1.39 saved it without a refinery).
        let hur = self.store.path("refinery_corundum_hur");
        if !hur.exists() {
            let mut changed = false;
            for q in all.iter_mut() {
                if q.get("id").and_then(|v| v.as_str()) == Some("seed-corundum-1")
                    && q.get("terminal").and_then(|v| v.as_str()).unwrap_or("").is_empty()
                {
                    q["terminal"] = Value::String("HUR-L2".into());
                    q["note"] = Value::String("Two lots: quality 504 (911 to 414) and 793 (466 to 211); 122 inert not refined".into());
                    changed = true;
                }
            }
            if changed {
                let _ = self.store.save(REFINERY_QUOTES, &all);
            }
            let _ = std::fs::write(&hur, "1");
        }
        // 0.1.33: the stream quote was at Levski (it was saved without a refinery).
        let fix = self.store.path("refinery_stream_levski");
        if !fix.exists() {
            let mut changed = false;
            for q in all.iter_mut() {
                if q.get("id").and_then(|v| v.as_str()) == Some("seed-stream-1")
                    && q.get("terminal").and_then(|v| v.as_str()).unwrap_or("").is_empty()
                {
                    q["terminal"] = Value::String("Levski".into());
                    q["note"] = Value::String("From a stream screenshot (Levski)".into());
                    changed = true;
                }
            }
            if changed {
                let _ = self.store.save(REFINERY_QUOTES, &all);
            }
            let _ = std::fs::write(&fix, "1");
        }
        Value::Array(all)
    }

    pub fn add_refinery_quote(&self, mut q: Value) -> Result<Value> {
        let _ = self.refinery_quotes(); // make sure the file (and seed) exists
        let mut all: Vec<Value> = self.store.load(REFINERY_QUOTES);
        let Value::Object(o) = &mut q else { return Err(anyhow!("Bad quote")) };
        for k in ["quantity", "yield", "minutes"] {
            if o.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0) <= 0.0 {
                return Err(anyhow!("Fill in quantity, yield and time"));
            }
        }
        o.insert("id".into(), Value::String(crate::store::new_id()));
        o.insert("saved_at".into(), Value::from(chrono::Utc::now().timestamp()));
        all.insert(0, q.clone());
        self.store.save(REFINERY_QUOTES, &all)?;
        Ok(q)
    }

    pub fn remove_refinery_quote(&self, id: &str) -> Result<()> {
        let mut all: Vec<Value> = self.store.load(REFINERY_QUOTES);
        all.retain(|j| j.get("id").and_then(|v| v.as_str()) != Some(id));
        self.store.save(REFINERY_QUOTES, &all)
    }

    /// Ships you can earn from Wikelo (built-in list from the Star Citizen Wiki).
    pub fn wikelo_ships(&self) -> Value {
        serde_json::from_str(include_str!("../data/wikelo_ships.json")).unwrap_or(Value::Null)
    }

    /// A wiki picture as a `data:` address for the window (downloaded once).
    pub async fn picture(&self, url: &str) -> Option<String> {
        self.images.data_url(url).await
    }

    pub fn pictures_size(&self) -> u64 {
        self.images.size()
    }

    pub fn clear_pictures(&self) -> usize {
        self.images.clear()
    }

    pub fn add_ship(&self, ship: OwnedShip) -> Result<OwnedShip> {
        let mut f = self.fleet.lock().unwrap();
        let s = f.add(ship);
        self.store.save(FLEET, &*f)?;
        Ok(s)
    }

    pub fn remove_ship(&self, id: &str) -> Result<()> {
        let mut f = self.fleet.lock().unwrap();
        f.remove(id);
        self.store.save(FLEET, &*f)
    }

    /// Scan StarCitizen.exe for the telemetry schema, then reconnect.
    pub async fn setup_schema(self: &Arc<Self>) -> Result<schema::ExtractReport> {
        let exe = self.game_dir().join("Bin64").join("StarCitizen.exe");
        let out = self.hist().path(SCHEMA);
        let (tx, rx) = tokio::sync::oneshot::channel();
        std::thread::Builder::new()
            .name("schema-scan".into())
            .stack_size(64 * 1024 * 1024)
            .spawn(move || {
                let r = std::panic::catch_unwind(|| schema::extract_from_exe(&exe, &out))
                    .unwrap_or_else(|_| Err(anyhow!("The scan hit unexpected data in the game file")));
                let _ = tx.send(r);
            })?;
        let report = match rx.await.map_err(|_| anyhow!("The scan stopped unexpectedly")).and_then(|r| r) {
            Ok(r) => {
                applog::info(&format!("Telemetry set up: {} › {} ({} schema files)", r.service, r.method, r.files_saved.len()));
                r
            }
            Err(e) => {
                applog::error(&format!("Telemetry setup failed: {e:#}"));
                return Err(e);
            }
        };
        {
            // Use the freshly extracted schema rather than any override.
            let mut s = self.settings.write().unwrap();
            s.schema_path.clear();
            self.store.save(SETTINGS, &*s)?;
        }
        self.start_services();
        Ok(report)
    }

    pub fn check_update(&self, current_version: &str) -> crate::updater::UpdateCheck {
        let setting = self.settings.read().unwrap().project_path.clone();
        crate::updater::check(current_version, &setting, self.store.dir())
    }

    /// Start update.bat for the given zip. The app should exit right after.
    pub fn launch_update(&self, zip: &str) -> Result<()> {
        applog::info(&format!("Starting update from {zip}"));
        let setting = self.settings.read().unwrap().project_path.clone();
        let dir = crate::updater::find_project_dir(&setting, self.store.dir())
            .ok_or_else(|| anyhow!("Can't find the project folder. Set it under Settings → Updates."))?;
        crate::updater::launch_background(&dir, std::path::Path::new(zip), &self.store.path(UPDATE_STATUS))
    }

    /// Progress of a running update, plus the last lines of its build log.
    pub fn update_status(&self) -> Value {
        let mut v = crate::updater::read_status(&self.store.path(UPDATE_STATUS));
        if let Value::Object(o) = &mut v {
            let tail = crate::updater::log_tail(&Value::Object(o.clone()), 14);
            o.insert("tail".into(), serde_json::json!(tail));
        }
        v
    }

    /// After an update: if it just finished and installed this version, return
    /// what's new (once; the status file is then set aside).
    pub fn finished_update(&self, current: &str) -> Value {
        let path = self.store.path(UPDATE_STATUS);
        let v = crate::updater::read_status(&path);
        let done = v.get("state").and_then(|s| s.as_str()) == Some("done");
        let ver = v.get("version").and_then(|s| s.as_str()).unwrap_or("");
        if !done || (!ver.is_empty() && ver != current) {
            return Value::Null;
        }
        let _ = std::fs::rename(&path, self.store.path("update_status.last.json"));
        let notes: Value = serde_json::from_str(include_str!("../data/whats_new.json")).unwrap_or(Value::Null);
        serde_json::json!({
            "version": current,
            "freed": v.get("freed").cloned().unwrap_or(Value::Null),
            "notes": notes.get(current).cloned().unwrap_or(serde_json::json!([])),
        })
    }

    pub async fn uex(&self, resource: &str, params: Vec<(String, String)>) -> Result<Value> {
        let token = self.settings.read().unwrap().uex_token.clone();
        self.uex.get(resource, &params, &token).await
    }

    /// Turn on the game's telemetry server: the Windows user environment
    /// variable (4.10.x) plus the user.cfg lines used by 5.0+.
    pub fn enable_game_telemetry(&self) -> Vec<String> {
        let mut notes = Vec::new();
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            match std::process::Command::new("setx")
                .args(["GRPC_CLIENT_SERVER_ENABLED", "true"])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
            {
                Ok(o) if o.status.success() => notes.push("Set GRPC_CLIENT_SERVER_ENABLED=true for your Windows account.".into()),
                Ok(o) => notes.push(format!("setx failed: {}", String::from_utf8_lossy(&o.stderr).trim())),
                Err(e) => notes.push(format!("Couldn't run setx: {e}")),
            }
        }
        #[cfg(not(windows))]
        notes.push("Environment variable: only set automatically on Windows.".into());

        // Every install (LIVE, PTU, …) has its own user.cfg.
        let mut dirs: Vec<PathBuf> = self.refresh_installs().into_iter().map(|i| i.dir).collect();
        if dirs.is_empty() {
            dirs.push(PathBuf::from(self.settings.read().unwrap().sc_path.trim()));
        }
        for dir in dirs {
        let cfg = dir.join("user.cfg");
        let existing = std::fs::read_to_string(&cfg).unwrap_or_default();
        let wanted = ["server.game.telemetry.enabled = 1"];
        let missing: Vec<&str> = wanted
            .iter()
            .filter(|l| !existing.lines().any(|x| x.replace(' ', "") == l.replace(' ', "")))
            .copied()
            .collect();
        if missing.is_empty() {
            notes.push("user.cfg already has the telemetry line.".into());
        } else {
            if cfg.exists() {
                let _ = std::fs::copy(&cfg, cfg.with_extension("cfg.bak"));
            }
            let mut text = existing.clone();
            if !text.is_empty() && !text.ends_with('\n') {
                text.push('\n');
            }
            for l in &missing {
                text.push_str(l);
                text.push('\n');
            }
            match std::fs::write(&cfg, text) {
                Ok(()) => notes.push(format!("Added the telemetry line to {}.", cfg.display())),
                Err(e) => notes.push(format!(
                    "Couldn't write {} ({e}). Add \"server.game.telemetry.enabled = 1\" to it yourself.",
                    cfg.display()
                )),
            }
        }
        }
        notes.push("Now fully quit the RSI Launcher (including the tray icon) and start it again.".into());
        notes
    }
}

/// "sc-alpha-4.10.0" -> "4.10.0"
pub fn patch_from_branch(branch: &str) -> String {
    let b = branch.trim();
    let start = b.find(|c: char| c.is_ascii_digit()).unwrap_or(b.len());
    let v: String = b[start..].chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
    v.trim_end_matches('.').to_string()
}

/// Which install the Game.log belongs to: ...\StarCitizen\LIVE\Game.log -> "LIVE".
pub fn channel_from_path(log: &std::path::Path) -> String {
    for part in log.ancestors().skip(1).take(3) {
        if let Some(name) = part.file_name().and_then(|n| n.to_str()) {
            let up = name.to_ascii_uppercase();
            if ["LIVE", "PTU", "EPTU", "TECH-PREVIEW", "HOTFIX"].contains(&up.as_str()) {
                return up;
            }
        }
    }
    String::new()
}

#[cfg(test)]
mod game_version_tests {
    use super::*;
    #[test]
    fn branch_and_channel() {
        assert_eq!(patch_from_branch("sc-alpha-4.10.0"), "4.10.0");
        assert_eq!(patch_from_branch("sc-alpha-4.1"), "4.1");
        assert_eq!(patch_from_branch(""), "");
        assert_eq!(channel_from_path(std::path::Path::new("C:/Games/StarCitizen/PTU/Game.log")), "PTU");
        assert_eq!(channel_from_path(std::path::Path::new("D:/RSI/StarCitizen/live/Game.log")), "LIVE");
        assert_eq!(channel_from_path(std::path::Path::new("D:/logs/Game.log")), "");
    }
}


#[cfg(test)]
mod session_tests {
    use super::*;

    #[test]
    fn only_the_admin_can_switch_admin_mode() {
        let dir = tempfile::tempdir().unwrap();
        let e = Engine::new(dir.path(), |_| {}).unwrap();
        // Anyone else: public, and no switch.
        assert!(!e.admin_allowed());
        assert_eq!(e.state()["edition"], "public");
        assert_eq!(e.state()["admin_allowed"], false);
        assert!(e.set_admin_mode(true).is_err());
        // The admin (seen in Game.log before): admin, and can switch to the public view and back.
        std::fs::write(dir.path().join("admin_seen"), "1").unwrap();
        assert!(e.is_admin());
        e.set_admin_mode(false).unwrap();
        assert!(!e.is_admin() && e.is_public());
        assert_eq!(e.state()["edition"], "public");
        assert_eq!(e.state()["admin_allowed"], true);
        e.set_admin_mode(true).unwrap();
        assert_eq!(e.state()["edition"], "admin");
        // Asked at start-up until "Always use this".
        assert!(e.ask_admin_mode());
        e.set_admin_ask(false).unwrap();
        assert!(!e.ask_admin_mode());
        // Someone else logs in on this PC: back to public, switch gone.
        *e.log_handle.lock().unwrap() = Some("SomeoneElse".into());
        assert!(!e.admin_allowed() && !e.is_admin());
    }

    #[test]
    fn follows_the_install_being_played_and_keeps_history_apart() {
        let game = tempfile::tempdir().unwrap();
        let live = game.path().join("StarCitizen").join("LIVE");
        let ptu = game.path().join("StarCitizen").join("PTU");
        for d in [&live, &ptu] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(live.join("Game.log"), "").unwrap();
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
        std::fs::File::options().write(true).open(live.join("Game.log")).unwrap().set_modified(old).unwrap();
        std::fs::write(ptu.join("Game.log"), "").unwrap(); // just written: being played

        let data = tempfile::tempdir().unwrap();
        let mut s = Settings::default();
        s.sc_path = live.display().to_string();
        std::fs::write(data.path().join("settings.json"), serde_json::to_string(&s).unwrap()).unwrap();
        let tx = |d: i64| json!({"id": format!("t{d}"), "at": "2026-12-13T10:00:00Z", "delta": d, "balance": 1000 + d, "location": "", "vehicle": null, "note": ""});
        std::fs::write(data.path().join("ledger.json"), json!({"entries": [tx(50)], "last_balance": 1050}).to_string()).unwrap();

        let e = Engine::new(data.path(), |_| {}).unwrap();
        assert_eq!(e.channel(), "PTU", "starts on the install being played");
        assert_eq!(e.state()["channel"], "PTU");
        assert_eq!(e.game_log(), ptu.join("Game.log"));
        assert!(e.transactions().is_empty(), "PTU has its own (empty) history");
        assert_eq!(e.transactions_of(Some("LIVE")).len(), 1, "LIVE's can still be looked up");
        assert_eq!(e.state()["installs"].as_array().unwrap().len(), 2);

        e.switch_channel("LIVE").unwrap();
        assert_eq!(e.channel(), "LIVE");
        assert_eq!(e.transactions().len(), 1);
        assert_eq!(e.game_log(), live.join("Game.log"));
        // PTU history lives in its own folder; LIVE's stays where it was.
        assert!(data.path().join("channels").join("PTU").join("ledger.json").exists());
        assert!(data.path().join("ledger.json").exists());
        assert_eq!(e.channels_with_history(), vec!["LIVE", "PTU"]);

        // Pinned to LIVE in Settings: stays on LIVE although PTU is being played.
        e.set_channel_mode("LIVE").unwrap();
        assert_eq!(e.channel(), "LIVE");
        assert_eq!(e.set_channel_mode("nonsense").unwrap(), "auto");
    }

    #[test]
    fn splash_choice_and_welcome() {
        let dir = tempfile::tempdir().unwrap();
        let e = Engine::new(dir.path(), |_| {}).unwrap();
        assert_eq!(e.state()["splash"], "shield");
        assert_eq!(e.state()["welcome_done"], false);
        assert_eq!(e.set_splash("boot").unwrap(), "boot");
        assert_eq!(e.set_splash("nonsense").unwrap(), "shield");
        e.set_splash("off").unwrap();
        e.finish_welcome().unwrap();
        // Saved: a fresh engine on the same folder sees both.
        let e2 = Engine::new(dir.path(), |_| {}).unwrap();
        assert_eq!((e2.state()["splash"].as_str(), e2.state()["welcome_done"].as_bool()), (Some("off"), Some(true)));
    }

    #[test]
    fn theme_falls_back_to_default() {
        assert!(crate::settings::THEMES.contains(&"teal"));
        assert_eq!(Settings::default().theme, "default");
        let s: Settings = serde_json::from_str(r#"{"handle": "x"}"#).unwrap();
        assert_eq!(s.theme, "default"); // older settings files get the default
    }

    #[test]
    fn session_tracks_start_places_and_blueprints() {
        let mut se = SessionInfo::default();
        se.seen("");
        assert!(se.started_at.is_none());
        se.visit("2026-12-12T13:31:00Z", Some(&"Port Tressler".to_string()));
        se.visit("2026-12-12T13:40:00Z", Some(&"Lorville".to_string()));
        se.visit("2026-12-12T13:50:00Z", Some(&"Port Tressler".to_string()));
        se.visit("2026-12-12T13:55:00Z", None);
        assert_eq!(se.started_at.as_deref(), Some("2026-12-12T13:31:00Z"));
        assert_eq!(se.places, vec!["Port Tressler", "Lorville"]);
        let v = serde_json::to_value(&se).unwrap();
        assert_eq!(v["places"][1], "Lorville");
        assert!(v["blueprints"].as_array().unwrap().is_empty());
    }
}
