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
/// How long after "Contract Complete" a rise in your balance counts as its reward.
const MISSION_PAY_SECS: Duration = Duration::from_secs(180);
const STASH: &str = "stash.json";
const SCHEMA: &str = "telemetry.protoset";
/// StarCitizen.exe's size and time when the schema was read from it.
const SCHEMA_STAMP: &str = "telemetry.protoset.stamp";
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
    /// First and latest timestamp in Game.log (the session runs between them).
    started_at: Option<String>,
    last_at: Option<String>,
    /// The game said it quit.
    ended: bool,
    places: Vec<String>,
    blueprints: Vec<String>,
    /// Saved to play time since the game last stopped.
    #[serde(skip)]
    recorded: bool,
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

/// Deaths since 4.4, pieced together from Game.log (it no longer logs kills):
/// a "downed" notice and the respawn after it, the eject from a destroyed
/// ship, and ship destruction lines (which name owners by game ID).
#[derive(Debug, Default)]
struct DeathTrack {
    /// Your character's game IDs (one per account; kept in case it changes).
    my_ids: std::collections::HashSet<String>,
    /// Time of a "downed" notice not yet followed by a respawn.
    pending_down: Option<String>,
    /// That "downed" came at full health (telemetry): a backspace, not a death.
    down_at_full_health: bool,
    last_spawn: Option<String>,
    last_eject: Option<String>,
    /// Recent ship destruction lines: (time, ship ID, killer, reason).
    recent_ships: std::collections::VecDeque<(String, String, String, String)>,
}

fn log_time(s: &str) -> Option<chrono::DateTime<chrono::Utc>> {
    chrono::DateTime::parse_from_rfc3339(s).ok().map(|d| d.with_timezone(&chrono::Utc))
}
/// Seconds from `a` to `b` (positive when `b` is later).
fn secs_between(a: &str, b: &str) -> Option<i64> {
    Some((log_time(b)? - log_time(a)?).num_seconds())
}
/// How long a downed player can wait before respawning (longer: they were revived).
const DOWN_TO_RESPAWN_SECS: i64 = 600;

/// Where an install's history is kept: the data folder for LIVE (as before),
/// channels/<CHANNEL> for the others.
const TOUCH_LAYOUTS: &str = "touch_layouts.json";

fn game_action_error(e: &anyhow::Error) -> String {
    let s = format!("{e:#}");
    if s.contains("Unauthenticated") || s.contains("UNAUTHENTICATED") {
        "The game didn't accept the telemetry passphrase: check it in Settings › Telemetry".into()
    } else if s.contains("tcp connect") || s.contains("Unavailable") || s.contains("transport") {
        "Can't reach the game: is Star Citizen running with telemetry on?".into()
    } else if s.contains("Unimplemented") || s.contains("UNIMPLEMENTED") {
        "This version of the game doesn't offer game actions yet".into()
    } else {
        s
    }
}

fn history_store(store: &Store, channel: &str, alt: Option<&str>) -> Result<Store> {
    let base = if channel == "LIVE" { store.clone() } else { Store::new(store.dir().join("channels").join(channel))? };
    match alt {
        Some(a) => Store::new(base.dir().join("accounts").join(account_key(a))),
        None => Ok(base),
    }
}

/// Game.log events that go into an account's history (money, kills, inventory,
/// ships, blueprints, contracts), as opposed to where you are and the session.
fn records_history(ev: &LogEvent) -> bool {
    use LogEvent as L;
    matches!(ev,
        L::Death(_) | L::Shop(_) | L::Attach { .. } | L::Detach { .. } | L::WornContainer { .. }
        | L::InvRequest(_) | L::InvAmount { .. } | L::InvStoreCount { .. } | L::InvDone { .. } | L::InvQuery { .. }
        | L::BlueprintReceived { .. } | L::NamedNotice { .. } | L::Downed { .. } | L::Spawned { .. } | L::Ejected { .. }
        | L::ShipDestroyed(_) | L::ShipDestroyedShort { .. } | L::Respawn { .. } | L::ShipTerminal { .. } | L::ShipSpawned { .. }
        | L::ContractAccepted { .. } | L::ContractNotice { .. } | L::ContractEnded { .. } | L::ContractComplete { .. })
}

/// An RSI handle as a folder name: "Capt_Kai-2" -> "capt_kai-2".
pub fn account_key(handle: &str) -> String {
    handle.trim().to_lowercase().chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').collect()
}

/// Your account's own store, not tied to an install: the main account's is the
/// data folder (as before alts existed), an alt's is `accounts/<handle>/`.
fn account_store(store: &Store, alt: Option<&str>) -> Store {
    match alt {
        Some(a) => Store::new(store.dir().join("accounts").join(account_key(a))).unwrap_or_else(|_| store.clone()),
        None => store.clone(),
    }
}

/// The alt account being shown, if any: `account` names one of `alt_handles`
/// and isn't the main handle.
fn active_alt(s: &Settings) -> Option<String> {
    let a = s.account.trim();
    if a.is_empty() || a.eq_ignore_ascii_case(s.handle.trim()) {
        return None;
    }
    s.alt_handles.iter().find(|h| h.trim().eq_ignore_ascii_case(a)).map(|h| h.trim().to_string())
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
const PAUSED_DETAIL: &str = "Paused by Bastion while Star Citizen has telemetry off";

fn is_recent(at: &str, secs: i64) -> bool {
    chrono::DateTime::parse_from_rfc3339(at)
        .map(|t| (chrono::Utc::now() - t.with_timezone(&chrono::Utc)).num_seconds().abs() <= secs)
        .unwrap_or(false)
}

type Sink = Box<dyn Fn(CoreEvent) + Send + Sync>;

const CATALOG: &str = "wiki_catalog.json";
const UPDATE_STATUS: &str = "update_status.json";
/// The last version whose "what's new" was shown.
const NOTES_SEEN: &str = "notes_seen.txt";
const REFINERY_JOBS: &str = "refinery_jobs.json";
/// Your own countdown timers (Tools › Timers).
const TIMERS: &str = "timers.json";
/// Your own counters (Tools › Counters).
const COUNTERS: &str = "counters.json";
/// Servers (shards) you've joined, from Game.log (Session › Server history).
const SHARDS: &str = "shards.json";
/// RS scanning: signatures from the wiki, and the scans you made.
const RS_TABLE: &str = "rs_signatures.json";
const RS_LOG: &str = "rs_scans.json";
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

/// Progress of "Download all pictures".
#[derive(Default, Clone, serde::Serialize)]
struct PicJob {
    running: bool,
    waiting_for_list: bool,
    total: usize,
    done: usize,
    failed: usize,
    bytes: u64,
    cancelled: bool,
}

/// "Refinery: Dinyx Solventation at HUR-L1 Green Glade Station · Stanton".
fn refinery_note(what: &str) -> String {
    let w = what.trim();
    if w.is_empty() { "Refinery order".into() } else { format!("Refinery: {w}") }
}

/// Context for labelling balance changes that have no shop line.
#[derive(Default)]
struct MoneyContext {
    /// The landing zone (station, city) you're at: its game number, "" or "0" when not landed.
    landing: String,
    /// Landing zone number -> the place it is (learned when the game names it).
    landing_places: std::collections::HashMap<String, Vec<String>>,
    /// When a ship terminal (retrieve or claim) was last opened.
    ship_terminal: Option<std::time::Instant>,
    /// The last contract accepted: (when, its name). Some cost money to take.
    contract: Option<(std::time::Instant, String)>,
    /// Contracts just completed, waiting for their reward: (when, name).
    completed: Vec<(std::time::Instant, String)>,
    /// The last ship sent to your pad or hangar: (when, vehicle id).
    last_spawn: Option<(std::time::Instant, String)>,
    /// The last refinery job you started tracking: (when, what it is). The
    /// game doesn't log refinery orders, so this is how their charge is named.
    refinery_job: Option<(std::time::Instant, String)>,
    /// Charges labelled as claims, waiting for a ship to come out (which
    /// confirms them and gives the ship's name) or not (they weren't claims).
    pending_claims: Vec<PendingClaim>,
}

struct PendingClaim {
    when: std::time::Instant,
    tx: String,
    /// The ship that came out, once one has.
    vehicle: Option<String>,
    /// What it is if no ship comes out (the ship terminal also opens for
    /// repairs and refuelling): (note, kind).
    fallback: Option<(String, &'static str)>,
    /// Big enough to be a claim even if no ship comes out.
    big: bool,
}

impl MoneyContext {
    fn landed(&self) -> bool {
        !self.landing.is_empty() && self.landing != "0"
    }
}

/// A charge at the ship terminal this big is taken as an insurance claim even
/// if no ship comes out (repairs, refuels and rearms there are usually far smaller).
const CLAIM_MIN: i64 = 5_000;

/// "RSI_Meteor" -> "RSI Meteor" when the name list doesn't know the class.
/// AFK warning, between ticks.
#[derive(Default)]
struct AfkState {
    level: u8,
    state: String,
    minutes: u64,
    front: bool,
    /// Ship speed last tick, and when it last changed (the joystick option).
    speed: Option<f64>,
    moved_at: Option<std::time::Instant>,
    /// The last tick with Star Citizen in front, and its seconds since input.
    /// While alt-tabbed, typing in other programs doesn't reach the game, so the
    /// AFK time keeps counting from the game's last input.
    game_seen: Option<(std::time::Instant, u64)>,
}

/// How far along the AFK warning is after this many seconds without input:
/// 0 nothing, 1 first warning, 2 last warning.
/// Where your helmet is. The game logs an attachment when a helmet goes onto
/// your head (port "Armor_Helmet") or onto the hook at your hip
/// ("helmethook_attach"). It logs nothing when you take one off into your
/// backpack, so "off" is only known when your character loads without one.
#[derive(Debug, Default)]
struct HelmetState {
    /// "head", "hip", "off" or "" (not known yet).
    at: String,
    class: String,
    last_remind: Option<std::time::Instant>,
}

pub fn afk_level(idle_s: u64, a: &crate::settings::Afk) -> u8 {
    let a = a.clone().fixed();
    if idle_s >= a.last_min as u64 * 60 {
        2
    } else if idle_s >= a.warn_min as u64 * 60 {
        1
    } else {
        0
    }
}

/// New ships and vehicles UEX doesn't list yet (core/data/extra_ships.json):
/// each is added only while UEX has no ship by that name, with the maker's
/// name as UEX writes it when UEX has another ship from that maker.
fn add_extra_ships(list: &mut Value) {
    let Some(arr) = list.as_array_mut() else { return };
    let extra: Value = serde_json::from_str(include_str!("../data/extra_ships.json")).unwrap_or(Value::Null);
    let norm = |s: &str| s.to_lowercase().split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    let known: std::collections::HashSet<String> = arr.iter()
        .flat_map(|v| [v["name"].as_str().unwrap_or(""), v["name_full"].as_str().unwrap_or("")])
        .filter(|n| !n.is_empty()).map(norm).collect();
    let mut add = Vec::new();
    for e in extra["ships"].as_array().into_iter().flatten() {
        let full = e["name_full"].as_str().unwrap_or("");
        if known.contains(&norm(full)) || known.contains(&norm(e["name"].as_str().unwrap_or(""))) {
            continue;
        }
        let mut e = e.clone();
        let maker = full.split(' ').next().unwrap_or("").to_lowercase();
        if let Some(co) = arr.iter().find(|v| v["name_full"].as_str().map(|n| n.to_lowercase().starts_with(&format!("{maker} "))).unwrap_or(false))
            .and_then(|v| v["company_name"].as_str()) {
            e["company_name"] = Value::String(co.to_string());
        }
        e["bastion_extra"] = Value::Bool(true);
        add.push(e);
    }
    arr.extend(add);
}

/// The wiki's smaller copy of a picture ("…/thumb/…/800px-X.jpg" -> "…/320px-X.jpg"),
/// as the UI's smallPic makes it. None when the address has no sizes.
fn small_pic(url: &str, px: u32) -> Option<String> {
    static SIZE: once_cell::sync::Lazy<regex::Regex> = once_cell::sync::Lazy::new(|| regex::Regex::new(r"/\d+px-([^/]+)$").unwrap());
    if px == 0 || !url.contains("/thumb/") {
        return None;
    }
    let (path, q) = url.split_once('?').map(|(a, b)| (a, Some(b))).unwrap_or((url, None));
    let small = SIZE.replace(path, format!("/{px}px-$1").as_str()).to_string();
    if small == path {
        return None;
    }
    Some(match q { Some(q) => format!("{small}?{q}"), None => small })
}

fn ship_class_words(class: &str) -> String {
    // "DRAK_Vulture_985…" -> "Drake Vulture" (drops the id number)
    crate::places::ship_name(class)
}

pub struct Engine {
    store: Store,
    settings: RwLock<Settings>,
    ledger: Mutex<Ledger>,
    kills: Mutex<Vec<KillRecord>>,
    fleet: Mutex<Fleet>,
    raw: Mutex<Value>,
    /// Contracts followed from Game.log's notices.
    contracts: Mutex<crate::contracts::Contracts>,
    pub_seq: std::sync::atomic::AtomicU64,
    pub_last: Mutex<u64>,
    /// Telemetry-only snapshot, before Game.log info is added.
    tele_snap: Mutex<Snapshot>,
    /// What the user sees: telemetry plus Game.log location etc.
    snapshot: Mutex<Snapshot>,
    log_loc: Mutex<LogLocation>,
    /// The ship Game.log last said you got in or out of: (name, still in it).
    /// Telemetry sends nothing for ground vehicles, and keeps its last ship
    /// after you get out, so this fills in for both.
    log_vehicle: Mutex<Option<(String, bool)>>,
    /// Your in-game party this session, from Game.log: (name, joined at), and
    /// the notices already counted.
    party: Mutex<(Vec<(String, String)>, std::collections::HashSet<u32>)>,
    /// AFK warning: where it stands now (see afk_tick).
    afk_state: Mutex<AfkState>,
    /// Where your helmet is, from Game.log.
    helmet: Mutex<HelmetState>,
    session: Mutex<SessionInfo>,
    /// The install being followed ("LIVE", "PTU", …) and where its history
    /// (wallet, transactions, kills, inventory) is kept: the data folder for
    /// LIVE, channels/<CHANNEL> for the others.
    channel: RwLock<String>,
    hist: RwLock<Store>,
    installs: Mutex<Vec<crate::channels::Install>>,
    pending_shop: Mutex<Option<(std::time::Instant, String)>>,
    /// Where you're landed and what's going on there, for labelling money
    /// the game doesn't explain (ship services, insurance claims).
    money_ctx: Mutex<MoneyContext>,
    /// "Download all pictures": progress, and a flag to stop it.
    pics_job: Mutex<PicJob>,
    pics_cancel: std::sync::atomic::AtomicBool,
    /// Equipped gear: attachment port (or "worn:<slot>") -> (slot, class, log time).
    gear: Mutex<BTreeMap<String, (String, String, String)>>,
    names: crate::names::Names,
    images: crate::images::Images,
    catalog: Mutex<CatalogState>,
    blueprints: crate::blueprints::Blueprints,
    cargo: crate::cargo::Cargo,
    pub loadouts: crate::loadout::Loadouts,
    stash: Mutex<crate::stash::Stash>,
    /// Play time of the followed install (sessions, from logs and seen live).
    play: Mutex<crate::playtime::PlayLog>,
    /// Is Star Citizen running (checked every 20 s)?
    game_running: std::sync::atomic::AtomicBool,
    /// Recent health readings (time, percent) for telling backspaces from deaths.
    health: Mutex<std::collections::VecDeque<(std::time::Instant, f64)>>,
    last_downed: Mutex<Option<std::time::Instant>>,
    deaths: Mutex<DeathTrack>,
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
    /// True during a manual re-scan of old logs: no per-event UI updates.
    replaying: std::sync::atomic::AtomicBool,
    /// Which start of the services is running now (bumped by every restart).
    services_gen: std::sync::atomic::AtomicU64,
    /// Telemetry-off mode (a Bastion-wide switch): telemetry is ignored and
    /// shop and contract lines from Game.log become transactions.
    tele_paused: std::sync::atomic::AtomicBool,
    /// The telemetry reader's latest status, shown again when the pause ends.
    tele_status: Mutex<Option<Status>>,
    /// The loaded telemetry format has the newer fields (PTU, Dec 2026+).
    tele_newer: std::sync::atomic::AtomicBool,
    /// "Retry telemetry fast until": set when Game.log shows the game starting.
    tele_wake: tokio::sync::watch::Sender<std::time::Instant>,
    /// The player's language ("en", "es", "de", "fr"), as the UI resolved it.
    lang: RwLock<&'static str>,
    /// The services start whose Game.log reader is catching up on old lines
    /// (0: none). Kept per start, so a reader that was replaced part-way
    /// through can't leave live updates switched off.
    catchup_gen: std::sync::atomic::AtomicU64,
    catchup_started: Mutex<Option<std::time::Instant>>,
    /// Tokio runtime to run services on, remembered the first time we start
    /// from inside one, so later restarts work from any thread (e.g. the UI thread).
    rt: Mutex<Option<tokio::runtime::Handle>>,
}

/// The saved stashes, without loot containers older versions read in.
fn load_stash(hist: &Store) -> crate::stash::Stash {
    let mut st: crate::stash::Stash = hist.load(STASH);
    let n = st.drop_loot();
    if n > 0 {
        crate::applog::info(&format!("Inventory: removed {n} loot container{}", if n == 1 { "" } else { "s" }));
        let _ = hist.save(STASH, &st);
    }
    st
}

impl Engine {
    pub fn new(data_dir: impl Into<PathBuf>, sink: impl Fn(CoreEvent) + Send + Sync + 'static) -> Result<Arc<Self>> {
        let store = Store::new(data_dir)?;
        applog::init(&store.dir().join("logs"));
        // A fresh install: nothing to say "Updated to" about on first start.
        if !store.path(SETTINGS).exists() && !store.path(NOTES_SEEN).exists() {
            let _ = std::fs::write(store.path(NOTES_SEEN), "new");
        }
        let mut settings: Settings = store.load(SETTINGS);
        // Fill in and upgrade overlay settings saved by older versions.
        let before = settings.overlay.upgraded;
        settings.overlay.tidy();
        settings.dock.tidy();
        settings.rs_scan.tidy();
        if settings.overlay.upgraded != before {
            let _ = store.save(SETTINGS, &settings);
        }
        let installs = crate::channels::detect(std::path::Path::new(settings.sc_path.trim()));
        let channel = initial_channel(&settings, &installs);
        let alt0 = active_alt(&settings);
        let hist = history_store(&store, &channel, alt0.as_deref())?;
        let acct0 = account_store(&store, alt0.as_deref());
        if channel != "LIVE" {
            applog::info(&format!("Following {channel}"));
        }
        Ok(Arc::new(Self {
            ledger: Mutex::new({
                let mut l: Ledger = hist.load(LEDGER);
                // Claim notes saved with the maker's code ("Insurance claim · DRAK Vulture").
                let mut changed = false;
                for t in l.entries.iter_mut().filter(|t| t.note.starts_with("Insurance claim · ")) {
                    let n = format!("Insurance claim · {}", crate::places::ship_name(&t.note["Insurance claim · ".len()..]));
                    if n != t.note {
                        t.note = n;
                        changed = true;
                    }
                }
                if changed {
                    let _ = hist.save(LEDGER, &l);
                }
                l
            }),
            kills: Mutex::new(hist.load(KILLS)),
            fleet: Mutex::new({
                let mut f: Fleet = acct0.load(FLEET);
                if f.tidy_names() {
                    let _ = acct0.save(FLEET, &f);
                }
                f
            }),
            raw: Mutex::new(json!({})),
            contracts: Mutex::new(Default::default()),
            pub_seq: std::sync::atomic::AtomicU64::new(0),
            pub_last: Mutex::new(0),
            tele_snap: Mutex::new(Snapshot::default()),
            snapshot: Mutex::new(Snapshot::default()),
            log_loc: Mutex::new(LogLocation::default()),
            log_vehicle: Mutex::new(None),
            party: Mutex::new((Vec::new(), std::collections::HashSet::new())),
            afk_state: Mutex::new(AfkState::default()),
            helmet: Mutex::new(HelmetState::default()),
            session: Mutex::new(SessionInfo::default()),
            channel: RwLock::new(channel),
            hist: RwLock::new(hist.clone()),
            installs: Mutex::new(installs),
            settings: RwLock::new(settings),
            pending_shop: Mutex::new(None),
            money_ctx: Mutex::new(MoneyContext::default()),
            pics_job: Mutex::new(PicJob::default()),
            pics_cancel: std::sync::atomic::AtomicBool::new(false),
            item_names: Mutex::new(std::collections::HashMap::new()),
            gear: Mutex::new(BTreeMap::new()),
            names: crate::names::Names::new(store.clone()),
            images: crate::images::Images::new(store.path("images")),
            catalog: Mutex::new(CatalogState::default()),
            blueprints: crate::blueprints::Blueprints::with_player(store.clone(), acct0.clone()),
            cargo: crate::cargo::Cargo::new(store.clone()),
            loadouts: crate::loadout::Loadouts::new(store.clone()),
            stash: Mutex::new(load_stash(&hist)),
            play: Mutex::new(hist.load(crate::playtime::FILE)),
            game_running: std::sync::atomic::AtomicBool::new(false),
            health: Mutex::new(std::collections::VecDeque::new()),
            last_downed: Mutex::new(None),
            deaths: Mutex::new(DeathTrack::default()),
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
            services_gen: std::sync::atomic::AtomicU64::new(0),
            tele_paused: std::sync::atomic::AtomicBool::new(false),
            tele_status: Mutex::new(None),
            tele_newer: std::sync::atomic::AtomicBool::new(false),
            tele_wake: tokio::sync::watch::channel(std::time::Instant::now()).0,
            lang: RwLock::new("en"),
            catchup_gen: std::sync::atomic::AtomicU64::new(0),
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
        use std::sync::atomic::Ordering::SeqCst;
        let catching_up = self.catchup_gen.load(SeqCst);
        self.replaying.load(SeqCst) || (catching_up != 0 && catching_up == self.services_gen.load(SeqCst))
    }

    fn set_status(&self, source: &str, state: SourceState, detail: impl Into<String>) {
        self.emit(CoreEvent::Status(Status { source: source.into(), state, detail: detail.into() }));
    }

    /// StarCitizen.exe's size and time: when they change, the game was patched.
    fn exe_stamp(&self) -> Option<String> {
        let m = std::fs::metadata(self.game_dir().join("Bin64").join("StarCitizen.exe")).ok()?;
        let t = m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs();
        Some(format!("{}-{t}", m.len()))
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

        // This start's number: anything still arriving from an earlier start's
        // Game.log reader is dropped (the new reader reads the log again).
        let gen = self.services_gen.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
        self.catchup_gen.store(0, std::sync::atomic::Ordering::SeqCst);

        // Game.log
        if settings.gamelog_enabled {
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
            tokio::spawn(gamelog::run(self.game_log(), tx, cancel.clone()));
            let me = Arc::clone(self);
            tokio::spawn(async move {
                while let Some(ev) = rx.recv().await {
                    if !me.log_event_from(gen, ev) {
                        break;
                    }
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
        // CIG's official schema, built in. A schema file picked by hand in
        // Settings still wins (for testing a newer game).
        let picked = settings.schema_path.trim().to_string();
        let pool = if picked.is_empty() { schema::load_official() } else { schema::load_protoset(std::path::Path::new(&picked)) };
        let method = match pool.and_then(|p| schema::find_stream_method(&p)) {
            Ok(m) => m,
            Err(e) => {
                self.set_status("telemetry", SourceState::Error, format!("{e:#}"));
                return;
            }
        };
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        // Newer games send a "game" block in every frame; older ones never do.
        self.tele_newer.store(false, std::sync::atomic::Ordering::Relaxed);
        let passphrase = settings.telemetry_passphrases.get(&self.channel()).map(|p| p.trim().to_string()).filter(|p| !p.is_empty());
        tokio::spawn(telemetry::run(settings.grpc_addr.clone(), passphrase, method, tx, cancel.clone(), self.tele_wake.subscribe()));
        let me = Arc::clone(self);
        tokio::spawn(async move {
            while let Some(msg) = rx.recv().await {
                match msg {
                    TelemetryMsg::Status(s) => {
                        *me.tele_status.lock().unwrap() = Some(s.clone());
                        if !me.telemetry_paused() {
                            me.emit(CoreEvent::Status(s));
                        }
                    }
                    TelemetryMsg::Message(v) => {
                        if !me.telemetry_paused() {
                            me.on_telemetry(v);
                        }
                    }
                }
            }
        });
        if self.telemetry_paused() {
            self.set_status("telemetry", SourceState::Disabled, PAUSED_DETAIL);
        }
    }

    pub fn telemetry_paused(&self) -> bool {
        self.tele_paused.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Telemetry-off mode on or off (from the Bastion-wide switch). Takes
    /// effect at once; Game.log keeps running.
    pub fn set_telemetry_paused(&self, on: bool) {
        let was = self.tele_paused.swap(on, std::sync::atomic::Ordering::SeqCst);
        if was == on {
            return;
        }
        applog::info(&format!("Telemetry-off mode {}", if on { "on" } else { "off" }));
        // The next balance reading starts fresh, so nothing logged while
        // paused is counted twice.
        self.ledger.lock().unwrap().last_balance = None;
        if on {
            *self.tele_snap.lock().unwrap() = Snapshot::default();
            *self.raw.lock().unwrap() = Value::Null;
            self.set_status("telemetry", SourceState::Disabled, PAUSED_DETAIL);
        } else {
            let last = self.tele_status.lock().unwrap().clone();
            match last {
                Some(s) => self.emit(CoreEvent::Status(s)),
                None => self.set_status("telemetry", SourceState::Waiting, "Waiting for the game"),
            }
        }
        self.publish();
    }

    /// Set the amount of a mission entry made from Game.log.
    pub fn set_transaction_amount(&self, id: &str, delta: i64) -> Result<Transaction> {
        let t = self.ledger.lock().unwrap().set_amount(id, delta).ok_or_else(|| anyhow!("Only entries from Game.log can have their amount set"))?;
        self.save_ledger();
        self.emit(CoreEvent::Transaction(t.clone()));
        Ok(t)
    }

    pub fn stop_services(&self) {
        if let Some(c) = self.services.lock().unwrap().take() {
            c.cancel();
        }
    }

    // --- telemetry ----------------------------------------------------------

    pub fn on_telemetry(self: &Arc<Self>, mut msg: Value) {
        let events = telemetry::take_events(&mut msg);
        if msg.get("game").is_some() {
            self.tele_newer.store(true, std::sync::atomic::Ordering::Relaxed);
        }
        let base = {
            let mut raw = self.raw.lock().unwrap();
            telemetry::merge_message(&mut raw, &msg, self.tele_newer.load(std::sync::atomic::Ordering::Relaxed));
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
        // When each item was last stored, moved, bought or equipped, per place.
        let mut last: std::collections::HashMap<(String, String), String> = std::collections::HashMap::new();
        for h in &st.history {
            for k in [&h.from, &h.to].into_iter().flatten() {
                let e = last.entry((k.clone(), h.class.clone())).or_default();
                if h.at > *e {
                    *e = h.at.clone();
                }
            }
        }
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
                        json!({"class": class, "name": r.name, "manufacturer": r.manufacturer, "source": r.source, "count": count, "manual": false, "bought": bought,
                            "type": crate::stash::item_type(class), "image": self.names.image(class),
                            "last": last.get(&(key.clone(), class.clone())).cloned().unwrap_or_else(|| inv.updated_at.clone())})
                    })
                    .chain(inv.manual.iter().map(|(name, count)| {
                        json!({"class": null, "name": name, "manufacturer": "", "source": "manual", "count": count, "manual": true,
                            "type": crate::stash::item_type(name), "image": "", "last": inv.updated_at})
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

    /// Delete a whole place from the Inventory page (a container, a storage
    /// or a lost-on-death record).
    pub fn inventory_delete(&self, key: &str) -> Result<()> {
        let mut st = self.stash.lock().unwrap();
        if st.delete(key) {
            self.hist().save(STASH, &*st)?;
        }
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
        // Only Game.log's place may be shared with other players: CIG's terms
        // keep telemetry on the player's own PC.
        s.log_place = l.hierarchy.last().cloned();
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
        // The ship you're in: Game.log knows about ground vehicles (telemetry
        // sends nothing for them) and when you got out (telemetry keeps the
        // last ship it saw).
        if let Some((name, inside)) = self.log_vehicle.lock().unwrap().clone() {
            let same = s.vehicle.as_deref().is_some_and(|v| crate::ships::same_ship(v, &name));
            if inside && !same {
                s.vehicle = Some(name);
            } else if !inside && same {
                s.vehicle = None;
            }
        }
        s.account = Some(self.account_info());
        // Contract: telemetry's tracked one if it sent one, else the one Game.log saw.
        {
            let k = self.contracts.lock().unwrap();
            let hidden = s.contract.as_ref().map(|c| {
                let g = |k: &str| c.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
                // Hidden by hand, or Game.log says it ended (the game keeps
                // telemetry details until the next revision).
                k.is_hidden(&g("id"), &g("title")) || k.ended_title(&g("title"))
            });
            if hidden == Some(true) {
                s.contract = None;
            }
            match s.contract.as_mut() {
                Some(c) => {
                    let title = c.get("title").and_then(|t| t.as_str()).unwrap_or("").to_string();
                    if let Some(at) = k.accepted_at(&title) {
                        c["accepted_at"] = json!(at);
                    }
                    c["source"] = json!("telemetry");
                }
                None => s.contract = k.current(),
            }
        }
        if s.updated_at.is_empty() {
            s.updated_at = chrono::Utc::now().to_rfc3339();
        }
        s
    }

    /// Recompute the snapshot, update the ledger/fleet and notify the UI.
/// Where you are now, most specific last: the place you landed if the
    /// game named it, else Game.log's last location, else telemetry's.
    fn here(&self, telemetry: &[String]) -> Vec<String> {
        let landed = {
            let c = self.money_ctx.lock().unwrap();
            if c.landed() { c.landing_places.get(&c.landing).cloned() } else { None }
        };
        landed
            .or_else(|| Some(self.log_loc.lock().unwrap().hierarchy.clone()).filter(|h| !h.is_empty()))
            .unwrap_or_else(|| telemetry.to_vec())
    }

    /// Note where a ship is and tell the Hangar page.
    fn ship_at(&self, name: &str, place: Vec<String>, state: &str, at: &str) {
        let changed = self.fleet.lock().unwrap().put_location(name, place, state, at);
        if changed {
            let _ = self.acct().save(FLEET, &*self.fleet.lock().unwrap());
            self.emit(CoreEvent::FleetChanged);
        }
    }

    /// A ship class from Game.log ("RSI_Meteor_123") as a name.
    fn ship_name_from_class(&self, class: &str) -> String {
        let r = self.names.resolve(class);
        if r.source == "guess" || crate::names::is_bad_name(&r.name) { ship_class_words(class) } else { r.name }
    }

    fn publish(&self) {
        self.settle_claim_guess();
        // Game.log and telemetry publish from different threads: number each
        // snapshot so an older one can't land after a newer one.
        let seq = self.pub_seq.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
        let snap = self.compose();
        let prev = self.snapshot.lock().unwrap().clone();

        let rec = self.recording_ok();
        if let Some(balance) = snap.uec_balance.filter(|_| rec) {
            if prev.uec_balance != Some(balance) {
                let loc = snap.location.join(" › ");
                let tx = self.ledger.lock().unwrap().observe(balance, &loc, snap.vehicle.as_deref());
                if let Some(mut tx) = tx {
                    if tx.note.is_empty() && tx.delta > 0 {
                        // A reward for a contract you just completed.
                        let name = {
                            let mut c = self.money_ctx.lock().unwrap();
                            c.completed.retain(|(t, _)| t.elapsed() < MISSION_PAY_SECS);
                            if c.completed.is_empty() { None } else { Some(c.completed.remove(0).1) }
                        };
                        if let Some(name) = name {
                            if let Some(t) = self.ledger.lock().unwrap().label(&tx.id, &format!("Mission: {name}"), "mission") {
                                tx = t;
                            }
                        }
                    }
                    if tx.note.is_empty() && tx.delta < 0 {
                        if let Some((note, kind)) = self.guess_money(&tx, &snap.location) {
                            if let Some(t) = self.ledger.lock().unwrap().label(&tx.id, &note, kind) {
                                tx = t;
                            }
                        }
                    }
                    if let Some((when, desc)) = self.pending_shop.lock().unwrap().take() {
                        if when.elapsed() < Duration::from_secs(30) {
                            if let Some(t) = self.ledger.lock().unwrap().label(&tx.id, &desc, "shop") {
                                tx = t;
                            }
                            self.money_ctx.lock().unwrap().pending_claims.retain(|p| p.tx != tx.id);
                        }
                    }
                    self.save_ledger();
                    self.emit(CoreEvent::Transaction(tx));
                }
            }
        }
        if let Some(v) = snap.vehicle.as_ref().filter(|_| rec) {
            if prev.vehicle.as_ref() != Some(v) {
                let new = self.fleet.lock().unwrap().saw(v);
                let _ = self.acct().save(FLEET, &*self.fleet.lock().unwrap());
                if new {
                    self.emit(CoreEvent::ShipSeen { name: v.clone() });
                }
            }
        }
        // Where your ships are: getting in means it's with you, getting out
        // leaves it where you are (stored there if you'd landed).
        if rec && prev.vehicle != snap.vehicle {
            let now = chrono::Utc::now().to_rfc3339();
            let here = self.here(&snap.location);
            if let Some(old) = &prev.vehicle {
                let state = if self.money_ctx.lock().unwrap().landed() { "parked" } else { "left" };
                self.ship_at(old, here.clone(), state, &now);
            }
            if let Some(v) = &snap.vehicle {
                self.ship_at(v, here, "in_use", &now);
            }
        }

        let strip = |s: &Snapshot| {
            let mut s = s.clone();
            s.updated_at.clear();
            s.vitals = None;
            s.environment = None;
            s
        };
        // Held to the end, so check, store and send happen in order.
        let mut order = self.pub_last.lock().unwrap();
        if seq < *order {
            return; // a newer snapshot already went out
        }
        *order = seq;
        let prev = self.snapshot.lock().unwrap().clone();
        let important = strip(&prev) != strip(&snap);
        let vitals_changed = prev.vitals != snap.vitals || prev.environment != snap.environment;
        *self.snapshot.lock().unwrap() = snap.clone();
        let mut last = self.last_emit.lock().unwrap();
        if important || (vitals_changed && last.elapsed() >= Duration::from_secs(1)) {
            *last = std::time::Instant::now();
            drop(last);
            self.emit(CoreEvent::Telemetry(snap));
        }
        drop(order);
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

    /// A Game.log event from the reader started by services start `gen`.
    /// Returns false (and drops the event) once a newer start has replaced it.
    pub fn log_event_from(self: &Arc<Self>, gen: u64, ev: LogEvent) -> bool {
        use std::sync::atomic::Ordering::SeqCst;
        if self.services_gen.load(SeqCst) != gen {
            return false;
        }
        if let LogEvent::CatchUp(on) = ev {
            if on {
                self.catchup_gen.store(gen, SeqCst);
            } else {
                let _ = self.catchup_gen.compare_exchange(gen, 0, SeqCst, SeqCst);
            }
        }
        self.on_log_event(ev);
        true
    }

    pub fn on_log_event(self: &Arc<Self>, ev: LogEvent) {
        // Another of your accounts is logged in: nothing that would go into
        // this account's history is recorded (where you are still shows).
        if !self.recording_ok() && records_history(&ev) {
            return;
        }
        if let LogEvent::ContractComplete { mission, name, at } = &ev {
            if !mission.is_empty() {
                self.contracts.lock().unwrap().finished(mission, name, "Complete", at);
                if !self.is_replaying() {
                    self.publish();
                }
            }
        }
        match ev {
            LogEvent::Status(s) => self.emit(CoreEvent::Status(s)),
            LogEvent::CatchUp(on) => {
                if on {
                    *self.catchup_started.lock().unwrap() = Some(std::time::Instant::now());
                    applog::info("Catching up on Game.log…");
                } else {
                    let took = self.catchup_started.lock().unwrap().take().map(|t| t.elapsed().as_secs_f32()).unwrap_or(0.0);
                    applog::info(&format!("Caught up on Game.log in {took:.1}s"));
                }
                if !on {
                    // Loot boxes read before Bastion knew which containers were yours.
                    {
                        let mut st = self.stash.lock().unwrap();
                        if st.drop_loot() > 0 {
                            let _ = self.hist().save(STASH, &*st);
                        }
                    }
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
            LogEvent::Clock { first, last } => {
                {
                    let mut se = self.session.lock().unwrap();
                    se.started_at = Some(first);
                    se.last_at = Some(last.clone());
                }
                // Downed long ago with no respawn since: someone revived you.
                let revived = {
                    let mut d = self.deaths.lock().unwrap();
                    match d.pending_down.clone() {
                        Some(p) if secs_between(&p, &last).map(|s| s > DOWN_TO_RESPAWN_SECS).unwrap_or(false) => d.pending_down.take(),
                        _ => None,
                    }
                };
                if let Some(p) = revived {
                    self.log_revived(&p);
                }
            }
            LogEvent::Downed { at } => {
                let revived = {
                    let mut d = self.deaths.lock().unwrap();
                    let near = |x: &Option<String>, max: i64| x.as_ref().and_then(|x| secs_between(x, &at)).map(|s| (0..=max).contains(&s)).unwrap_or(false);
                    // The notice repeats just after a respawn, and comes with a ship death too.
                    if near(&d.last_spawn, 60) || near(&d.last_eject, 60) || near(&d.pending_down, DOWN_TO_RESPAWN_SECS) {
                        None
                    } else {
                        // Since 4.4 a backspace shows as "downed" too. Telemetry
                        // tells them apart: a backspace comes at full health.
                        let h = if self.is_replaying() { None } else { self.health_before_secs(2) };
                        d.down_at_full_health = h.map(|h| h >= 95.0).unwrap_or(false);
                        if !self.is_replaying() {
                            applog::info(&format!("Downed (health just before: {})", h.map(|h| format!("{h:.0}%")).unwrap_or_else(|| "unknown".into())));
                        }
                        d.pending_down.replace(at)
                    }
                };
                if let Some(p) = revived {
                    self.log_revived(&p);
                }
            }
            LogEvent::Spawned { at } => {
                let (died, revived, backspace) = {
                    let mut d = self.deaths.lock().unwrap();
                    d.last_spawn = Some(at.clone());
                    let bs = std::mem::take(&mut d.down_at_full_health);
                    match d.pending_down.clone() {
                        Some(p) if secs_between(&p, &at).map(|s| (0..=DOWN_TO_RESPAWN_SECS).contains(&s)).unwrap_or(false) => (d.pending_down.take(), None, bs),
                        Some(_) => (None, d.pending_down.take(), false),
                        None => (None, None, false),
                    }
                };
                if let Some(p) = revived {
                    self.log_revived(&p);
                }
                if let Some(p) = died {
                    let after = secs_between(&p, &at).unwrap_or(0);
                    if backspace {
                        self.log_backspace(&p);
                    } else {
                        self.log_death(&p, &at, "Unknown", "", &format!("Downed, respawned after {after} s"), "On foot");
                    }
                }
            }
            LogEvent::PlayerId { handle, id } => {
                if self.is_my_name(&handle) {
                    self.deaths.lock().unwrap().my_ids.insert(id);
                }
            }
            LogEvent::Landing { at, player, landing } => {
                if !self.is_me(&player) {
                    return;
                }
                let known = {
                    let mut c = self.money_ctx.lock().unwrap();
                    c.landing = landing.clone();
                    c.landing_places.get(&landing).cloned()
                };
                // Landed back somewhere the game named earlier (it only names a
                // place the first time): put the place back.
                if let Some(h) = known {
                    let changed = {
                        let mut l = self.log_loc.lock().unwrap();
                        if l.hierarchy != h {
                            l.hierarchy = h;
                            l.at = Some(at);
                            true
                        } else {
                            false
                        }
                    };
                    if changed {
                        self.publish();
                    }
                }
            }
            LogEvent::ContractAccepted { at, name, mission } => {
                if !mission.is_empty() {
                    self.contracts.lock().unwrap().accepted(&mission, &name, &at);
                    if !self.is_replaying() {
                        applog::info(&format!("Contract accepted: {name}"));
                        self.publish();
                    }
                }
                if self.is_replaying() {
                    return;
                }
                // The charge may have come just before the notice: relabel it.
                let recent = {
                    let l = self.ledger.lock().unwrap();
                    l.entries.last().filter(|t| t.delta < 0 && ["", "services", "claim"].contains(&t.kind.as_str()) && is_recent(&t.at, 3)).map(|t| t.id.clone())
                };
                match recent {
                    Some(id) => {
                        self.money_ctx.lock().unwrap().pending_claims.retain(|p| p.tx != id);
                        let t = self.ledger.lock().unwrap().label(&id, &format!("Contract: {name}"), "contract");
                        if let Some(t) = t {
                            self.save_ledger();
                            self.emit(CoreEvent::Transaction(t));
                        }
                    }
                    None => self.money_ctx.lock().unwrap().contract = Some((std::time::Instant::now(), name)),
                }
            }
            LogEvent::ContractComplete { at, name, .. } if self.telemetry_paused() => {
                // Telemetry-off mode: the mission goes in with no amount; you add it.
                if self.is_replaying() || !is_recent(&at, 600) {
                    return;
                }
                let here = self.compose().location.last().cloned().unwrap_or_default();
                let t = self.ledger.lock().unwrap().add_from_log(0, &format!("Mission: {name}"), "mission", &here, &at);
                self.save_ledger();
                self.emit(CoreEvent::Transaction(t));
            }
            LogEvent::ContractComplete { at, name, .. } => {
                // The reward that came with it: a rise in your balance from 15 s
                // before the notice to 3 minutes after. Matching by the log's
                // time also labels rewards from earlier in the session when
                // Bastion re-reads Game.log at startup.
                let done = chrono::DateTime::parse_from_rfc3339(&at).ok();
                let recent = done.and_then(|done| {
                    let l = self.ledger.lock().unwrap();
                    l.entries.iter().rev().take(200).find(|t| {
                        t.delta > 0 && t.kind.is_empty() && chrono::DateTime::parse_from_rfc3339(&t.at).map(|w| {
                            let d = (w - done).num_seconds();
                            (-15..=MISSION_PAY_SECS.as_secs() as i64).contains(&d)
                        }).unwrap_or(false)
                    }).map(|t| t.id.clone())
                });
                if recent.is_none() && self.is_replaying() {
                    return;
                }
                match recent {
                    Some(id) => {
                        let t = self.ledger.lock().unwrap().label(&id, &format!("Mission: {name}"), "mission");
                        if let Some(t) = t {
                            self.save_ledger();
                            self.emit(CoreEvent::Transaction(t));
                        }
                    }
                    None => self.money_ctx.lock().unwrap().completed.push((std::time::Instant::now(), name)),
                }
            }
            LogEvent::ShipTerminal { .. } => {
                if !self.is_replaying() {
                    self.money_ctx.lock().unwrap().ship_terminal = Some(std::time::Instant::now());
                }
            }
            LogEvent::ShipSpawned { vehicle_id, .. } => {
                if self.is_replaying() {
                    return;
                }
                self.helmet_remind("ship");
                let mut c = self.money_ctx.lock().unwrap();
                c.last_spawn = Some((std::time::Instant::now(), vehicle_id.clone()));
                // The newest claim still waiting for a ship gets this one.
                if let Some(p) = c.pending_claims.iter_mut().rev().find(|p| p.vehicle.is_none() && p.when.elapsed() < Duration::from_secs(300)) {
                    p.vehicle = Some(vehicle_id);
                }
            }
            LogEvent::VehicleSeen { vehicle_id, class } => {
                let hit = {
                    let mut c = self.money_ctx.lock().unwrap();
                    let i = c.pending_claims.iter().position(|p| p.vehicle.as_deref() == Some(vehicle_id.as_str()) && p.when.elapsed() < Duration::from_secs(1800));
                    i.map(|i| c.pending_claims.remove(i).tx)
                };
                if let Some(id) = hit {
                    let name = self.ship_name_from_class(&class);
                    let here = self.here(&[]);
                    self.ship_at(&name, here, "claimed", &chrono::Utc::now().to_rfc3339());
                    let t = self.ledger.lock().unwrap().label(&id, &format!("Insurance claim · {name}"), "claim");
                    if let Some(t) = t {
                        self.save_ledger();
                        self.emit(CoreEvent::Transaction(t));
                    }
                }
            }
            LogEvent::Respawn { at, player, player_id, reason } => {
                if !self.is_my_name(&player) {
                    return;
                }
                let pending = {
                    let mut d = self.deaths.lock().unwrap();
                    d.my_ids.insert(player_id);
                    if reason != "OnPlayerDeath" {
                        return;
                    }
                    let ship = d.last_eject.as_ref().and_then(|e| secs_between(e, &at)).map(|s| (0..=5).contains(&s)).unwrap_or(false);
                    if ship {
                        return;
                    }
                    d.pending_down.take()
                };
                // Builds from late 2025 to November 2026 log this for every death.
                let from = pending.unwrap_or_else(|| at.clone());
                self.log_death(&from, &at, "Unknown", "", "", "On foot");
            }
            LogEvent::Ejected { at, actor, actor_id, ship, ship_id } => {
                if !self.is_my_name(&actor) {
                    return;
                }
                let (found, revived) = {
                    let mut d = self.deaths.lock().unwrap();
                    d.my_ids.insert(actor_id);
                    let again = d.last_eject.as_ref().and_then(|e| secs_between(e, &at)).map(|s| (0..=5).contains(&s)).unwrap_or(false);
                    if again {
                        return;
                    }
                    d.last_eject = Some(at.clone());
                    // Downed just before: that's this death. Long before: you were revived then.
                    let revived = match d.pending_down.take() {
                        Some(p) if secs_between(&p, &at).map(|s| s > 60).unwrap_or(false) => Some(p),
                        _ => None,
                    };
                    let found = 
                    d.recent_ships
                        .iter()
                        .rev()
                        .find(|(t, id, _, _)| id == &ship_id && secs_between(t, &at).map(|s| s.abs() <= 60).unwrap_or(false))
                        .map(|(_, _, k, r)| (k.clone(), r.clone()));
                    (found, revived)
                };
                if let Some(p) = revived {
                    self.log_revived(&p);
                }
                let (killer, reason) = found.unwrap_or_else(|| ("Unknown".into(), String::new()));
                let killer = if killer.is_empty() || killer.eq_ignore_ascii_case("unknown") { "Unknown".to_string() } else { killer };
                self.log_death(&at, &at, &killer, "", &reason, &format!("In {ship}"));
            }
            LogEvent::ShipDestroyed(s) => {
                let mine = {
                    let mut d = self.deaths.lock().unwrap();
                    d.recent_ships.push_back((s.at.clone(), s.ship_id.clone(), s.killer.clone(), s.reason.clone()));
                    while d.recent_ships.len() > 30 {
                        d.recent_ships.pop_front();
                    }
                    let owned = d.my_ids.contains(&s.owner_id) || d.my_ids.contains(&s.driver_id);
                    let by_me = d.my_ids.contains(&s.killer_id) || self.is_my_name(&s.killer);
                    (owned, by_me)
                };
                let state = if s.level_to >= 2 { "Destroyed" } else { "Disabled" };
                let me = self.handle().unwrap_or_else(|| "You".into());
                let killer = if s.killer.is_empty() || s.killer.eq_ignore_ascii_case("unknown") { "Unknown".to_string() } else { s.killer.clone() };
                if mine.0 {
                    let name = self.ship_name_from_class(&s.class);
                    let here = self.here(&[]);
                    self.ship_at(&name, here, "destroyed", &s.at);
                }
                let rec = match mine {
                    (true, _) => Some(KillRecord {
                        id: new_id(), at: s.at.clone(), killer_npc: is_npc(&killer), killer, victim: me, victim_npc: false,
                        weapon: s.class.clone(), damage_type: s.reason.clone(), zone: state.into(), kind: "ship_lost".into(),
                        source: "gamelog".into(), guessed: false,
                    }),
                    (false, true) => Some(KillRecord {
                        id: new_id(), at: s.at.clone(), killer: me, killer_npc: false, victim: s.class.clone(), victim_npc: false,
                        weapon: String::new(), damage_type: s.reason.clone(), zone: state.into(), kind: "ship_kill".into(),
                        source: "gamelog".into(), guessed: false,
                    }),
                    _ => None,
                };
                if let Some(r) = rec {
                    self.push_kill(r);
                }
            }
            LogEvent::ShipDestroyedShort { at, ship_id, killer, reason } => {
                // No owner in this one: only used to say why a ship you died in was lost.
                let mut d = self.deaths.lock().unwrap();
                d.recent_ships.push_back((at, ship_id, killer, reason));
                while d.recent_ships.len() > 30 {
                    d.recent_ships.pop_front();
                }
            }
            LogEvent::ShipChannel { ship, owner, joined, .. } => {
                // Someone else's ship you're riding in isn't yours to track.
                if !self.is_me(&owner) {
                    return;
                }
                let name = crate::places::ship_name(&ship);
                let mut lv = self.log_vehicle.lock().unwrap();
                match (&*lv, joined) {
                    // Got out of a ship you'd since left anyway: nothing to do.
                    (Some((cur, _)), false) if !crate::ships::same_ship(cur, &name) => return,
                    _ => *lv = Some((name, joined)),
                }
                drop(lv);
                self.publish();
            }
            LogEvent::Party { at, name, joined, id } => {
                let changed = {
                    let mut p = self.party.lock().unwrap();
                    if id.is_some_and(|i| !p.1.insert(i)) {
                        false
                    } else {
                        let me = self.handle().unwrap_or_default();
                        match name {
                            None => { let had = !p.0.is_empty(); p.0.clear(); had }
                            Some(n) if n.eq_ignore_ascii_case(&me) => false,
                            Some(n) => {
                                let at_ = p.0.iter().position(|(x, _)| x.eq_ignore_ascii_case(&n));
                                match (joined, at_) {
                                    (true, None) => { p.0.push((n, at)); true }
                                    (false, Some(i)) => { p.0.remove(i); true }
                                    _ => false,
                                }
                            }
                        }
                    }
                };
                if changed {
                    self.publish();
                }
            }
            LogEvent::ShardJoin { at, shard } => {
                let ch = self.channel();
                let mut list: Vec<crate::shards::Join> = self.acct().load(SHARDS);
                if crate::shards::record(&mut list, &at, &shard, &ch) {
                    let _ = self.acct().save(SHARDS, &list);
                    if !self.is_replaying() {
                        applog::info(&format!("Joined server {shard}"));
                    }
                }
            }
            LogEvent::GameQuit { at } => {
                *self.log_vehicle.lock().unwrap() = None;
                // Logging off at a station with your ship out: it's stored there.
                let here = self.here(&[]);
                let changed = self.fleet.lock().unwrap().logged_off(here, &at);
                if changed {
                    let _ = self.acct().save(FLEET, &*self.fleet.lock().unwrap());
                    self.emit(CoreEvent::FleetChanged);
                }
                {
                    let mut se = self.session.lock().unwrap();
                    se.ended = true;
                    se.last_at = Some(at);
                }
                self.record_session();
                self.publish();
            }
            LogEvent::NewSession => {
                {
                    let mut d = self.deaths.lock().unwrap();
                    d.pending_down = None;
                    d.last_spawn = None;
                    d.last_eject = None;
                    d.recent_ships.clear();
                }
                self.record_session();
                *self.log_loc.lock().unwrap() = LogLocation::default();
                *self.log_vehicle.lock().unwrap() = None;
                *self.party.lock().unwrap() = Default::default();
                *self.session.lock().unwrap() = SessionInfo::default();
                self.gear.lock().unwrap().clear();
                self.contracts.lock().unwrap().clear();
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
                    let mut c = self.money_ctx.lock().unwrap();
                    if c.landed() && place.hierarchy().len() > 2 {
                        let id = c.landing.clone();
                        c.landing_places.insert(id, place.hierarchy());
                    }
                }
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
                    self.helmet_remind("leave");
                }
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
                        // A helmet is on your head or on your hip, never both:
                        // no line says it left the other one.
                        let hip = port.eq_ignore_ascii_case("helmethook_attach");
                        if slot == "Helmet" {
                            let other = if hip { "armor_helmet" } else { "helmethook_attach" };
                            g.retain(|k, (_, c, _)| !(k.eq_ignore_ascii_case(other) && *c == class));
                        }
                        g.insert(port.clone(), (slot.to_string(), class.clone(), at.clone()));
                    }
                }
                self.helmet_attach(&at, &port, &class);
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
            LogEvent::ContractEnded { at, mission, how } => {
                let word = match how.to_ascii_lowercase().as_str() {
                    "complete" | "completed" => "Complete".to_string(),
                    "abandon" | "abandoned" => "Abandoned".to_string(),
                    "fail" | "failed" => "Failed".to_string(),
                    _ => how.clone(),
                };
                let mut k = self.contracts.lock().unwrap();
                // "Contract Complete" may already have closed it.
                let open = k.is_open(&mission);
                if open {
                    k.finished(&mission, "", &word, &at);
                }
                drop(k);
                if open && !self.is_replaying() {
                    applog::info(&format!("Contract ended: {word}"));
                    self.publish();
                }
            }
            LogEvent::ContractNotice { at, mission, phrase, text } => {
                let changed = self.contracts.lock().unwrap().notice(&mission, &phrase, &text, &at);
                if changed && !self.is_replaying() {
                    self.publish();
                }
            }
            LogEvent::NamedNotice { at, phrase, name, mission } => {
                if self.blueprints.named_notice(&phrase, &name) {
                    self.on_log_event(LogEvent::BlueprintReceived { at, name, mission });
                }
            }
            LogEvent::BlueprintReceived { at, name, mission } => {
                {
                    let mut se = self.session.lock().unwrap();
                    se.seen(&at);
                    se.blueprints.push(name.clone());
                }
                let wanted = self.blueprints.is_wanted(&name);
                if self.channel() == "LIVE" && self.blueprints.add_received(&name, &at) {
                    applog::info(&format!("Blueprint received: {name}{}", if wanted { " (wanted)" } else { "" }));
                    let set = self.blueprints.set_progress(&name);
                    self.emit(CoreEvent::BlueprintReceived { name, wanted, set, mission });
                    self.emit(CoreEvent::BlueprintsChanged);
                }
            }
            LogEvent::GameVersion { version, branch, build } => {
                self.wake_telemetry();
                {
                    let mut g = self.game_version.lock().unwrap();
                    if !version.is_empty() { g.0 = version.clone(); }
                    if !branch.is_empty() { g.1 = branch; }
                    if !build.is_empty() { g.2 = build; }
                }
                if !version.is_empty() {
                    applog::info(&format!("Game version {version}"));
                    self.blueprints.set_game_version(&version);
                    // The game starts a new log each launch: while the Wiki's
                    // blueprint list is behind your game, this is when to look again.
                    if self.blueprints.needs_refresh(&version) {
                        self.start_blueprints(false);
                    }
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
                // Telemetry-off mode: the shop line's price is the transaction.
                if self.telemetry_paused() {
                    if let Some(price) = shop.price.filter(|p| p.is_finite() && *p > 0.0) {
                        let delta = if shop.kind == "buy" { -(price.round() as i64) } else { price.round() as i64 };
                        let here = self.compose().location.last().cloned().unwrap_or_default();
                        let t = self.ledger.lock().unwrap().add_from_log(delta, &desc, "shop", &here, &shop.at);
                        self.save_ledger();
                        self.emit(CoreEvent::Transaction(t));
                    }
                    return;
                }
                // If the balance already changed in the last 30s, label that entry.
                let recent = {
                    let l = self.ledger.lock().unwrap();
                    l.entries.last().filter(|t| (t.note.is_empty() || t.kind == "services" || t.kind == "claim") && is_recent(&t.at, 30)).cloned()
                };
                match recent {
                    Some(t) => {
                        // A shop line explains it better than a guess.
                        let t = self.ledger.lock().unwrap().label(&t.id, &desc, "shop").unwrap_or(t);
                        {
                            self.money_ctx.lock().unwrap().pending_claims.retain(|p| p.tx != t.id);
                        }
                        self.save_ledger();
                        self.emit(CoreEvent::Transaction(t));
                    }
                    None => *self.pending_shop.lock().unwrap() = Some((std::time::Instant::now(), desc)),
                }
            }
            LogEvent::Login { handle } => {
                self.wake_telemetry();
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

    /// Is this your handle? (False while it isn't known yet.)
    fn is_my_name(&self, name: &str) -> bool {
        let n = name.trim();
        !n.is_empty()
            && (self.handle().map(|h| h.eq_ignore_ascii_case(n)).unwrap_or(false)
                || self.log_handle.lock().unwrap().as_ref().map(|h| h.eq_ignore_ascii_case(n)).unwrap_or(false))
    }

    /// A death found in Game.log. If telemetry already recorded it (as a
    /// guess, with no names), that record is corrected instead of adding a
    /// second one. `from`..`to` is when it happened (downed to respawn).
    /// Health (percent) from telemetry at least `secs` seconds ago, if known.
    fn health_before_secs(&self, secs: u64) -> Option<f64> {
        let now = std::time::Instant::now();
        let q = self.health.lock().unwrap();
        q.iter().rev().find(|(t, _)| now.duration_since(*t) >= Duration::from_secs(secs)).map(|(_, h)| *h)
    }

    /// A backspace seen in Game.log (downed at full health, then respawned).
    /// If telemetry already recorded it, that record stands.
    fn log_backspace(&self, at: &str) {
        let near = {
            let kills = self.kills.lock().unwrap();
            kills.iter().rev().take(20).any(|k| {
                ["death", "backspace", "suicide"].contains(&k.kind.as_str())
                    && match (log_time(&k.at), log_time(at)) {
                        (Some(a), Some(b)) => (a - b).num_seconds().abs() <= 30,
                        _ => false,
                    }
            })
        };
        if near {
            return;
        }
        let me = self.handle().unwrap_or_else(|| "You".into());
        self.push_kill(KillRecord {
            id: new_id(),
            at: at.to_string(),
            killer: me.clone(),
            victim: me,
            weapon: String::new(),
            damage_type: "Backspace (downed at full health)".into(),
            zone: self.snapshot.lock().unwrap().location.join(" › "),
            kind: "backspace".into(),
            killer_npc: false,
            victim_npc: false,
            source: "gamelog".into(),
            guessed: false,
        });
    }

    fn log_death(&self, from: &str, to: &str, killer: &str, weapon: &str, cause: &str, zone: &str) {
        let me = self.handle().unwrap_or_else(|| "You".into());
        let (lo, hi) = (log_time(from).map(|t| t - chrono::Duration::seconds(30)), log_time(to).map(|t| t + chrono::Duration::seconds(30)));
        let updated = {
            let mut kills = self.kills.lock().unwrap();
            let hit = kills.iter_mut().rev().take(40).find(|k| {
                k.source == "telemetry"
                    && ["death", "backspace", "suicide"].contains(&k.kind.as_str())
                    && match (log_time(&k.at), lo, hi) {
                        (Some(t), Some(a), Some(b)) => t >= a && t <= b,
                        _ => false,
                    }
            });
            hit.map(|k| {
                // Telemetry saw a backspace (full health, not downed first) and
                // Game.log knows nothing more: since 4.4 a backspace also shows as
                // "downed", but at the same moment, not seconds before. Then it
                // stays a backspace. Downed well before means a real death.
                let same_moment = match (log_time(&k.at), log_time(from)) {
                    (Some(a), Some(b)) => (a - b).num_seconds().abs() <= 3,
                    _ => false,
                };
                if k.kind == "backspace" && same_moment && (killer.is_empty() || killer == "Unknown") {
                    k.guessed = false;
                    return k.clone();
                }
                k.at = from.to_string();
                k.kind = "death".into();
                k.guessed = false;
                k.source = "gamelog".into();
                k.killer = killer.to_string();
                k.killer_npc = is_npc(killer);
                k.weapon = weapon.to_string();
                k.damage_type = cause.to_string();
                k.zone = zone.to_string();
                k.clone()
            })
        };
        match updated {
            Some(rec) => {
                let _ = self.hist().save(KILLS, &*self.kills.lock().unwrap());
                self.emit(CoreEvent::Kill(rec));
            }
            None => self.push_kill(KillRecord {
                id: new_id(),
                at: from.to_string(),
                killer_npc: is_npc(killer),
                killer: killer.to_string(),
                victim: me,
                victim_npc: false,
                weapon: weapon.to_string(),
                damage_type: cause.to_string(),
                zone: zone.to_string(),
                kind: "death".into(),
                source: "gamelog".into(),
                guessed: false,
            }),
        }
    }

    /// Downed, then picked up (no respawn followed).
    fn log_revived(&self, at: &str) {
        let me = self.handle().unwrap_or_else(|| "You".into());
        self.push_kill(KillRecord {
            id: new_id(),
            at: at.to_string(),
            killer: String::new(),
            killer_npc: false,
            victim: me,
            victim_npc: false,
            weapon: String::new(),
            damage_type: "Downed, then revived".into(),
            zone: String::new(),
            kind: "revived".into(),
            source: "gamelog".into(),
            guessed: false,
        });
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

    /// What a balance drop with no shop line probably was: an insurance claim
    /// (a ship terminal was just used) or ship services (repair, refuel or
    /// rearm: you're landed and nothing else explains it). The game logs
    /// neither, so this is worked out from what was going on.
    fn guess_money(&self, tx: &Transaction, location: &[String]) -> Option<(String, &'static str)> {
        let mut c = self.money_ctx.lock().unwrap();
        // Accepting a contract that costs money (salvage rights and the like):
        // the charge comes within a second of the "Contract Accepted" notice.
        if let Some((_, name)) = c.contract.as_ref().filter(|(t, _)| t.elapsed() < Duration::from_secs(10)) {
            let note = format!("Contract: {name}");
            c.contract = None;
            return Some((note, "contract"));
        }
        // A refinery job you've just started tracking in Bastion: its charge.
        if let Some((_, what)) = c.refinery_job.as_ref().filter(|(t, _)| t.elapsed() < Duration::from_secs(300)) {
            let note = refinery_note(what);
            c.refinery_job = None;
            return Some((note, "refinery"));
        }
        let services = if c.landed() {
            let place = c.landing_places.get(&c.landing).and_then(|h| h.last().cloned()).or_else(|| location.last().cloned());
            Some((match place {
                Some(p) => format!("Ship services at {p}"),
                None => "Ship services".into(),
            }, "services"))
        } else {
            None
        };
        // The ship terminal opens for claims, but also for repairs and
        // refuelling: it's a claim only if a ship then comes out (checked in
        // `settle_claim_guess`).
        if c.ship_terminal.map(|t| t.elapsed() < Duration::from_secs(120)).unwrap_or(false) {
            let ship = c.last_spawn.as_ref().filter(|(t, _)| t.elapsed() < Duration::from_secs(60)).map(|(_, v)| v.clone());
            c.pending_claims.push(PendingClaim { when: std::time::Instant::now(), tx: tx.id.clone(), vehicle: ship, fallback: services.clone(), big: tx.delta <= -CLAIM_MIN });
            // Old ones confirmed long ago but never named: drop them.
            c.pending_claims.retain(|p| p.when.elapsed() < Duration::from_secs(1800));
            return Some(("Insurance claim".into(), "claim"));
        }
        services
    }

    /// A balance drop labelled as a claim with no ship coming out within a
    /// minute wasn't a claim: label it as what it otherwise looked like.
    pub fn settle_claim_guess(&self) {
        let undo: Vec<(String, Option<(String, &'static str)>)> = {
            let mut c = self.money_ctx.lock().unwrap();
            let (gone, keep): (Vec<PendingClaim>, Vec<PendingClaim>) =
                c.pending_claims.drain(..).partition(|p| p.vehicle.is_none() && p.when.elapsed() > Duration::from_secs(60));
            // A claimed ship doesn't always come out straight away (you can
            // retrieve it later), so a big charge stays a claim; small ones were
            // repairs or refuelling at the same terminal.
            let (gone, still): (Vec<PendingClaim>, Vec<PendingClaim>) = gone.into_iter().partition(|p| !p.big);
            drop(still);
            c.pending_claims = keep;
            gone.into_iter().map(|p| (p.tx, p.fallback)).collect()
        };
        for (id, fallback) in undo {
            let (note, kind) = fallback.unwrap_or((String::new(), ""));
            let t = self.ledger.lock().unwrap().label(&id, &note, kind);
            if let Some(t) = t {
                self.save_ledger();
                self.emit(CoreEvent::Transaction(t));
            }
        }
    }

    fn save_ledger(&self) {
        let _ = self.hist().save(LEDGER, &*self.ledger.lock().unwrap());
    }

    // --- API used by the UI ---------------------------------------------------

    /// Zip up logs, settings (token removed), a summary and the end of
    /// Game.log into Downloads. Returns the zip's path.
    pub fn export_diagnostics(&self, app_version: &str) -> Result<std::path::PathBuf> {
        let settings = self.settings();
        let mut sj = serde_json::to_value(&settings)?;
        if !settings.telemetry_passphrases.is_empty() {
            sj["telemetry_passphrases"] = json!("(removed)");
        }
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
            "schema_ready": true,
            "game_branch": gv.1,
            "game_build": gv.2,
        });
        // Downloads, not the Desktop: OneDrive often takes over the Desktop
        // folder, and files saved there end up somewhere people can't find.
        let dir = crate::updater::downloads_dir()
            .or_else(dirs::desktop_dir)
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

    fn bug_report_inputs(&self, app_version: &str, what: &str) -> crate::bugreport::Inputs<'_> {
        let s = self.settings();
        let mut sj = serde_json::to_value(&s).unwrap_or_default();
        for k in ["uex_token", "handle", "alt_handles", "account", "org_name", "sc_path", "game_log_path", "schema_path", "project_path"] {
            if sj.get(k).and_then(|v| v.as_str()).map(|v| !v.trim().is_empty()).unwrap_or(false) {
                sj[k] = json!("(removed)");
            }
        }
        // Passphrases: say which channels have one, never the words.
        if let Some(m) = sj.get("telemetry_passphrases").and_then(|v| v.as_object()).cloned() {
            sj["telemetry_passphrases"] = json!(m.iter().map(|(k, v)| (k.clone(), json!(if v.as_str().unwrap_or("").trim().is_empty() { "(empty)" } else { "(set)" }))).collect::<serde_json::Map<_, _>>());
        }
        let mut ids: Vec<String> = self.deaths.lock().unwrap().my_ids.iter().cloned().collect();
        ids.sort();
        let me = self.handle().or_else(|| self.log_handle.lock().unwrap().clone());
        crate::bugreport::Inputs {
            data_dir: self.store.dir(),
            game_log: self.game_log(),
            app_version: app_version.into(),
            game_version: self.game_version.lock().unwrap().0.clone(),
            settings_json: sj,
            what_happened: what.to_string(),
            me,
            my_ids: ids,
            org: Some(s.org_name.clone()).filter(|o| !o.trim().is_empty()),
            screenshots: vec![],
            alts: s.alt_handles.clone(),
            telemetry_fields: {
                let mut f = telemetry::field_paths(&self.raw.lock().unwrap());
                let c = self.snapshot.lock().unwrap().contract.as_ref().and_then(|c| c.get("source").and_then(|x| x.as_str()).map(String::from));
                f.insert(0, format!("(Dashboard contract from: {})\n", c.as_deref().unwrap_or("nothing")));
                f
            },
        }
    }

    /// What a bug report would hold, cleaned, for checking before it's saved:
    /// the last part of Game.log, and how many names and numbers were taken out.
    pub fn bug_report_preview(&self, app_version: &str) -> Value {
        let inputs = self.bug_report_inputs(app_version, "");
        let c = crate::bugreport::clean_logs(&inputs);
        let lines: Vec<&str> = c.game_log.lines().collect();
        let tail = lines[lines.len().saturating_sub(400)..].join("\n");
        json!({
            "game_log": tail,
            "game_log_lines": lines.len(),
            "app_logs": c.app_logs.iter().map(|(n, _)| n).collect::<Vec<_>>(),
            "replaced": c.replaced,
        })
    }

    /// Save a bug report zip in Downloads. Returns its path.
    pub fn export_bug_report(&self, app_version: &str, what: &str, screenshots: Vec<Vec<u8>>) -> Result<std::path::PathBuf> {
        let mut inputs = self.bug_report_inputs(app_version, what);
        inputs.screenshots = screenshots;
        // Downloads, not the Desktop: OneDrive often takes over the Desktop
        // folder, and files saved there end up somewhere people can't find.
        let dir = crate::updater::downloads_dir()
            .or_else(dirs::desktop_dir)
            .unwrap_or_else(|| self.store.dir().to_path_buf());
        let out = dir.join(format!("Bastion-bug-report-{}.zip", chrono::Local::now().format("%Y-%m-%d-%H%M")));
        let path = crate::bugreport::export(&inputs, &out)?;
        applog::info("Bug report saved");
        Ok(path)
    }

    /// Bastion's data folder.
    pub fn data_dir(&self) -> std::path::PathBuf {
        self.store.dir().to_path_buf()
    }

    /// A bug report zip as bytes (to send to Bastion's server), not saved anywhere.
    pub fn bug_report_bytes(&self, app_version: &str, what: &str, screenshots: Vec<Vec<u8>>) -> Result<Vec<u8>> {
        let mut inputs = self.bug_report_inputs(app_version, what);
        inputs.screenshots = screenshots;
        let tmp = self.store.dir().join(format!("bug-report-{}.zip.tmp", std::process::id()));
        let path = crate::bugreport::export(&inputs, &tmp)?;
        let bytes = std::fs::read(&path);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(&tmp);
        Ok(bytes?)
    }

    pub fn logs_dir(&self) -> std::path::PathBuf {
        self.store.dir().join("logs")
    }

    pub fn settings(&self) -> Settings {
        self.settings.read().unwrap().clone()
    }

    /// Change the touch screen window's settings. Saved straight away; nothing restarts.
    pub fn set_touch(&self, mut t: crate::settings::Touch) -> Result<crate::settings::Touch> {
        t.hotkey = t.hotkey.trim().to_string();
        let mut s = self.settings.write().unwrap();
        s.touch = t.clone();
        self.store.save(SETTINGS, &*s)?;
        Ok(t)
    }

    /// Change the overlay's settings. Saved straight away; nothing restarts.
    pub fn set_overlay(&self, mut o: crate::settings::Overlay) -> Result<crate::settings::Overlay> {
        o.tidy();
        let mut s = self.settings.write().unwrap();
        s.overlay = o.clone();
        self.store.save(SETTINGS, &*s)?;
        drop(s);
        self.emit(CoreEvent::OverlayChanged);
        Ok(o)
    }

    /// A sample pop-up on the overlay, from Settings.
    pub fn overlay_test(&self, style: &str) {
        self.emit(CoreEvent::OverlayTest { style: style.to_string() });
    }

    /// A Social Tools alert for the overlay. Only known alerts, short text.
    pub fn overlay_social(&self, alert: &str, title: &str, sub: &str, pill: &str, pill_sub: &str) {
        const SOCIAL: [&str; 8] = ["reminder", "event_moved", "trade_msg", "friend_req", "join_req", "friend_online", "party_req", "party_yes"];
        if !SOCIAL.contains(&alert) {
            return;
        }
        let cut = |t: &str, n: usize| t.chars().filter(|c| !c.is_control()).take(n).collect::<String>();
        self.emit(CoreEvent::OverlaySocial { alert: alert.into(), title: cut(title, 90), sub: cut(sub, 140), pill: cut(pill, 60), pill_sub: cut(pill_sub, 40) });
    }

    /// The language the UI is showing; the tray and Windows notifications follow it.
    pub fn set_language(&self, lang: &str) {
        *self.lang.write().unwrap() = crate::i18n::clean(lang);
    }
    pub fn lang(&self) -> &'static str {
        *self.lang.read().unwrap()
    }

    /// Game.log shows the game starting (a new log, or the login): retry the
    /// telemetry every second for a few minutes rather than every 10 s.
    /// Lines read while catching up on an old log don't count.
    fn wake_telemetry(&self) {
        if self.is_replaying() {
            return;
        }
        self.tele_wake.send_replace(std::time::Instant::now() + telemetry::FAST_FOR);
    }

    /// The theme to paint in: the chosen one, except an admin-only theme
    /// (the GP theme) when Bastion has seen someone else's handle.
    pub fn theme_now(&self) -> String {
        let t = self.settings.read().unwrap().theme.clone();
        if crate::settings::ADMIN_THEMES.contains(&t.as_str()) && !self.admin_allowed() { "default".into() } else { t }
    }

    /// Switch the theme. Saved straight away; nothing else restarts.
    pub fn set_theme(&self, theme: &str) -> Result<String> {
        let theme = if crate::settings::THEMES.contains(&theme) { theme } else { "default" };
        if crate::settings::ADMIN_THEMES.contains(&theme) && !self.admin_allowed() {
            anyhow::bail!("That theme is only for the org admin");
        }
        let theme = theme.to_string();
        let s = {
            let mut s = self.settings.write().unwrap();
            s.theme = theme.clone();
            s.clone()
        };
        self.store.save(SETTINGS, &s)?;
        self.emit(CoreEvent::ThemeChanged { theme: theme.clone() });
        Ok(theme)
    }

    /// Choose how you get between pages (Settings › Navigation). Saved straight away.
    pub fn set_nav(&self, style: &str, grid: bool) -> Result<serde_json::Value> {
        let style = if crate::settings::NAV_STYLES.contains(&style) { style } else { "bottom" }.to_string();
        let s = {
            let mut s = self.settings.write().unwrap();
            s.nav_style = style.clone();
            s.nav_grid = grid;
            s.clone()
        };
        self.store.save(SETTINGS, &s)?;
        Ok(serde_json::json!({ "style": style, "grid": grid }))
    }

    /// AFK warning settings. Saved straight away.
    pub fn set_afk(&self, a: crate::settings::Afk) -> Result<crate::settings::Afk> {
        let a = a.fixed();
        let s = {
            let mut s = self.settings.write().unwrap();
            s.afk = a.clone();
            s.clone()
        };
        self.store.save(SETTINGS, &s)?;
        Ok(a)
    }

    /// Every few seconds, from the app: is Star Citizen in front, and how many
    /// seconds since any key or mouse input (None where Windows can't say).
    /// Warns once per step (first, then last), on the overlay when the game is
    /// in front and the overlay is on, otherwise by returning the text for a
    /// Windows notification. Never presses anything.
    /// Keep track of where your helmet is (head, hip, or none since your
    /// character loaded without one).
    fn helmet_attach(&self, at: &str, port: &str, class: &str) {
        let mut h = self.helmet.lock().unwrap();
        let before = (h.at.clone(), h.class.clone());
        if port.eq_ignore_ascii_case("Head_ItemPort") {
            // Your character (re)loaded. Its gear comes in a burst around the
            // head: a helmet logged within 3 seconds of it is still on you (one
            // logged just after sets it again below). Otherwise there's none.
            let now = chrono::DateTime::parse_from_rfc3339(at).ok();
            let g = self.gear.lock().unwrap();
            let near = g.iter().find(|(k, (s, _, t))| {
                s == "Helmet"
                    && (k.eq_ignore_ascii_case("armor_helmet") || k.eq_ignore_ascii_case("helmethook_attach"))
                    && matches!((chrono::DateTime::parse_from_rfc3339(t).ok(), now), (Some(a), Some(b)) if (b - a).num_seconds().abs() <= 3)
            });
            match near {
                Some((k, (_, c, _))) => {
                    h.at = if k.eq_ignore_ascii_case("helmethook_attach") { "hip" } else { "head" }.into();
                    h.class = c.clone();
                }
                None => {
                    h.at = "off".into();
                    h.class.clear();
                }
            }
        } else if port.eq_ignore_ascii_case("Armor_Helmet") || port.eq_ignore_ascii_case("helmethook_attach") {
            h.at = if port.eq_ignore_ascii_case("helmethook_attach") { "hip" } else { "head" }.into();
            h.class = class.to_string();
        }
        let changed = before != (h.at.clone(), h.class.clone());
        drop(h);
        if changed {
            self.emit_helmet(None);
        }
    }

    fn emit_helmet(&self, remind: Option<String>) {
        let (at, class) = {
            let h = self.helmet.lock().unwrap();
            (h.at.clone(), h.class.clone())
        };
        let name = if class.is_empty() { String::new() } else { self.names.resolve(&crate::names::key(&class)).name };
        self.emit(CoreEvent::Helmet { at: if at.is_empty() { "unknown".into() } else { at }, name, remind });
    }

    /// Where your helmet is, for the UI: "head", "hip", "off" or "unknown".
    pub fn helmet_status(&self) -> Value {
        let h = self.helmet.lock().unwrap();
        let name = if h.class.is_empty() { String::new() } else { self.names.resolve(&crate::names::key(&h.class)).name };
        json!({ "at": if h.at.is_empty() { "unknown" } else { h.at.as_str() }, "name": name })
    }

    /// Leaving a station or city, or a ship delivered: remind you if your
    /// helmet isn't on your head. Not while catching up on an old log, and at
    /// most once every two minutes.
    fn helmet_remind(&self, why: &str) {
        if self.is_replaying() {
            return;
        }
        let set = self.settings.read().unwrap().helmet.clone();
        if !set.on || (why == "leave" && !set.leave_armistice) || (why == "ship" && !set.ship_out) {
            return;
        }
        let (at, name) = {
            let mut h = self.helmet.lock().unwrap();
            let due = match h.at.as_str() {
                "off" => true,
                "hip" => set.hip,
                _ => false,
            };
            if !due || h.last_remind.map(|t| t.elapsed().as_secs() < 120).unwrap_or(false) {
                return;
            }
            h.last_remind = Some(std::time::Instant::now());
            let name = if h.class.is_empty() { String::new() } else { self.names.resolve(&crate::names::key(&h.class)).name };
            (h.at.clone(), name)
        };
        let title = if at == "hip" { "Your helmet is on your hip" } else { "No helmet on" }.to_string();
        let when = if why == "ship" { "Your ship is out." } else { "You've left the armistice zone." };
        let sub = if at == "hip" {
            format!("{when} Put {} on before you step outside.", if name.is_empty() { "it".to_string() } else { name.clone() })
        } else {
            format!("{when} Bastion hasn't seen a helmet on you since you loaded in.")
        };
        crate::applog::info(&format!("Helmet reminder ({why}): {at}"));
        let overlay_on = self.settings.read().unwrap().overlay.on;
        if overlay_on {
            self.emit(CoreEvent::OverlaySocial { alert: "helmet".into(), title: title.clone(), sub: sub.clone(),
                pill: if at == "hip" { "Helmet on hip".into() } else { "No helmet".into() }, pill_sub: String::new() });
        }
        self.emit_helmet(Some(format!("{title}. {sub}")));
    }

    pub fn afk_tick(&self, front: bool, idle: Option<u64>) -> Option<String> {
        let a = self.settings.read().unwrap().afk.clone().fixed();
        let overlay_on = self.settings.read().unwrap().overlay.on;
        let running = self.game_running.load(std::sync::atomic::Ordering::Relaxed);
        let snap = self.snapshot.lock().unwrap().clone();
        let mut st = self.afk_state.lock().unwrap();
        let Some(mut idle) = idle.filter(|_| a.on && running) else {
            let changed = st.state != "off";
            *st = AfkState { state: "off".into(), ..AfkState::default() };
            drop(st);
            if changed {
                self.emit(CoreEvent::Afk { state: "off".into(), minutes: 0, front });
            }
            return None;
        };
        // Alt-tabbed: input in other programs doesn't reach the game, so count
        // from the last input while the game was in front (or the system's
        // idle time, if that's longer).
        if front {
            st.game_seen = Some((std::time::Instant::now(), idle));
        } else {
            let base = *st.game_seen.get_or_insert((std::time::Instant::now(), idle));
            idle = idle.max(base.1 + base.0.elapsed().as_secs());
        }
        // Flying with a stick: the ship's speed changing counts as activity.
        if a.stick {
            let sp = snap.ship.as_ref().and_then(|s| s.get("speed")).and_then(|v| v.as_f64());
            if let (Some(n), Some(o)) = (sp, st.speed) {
                if (n - o).abs() > 0.5 {
                    st.moved_at = Some(std::time::Instant::now());
                }
            }
            st.speed = sp;
            if let Some(t) = st.moved_at {
                idle = idle.min(t.elapsed().as_secs());
            }
        }
        let menu = snap.game.as_ref().and_then(|g| g.get("menu_open")).and_then(|v| v.as_bool()).unwrap_or(false);
        let mut level = afk_level(idle, &a);
        if (menu && !a.menus) || (!front && !a.alt_tabbed) {
            level = 0;
        }
        let minutes = idle / 60;
        let state = ["active", "warn", "last"][level as usize].to_string();
        let mut notify = None;
        if level > st.level {
            let lang = self.lang();
            let (title, sub) = if level == 2 {
                (crate::i18n::tr(lang, "Last warning: still AFK?", None), crate::i18n::tr(lang, "No input for {0} minutes. The game may kick you soon.", Some(minutes)))
            } else {
                (crate::i18n::tr(lang, "AFK warning", None), crate::i18n::tr(lang, "No input for {0} minutes. The AFK kick may be coming.", Some(minutes)))
            };
            crate::applog::info(&format!("AFK {}: {minutes} min without input{}", if level == 2 { "last warning" } else { "warning" }, if front { "" } else { " (alt-tabbed)" }));
            if front && overlay_on {
                self.emit(CoreEvent::OverlaySocial {
                    alert: if level == 2 { "afk_last" } else { "afk" }.into(),
                    title,
                    sub: format!("{sub} Press any key or move the mouse."),
                    pill: format!("AFK? {minutes} min"),
                    pill_sub: "No input".into(),
                });
            } else {
                notify = Some(if front { sub } else { format!("Star Citizen has had no input for {minutes} minutes and you're alt-tabbed. Go back before the AFK kick.") });
            }
        } else if level == 0 && st.level > 0 {
            crate::applog::info("AFK warning cleared: input again");
        }
        let changed = st.state != state || st.minutes != minutes || st.front != front;
        st.level = level;
        st.state = state.clone();
        st.minutes = minutes;
        st.front = front;
        drop(st);
        if changed {
            self.emit(CoreEvent::Afk { state, minutes, front });
        }
        notify
    }

    /// Bastion's Wikelo list: every contract with what he wants for it
    /// (built-in, from the Star Citizen Wiki).
    pub fn wikelo(&self) -> Value {
        serde_json::from_str(include_str!("../data/wikelo.json")).unwrap_or(Value::Null)
    }

    /// Your Wikelo goals and heads-ups (Database › Wikelo). Saved straight away.
    /// Only contracts in Bastion's list, each once; only the known heads-ups.
    pub fn set_wikelo(&self, goals: &[String], alerts: &[String]) -> Result<serde_json::Value> {
        let known = self.wikelo();
        let names: std::collections::HashSet<&str> =
            known["contracts"].as_array().map(|a| a.iter().filter_map(|c| c["contract"].as_str()).collect()).unwrap_or_default();
        let mut g: Vec<String> = Vec::new();
        for x in goals {
            if names.contains(x.as_str()) && !g.contains(x) && g.len() < 60 {
                g.push(x.clone());
            }
        }
        let a: Vec<String> = crate::settings::WIKELO_ALERTS.iter().filter(|k| alerts.iter().any(|x| x == *k)).map(|k| k.to_string()).collect();
        let s = {
            let mut s = self.settings.write().unwrap();
            s.wikelo_goals = g.clone();
            s.wikelo_alerts = a.clone();
            s.clone()
        };
        self.store.save(SETTINGS, &s)?;
        Ok(serde_json::json!({ "goals": g, "alerts": a }))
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

    pub fn save_settings(self: &Arc<Self>, mut s: Settings) -> Result<()> {
        if crate::settings::ADMIN_THEMES.contains(&s.theme.as_str()) && !self.admin_allowed() {
            s.theme = self.settings.read().unwrap().theme.clone();
        }
        s.overlay.tidy();
        s.dock.tidy();
        s.rs_scan.tidy();
        s.afk = s.afk.clone().fixed();
        s.sounds = s.sounds.clone().fixed();
        // Alts: tidy the list; an alt that's removed (or became the main) stops being shown.
        let mut seen = std::collections::HashSet::new();
        let main = s.handle.trim().to_lowercase();
        s.alt_handles = s.alt_handles.iter().map(|h| h.trim().to_string())
            .filter(|h| !h.is_empty() && h.to_lowercase() != main && seen.insert(h.to_lowercase()))
            .collect();
        if active_alt(&s).is_none() {
            s.account = String::new();
        }
        let before = self.alt();
        let after = active_alt(&s);
        if before != after {
            self.save_account_data();
        }
        self.store.save(SETTINGS, &s)?;
        applog::info("Settings saved");
        *self.settings.write().unwrap() = s;
        if before != after {
            self.load_account_data()?;
            self.emit(CoreEvent::Resync);
        }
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
        // Read on its own, before any other lock (afk_tick takes others while holding it).
        let afk_now = {
            let a = self.afk_state.lock().unwrap();
            json!({ "state": if a.state.is_empty() { "off" } else { a.state.as_str() }, "minutes": a.minutes, "front": a.front })
        };
        let ledger = self.ledger.lock().unwrap();
        let snap = self.snapshot.lock().unwrap().clone();
        let session_net = match (ledger.session_start, snap.uec_balance) {
            (Some(a), Some(b)) => Some(b - a),
            _ => None,
        };
        let session_v = {
            let se = self.session.lock().unwrap().clone();
            let live = !se.ended && self.game_running.load(std::sync::atomic::Ordering::Relaxed);
            let mut v = json!(se);
            v["live"] = json!(live);
            v
        };
        let play_total = {
            let span = self.live_span();
            let p = self.play.lock().unwrap();
            p.total_except(span.as_ref().map(|s| s.0.as_str())) + span.and_then(|(a, b)| crate::playtime::minutes_between(&a, &b)).unwrap_or(0) as u64
        };
        json!({
            "snapshot": snap,
            "statuses": *self.statuses.lock().unwrap(),
            "handle": self.handle(),
            "session_net": session_net,
            "session": session_v,
            "party": self.party.lock().unwrap().0.iter().map(|(n, at)| json!({ "name": n, "since": at })).collect::<Vec<_>>(),
            "play_total_minutes": play_total,
            "play_estimated": self.play.lock().unwrap().estimate_minutes > 0,
            "org_name": self.settings.read().unwrap().org_name,
            "schema_ready": true,
            "gear": self.gear(),
            "game": self.game_info(),
            "game_version_set": self.settings.read().unwrap().game_version,
            "theme": self.theme_now(),
            "nav": { "style": self.settings.read().unwrap().nav_style, "grid": self.settings.read().unwrap().nav_grid },
            "wikelo": { "goals": self.settings.read().unwrap().wikelo_goals, "alerts": self.settings.read().unwrap().wikelo_alerts },
            "afk": self.settings.read().unwrap().afk,
            "afk_now": afk_now,
            "helmet": self.helmet_status(),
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

    /// Add a transaction Bastion missed. It's marked as added by you and
    /// doesn't change the balance Bastion tracks.
    pub fn add_transaction(&self, delta: i64, note: &str, location: &str, at: Option<&str>) -> Result<Transaction> {
        if delta == 0 {
            return Err(anyhow!("Enter an amount"));
        }
        let at = at
            .and_then(|a| chrono::DateTime::parse_from_rfc3339(a).ok())
            .map(|d| d.with_timezone(&chrono::Utc).to_rfc3339())
            .unwrap_or_else(|| chrono::Utc::now().to_rfc3339());
        let t = self.ledger.lock().unwrap().add_manual(delta, note.trim(), location.trim(), &at);
        self.save_ledger();
        applog::info(&format!("Transaction added by hand: {:+}", delta));
        self.emit(CoreEvent::Transaction(t.clone()));
        Ok(t)
    }

    /// Change what kind a transaction is (when Bastion's guess was wrong).
    pub fn set_transaction_kind(&self, id: &str, kind: &str) -> Result<Transaction> {
        if !["", "shop", "services", "claim", "contract", "mission"].contains(&kind) {
            return Err(anyhow!("Unknown kind"));
        }
        let t = {
            let mut l = self.ledger.lock().unwrap();
            let e = l.entries.iter_mut().find(|e| e.id == id).ok_or_else(|| anyhow!("Transaction not found"))?;
            if e.kind == "manual" {
                return Err(anyhow!("Entries you added stay marked as added by you"));
            }
            e.kind = kind.to_string();
            e.clone()
        };
        self.money_ctx.lock().unwrap().pending_claims.retain(|p| p.tx != id);
        self.save_ledger();
        Ok(t)
    }

    /// Remove a transaction you added yourself.
    pub fn remove_transaction(&self, id: &str) -> Result<()> {
        if !self.ledger.lock().unwrap().remove_manual(id) {
            return Err(anyhow!("Only transactions you added yourself can be removed"));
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
        // Ships added from UEX before 0.3.11 kept its HTML codes ("Grey&apos;s Market").
        crate::uex::unescape_all(&mut v);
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
/// A ship's or item's picture address only if it's already known (no
    /// lookups), and its saved copy if there is one (small first), for fast
    /// thumbnails: (address, saved file or ""). `key` is a ship name or "uuid:<id>".
    pub fn known_thumb(&self, key: &str, px: u32) -> (String, String) {
        let url = if key.starts_with("uuid:") { self.names.image(key) } else { self.names.ship_image(key) };
        if url.is_empty() {
            return (url, String::new());
        }
        let saved = small_pic(&url, px).and_then(|s| self.picture_saved(&s)).or_else(|| self.picture_saved(&url)).unwrap_or_default();
        (url, saved)
    }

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
        serde_json::json!({"image": image, "info": self.names.info(&key), "ours": self.names.has_override(uuid)})
    }

    /// The Bastion team's item pictures, from Bastion's server.
    pub fn set_item_pictures(&self, list: std::collections::HashMap<String, String>) {
        self.names.set_overrides(list);
    }
    pub fn set_item_picture(&self, uuid: &str, url: Option<String>) {
        self.names.set_override(uuid, url);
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

    /// The alt RSI account being shown, if any (None = your main account).
    fn alt(&self) -> Option<String> {
        active_alt(&self.settings.read().unwrap())
    }

    /// This RSI account's own store (hangar, blueprints): not tied to an install.
    fn acct(&self) -> Store {
        account_store(&self.store, self.alt().as_deref())
    }

    /// The RSI account Bastion is showing, by handle ("" if not known).
    pub fn showing_account(&self) -> String {
        let s = self.settings.read().unwrap();
        active_alt(&s).unwrap_or_else(|| s.handle.trim().to_string())
    }

    /// May what the game does now be recorded? Not when the game is logged in
    /// as one of your accounts and Bastion is showing another: one account's
    /// play never goes into another's history. Without alts, always.
    fn recording_ok(&self) -> bool {
        let (has_alts, showing) = {
            let s = self.settings.read().unwrap();
            (!s.alt_handles.is_empty(), active_alt(&s).unwrap_or_else(|| s.handle.trim().to_string()))
        };
        if !has_alts || showing.is_empty() {
            return true;
        }
        let who = self.log_handle.lock().unwrap().clone();
        who.map(|w| w.trim().eq_ignore_ascii_case(&showing)).unwrap_or(true)
    }

    /// Which game logs belong to the account shown (by their login handle).
    /// None without alts: every log is yours. Logs with no login, or another
    /// handle that isn't one of your alts, count for your main account.
    fn log_owner(&self) -> Option<Box<dyn Fn(Option<&str>) -> bool + Send>> {
        let s = self.settings.read().unwrap();
        if s.alt_handles.is_empty() {
            return None;
        }
        let alts: Vec<String> = s.alt_handles.iter().map(|h| h.trim().to_lowercase()).collect();
        Some(match active_alt(&s) {
            Some(a) => {
                let a = a.to_lowercase();
                Box::new(move |h: Option<&str>| h.map(|h| h.trim().to_lowercase() == a).unwrap_or(false))
            }
            None => Box::new(move |h: Option<&str>| h.map(|h| !alts.contains(&h.trim().to_lowercase())).unwrap_or(true)),
        })
    }

    /// For the app: your accounts, which one is shown, who the game is
    /// logged in as, and whether Bastion is recording.
    fn account_info(&self) -> Value {
        let (main, alts) = {
            let s = self.settings.read().unwrap();
            (s.handle.trim().to_string(), s.alt_handles.iter().map(|h| h.trim().to_string()).filter(|h| !h.is_empty()).collect::<Vec<_>>())
        };
        json!({
            "main": main,
            "alts": alts,
            "showing": self.showing_account(),
            "in_game": self.log_handle.lock().unwrap().clone(),
            "recording": self.recording_ok(),
        })
    }

    /// Show another of your RSI accounts ("" or the main handle = main).
    /// Saves this account's history and loads the other's. Only you switch.
    pub fn switch_account(self: &Arc<Self>, name: &str) -> Result<()> {
        let mut s = self.settings();
        let target = if name.trim().is_empty() || name.trim().eq_ignore_ascii_case(s.handle.trim()) {
            String::new()
        } else {
            match s.alt_handles.iter().find(|h| h.trim().eq_ignore_ascii_case(name.trim())) {
                Some(h) => h.trim().to_string(),
                None => return Err(anyhow!("{name} isn't one of your accounts. Add it in Settings › Setup first.")),
            }
        };
        let before = active_alt(&s);
        s.account = target;
        let after = active_alt(&s);
        if before == after {
            return Ok(());
        }
        self.save_account_data();
        self.store.save(SETTINGS, &s)?;
        *self.settings.write().unwrap() = s;
        self.load_account_data()?;
        applog::info(&format!("Now showing RSI account {}", if after.is_some() { "an alt" } else { "main" }));
        self.start_services();
        self.emit(CoreEvent::Resync);
        // Play time and blueprints from this account's saved game logs.
        let me = Arc::clone(self);
        std::thread::spawn(move || {
            me.scan_play_logs();
            let flag = me.acct().path("blueprints_scanned_v1");
            if !flag.exists() {
                me.scan_blueprint_logs();
                let _ = std::fs::write(&flag, "1");
            }
            me.emit(CoreEvent::Resync);
        });
        Ok(())
    }

    fn save_account_data(&self) {
        if self.recording_ok() {
            self.record_session();
        }
        let h = self.hist();
        let _ = h.save(LEDGER, &*self.ledger.lock().unwrap());
        let _ = h.save(KILLS, &*self.kills.lock().unwrap());
        let _ = h.save(STASH, &*self.stash.lock().unwrap());
        let _ = self.acct().save(FLEET, &*self.fleet.lock().unwrap());
    }

    /// Load the shown account's history (for the install being followed),
    /// hangar and blueprints.
    fn load_account_data(&self) -> Result<()> {
        let alt = self.alt();
        let hist = history_store(&self.store, &self.channel(), alt.as_deref())?;
        *self.ledger.lock().unwrap() = hist.load(LEDGER);
        *self.kills.lock().unwrap() = hist.load(KILLS);
        *self.stash.lock().unwrap() = load_stash(&hist);
        *self.play.lock().unwrap() = hist.load(crate::playtime::FILE);
        *self.hist.write().unwrap() = hist;
        let acct = account_store(&self.store, alt.as_deref());
        *self.fleet.lock().unwrap() = acct.load(FLEET);
        self.blueprints.set_player(acct);
        self.contracts.lock().unwrap().clear();
        Ok(())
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

    /// Your keybindings for the install being followed: the game's saved
    /// changes (actionmaps.xml) and any layouts exported from the game.
    /// Read-only; files that can't be read are reported, not fatal.
    pub fn keybinds(&self) -> Value {
        let dir = self.game_dir();
        let mut layouts = Vec::new();
        let mut errors = Vec::new();
        for f in crate::keybinds::files(&dir) {
            match crate::keybinds::read(&f) {
                Ok(l) => layouts.push(l),
                Err(e) => errors.push(format!("{}: {e:#}", f.display())),
            }
        }
        json!({ "channel": self.channel(), "folder": dir.display().to_string(), "layouts": layouts, "errors": errors, "defaults": crate::keybinds::defaults() })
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
        let new_hist = history_store(&self.store, channel, self.alt().as_deref())?;
        {
            let old = self.hist();
            let _ = old.save(LEDGER, &*self.ledger.lock().unwrap());
            let _ = old.save(KILLS, &*self.kills.lock().unwrap());
            let _ = old.save(STASH, &*self.stash.lock().unwrap());
        }
        *self.ledger.lock().unwrap() = new_hist.load(LEDGER);
        *self.kills.lock().unwrap() = new_hist.load(KILLS);
        *self.stash.lock().unwrap() = load_stash(&new_hist);
        self.record_session();
        *self.play.lock().unwrap() = new_hist.load(crate::playtime::FILE);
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
        {
            // Once at start-up: sessions from the saved game logs of every install.
            let me = Arc::clone(self);
            rt.spawn_blocking(move || {
                let n = me.scan_play_logs();
                applog::info(&format!("Play time: read {n} game logs"));
                me.check_running();
            });
        }
        rt.spawn(async move {
            let mut tick: u64 = 0;
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                tick += 1;
                if tick % 4 == 0 {
                    let m = Arc::clone(&me);
                    let _ = tokio::task::spawn_blocking(move || m.check_running()).await;
                }
                let want = me.wanted_channel();
                if want != me.channel() {
                    if let Err(e) = me.switch_channel(&want) {
                        applog::info(&format!("Couldn't switch to {want}: {e:#}"));
                    }
                }
            }
        });
    }

    // ---- Play time ----

    /// Is the session being played right now?
    fn session_live(&self) -> bool {
        !self.session.lock().unwrap().ended && self.game_running.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// Save the current session to play time (or lengthen it).
    fn record_session(&self) {
        if !self.recording_ok() {
            return;
        }
        let (s, e) = {
            let se = self.session.lock().unwrap();
            (se.started_at.clone(), se.last_at.clone())
        };
        let (Some(s), Some(e)) = (s, e) else { return };
        let mut p = self.play.lock().unwrap();
        if p.add(&s, &e, "live") {
            let _ = self.hist().save(crate::playtime::FILE, &*p);
        }
    }

    /// Is the game running? When it stops, the session is saved to play time.
    pub fn check_running(&self) {
        // Also on this timer: claims that no ship came out for (so they're
        // fixed even if the game sends nothing new).
        self.settle_claim_guess();
        let running = crate::playtime::game_running(&self.game_log());
        let was = self.game_running.swap(running, std::sync::atomic::Ordering::Relaxed);
        // The game just started: a session is going, whatever an earlier quit said.
        if running && !was {
            self.session.lock().unwrap().ended = false;
        }
        let live = self.session_live();
        let record = {
            let mut se = self.session.lock().unwrap();
            if live {
                se.recorded = false;
                false
            } else if !se.recorded && se.started_at.is_some() {
                se.recorded = true;
                true
            } else {
                false
            }
        };
        if record {
            self.record_session();
        }
        if was != running {
            applog::info(if running { "Star Citizen is running" } else { "Star Citizen isn't running" });
            // The game quit or crashed: what telemetry last said (seated, ship,
            // fuel, quantum, vitals) no longer holds, and Game.log's "in a
            // vehicle" ended with it. Clear them so nothing shows stale.
            if was && !running {
                *self.tele_snap.lock().unwrap() = Snapshot::default();
                *self.raw.lock().unwrap() = Value::Null;
                *self.log_vehicle.lock().unwrap() = None;
                // Not getting out of the ship: it wasn't left anywhere, so the
                // fleet's "where your ships are" stays as it was.
                self.snapshot.lock().unwrap().vehicle = None;
            }
            self.publish();
        }
    }

    /// Read the start and end of every saved game log of every install into
    /// that install's play time. Returns how many logs were read.
    pub fn scan_play_logs(&self) -> usize {
        let installs = self.installs.lock().unwrap().clone();
        let current = self.channel();
        let custom = self.settings.read().unwrap().game_log_path.trim().to_string();
        let mut read = 0;
        let mut jobs: Vec<(String, std::path::PathBuf)> = installs.iter().map(|i| (i.channel.clone(), i.game_log())).collect();
        if !custom.is_empty() {
            jobs.retain(|(c, _)| c != &current);
            jobs.push((current.clone(), std::path::PathBuf::from(custom)));
        }
        let owner = self.log_owner();
        let keep = owner.as_ref().map(|f| f.as_ref() as &dyn Fn(Option<&str>) -> bool);
        for (ch, log) in jobs {
            if ch == current {
                let mut p = self.play.lock().unwrap();
                let before = p.sessions.clone();
                read += crate::playtime::scan_into_for(&mut p, &log, keep);
                if p.sessions != before {
                    let _ = self.hist().save(crate::playtime::FILE, &*p);
                }
            } else if let Ok(store) = history_store(&self.store, &ch, self.alt().as_deref()) {
                let mut p: crate::playtime::PlayLog = store.load(crate::playtime::FILE);
                let before = p.sessions.clone();
                read += crate::playtime::scan_into_for(&mut p, &log, keep);
                if p.sessions != before {
                    let _ = store.save(crate::playtime::FILE, &p);
                }
            }
        }
        read
    }

    /// The session in progress (start, end so far): to now while playing.
    fn live_span(&self) -> Option<(String, String)> {
        let se = self.session.lock().unwrap();
        let start = se.started_at.clone()?;
        let end = if self.game_running.load(std::sync::atomic::Ordering::Relaxed) && !se.ended {
            chrono::Utc::now().to_rfc3339()
        } else {
            se.last_at.clone()?
        };
        Some((start, end))
    }

    /// The player's estimate of time played before the saved logs, for an
    /// install (LIVE by default). 0 clears it.
    pub fn set_play_estimate(&self, channel: Option<&str>, minutes: u64, since: &str) -> Result<()> {
        let ch = channel.filter(|c| !c.is_empty()).unwrap_or("LIVE");
        if ch == self.channel() {
            let mut p = self.play.lock().unwrap();
            p.set_estimate(minutes, since);
            self.hist().save(crate::playtime::FILE, &*p)?;
        } else {
            let store = history_store(&self.store, ch, self.alt().as_deref())?;
            let mut p: crate::playtime::PlayLog = store.load(crate::playtime::FILE);
            p.set_estimate(minutes, since);
            store.save(crate::playtime::FILE, &p)?;
        }
        applog::info(&format!("Play time estimate for {ch}: {} h", minutes / 60));
        self.publish();
        Ok(())
    }

    /// Play time for an install (LIVE by default): totals and recent sessions.
    pub fn play_time(&self, channel: Option<&str>) -> Value {
        let current = self.channel();
        let ch = channel.filter(|c| !c.is_empty()).unwrap_or("LIVE");
        let now = chrono::Utc::now();
        let mut v = if ch == current {
            let span = self.live_span();
            self.play.lock().unwrap().summary(span.as_ref().map(|(a, b)| (a.as_str(), b.as_str())), now)
        } else {
            let p: crate::playtime::PlayLog = history_store(&self.store, ch, self.alt().as_deref()).map(|s| s.load(crate::playtime::FILE)).unwrap_or_default();
            p.summary(None, now)
        };
        v["channel"] = json!(ch);
        v["channels"] = json!(self.channels_with_history());
        v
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

    // ---- Touch screen layouts and game action keys ---------------------------

    /// The touch screen's saved layouts (dashboard tabs, cockpit layouts, MFDs),
    /// kept in Bastion's data folder so they survive restarts and reinstalls.
    pub fn touch_layouts(&self) -> Value {
        self.store.load::<Option<Value>>(TOUCH_LAYOUTS).unwrap_or(Value::Null)
    }

    pub fn save_touch_layouts(&self, v: &Value) -> Result<()> {
        if !v.is_object() {
            anyhow::bail!("Touch screen layouts must be an object");
        }
        let size = serde_json::to_vec(v)?.len();
        if size > 4 * 1024 * 1024 {
            anyhow::bail!("Touch screen layouts are too big to save");
        }
        self.store.save(TOUCH_LAYOUTS, v)
    }

    /// Address, passphrase and schema for a one-off call to the game. Game
    /// actions use the same official telemetry connection as everything else.
    fn action_target(&self, name: &str) -> Result<(String, Option<String>, prost_reflect::MethodDescriptor)> {
        let s = self.settings();
        if !s.telemetry_enabled || self.telemetry_paused() {
            anyhow::bail!("Game actions need the game's telemetry: turn it on in Settings › Telemetry");
        }
        let passphrase = s.telemetry_passphrases.get(&self.channel()).map(|p| p.trim().to_string()).filter(|p| !p.is_empty());
        let picked = s.schema_path.trim().to_string();
        let pool = if picked.is_empty() { schema::load_official() } else { schema::load_protoset(std::path::Path::new(&picked)) }?;
        let method = schema::find_method(&pool, name)?;
        Ok((s.grpc_addr.clone(), passphrase, method))
    }

    /// The actions the game lets a device trigger (its own list; it leaves combat out).
    pub async fn game_actions(&self) -> Result<Value> {
        let (addr, pass, method) = self.action_target("ListTriggerableActions")?;
        let req = prost_reflect::DynamicMessage::new(method.input());
        let v = telemetry::unary(&addr, pass.as_deref(), &method, req).await.map_err(|e| anyhow!(game_action_error(&e)))?;
        Ok(json!({ "actions": telemetry::actions_list(&v) }))
    }

    /// One game action, because the player tapped a key. Bastion never repeats,
    /// chains or times these: one tap sends one request. A key that is tapped
    /// again within a moment is ignored here too, on top of the game's own limit.
    pub async fn trigger_game_action(&self, name: &str, hold_ms: Option<u32>) -> Result<Value> {
        let name = name.trim();
        if name.is_empty() || name.len() > 128 || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.') {
            anyhow::bail!("That isn't a game action");
        }
        {
            static LAST: std::sync::OnceLock<Mutex<std::collections::HashMap<String, std::time::Instant>>> = std::sync::OnceLock::new();
            let mut m = LAST.get_or_init(|| Mutex::new(Default::default())).lock().unwrap();
            let now = std::time::Instant::now();
            if let Some(t) = m.get(name) {
                if now.duration_since(*t) < Duration::from_millis(250) {
                    return Ok(json!({ "status": "rate_limited", "message": "Tapped again too quickly" }));
                }
            }
            m.insert(name.to_string(), now);
        }
        let (addr, pass, method) = self.action_target("TriggerGameAction")?;
        let mut req = prost_reflect::DynamicMessage::new(method.input());
        req.set_field_by_name("action_name", prost_reflect::Value::String(name.to_string()));
        if let Some(ms) = hold_ms.filter(|m| *m > 0) {
            req.set_field_by_name("hold_ms", prost_reflect::Value::U32(ms.min(10_000)));
        }
        let v = telemetry::unary(&addr, pass.as_deref(), &method, req).await.map_err(|e| anyhow!(game_action_error(&e)))?;
        applog::info(&format!("Game action {name}: {}", telemetry::action_status(&v)));
        Ok(json!({ "status": telemetry::action_status(&v), "message": v.get("message").and_then(|m| m.as_str()).unwrap_or("") }))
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
        let dir = crate::updater::downloads_dir().or_else(dirs::desktop_dir).unwrap_or_else(|| self.store.dir().to_path_buf());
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
        // Once per account and channel: servers joined before Bastion kept a history.
        let sflag = self.acct().path(&format!("shards_scanned_v1_{}", self.channel()));
        if !sflag.exists() {
            let me = Arc::clone(self);
            rt.spawn_blocking(move || {
                me.scan_shard_logs();
                let _ = std::fs::write(&sflag, "1");
            });
        }
        // Once: pick up blueprints received before Bastion watched for them.
        let flag = self.acct().path("blueprints_scanned_v1");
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
            me.blueprints.set_game_version(&gv);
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

    /// Find deaths, revives and ship losses in Game.log and the saved logs
    /// in logbackups (only Game.log is read on start). Safe to run again:
    /// what's already in the kill feed isn't added twice.
    pub fn scan_death_logs(self: &Arc<Self>) -> Value {
        use crate::gamelog::{parse_line, LogEvent as L};
        let log = self.install_dir(&self.channel()).map(|d| d.join("Game.log")).unwrap_or_else(|| self.settings.read().unwrap().game_log());
        let mut files: Vec<(std::time::SystemTime, std::path::PathBuf)> = Vec::new();
        if let Some(dir) = log.parent().map(|d| d.join("logbackups")) {
            if let Ok(rd) = std::fs::read_dir(&dir) {
                for f in rd.flatten() {
                    let p = f.path();
                    if p.extension().and_then(|x| x.to_str()).map(|x| x.eq_ignore_ascii_case("log")).unwrap_or(false) {
                        files.push((f.metadata().and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH), p));
                    }
                }
            }
        }
        files.sort();
        if log.exists() {
            files.push((std::time::SystemTime::now(), log));
        }
        let before = self.kills.lock().unwrap().len();
        // Use a fresh tracker for the old logs and put the live one back after.
        let live = std::mem::take(&mut *self.deaths.lock().unwrap());
        let my_ids = live.my_ids.clone();
        let was_replaying = self.replaying.swap(true, std::sync::atomic::Ordering::Relaxed);
        let mut read = 0;
        for (_, f) in &files {
            let Ok(bytes) = std::fs::read(f) else { continue };
            read += 1;
            {
                let mut d = self.deaths.lock().unwrap();
                *d = DeathTrack { my_ids: d.my_ids.iter().chain(my_ids.iter()).cloned().collect(), ..Default::default() };
            }
            let mut last = String::new();
            for line in String::from_utf8_lossy(&bytes).lines() {
                let Some(ev) = parse_line(line) else { continue };
                match &ev {
                    L::Downed { at } | L::Spawned { at } | L::Ejected { at, .. } | L::ShipDestroyedShort { at, .. } | L::Respawn { at, .. } => last = at.clone(),
                    L::ShipDestroyed(s) => last = s.at.clone(),
                    L::Login { .. } | L::PlayerId { .. } => {}
                    _ => continue,
                }
                self.on_log_event(ev);
            }
            // Downed near the end of a log with no respawn: revived if long enough ago.
            let stale = {
                let mut d = self.deaths.lock().unwrap();
                match d.pending_down.take() {
                    Some(p) if secs_between(&p, &last).map(|s| s > DOWN_TO_RESPAWN_SECS).unwrap_or(false) => Some(p),
                    _ => None,
                }
            };
            if let Some(p) = stale {
                self.log_revived(&p);
            }
        }
        {
            let mut d = self.deaths.lock().unwrap();
            let ids: std::collections::HashSet<String> = d.my_ids.drain().collect();
            *d = live;
            d.my_ids.extend(ids);
        }
        self.replaying.store(was_replaying, std::sync::atomic::Ordering::Relaxed);
        let added = self.kills.lock().unwrap().len().saturating_sub(before);
        applog::info(&format!("Combat: scanned {read} logs for deaths, {added} new"));
        self.emit(CoreEvent::Resync);
        json!({ "logs": read, "added": added })
    }

    /// Look through Game.log and its backups (this channel's) for servers
    /// you joined while this account was logged in. Safe to run again.
    pub fn scan_shard_logs(&self) -> Value {
        let ch = self.channel();
        let log = self.install_dir(&ch).map(|d| d.join("Game.log")).unwrap_or_else(|| self.settings.read().unwrap().game_log());
        let mut files = vec![log.clone()];
        if let Some(dir) = log.parent().map(|d| d.join("logbackups")) {
            if let Ok(rd) = std::fs::read_dir(&dir) {
                files.extend(rd.flatten().map(|e| e.path()).filter(|p| p.extension().and_then(|x| x.to_str()).is_some_and(|x| x.eq_ignore_ascii_case("log"))));
            }
        }
        let owner = self.log_owner();
        let mut list: Vec<crate::shards::Join> = self.acct().load(SHARDS);
        let (mut read, mut added) = (0usize, 0usize);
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
                if !line.contains("<Join PU>") { continue; }
                if let Some(k) = owner.as_ref() {
                    if !k(who.as_deref()) { continue; }
                }
                if let Some(crate::gamelog::LogEvent::ShardJoin { at, shard }) = crate::gamelog::parse_line(line) {
                    if crate::shards::record(&mut list, &at, &shard, &ch) { added += 1; }
                }
            }
        }
        if added > 0 {
            let _ = self.acct().save(SHARDS, &list);
        }
        applog::info(&format!("Servers: scanned {read} logs, {added} new joins"));
        json!({ "logs": read, "added": added })
    }

    /// Look through Game.log and its backups for blueprints you've received.
    pub fn scan_blueprint_logs(&self) -> Value {
        // Blueprints are a LIVE thing: always scan LIVE's logs.
        let log = self.install_dir("LIVE").map(|d| d.join("Game.log")).unwrap_or_else(|| self.settings.read().unwrap().game_log());
        let owner = self.log_owner();
        let r = self.blueprints.scan_logs_for(&log, owner.as_ref().map(|f| f.as_ref() as &dyn Fn(Option<&str>) -> bool));
        applog::info(&format!("Blueprints: scanned {} logs, {} new", r["logs"], r["added"].as_array().map(|a| a.len()).unwrap_or(0)));
        self.emit(CoreEvent::BlueprintsChanged);
        r
    }

    pub fn blueprints(&self) -> Value {
        let mut v = self.blueprints.list();
        let live: crate::playtime::PlayLog = history_store(&self.store, "LIVE", self.alt().as_deref()).map(|s| s.load(crate::playtime::FILE)).unwrap_or_default();
        v["logs_since"] = json!(live.sessions.iter().filter(|s| s.source == "log").map(|s| s.start.clone()).min());
        v
    }

    pub async fn blueprint_detail(&self, uuid: &str) -> anyhow::Result<Value> {
        self.blueprints.detail(uuid).await
    }

    pub async fn blueprint_item(&self, uuid: &str) -> anyhow::Result<Value> {
        self.blueprints.item(uuid).await
    }

    pub fn set_blueprint_owned(&self, uuid: &str, owned: bool) -> anyhow::Result<()> {
        self.blueprints.set_owned(uuid, owned)?;
        self.emit(CoreEvent::BlueprintsChanged);
        Ok(())
    }

    pub fn set_blueprint_wanted(&self, uuid: &str, on: bool) -> anyhow::Result<()> {
        self.blueprints.set_wanted(uuid, on)?;
        self.emit(CoreEvent::BlueprintsChanged);
        Ok(())
    }

    pub fn blueprint_import_preview(&self, text: &str) -> Value {
        self.blueprints.import_preview(text)
    }

    pub fn blueprint_import(&self, uuids: &[String]) -> anyhow::Result<String> {
        let id = self.blueprints.import_apply(uuids)?;
        applog::info(&format!("Blueprints: imported {} ({id})", uuids.len()));
        self.emit(CoreEvent::BlueprintsChanged);
        Ok(id)
    }

    pub fn blueprint_import_undo(&self, id: &str) -> anyhow::Result<usize> {
        let n = self.blueprints.import_undo(id)?;
        self.emit(CoreEvent::BlueprintsChanged);
        Ok(n)
    }

    pub fn blueprint_resolve(&self, name: &str, uuid: Option<&str>) -> anyhow::Result<()> {
        self.blueprints.resolve_unmatched(name, uuid)?;
        self.emit(CoreEvent::BlueprintsChanged);
        Ok(())
    }

    /// Every blueprint added, plus when your saved game logs start (blueprints
    /// from before then can't be seen).
    pub fn blueprint_history(&self) -> Value {
        let mut h = self.blueprints.history();
        let live: crate::playtime::PlayLog = history_store(&self.store, "LIVE", self.alt().as_deref()).map(|s| s.load(crate::playtime::FILE)).unwrap_or_default();
        h["logs_since"] = json!(live.sessions.iter().filter(|s| s.source == "log").map(|s| s.start.clone()).min());
        h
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
    /// A picture only if it's already saved (never downloads).
    pub fn picture_saved(&self, url: &str) -> Option<String> {
        self.images.saved_name(url)
    }

    pub async fn picture_file(&self, url: &str) -> Option<String> {
        self.images.ensure(url).await
    }

    /// A saved picture by file name, for the window's picture addresses.
    pub fn saved_picture(&self, name: &str) -> Option<(Vec<u8>, &'static str)> {
        self.images.read_saved(name)
    }

    /// Refinery jobs you're tracking (newest first).
    // -----------------------------------------------------------------------
    // RS scanning
    // -----------------------------------------------------------------------

    /// The telemetry snapshot as it is now.
    pub fn snapshot_now(&self) -> Snapshot {
        self.snapshot.lock().unwrap().clone()
    }

    /// Scanning in NAV or SCM: the only time the scan window is read.
    pub fn rs_scanning(&self) -> bool {
        let s = self.snapshot.lock().unwrap();
        let mode = s.ship.as_ref().and_then(|v| v.get("mode")).and_then(|m| m.as_str()).unwrap_or("");
        s.doing.as_deref() == Some("Scanning") && (mode == "NAV" || mode == "SCM")
    }

    /// The signature values Bastion knows (from the Star Citizen Wiki).
    pub fn rs_table(&self) -> Value {
        let t: crate::rs::Table = self.store.load(RS_TABLE);
        json!({ "sigs": t.sigs, "sources": t.sources, "credit": "Signature values: Star Citizen Wiki (api.star-citizen.wiki)" })
    }

    /// Look up signature values on the wiki: the starting places, plus where
    /// you are now and the places above it. Each place at most once a week
    /// (`force`: again now). Returns the table.
    pub async fn rs_refresh(&self, force: bool) -> Result<Value> {
        let mut t: crate::rs::Table = self.store.load(RS_TABLE);
        let now = chrono::Utc::now().timestamp();
        let mut slugs: Vec<String> = crate::rs::SEED_LOCATIONS.iter().map(|s| s.to_string()).collect();
        for p in self.snapshot.lock().unwrap().location.iter().rev().take(3) {
            let s = crate::rs::slug(p);
            if !s.is_empty() && !slugs.contains(&s) {
                slugs.push(s);
            }
        }
        let http = reqwest::Client::builder().user_agent("Bastion (Star Citizen companion app)").timeout(Duration::from_secs(30)).build()?;
        let (mut got, mut errors) = (0, Vec::new());
        for slug in slugs {
            if !force && t.sources.get(&slug).map(|at| now - at < 7 * 86400).unwrap_or(false) {
                continue;
            }
            let url = format!("{}/{}?include=resources", crate::rs::LOCATION_URL, slug);
            match http.get(&url).send().await.and_then(|r| r.error_for_status()) {
                Ok(r) => match r.json::<Value>().await {
                    Ok(v) => {
                        let sigs = crate::rs::parse_location(&v);
                        got += sigs.len();
                        t.merge(&slug, sigs, now);
                    }
                    Err(e) => errors.push(format!("{slug}: {e}")),
                },
                // A place the wiki doesn't know (or has no page for) is normal.
                Err(e) if e.status().map(|s| s.as_u16() == 404).unwrap_or(false) => t.merge(&slug, vec![], now),
                Err(e) => errors.push(format!("{slug}: {e}")),
            }
        }
        self.store.save(RS_TABLE, &t)?;
        if !errors.is_empty() {
            applog::warn(&format!("RS signatures: {}", errors.join("; ")));
        }
        if got > 0 {
            applog::info(&format!("RS signatures: {} known after this look-up", t.sigs.len()));
        }
        if t.sigs.is_empty() && !errors.is_empty() {
            return Err(anyhow!("Couldn't get signature values from the Star Citizen Wiki. Check your internet connection and try again."));
        }
        Ok(self.rs_table())
    }

    /// What a signature is, without keeping it (the codex calculator as you type).
    /// The signature values on this PC (for the scan window's reading).
    pub fn rs_signatures(&self) -> crate::rs::Table {
        self.store.load(RS_TABLE)
    }

    pub fn rs_match(&self, value: u32) -> Value {
        let t: crate::rs::Table = self.store.load(RS_TABLE);
        crate::rs::match_value(&t, value, self.settings().rs_scan.tolerance)
    }

    /// A signature was read or typed in: match it, keep it in the Scan log and
    /// tell every window. `source` is "screen" or "typed".
    pub fn rs_scan(&self, value: u32, source: &str) -> Value {
        let result = self.rs_match(value);
        let rs = self.settings().rs_scan;
        let at = chrono::Utc::now().timestamp();
        let place = self.snapshot.lock().unwrap().location.last().cloned();
        let mut log: Vec<Value> = self.store.load(RS_LOG);
        log.insert(0, json!({ "at": at, "value": value, "source": source, "place": place, "best": result["best"] }));
        log.truncate(500);
        if let Err(e) = self.store.save(RS_LOG, &log) {
            applog::warn(&format!("Couldn't save the scan log: {e}"));
        }
        let show = json!({ "overlay": rs.to_overlay, "dock": rs.to_dock, "touch": rs.to_touch, "app": rs.to_app, "hold_s": rs.hold_s });
        self.emit(CoreEvent::RsScan { value, source: if source == "screen" { "screen" } else { "typed" }.into(), result: result.clone(), show, at });
        result
    }

    /// The scan window stopped reading numbers (shown once per scanning stretch).
    pub fn rs_unreadable(&self) {
        self.emit(CoreEvent::RsUnreadable);
    }

    pub fn rs_log(&self) -> Value {
        Value::Array(self.store.load::<Vec<Value>>(RS_LOG))
    }

    pub fn rs_clear_log(&self) -> Result<()> {
        self.store.save(RS_LOG, &Vec::<Value>::new())
    }

    /// Servers you've joined, newest first.
    pub fn shard_history(&self) -> Vec<crate::shards::Join> {
        self.acct().load(SHARDS)
    }

    /// Your countdown timers, newest first.
    pub fn timers(&self) -> Vec<crate::timers::Timer> {
        self.store.load(TIMERS)
    }

    /// Change the timers (add one, or pause / resume / restart / remove /
    /// clear_done); returns the list as it is now.
    pub fn timers_change(&self, f: impl FnOnce(&mut Vec<crate::timers::Timer>, i64) -> std::result::Result<(), String>) -> Result<Vec<crate::timers::Timer>> {
        static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _g = LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let mut list: Vec<crate::timers::Timer> = self.store.load(TIMERS);
        f(&mut list, chrono::Utc::now().timestamp_millis()).map_err(|e| anyhow!(e))?;
        self.store.save(TIMERS, &list)?;
        Ok(list)
    }

    /// Your counters, newest first.
    pub fn counters(&self) -> Vec<crate::counters::Counter> {
        self.store.load(COUNTERS)
    }

    /// Change the counters (add, plus / minus / reset / remove, edit);
    /// returns the list as it is now.
    pub fn counters_change(&self, f: impl FnOnce(&mut Vec<crate::counters::Counter>, i64) -> std::result::Result<(), String>) -> Result<Vec<crate::counters::Counter>> {
        static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _g = LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let mut list: Vec<crate::counters::Counter> = self.store.load(COUNTERS);
        f(&mut list, chrono::Utc::now().timestamp_millis()).map_err(|e| anyhow!(e))?;
        self.store.save(COUNTERS, &list)?;
        Ok(list)
    }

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
        let what = job.get("summary").and_then(|s| s.as_str()).unwrap_or("").to_string();
        applog::info(&format!("Tracking refinery job: {what}"));
        self.label_refinery_charge(&what);
        Ok(job)
    }

    /// A refinery job was just tracked. If its charge already came (in the
    /// last 5 minutes, guessed as ship services or a claim), name it now;
    /// otherwise the next charge in the next 5 minutes is it.
    fn label_refinery_charge(&self, what: &str) {
        let cutoff = chrono::Utc::now() - chrono::Duration::minutes(5);
        let id = {
            let l = self.ledger.lock().unwrap();
            l.entries.iter().rev()
                .take_while(|t| chrono::DateTime::parse_from_rfc3339(&t.at).map(|d| d.with_timezone(&chrono::Utc) >= cutoff).unwrap_or(false))
                .find(|t| t.delta < 0 && (t.kind == "services" || t.kind == "claim"))
                .map(|t| t.id.clone())
        };
        match id {
            Some(id) => {
                self.money_ctx.lock().unwrap().pending_claims.retain(|p| p.tx != id);
                let t = self.ledger.lock().unwrap().label(&id, &refinery_note(what), "refinery");
                if let Some(t) = t {
                    self.save_ledger();
                    self.emit(CoreEvent::Transaction(t));
                }
            }
            None => self.money_ctx.lock().unwrap().refinery_job = Some((std::time::Instant::now(), what.to_string())),
        }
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

    /// Every picture address the app shows: each item and ship picture, and
    /// its small copy that lists use.
    fn all_picture_urls(&self) -> Vec<String> {
        let mut v = Vec::new();
        for u in self.names.picture_urls() {
            if !crate::images::allowed(&u) {
                continue;
            }
            let small = crate::images::small_url(&u, 160);
            if small != u {
                v.push(small);
            }
            v.push(u);
        }
        v.sort();
        v.dedup();
        v
    }

    /// Before "Download all pictures": how many there are to get and roughly
    /// how much space they'll take.
    pub fn pictures_plan(&self) -> Value {
        let all = self.all_picture_urls();
        let missing = all.iter().filter(|u| !self.images.has(u)).count();
        let (have_n, have_b) = (self.images.count(), self.images.size());
        // Average size of what's saved so far; else a typical wiki picture.
        let avg = if have_n >= 20 { have_b / have_n as u64 } else { 70_000 };
        let c = self.catalog.lock().unwrap().clone();
        json!({
            "total": all.len(),
            "missing": missing,
            "estimate_bytes": avg * missing as u64,
            "saved_bytes": have_b,
            "catalog_ready": c.fetched_at > 0 || c.items > 0,
            "catalog_running": c.running,
            "job": self.pics_job.lock().unwrap().clone(),
        })
    }

    /// Download every item and ship picture so they show without internet.
    /// Four at a time, skipping ones already saved; can be cancelled.
    pub fn download_all_pictures(self: &Arc<Self>) -> Result<()> {
        let Ok(rt) = tokio::runtime::Handle::try_current().or_else(|_| self.rt.lock().unwrap().clone().ok_or(())) else {
            return Err(anyhow!("Bastion isn't ready yet"));
        };
        {
            let mut j = self.pics_job.lock().unwrap();
            if j.running {
                return Ok(());
            }
            *j = PicJob { running: true, ..Default::default() };
        }
        self.pics_cancel.store(false, std::sync::atomic::Ordering::Relaxed);
        let me = Arc::clone(self);
        rt.spawn(async move {
            // The item list comes first (it's what says which pictures there are).
            for _ in 0..600 {
                if !me.catalog.lock().unwrap().running {
                    break;
                }
                me.pics_job.lock().unwrap().waiting_for_list = true;
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            let todo: Vec<String> = me.all_picture_urls().into_iter().filter(|u| !me.images.has(u)).collect();
            {
                let mut j = me.pics_job.lock().unwrap();
                j.waiting_for_list = false;
                j.total = todo.len();
            }
            applog::info(&format!("Downloading all pictures: {} to get", todo.len()));
            let sem = Arc::new(tokio::sync::Semaphore::new(4));
            let mut set = tokio::task::JoinSet::new();
            for url in todo {
                if me.pics_cancel.load(std::sync::atomic::Ordering::Relaxed) {
                    break;
                }
                let permit = sem.clone().acquire_owned().await.unwrap();
                let me2 = Arc::clone(&me);
                set.spawn(async move {
                    let ok = me2.images.ensure(&url).await.is_some();
                    let bytes = if ok { std::fs::metadata(me2.images.dir().join(crate::images::file_name(&url))).map(|m| m.len()).unwrap_or(0) } else { 0 };
                    {
                        let mut j = me2.pics_job.lock().unwrap();
                        j.done += 1;
                        j.bytes += bytes;
                        if !ok {
                            j.failed += 1;
                        }
                    }
                    drop(permit);
                    // Be gentle with the wiki.
                    tokio::time::sleep(Duration::from_millis(120)).await;
                });
                while set.len() > 16 {
                    let _ = set.join_next().await;
                }
            }
            while set.join_next().await.is_some() {}
            let j = {
                let mut j = me.pics_job.lock().unwrap();
                j.running = false;
                j.cancelled = me.pics_cancel.load(std::sync::atomic::Ordering::Relaxed);
                j.clone()
            };
            applog::info(&format!(
                "Pictures: {} downloaded ({:.1} MB), {} failed{}",
                j.done - j.failed,
                j.bytes as f64 / 1048576.0,
                j.failed,
                if j.cancelled { ", cancelled" } else { "" }
            ));
        });
        Ok(())
    }

    pub fn cancel_picture_download(&self) {
        self.pics_cancel.store(true, std::sync::atomic::Ordering::Relaxed);
    }

    pub fn add_ship(&self, ship: OwnedShip) -> Result<OwnedShip> {
        let mut f = self.fleet.lock().unwrap();
        let s = f.add(ship);
        // Adding a ship (again) means you have it: an old "destroyed" goes.
        f.forget_destroyed(&s.name);
        self.acct().save(FLEET, &*f)?;
        Ok(s)
    }

    /// For the Contracts page: contracts going now and those that ended this session.
    pub fn contracts(&self) -> Value {
        let mut v = self.contracts.lock().unwrap().all();
        // The telemetry's tracked contract, if it sent one.
        let t = self.tele_snap.lock().unwrap().contract.clone();
        v["tracked"] = t.unwrap_or(Value::Null);
        v
    }

    /// Hide a contract from the Dashboard card. Only Bastion forgets it.
    pub fn hide_contract(&self, id: &str, title: &str) {
        self.contracts.lock().unwrap().hide(id, title);
        applog::info(&format!("Contract hidden: {title}"));
        self.publish();
    }

    pub fn remove_ship(&self, id: &str) -> Result<()> {
        let mut f = self.fleet.lock().unwrap();
        f.remove(id);
        self.acct().save(FLEET, &*f)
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
                if let Some(st) = self.exe_stamp() {
                    let _ = std::fs::write(self.hist().path(SCHEMA_STAMP), st);
                }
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
    /// The "Updated to …" window's content, once per version. The old
    /// zip updater leaves update_status.json at "done"; the GitHub updater
    /// (and a hand-run installer) restarts with nothing written, so this
    /// also compares the version against the last one whose notes were
    /// shown (notes_seen.txt). Versions skipped over in between get their
    /// notes too (newest first, up to four).
    pub fn finished_update(&self, current: &str) -> Value {
        let path = self.store.path(UPDATE_STATUS);
        let seen_path = self.store.path(NOTES_SEEN);
        let v = crate::updater::read_status(&path);
        let done = v.get("state").and_then(|s| s.as_str()) == Some("done");
        let ver = v.get("version").and_then(|s| s.as_str()).unwrap_or("");
        let zip_done = done && (ver.is_empty() || ver == current);
        if zip_done {
            let _ = std::fs::rename(&path, self.store.path("update_status.last.json"));
        }
        let seen = std::fs::read_to_string(&seen_path).map(|s| s.trim().to_string()).unwrap_or_default();
        let _ = std::fs::write(&seen_path, current);
        // Same version as last time, or a fresh install's first start (the
        // welcome tour covers that): nothing to show.
        if (seen == current && !zip_done) || seen == "new" {
            return Value::Null;
        }
        let notes: Value = serde_json::from_str(include_str!("../data/whats_new.json")).unwrap_or(Value::Null);
        let mut earlier: Vec<(Vec<u64>, String)> = notes
            .as_object()
            .map(|m| m.keys().filter(|k| k.as_str() != current).cloned().collect::<Vec<_>>())
            .unwrap_or_default()
            .into_iter()
            .filter(|k| !seen.is_empty() && version_key(k) > version_key(&seen) && version_key(k) < version_key(current))
            .map(|k| (version_key(&k), k))
            .collect();
        earlier.sort();
        earlier.reverse();
        earlier.truncate(4);
        serde_json::json!({
            "version": current,
            "freed": if zip_done { v.get("freed").cloned().unwrap_or(Value::Null) } else { Value::Null },
            "notes": notes.get(current).cloned().unwrap_or(serde_json::json!([])),
            "earlier": earlier.into_iter().map(|(_, k)| serde_json::json!({ "version": k, "notes": notes.get(&k).cloned().unwrap_or(serde_json::json!([])) })).collect::<Vec<_>>(),
        })
    }

    pub async fn uex(&self, resource: &str, params: Vec<(String, String)>) -> Result<Value> {
        let token = self.settings.read().unwrap().uex_token.clone();
        let mut v = self.uex.get(resource, &params, &token).await?;
        if resource == "vehicles" && params.is_empty() {
            add_extra_ships(&mut v);
        }
        Ok(v)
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

/// Sort key for a version like "0.4.4-beta.6": numbers in order, and a
/// stable release after its betas ("0.4.4" > "0.4.4-beta.9").
fn version_key(v: &str) -> Vec<u64> {
    let (main, pre) = v.split_once('-').unwrap_or((v, ""));
    let mut k: Vec<u64> = main.split('.').map(|p| p.parse().unwrap_or(0)).collect();
    k.resize(3, 0);
    match pre.rsplit('.').next().and_then(|n| n.parse().ok()) {
        Some(n) if !pre.is_empty() => k.extend([0, n]),
        _ => k.extend([1, 0]),
    }
    k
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
    fn whats_new_after_any_update() {
        assert!(version_key("0.4.4") > version_key("0.4.4-beta.9"));
        assert!(version_key("0.4.4-beta.10") > version_key("0.4.4-beta.9"));
        assert!(version_key("0.4.4-beta.1") > version_key("0.4.3"));
        // Fresh install: no "Updated to" on first start, nor on the next.
        let dir = tempfile::tempdir().unwrap();
        let e = Engine::new(dir.path(), |_| {}).unwrap();
        assert!(e.finished_update("0.4.4-beta.5").is_null());
        assert!(e.finished_update("0.4.4-beta.5").is_null());
        // The GitHub updater restarts into a newer build, writing nothing: notes once,
        // with the skipped versions in between.
        let w = e.finished_update("0.4.4-beta.4");
        assert!(w.is_object(), "an older version than last seen still counts as a change");
        std::fs::write(dir.path().join(NOTES_SEEN), "0.4.4-beta.2").unwrap();
        let w = e.finished_update("0.4.4-beta.5");
        assert_eq!(w["version"], "0.4.4-beta.5");
        assert!(!w["notes"].as_array().unwrap().is_empty());
        let earlier: Vec<_> = w["earlier"].as_array().unwrap().iter().map(|x| x["version"].as_str().unwrap().to_string()).collect();
        assert_eq!(earlier, ["0.4.4-beta.4", "0.4.4-beta.3"]);
        assert!(e.finished_update("0.4.4-beta.5").is_null());
        // Someone with settings from before notes_seen.txt existed: notes shown.
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(SETTINGS), "{}").unwrap();
        let e = Engine::new(dir.path(), |_| {}).unwrap();
        assert!(e.finished_update("0.4.4-beta.5").is_object());
    }

    #[test]
    fn only_the_admin_gets_the_gp_theme() {
        let dir = tempfile::tempdir().unwrap();
        let e = Engine::new(dir.path(), |_| {}).unwrap();
        assert!(e.set_theme("gp").is_err());
        assert_eq!(e.state()["theme"], "default");
        std::fs::write(dir.path().join("admin_seen"), "1").unwrap();
        let e = Engine::new(dir.path(), |_| {}).unwrap();
        assert!(e.admin_allowed());
        e.set_theme("gp").unwrap();
        assert_eq!(e.state()["theme"], "gp");
        // Someone else's handle shows up: the default theme is painted instead.
        std::fs::remove_file(dir.path().join("admin_seen")).unwrap();
        assert_eq!(e.state()["theme"], "default");
    }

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
    fn each_rsi_account_keeps_its_own_history() {
        let dir = tempfile::tempdir().unwrap();
        let e = Arc::new(Engine::new(dir.path(), |_| {}).unwrap());
        let mut s = e.settings();
        s.handle = "MainPilot".into();
        s.alt_handles = vec!["AltPilot".into(), " altpilot ".into(), "MainPilot".into()];
        e.save_settings(s).unwrap();
        assert_eq!(e.settings().alt_handles, vec!["AltPilot".to_string()], "tidied: no repeats, not the main");
        let bal = |b: i64| e.on_telemetry(json!({"actor": {"state": {"uecBalance": b.to_string()}}}));
        let tx = || e.transactions().len();

        // Main logged in, main shown: recorded.
        e.on_log_event(LogEvent::Login { handle: "MainPilot".into() });
        bal(1_000);
        bal(900);
        assert_eq!(tx(), 1);
        assert!(e.account_info()["recording"].as_bool().unwrap());

        // The alt logs in while Bastion still shows the main: nothing recorded.
        e.on_log_event(LogEvent::Login { handle: "AltPilot".into() });
        assert!(!e.account_info()["recording"].as_bool().unwrap());
        bal(50_000);
        bal(49_000);
        assert_eq!(tx(), 1, "the alt's money didn't go into the main's history");

        // Switch to the alt: its own, empty history, then recorded there.
        e.switch_account("altpilot").unwrap();
        assert_eq!(e.showing_account(), "AltPilot");
        assert_eq!(tx(), 0);
        e.on_log_event(LogEvent::Login { handle: "AltPilot".into() });
        bal(48_000); // the alt's starting balance
        bal(47_500);
        assert_eq!(tx(), 1);
        assert!(dir.path().join("accounts").join("altpilot").join("ledger.json").exists());

        // Back to the main: its history is back, untouched.
        e.switch_account("").unwrap();
        assert_eq!(e.showing_account(), "MainPilot");
        assert_eq!(tx(), 1);
        assert_eq!(e.transactions()[0].delta, -100);
        assert!(e.switch_account("Stranger").is_err(), "only your own accounts");

        // Removing the alt from Settings while it's shown goes back to the main.
        e.switch_account("AltPilot").unwrap();
        let mut s = e.settings();
        s.alt_handles.clear();
        e.save_settings(s).unwrap();
        assert_eq!(e.showing_account(), "MainPilot");
        assert_eq!(e.transactions()[0].delta, -100);
    }

    #[test]
    fn refinery_orders_are_named_from_the_tracked_job() {
        // The game doesn't log refinery orders (reports 1002 and 1003): they
        // looked like ship services. Tracking the job names the charge.
        let dir = tempfile::tempdir().unwrap();
        let e = Arc::new(Engine::new(dir.path(), |_| {}).unwrap());
        let log = |l: &str| e.on_log_event(crate::gamelog::parse_line(l).expect(l));
        let bal = |b: i64| e.on_telemetry(json!({"actor": {"state": {"uecBalance": b.to_string()}}}));
        bal(5_514_530);
        log("<2026-12-15T15:53:40.603Z> [Notice] <Update Inventory Location> Player [GameplayPatriot] is changing location. Landing [0] -> [3723364946]. Location [0] -> [4075597421]. Pending [0] [Team_CoreGameplayFeatures][Inventory]");
        // Charge first, then the job is tracked.
        bal(5_503_011);
        assert_eq!(e.transactions().last().unwrap().kind, "services");
        e.add_refinery_job(json!({"summary": "Dinyx Solventation at HUR-L1 Green Glade Station · Stanton"})).unwrap();
        let t = e.transactions();
        let last = t.last().unwrap();
        assert_eq!((last.delta, last.kind.as_str(), last.note.as_str()), (-11_519, "refinery", "Refinery: Dinyx Solventation at HUR-L1 Green Glade Station · Stanton"));
        // Job first, then the charge.
        e.add_refinery_job(json!({"summary": "Cormack at HUR-L2 Faithful Dream Station · Stanton"})).unwrap();
        bal(5_501_476);
        let last = e.transactions().last().unwrap().clone();
        assert_eq!((last.delta, last.kind.as_str(), last.note.as_str()), (-1_535, "refinery", "Refinery: Cormack at HUR-L2 Faithful Dream Station · Stanton"));
        // Used once: the next charge is ship services again.
        bal(5_501_400);
        assert_eq!(e.transactions().last().unwrap().kind, "services");
    }

    #[test]
    fn labels_ship_services_and_insurance_claims_from_a_real_session() {
        // The lines and balances of a real session (15 Dec 2026): respawn at
        // Levski, insurance claim on a Meteor, two rounds of refuel and
        // rearm, a repair, and flying out to Delamar and back between them.
        let dir = tempfile::tempdir().unwrap();
        let e = Arc::new(Engine::new(dir.path(), |_| {}).unwrap());
        let log = |l: &str| e.on_log_event(crate::gamelog::parse_line(l).expect(l));
        let bal = |b: i64| e.on_telemetry(json!({"actor": {"state": {"uecBalance": b.to_string()}}}));
        bal(3_860_694);
        log("<2026-12-15T15:53:40.603Z> [Notice] <Update Inventory Location> Player [GameplayPatriot] is changing location. Landing [0] -> [3723364946]. Location [0] -> [4075597421]. Pending [0] [Team_CoreGameplayFeatures][Inventory]");
        log("<2026-12-15T15:53:41.215Z> [Notice] <RequestLocationInventory> Player[GameplayPatriot] requested inventory for Location[Nyx_Levski] [Team_CoreGameplayFeatures][Inventory]");
        log("<2026-12-15T15:57:57.271Z> [Notice] <OnRequestFetchVehicles> Fetching player vehicle list [Team_GameServices][ASOP][Entitlement][Insurance]");
        bal(3_842_731);
        log("<2026-12-15T15:58:11.181Z> [Notice] <CEntityComponentShipListProvider::SetVehicleSpawningInformations> SetVehicleSpawningInformations - VehicleEntityId: [984651790585], LandingArea: GameplayPatriot's");
        log("<2026-12-15T15:59:15.707Z> [Notice] <Failed to get starmap route data!> [ItemNavigation][CL][28296] | NOT AUTH | RSI_Meteor_984651790585[984651790585]|CSCItemNavigation::GetStarmapRouteSegmentData|No Route loaded! [Team_CGP4][QuantumTravel]");
        // Leaves Levski (Armistice and landing zone), then comes back.
        e.on_log_event(LogEvent::Armistice { at: "2026-12-15T16:00:01.924Z".into(), inside: false });
        log("<2026-12-15T16:00:03.394Z> [Notice] <Update Inventory Location> Player [GameplayPatriot] is changing location. Landing [3723364946] -> [0]. Location [3723364946] -> [2627827560]. Pending [0] [Team_CoreGameplayFeatures][Inventory]");
        e.money_ctx.lock().unwrap().ship_terminal = None; // two minutes later
        log("<2026-12-15T16:01:19.332Z> [Notice] <Update Inventory Location> Player [GameplayPatriot] is changing location. Landing [3723364946] -> [3723364946]. Location [2627827560] -> [3723364946]. Pending [0] [Team_CoreGameplayFeatures][Inventory]");
        bal(3_842_627);
        bal(3_842_622);
        let t = e.transactions();
        assert_eq!(t.len(), 3);
        assert_eq!((t[0].delta, t[0].kind.as_str(), t[0].note.as_str()), (-17_963, "claim", "Insurance claim · RSI Meteor"));
        assert_eq!((t[1].delta, t[1].kind.as_str()), (-104, "services"));
        assert_eq!(t[1].note, "Ship services at Levski");
        assert!(t[1].location.ends_with("Levski"), "back at Levski, not just Delamar: {}", t[1].location);
        assert_eq!(t[2].kind, "services");
        // The ship terminal also opens for repairs and refuelling: with no
        // ship coming out, it wasn't a claim after all.
        e.money_ctx.lock().unwrap().last_spawn = None; // the Meteor came out 12 minutes ago
        log("<2026-12-15T17:14:08.824Z> [Notice] <OnRequestFetchVehicles> Fetching player vehicle list [Team_GameServices][ASOP][Entitlement][Insurance]");
        bal(3_842_619); // -3
        bal(3_842_538); // -81, seconds later: both are checked
        assert_eq!(e.transactions().last().unwrap().kind, "claim");
        {
            let mut c = e.money_ctx.lock().unwrap();
            for p in c.pending_claims.iter_mut().filter(|p| p.vehicle.is_none()) {
                p.when = std::time::Instant::now().checked_sub(Duration::from_secs(61)).unwrap();
            }
            c.ship_terminal = None;
        }
        bal(3_842_538); // any update settles it
        e.publish();
        let t = e.transactions();
        let last = t.last().unwrap();
        assert_eq!((last.delta, last.kind.as_str(), last.note.as_str()), (-81, "services", "Ship services at Levski"));
        let before = &t[t.len() - 2];
        assert_eq!((before.delta, before.kind.as_str()), (-3, "services"), "the first of the two is fixed too");
        // Taking a salvage rights contract costs money: labelled with its name.
        if let Some(t) = e.ledger.lock().unwrap().entries.last_mut() {
            t.at = (chrono::Utc::now() - chrono::Duration::seconds(60)).to_rfc3339(); // the last charge was a while ago
        }
        log(r#"<2026-12-15T17:43:40.182Z> [Notice] <SHUDEvent_OnNotification> Added notification "Contract Accepted:  Claim #64382: Origin 315p Salvage Rights: " [3] to queue. New queue size: 1, MissionId: [3aa461eb-b50d-4e80-8348-d7d99d54ae6f], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#);
        bal(3_842_388);
        let t = e.transactions();
        assert_eq!((t.last().unwrap().delta, t.last().unwrap().kind.as_str(), t.last().unwrap().note.as_str()), (-150, "contract", "Contract: Claim #64382: Origin 315p Salvage Rights"));
        // Completing a contract: the reward that follows is labelled with its name.
        log(&format!(r#"<{}> [Notice] <SHUDEvent_OnNotification> Added notification "Contract Complete: Retake Boarded Vessel: " [21] to queue. New queue size: 1, MissionId: [0cd176a0-307b-4d5a-9809-f093cbc522e4], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#, chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ")));
        bal(3_892_388);
        let t = e.transactions();
        assert_eq!((t.last().unwrap().delta, t.last().unwrap().kind.as_str(), t.last().unwrap().note.as_str()), (50_000, "mission", "Mission: Retake Boarded Vessel"));
        // Reward first, notice a moment later: still labelled.
        bal(3_942_388);
        log(&format!(r#"<{}> [Notice] <SHUDEvent_OnNotification> Added notification "Contract Complete: Retake Boarded Vessel: " [29] to queue. New queue size: 1, MissionId: [d540fec0-c3e1-46b1-ad2c-f7d99944a566], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#, chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ")));
        assert_eq!(e.transactions().last().unwrap().note, "Mission: Retake Boarded Vessel");
        // A later rise with no contract completed stays unlabelled.
        bal(3_952_388);
        assert_eq!(e.transactions().last().unwrap().kind, "");
        // Out in space: a balance drop isn't guessed at.
        log("<2026-12-15T16:02:49.372Z> [Notice] <Update Inventory Location> Player [GameplayPatriot] is changing location. Landing [3723364946] -> [0]. Location [3723364946] -> [2627827560]. Pending [0] [Team_CoreGameplayFeatures][Inventory]");
        bal(3_942_000);
        assert_eq!(e.transactions().last().unwrap().kind, "");
    }

    #[test]
    fn a_finished_session_stops_counting_and_adds_to_play_time() {
        let dir = tempfile::tempdir().unwrap();
        let e = Arc::new(Engine::new(dir.path(), |_| {}).unwrap());
        // Yesterday's log, game closed: the session ran 19:00 to 22:30.
        e.on_log_event(LogEvent::Clock { first: "2026-12-12T19:00:00.000Z".into(), last: "2026-12-12T22:00:00.000Z".into() });
        e.on_log_event(LogEvent::Clock { first: "2026-12-12T19:00:00.000Z".into(), last: "2026-12-12T22:30:00.000Z".into() });
        let st = e.state();
        assert_eq!(st["session"]["live"], false);
        assert_eq!(st["session"]["started_at"], "2026-12-12T19:00:00.000Z");
        assert_eq!(st["session"]["last_at"], "2026-12-12T22:30:00.000Z");
        assert_eq!(st["play_total_minutes"], 210);
        e.check_running(); // not running: saved to play time
        let p: crate::playtime::PlayLog = e.store.load(crate::playtime::FILE);
        assert_eq!(p.sessions.len(), 1);
        assert_eq!(p.sessions[0].minutes, 210);
        // A new game: the old one stays saved once, the new one starts fresh.
        e.on_log_event(LogEvent::NewSession);
        e.on_log_event(LogEvent::Clock { first: "2026-12-13T15:00:00.000Z".into(), last: "2026-12-13T15:45:00.000Z".into() });
        assert_eq!(e.state()["play_total_minutes"], 255);
        let pt = e.play_time(None);
        assert_eq!(pt["sessions"], 2);
        assert_eq!(pt["total_minutes"], 255);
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

#[cfg(test)]
mod death_tests {
    use super::*;
    use crate::gamelog::parse_line;

    fn feed(e: &Arc<Engine>, lines: &[&str]) {
        for l in lines {
            if let Some(ev) = parse_line(l) {
                e.on_log_event(ev);
            }
        }
    }

    // Lines as the game wrote them (December 2026), from a real session.
    const LOGIN: &str = "<2026-12-13T21:00:00.000Z> [Notice] <Legacy login response> [CIG-net] User Login Success - Handle[GameplayPatriot] - Time[123]";
    const MY_ID: &str = "<2026-12-13T21:00:05.235Z> [Notice] <Player Inventory Request Complete> Request[59] for 'GameplayPatriot' [204727352568] Type[QueryInventory] Result[Succeed] Item[0] CanLockQueue[No]. [Team_CoreGameplayFeatures][Inventory]";

    #[test]
    fn inventory_survives_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let lines = [
            LOGIN,
            "<2026-12-13T21:00:01.000Z> FileVersion: 4.10.201.48085",
            "<2026-12-13T21:00:02.632Z> [Notice] <Inventory Token Flow> Requesting access token for User[GameplayPatriot, 204727352568] on Inventory[rrs_combat_heavy_backpack_05_01_01_976728617725, 976728617725] [Team_CoreGameplayFeatures][Inventory]",
            "<2026-12-13T21:02:00.000Z> [Notice] <Add Inventory Management Move> New Request[37] Player[GameplayPatriot] Type[Move] SourceInventory[204727352568:Location:2147648880] TargetInventory[976728617725:Container:0] ItemClass[rrs_specialist_heavy_helmet_05_01_01] StoredEntity[NULL] LocallyDetached[No] LocalAttached[NULL, ] PendingMoves[1, ] Caller[X] [Team_CoreGameplayFeatures][Inventory]",
            "<2026-12-13T21:02:00.500Z> [Notice] <Inventory Request Completed> Request[37] Player[GameplayPatriot] Result[succeed] Elapsed[0.5] PendingMoves[1] [Team_CoreGameplayFeatures][Inventory]",
        ];
        {
            let e = Arc::new(Engine::new(dir.path(), |_| {}).unwrap());
            feed(&e, &lines);
            let n = e.inventory()["inventories"].as_array().unwrap().len();
            assert!(n >= 1, "{}", e.inventory());
        }
        let e = Arc::new(Engine::new(dir.path(), |_| {}).unwrap());
        let inv = e.inventory();
        assert!(!inv["inventories"].as_array().unwrap().is_empty(), "lost after restart: {inv}\nfile: {}",
            std::fs::read_to_string(dir.path().join("stash.json")).unwrap_or_default());
        // Game.log is read again from the start when Bastion opens: nothing doubles or disappears.
        feed(&e, &lines);
        let again = e.inventory();
        assert_eq!(inv["inventories"], again["inventories"]);
    }

    #[test]
    fn helmet_reminder() {
        let dir = tempfile::tempdir().unwrap();
        let seen = Arc::new(Mutex::new(Vec::<CoreEvent>::new()));
        let s2 = seen.clone();
        let e = Arc::new(Engine::new(dir.path(), move |ev| s2.lock().unwrap().push(ev)).unwrap());
        e.settings.write().unwrap().overlay.on = true;
        let reminders = |seen: &Arc<Mutex<Vec<CoreEvent>>>| seen.lock().unwrap().iter().filter_map(|ev| match ev { CoreEvent::OverlaySocial { alert, title, .. } if alert == "helmet" => Some(title.clone()), _ => None }).collect::<Vec<_>>();
        let att = |at: &str, class: &str, port: &str| e.on_log_event(LogEvent::Attach { at: at.into(), player: "GameplayPatriot".into(), class: class.into(), port: port.into() });
        let at = |e: &Engine| e.helmet_status()["at"].as_str().unwrap().to_string();
        assert_eq!(at(&e), "unknown");
        // Loaded in with a helmet on the hip (logged just before the head).
        att("2026-12-15T19:14:18.140Z", "kap_combat_light_helmet_02_03_01", "helmethook_attach");
        att("2026-12-15T19:14:18.140Z", "PU_Protos_Head", "Head_ItemPort");
        assert_eq!(at(&e), "hip");
        e.on_log_event(LogEvent::Armistice { at: "2026-12-15T19:14:30.000Z".into(), inside: false });
        assert_eq!(reminders(&seen), ["Your helmet is on your hip"]);
        // Not again within two minutes.
        e.on_log_event(LogEvent::Armistice { at: "2026-12-15T19:14:40.000Z".into(), inside: false });
        assert_eq!(reminders(&seen).len(), 1);
        // On the head: no reminder, and the gear card shows it once.
        att("2026-12-15T19:14:41.870Z", "kap_combat_light_helmet_02_03_01", "Armor_Helmet");
        assert_eq!(at(&e), "head");
        assert_eq!(e.gear().iter().filter(|s| s.slot == "Helmet").map(|s| s.items.len()).sum::<usize>(), 1);
        e.helmet.lock().unwrap().last_remind = None;
        e.on_log_event(LogEvent::Armistice { at: "2026-12-15T19:15:00.000Z".into(), inside: false });
        assert_eq!(reminders(&seen).len(), 1);
        // Reloaded (respawn) with no helmet: "off", and reminded.
        att("2026-12-15T19:30:00.000Z", "PU_Protos_Head", "Head_ItemPort");
        assert_eq!(at(&e), "off");
        e.on_log_event(LogEvent::Armistice { at: "2026-12-15T19:31:00.000Z".into(), inside: false });
        assert_eq!(reminders(&seen), ["Your helmet is on your hip", "No helmet on"]);
        // A helmet logged just after the head counts.
        att("2026-12-15T19:40:00.000Z", "PU_Protos_Head", "Head_ItemPort");
        att("2026-12-15T19:40:01.000Z", "kap_combat_light_helmet_02_03_01", "Armor_Helmet");
        assert_eq!(at(&e), "head");
        // Turned off: no reminder.
        e.settings.write().unwrap().helmet.on = false;
        att("2026-12-15T19:50:00.000Z", "kap_combat_light_helmet_02_03_01", "helmethook_attach");
        e.helmet.lock().unwrap().last_remind = None;
        e.on_log_event(LogEvent::Armistice { at: "2026-12-15T19:51:00.000Z".into(), inside: false });
        assert_eq!(reminders(&seen).len(), 2);
    }

    #[test]
    fn afk_warning() {
        use crate::settings::Afk;
        let a = Afk::default();
        assert_eq!((afk_level(0, &a), afk_level(599, &a), afk_level(600, &a), afk_level(899, &a), afk_level(900, &a)), (0, 0, 1, 1, 2));

        let dir = tempfile::tempdir().unwrap();
        let seen = Arc::new(Mutex::new(Vec::<CoreEvent>::new()));
        let s2 = seen.clone();
        let e = Arc::new(Engine::new(dir.path(), move |ev| s2.lock().unwrap().push(ev)).unwrap());
        let afk = |seen: &Arc<Mutex<Vec<CoreEvent>>>| seen.lock().unwrap().iter().filter_map(|ev| match ev { CoreEvent::OverlaySocial { alert, .. } if alert.starts_with("afk") => Some(alert.clone()), _ => None }).collect::<Vec<_>>();
        // Off by default, and off while the game isn't running.
        assert_eq!(e.afk_tick(true, Some(2000)), None);
        e.set_afk(Afk { on: true, ..Afk::default() }).unwrap();
        assert_eq!(e.afk_tick(true, Some(2000)), None);
        assert!(afk(&seen).is_empty());
        e.game_running.store(true, std::sync::atomic::Ordering::Relaxed);
        {
            let mut s = e.settings.write().unwrap();
            s.overlay.on = true;
        }
        // In front with the overlay on: warnings on the overlay, once per step.
        assert_eq!(e.afk_tick(true, Some(30)), None);
        assert_eq!(e.afk_tick(true, Some(610)), None);
        assert_eq!(e.afk_tick(true, Some(640)), None);
        assert_eq!(afk(&seen), ["afk"]);
        e.afk_tick(true, Some(905));
        assert_eq!(afk(&seen), ["afk", "afk_last"]);
        // Any input clears it; the next quiet spell warns again.
        e.afk_tick(true, Some(3));
        e.afk_tick(true, Some(601));
        assert_eq!(afk(&seen), ["afk", "afk_last", "afk"]);
        // Alt-tabbed: a Windows notification instead.
        e.afk_tick(true, Some(1));
        assert!(e.afk_tick(false, Some(700)).unwrap().contains("alt-tabbed"));
        assert_eq!(afk(&seen).len(), 3);
        // Alt-tabbed and typing in another program (system idle 2 s): the game
        // still had no input for 700 s, so it warns.
        e.afk_tick(true, Some(1));
        e.afk_state.lock().unwrap().game_seen = Some((std::time::Instant::now() - std::time::Duration::from_secs(700), 0));
        e.afk_state.lock().unwrap().level = 0;
        assert!(e.afk_tick(false, Some(2)).unwrap().contains("alt-tabbed"));
        // Alt-tabbed warnings off: nothing.
        e.afk_tick(true, Some(1));
        e.set_afk(Afk { on: true, alt_tabbed: false, ..Afk::default() }).unwrap();
        assert_eq!(e.afk_tick(false, Some(700)), None);
        // Menus don't count when "menus" is off.
        e.set_afk(Afk { on: true, menus: false, ..Afk::default() }).unwrap();
        e.snapshot.lock().unwrap().game = Some(json!({"menu_open": true}));
        e.afk_tick(true, Some(1));
        e.afk_tick(true, Some(700));
        assert_eq!(afk(&seen).len(), 3);
        // The status the app shows.
        assert!(seen.lock().unwrap().iter().any(|ev| matches!(ev, CoreEvent::Afk { state, minutes: 11, .. } if state == "active")));
    }

    #[test]
    fn wikelo_list_and_goals() {
        let dir = tempfile::tempdir().unwrap();
        let e = Arc::new(Engine::new(dir.path(), |_| {}).unwrap());
        let w = e.wikelo();
        let cs = w["contracts"].as_array().unwrap();
        assert!(cs.len() >= 60, "{}", cs.len());
        for c in cs {
            assert!(!c["contract"].as_str().unwrap().is_empty() && !c["reward"].as_str().unwrap().is_empty(), "{c}");
            assert!(["ships", "weapons", "armor", "favors", "other"].contains(&c["kind"].as_str().unwrap()), "{c}");
            let needs = c["needs"].as_array().unwrap();
            assert!(!needs.is_empty(), "{c}");
            for n in needs {
                assert!(n["qty"].as_i64().unwrap() > 0 && !n["item"].as_str().unwrap().is_empty(), "{c}");
            }
        }
        assert_eq!(w["emporiums"].as_array().unwrap().len(), 3);
        assert!(w["source"].as_str().unwrap().contains("Star Citizen Wiki"));
        // Goals: only Bastion's contracts, each once; only known heads-ups.
        let r = e
            .set_wikelo(
                &["Make a Ursa Mod".into(), "Not a contract".into(), "Make a Ursa Mod".into(), "Pulse Plus".into()],
                &["land".into(), "nonsense".into(), "pickup".into()],
            )
            .unwrap();
        assert_eq!(r["goals"], json!(["Make a Ursa Mod", "Pulse Plus"]));
        assert_eq!(r["alerts"], json!(["pickup", "land"]));
        let again = Engine::new(dir.path(), |_| {}).unwrap();
        assert_eq!(again.settings.read().unwrap().wikelo_goals, ["Make a Ursa Mod", "Pulse Plus"]);
    }

    #[test]
    fn game_stopping_clears_the_ship_but_not_where_it_is() {
        // After a crash, telemetry's last word (seated, ship, fuel) and
        // Game.log's "in a vehicle" go; the fleet keeps the ship as it was.
        let dir = tempfile::tempdir().unwrap();
        let e = Arc::new(Engine::new(dir.path(), |_| {}).unwrap());
        e.add_ship(OwnedShip { id: String::new(), name: "Ursa Medivac".into(), manufacturer: "RSI".into(), uex_id: None, ownership: "in-game".into(), note: String::new(), added_at: String::new() }).unwrap();
        feed(&e, &[LOGIN]);
        feed(&e, &[r#"<2026-12-23T02:00:53.871Z> [Notice] <SHUDEvent_OnNotification> Added notification "You have joined channel 'RSI Ursa Medivac : GameplayPatriot'."#]);
        e.tele_snap.lock().unwrap().locomotion = Some("Seated".into());
        e.publish();
        assert_eq!(e.snapshot.lock().unwrap().vehicle.as_deref(), Some("RSI Ursa Medivac"));
        let before = e.fleet.lock().unwrap().locations.get("rsi ursa medivac").map(|w| w.state.clone());
        e.game_running.store(true, std::sync::atomic::Ordering::Relaxed);
        e.check_running(); // no Game.log being written here: the game reads as stopped
        let s = e.snapshot.lock().unwrap().clone();
        assert_eq!((s.vehicle, s.locomotion), (None, None));
        assert_eq!(e.fleet.lock().unwrap().locations.get("rsi ursa medivac").map(|w| w.state.clone()), before);
    }

    #[test]
    fn ground_vehicles_from_game_log() {
        // Telemetry sends nothing for ground vehicles: Game.log's ship channel says.
        let dir = tempfile::tempdir().unwrap();
        let e = Arc::new(Engine::new(dir.path(), |_| {}).unwrap());
        e.add_ship(OwnedShip { id: String::new(), name: "Ursa Medivac".into(), manufacturer: "RSI".into(), uex_id: None, ownership: "in-game".into(), note: String::new(), added_at: String::new() }).unwrap();
        let ch = |what: &str, owner: &str| format!(r#"<2026-12-23T02:00:53.871Z> [Notice] <SHUDEvent_OnNotification> Added notification "You have {what} channel 'RSI Ursa Medivac : {owner}'."#);
        let fleet = |e: &Arc<Engine>| e.fleet.lock().unwrap().locations.get("rsi ursa medivac").map(|w| w.state.clone());
        feed(&e, &[LOGIN]);
        // Riding in someone else's: not yours.
        feed(&e, &[&ch("joined", "SomeoneElse")]);
        assert_eq!(fleet(&e), None);
        feed(&e, &[&ch("joined", "GameplayPatriot")]);
        assert_eq!(e.snapshot.lock().unwrap().vehicle.as_deref(), Some("RSI Ursa Medivac"));
        assert_eq!(fleet(&e).as_deref(), Some("in_use"));
        assert!(e.fleet.lock().unwrap().seen.iter().any(|s| s.name == "RSI Ursa Medivac"));
        feed(&e, &[&ch("left the", "GameplayPatriot")]);
        assert_eq!(e.snapshot.lock().unwrap().vehicle, None);
        assert!(matches!(fleet(&e).as_deref(), Some("left" | "parked")));
        // Telemetry's last ship stays in its data after you get out: Game.log wins.
        e.on_telemetry(json!({"vehicle": {"state": {"name": "RSI Ursa Medivac"}}}));
        assert_eq!(e.snapshot.lock().unwrap().vehicle, None);
    }

    #[test]
    fn on_foot_death_ship_death_revive_and_ships() {
        let dir = tempfile::tempdir().unwrap();
        let e = Arc::new(Engine::new(dir.path(), |_| {}).unwrap());
        feed(&e, &[
            LOGIN,
            "<2026-12-13T21:01:00.000Z> [CSessionManager::OnClientSpawned] Spawned!",
            MY_ID,
            // Downed and picked up: no respawn for a long while.
            r#"<2026-12-13T21:40:00.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Standby, Local Emergency Services Are En Route: " [5] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#,
            // Someone else's ship: not yours.
            "<2026-12-13T22:00:47.220Z> [Notice] <Vehicle Destroyed> Vehicle 'DRAK_Cutlass_Black_982923543195' [982923543195] class 'DRAK_Cutlass_Black' (owner player [204803216777], driver [0]) destroyed: reason [Collision] level [0] -> [2] flags [4066] killer 'cherryfox' [204803216777] authority [0] [Team_CGP4][Vehicle]",
            // A ship you destroyed.
            "<2026-12-13T22:05:00.000Z> [Notice] <Vehicle Destroyed> Vehicle 'ANVL_Arrow_982400011111' [982400011111] class 'ANVL_Arrow' (owner player [205000000001], driver [205000000001]) destroyed: reason [Combat] level [0] -> [1] flags [2022] killer 'GameplayPatriot' [204727352568] authority [0] [Team_CGP4][Vehicle]",
            // Your ship destroyed with you in it.
            "<2026-12-13T22:17:32.772Z> [Notice] <Vehicle Destroyed> Vehicle 'RSI_Meteor_982400088938' [982400088938] class 'RSI_Meteor' (owner player [204727352568], driver [0]) destroyed: reason [SelfDestruct] level [0] -> [2] flags [2022] killer 'AvlerActual' [205621714439] authority [0] [Team_CGP4][Vehicle]",
            "<2026-12-13T22:17:33.016Z> [Notice] <[ActorState] Dead> [ACTOR STATE][CSCActorControlStateDead::PrePhysicsUpdate] Actor 'GameplayPatriot' [204727352568] ejected from zone 'RSI_Meteor_982400088938' [982400088938] to zone 'SolarSystem_955853568839' [955853568839] due to previous zone being in a destroyed vehicle with detached interior. [Team_ActorFeatures][Actor]",
            "<2026-12-13T22:17:33.050Z> [Notice] <[ActorState] Dead> [ACTOR STATE][CSCActorControlStateDead::PrePhysicsUpdate] Actor 'GameplayPatriot' [204727352568] ejected from zone 'RSI_Meteor_982400088938' [982400088938] to zone 'SolarSystem_955853568839' [955853568839] due to previous zone being in a destroyed vehicle with detached interior. [Team_ActorFeatures][Actor]",
            r#"<2026-12-13T22:17:34.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Standby, Local Emergency Services Are En Route: " [20] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#,
            "<2026-12-13T22:18:10.000Z> [CSessionManager::OnClientSpawned] Spawned!",
            // On foot: downed, respawned 25 s later; the notice repeats after the respawn.
            r#"<2026-12-13T23:17:48.077Z> [Notice] <SHUDEvent_OnNotification> Added notification "Standby, Local Emergency Services Are En Route: " [37] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#,
            "<2026-12-13T23:18:13.142Z> [CSessionManager::OnClientSpawned] Spawned!",
            r#"<2026-12-13T23:18:28.189Z> [Notice] <SHUDEvent_OnNotification> Added notification "Standby, Local Emergency Services Are En Route: " [41] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#,
            "<2026-12-13T23:18:46.747Z> [CSessionManager::OnClientSpawned] Spawned!",
        ]);
        let mut k = e.kills();
        k.sort_by(|a, b| a.at.cmp(&b.at));
        let kinds: Vec<(&str, &str)> = k.iter().map(|k| (k.at.as_str(), k.kind.as_str())).collect();
        assert_eq!(kinds, vec![
            ("2026-12-13T21:40:00.000Z", "revived"),
            ("2026-12-13T22:05:00.000Z", "ship_kill"),
            ("2026-12-13T22:17:32.772Z", "ship_lost"),
            ("2026-12-13T22:17:33.016Z", "death"),
            ("2026-12-13T23:17:48.077Z", "death"),
        ], "{k:#?}");
        assert_eq!((k[1].victim.as_str(), k[1].zone.as_str()), ("ANVL Arrow", "Disabled"));
        assert_eq!((k[2].killer.as_str(), k[2].weapon.as_str(), k[2].damage_type.as_str()), ("AvlerActual", "RSI Meteor", "SelfDestruct"));
        assert_eq!((k[3].killer.as_str(), k[3].zone.as_str()), ("AvlerActual", "In RSI Meteor"));
        assert_eq!(k[4].damage_type, "Downed, respawned after 25 s");
        // Reading the same log again (app restart) adds nothing.
        e.on_log_event(LogEvent::NewSession);
        feed(&e, &[LOGIN, MY_ID, "<2026-12-13T22:17:32.772Z> [Notice] <Vehicle Destroyed> Vehicle 'RSI_Meteor_982400088938' [982400088938] class 'RSI_Meteor' (owner player [204727352568], driver [0]) destroyed: reason [SelfDestruct] level [0] -> [2] flags [2022] killer 'AvlerActual' [205621714439] authority [0] [Team_CGP4][Vehicle]"]);
        assert_eq!(e.kills().len(), 5);
    }

    #[test]
    fn old_logs_can_be_scanned_for_deaths() {
        let data = tempfile::tempdir().unwrap();
        let game = tempfile::tempdir().unwrap();
        let live = game.path().join("LIVE");
        std::fs::create_dir_all(live.join("logbackups")).unwrap();
        std::fs::write(live.join("logbackups").join("old.log"), [LOGIN, MY_ID,
            r#"<2026-12-11T11:01:43.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Standby, Local Emergency Services Are En Route: " [5] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#,
            "<2026-12-11T11:02:02.000Z> [CSessionManager::OnClientSpawned] Spawned!"].join("\n")).unwrap();
        std::fs::write(live.join("Game.log"), "").unwrap();
        let e = Arc::new(Engine::new(data.path(), |_| {}).unwrap());
        let mut s = e.settings();
        s.game_log_path = live.join("Game.log").to_string_lossy().to_string();
        e.store.save(SETTINGS, &s).unwrap();
        *e.settings.write().unwrap() = s;
        e.on_log_event(LogEvent::Login { handle: "GameplayPatriot".into() });
        let r = e.scan_death_logs();
        assert_eq!(r["added"], 1, "{r}");
        assert_eq!(e.kills()[0].damage_type, "Downed, respawned after 19 s");
        // Again: nothing new.
        assert_eq!(e.scan_death_logs()["added"], 0);
    }

    #[test]
    fn a_guessed_telemetry_death_is_corrected_not_doubled() {
        let dir = tempfile::tempdir().unwrap();
        let e = Arc::new(Engine::new(dir.path(), |_| {}).unwrap());
        feed(&e, &[LOGIN, MY_ID]);
        e.push_kill(KillRecord {
            id: "t1".into(), at: "2026-12-13T23:18:05Z".into(), killer: "GameplayPatriot".into(), victim: "GameplayPatriot".into(),
            weapon: String::new(), damage_type: String::new(), zone: String::new(), kind: "backspace".into(),
            killer_npc: false, victim_npc: false, source: "telemetry".into(), guessed: true,
        });
        feed(&e, &[
            r#"<2026-12-13T23:17:48.077Z> [Notice] <SHUDEvent_OnNotification> Added notification "Standby, Local Emergency Services Are En Route: " [37] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#,
            "<2026-12-13T23:18:13.142Z> [CSessionManager::OnClientSpawned] Spawned!",
        ]);
        let k = e.kills();
        assert_eq!(k.len(), 1);
        assert_eq!((k[0].id.as_str(), k[0].kind.as_str(), k[0].guessed, k[0].source.as_str()), ("t1", "death", false, "gamelog"));
        assert_eq!(k[0].at, "2026-12-13T23:17:48.077Z");
    }

    #[test]
    fn downed_at_full_health_is_a_backspace() {
        // From a real log (15 Dec 2026, 19:31): a backspace with no telemetry
        // death event, only "downed" then the respawn. Health was full.
        let dir = tempfile::tempdir().unwrap();
        let e = Arc::new(Engine::new(dir.path(), |_| {}).unwrap());
        feed(&e, &[LOGIN, MY_ID]);
        let old = std::time::Instant::now().checked_sub(Duration::from_secs(5)).unwrap();
        e.health.lock().unwrap().push_back((old, 100.0));
        feed(&e, &[
            r#"<2026-12-15T19:31:26.034Z> [Notice] <SHUDEvent_OnNotification> Added notification "Standby, Local Emergency Services Are En Route: " [56] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#,
            "<2026-12-15T19:31:44.760Z> [CSessionManager::OnClientSpawned] Spawned!",
        ]);
        let k = e.kills();
        assert_eq!(k.len(), 1);
        assert_eq!(k[0].kind, "backspace");
        // Hurt first, then downed: a death.
        e.health.lock().unwrap().push_back((std::time::Instant::now().checked_sub(Duration::from_secs(3)).unwrap(), 40.0));
        feed(&e, &[
            r#"<2026-12-15T19:40:00.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Standby, Local Emergency Services Are En Route: " [57] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#,
            "<2026-12-15T19:40:30.000Z> [CSessionManager::OnClientSpawned] Spawned!",
        ]);
        let k = e.kills();
        assert_eq!(k.len(), 2);
        assert_eq!(k[1].kind, "death");
    }

    #[test]
    fn a_backspace_stays_a_backspace() {
        // From a real log (15 Dec 2026): backspace at full health. Telemetry
        // and Game.log's "downed" come in the same second, then the respawn.
        let dir = tempfile::tempdir().unwrap();
        let e = Arc::new(Engine::new(dir.path(), |_| {}).unwrap());
        feed(&e, &[LOGIN, MY_ID]);
        e.push_kill(KillRecord {
            id: "t2".into(), at: "2026-12-15T19:22:40Z".into(), killer: "GameplayPatriot".into(), victim: "GameplayPatriot".into(),
            weapon: String::new(), damage_type: String::new(), zone: String::new(), kind: "backspace".into(),
            killer_npc: false, victim_npc: false, source: "telemetry".into(), guessed: true,
        });
        feed(&e, &[
            r#"<2026-12-15T19:22:40.786Z> [Notice] <SHUDEvent_OnNotification> Added notification "Standby, Local Emergency Services Are En Route: " [50] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#,
            "<2026-12-15T19:22:59.573Z> [CSessionManager::OnClientSpawned] Spawned!",
        ]);
        let k = e.kills();
        assert_eq!(k.len(), 1);
        assert_eq!((k[0].id.as_str(), k[0].kind.as_str(), k[0].guessed), ("t2", "backspace", false));
    }

    #[test]
    fn older_builds_respawn_line_and_clock_revive() {
        let dir = tempfile::tempdir().unwrap();
        let e = Arc::new(Engine::new(dir.path(), |_| {}).unwrap());
        feed(&e, &[
            "<2026-11-29T07:10:00.000Z> [Notice] <Legacy login response> [CIG-net] User Login Success - Handle[GameplayPatriot] - Time[123]",
            "<2026-11-29T07:12:44.478Z> [Notice] <[EASpawn] ScheduleRespawn> [EASpawn][EASpawn::CRespawnScheduler::ScheduleRespawn] player:GameplayPatriot id:204727352568 reason:ProcessSpawning scheduleSpawnType:SignalRespawn [Team_CGP5][EA]",
            "<2026-11-29T07:15:00.000Z> [Notice] <[EASpawn] ScheduleRespawn> [EASpawn][EASpawn::CRespawnScheduler::ScheduleRespawn] player:GameplayPatriot id:204727352568 reason:OnPlayerDeath scheduleSpawnType:SignalRespawn [Team_CGP5][EA]",
            "<2026-11-29T07:19:53.086Z> [VEHICLE SPAWN] Vehicle Destroyed (DRAK_Marauder_200000304938). Killed by (GameplayPatriot). Reason: Collision",
            "<2026-11-29T07:19:53.112Z> [Notice] <[ActorState] Dead> [ACTOR STATE][CSCActorControlStateDead::PrePhysicsUpdate] Actor 'GameplayPatriot' [204727352568] ejected from zone 'DRAK_Marauder_200000304938' [200000304938] to zone 'stanton4' [200000000593] due to previous zone being in a destroyed vehicle with detached interior. [Team_ActorFeatures][Actor]",
            "<2026-11-29T07:19:53.140Z> [Notice] <[EASpawn] ScheduleRespawn> [EASpawn][EASpawn::CRespawnScheduler::ScheduleRespawn] player:GameplayPatriot id:204727352568 reason:OnPlayerDeath scheduleSpawnType:SignalRespawn [Team_CGP5][EA]",
            r#"<2026-11-29T08:00:00.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Standby, Local Emergency Services Are En Route: " [5] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#,
        ]);
        e.on_log_event(LogEvent::Clock { first: "2026-11-29T07:10:00.000Z".into(), last: "2026-11-29T08:11:00.000Z".into() });
        let k = e.kills();
        let kinds: Vec<&str> = k.iter().map(|k| k.kind.as_str()).collect();
        assert_eq!(kinds, vec!["death", "death", "revived"], "{k:#?}");
        assert_eq!((k[1].killer.as_str(), k[1].zone.as_str(), k[1].damage_type.as_str()), ("GameplayPatriot", "In DRAK Marauder", "Collision"));
    }
}

#[cfg(test)]
mod extra_ship_tests {
    use serde_json::json;
    #[test]
    fn extras_fill_gaps_only() {
        let mut v = json!([
            { "id": 1, "name": "Cutlass Black", "name_full": "Drake Cutlass Black", "company_name": "Drake Interplanetary" },
            { "id": 2, "name": "Prospector", "name_full": "MISC Prospector", "company_name": "MISC" },
            { "id": 3, "name": "MFC", "name_full": "Greycat MFC", "company_name": "Greycat Industrial" }
        ]);
        super::add_extra_ships(&mut v);
        let names: Vec<&str> = v.as_array().unwrap().iter().map(|x| x["name_full"].as_str().unwrap()).collect();
        // UEX already has the MFC: not added twice.
        assert_eq!(names.iter().filter(|n| **n == "Greycat MFC").count(), 1);
        assert!(names.contains(&"Anvil Auxilia") && names.contains(&"Origin M60"));
        // The maker name follows UEX's.
        let pelican = v.as_array().unwrap().iter().find(|x| x["name_full"] == "MISC Pelican").unwrap();
        assert_eq!(pelican["company_name"], "MISC");
        assert_eq!(pelican["bastion_extra"], true);
    }
}

#[cfg(test)]
mod small_pic_tests {
    #[test]
    fn small_pic_names() {
        assert_eq!(super::small_pic("https://w/images/thumb/a/ab/Shiv.jpg/800px-Shiv.jpg?x=1", 320).as_deref(), Some("https://w/images/thumb/a/ab/Shiv.jpg/320px-Shiv.jpg?x=1"));
        assert_eq!(super::small_pic("https://w/images/a/ab/Shiv.jpg", 320), None);
    }
}

#[cfg(test)]
mod catchup_tests {
    use super::*;
    use crate::gamelog::LogEvent;
    use std::sync::atomic::Ordering::SeqCst;

    /// A Game.log reader that was replaced part-way through its catch-up must
    /// not leave live updates switched off (seen on GitHub's Windows machines:
    /// telemetry events were all held back until Bastion restarted).
    #[test]
    fn a_replaced_reader_cant_leave_live_updates_off() {
        let dir = tempfile::tempdir().unwrap();
        let e = Arc::new(Engine::new(dir.path(), |_| {}).unwrap());
        // First start: its reader begins catching up.
        e.services_gen.store(1, SeqCst);
        assert!(e.log_event_from(1, LogEvent::CatchUp(true)));
        assert!(e.is_replaying());
        // Settings saved: services restart, and the new reader catches up and finishes.
        e.services_gen.store(2, SeqCst);
        e.catchup_gen.store(0, SeqCst);
        assert!(!e.is_replaying());
        assert!(e.log_event_from(2, LogEvent::CatchUp(true)));
        assert!(e.is_replaying());
        assert!(e.log_event_from(2, LogEvent::CatchUp(false)));
        // The old reader's "catching up" arrives late: it's dropped.
        assert!(!e.log_event_from(1, LogEvent::CatchUp(true)));
        assert!(!e.is_replaying(), "live updates stay on");
    }

    #[test]
    fn an_old_start_cant_end_the_current_catch_up() {
        let dir = tempfile::tempdir().unwrap();
        let e = Arc::new(Engine::new(dir.path(), |_| {}).unwrap());
        e.services_gen.store(2, SeqCst);
        assert!(e.log_event_from(2, LogEvent::CatchUp(true)));
        assert!(!e.log_event_from(1, LogEvent::CatchUp(false)));
        assert!(e.is_replaying(), "still catching up for the current start");
    }

    #[test]
    fn telemetry_off_mode_logs_shops_and_missions_from_game_log() {
        let dir = tempfile::tempdir().unwrap();
        let e = Arc::new(Engine::new(dir.path(), |_| {}).unwrap());
        let bal = |b: i64| e.on_telemetry(json!({"actor": {"state": {"uecBalance": b.to_string()}}}));
        bal(100_000);
        e.set_telemetry_paused(true);
        assert!(e.telemetry_paused());
        // Telemetry is ignored while paused.
        bal(90_000);
        assert!(e.transactions().is_empty());
        let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let line = format!("<{now}> [Notice] <CEntityComponentShopUIProvider::SendShopBuyRequest> Sending SShopBuyRequest - playerId[1] shopId[2] shopName[SCShop_GarrityDefense_PortTressler] kioskId[3] client_price[4675.000000] itemClassGUID[x] itemName[behr_rifle_ballistic_01] quantity[1]");
        e.on_log_event(crate::gamelog::parse_line(&line).unwrap());
        e.on_log_event(LogEvent::ContractComplete { at: now.clone(), name: "Retake Boarded Vessel".into(), mission: String::new() });
        let t = e.transactions();
        assert_eq!(t.len(), 2);
        let shop = t.iter().find(|x| x.kind == "shop").unwrap();
        assert_eq!((shop.delta, shop.source.as_str()), (-4675, "gamelog"));
        let m = t.iter().find(|x| x.kind == "mission").unwrap();
        assert_eq!((m.delta, m.note.as_str()), (0, "Mission: Retake Boarded Vessel"));
        assert_eq!(e.set_transaction_amount(&m.id, 25_000).unwrap().delta, 25_000);
        assert!(e.set_transaction_amount(&shop.id, 1).is_ok(), "any Game.log entry can be corrected");
        e.remove_transaction(&shop.id).unwrap();
        // Back on: the first reading is a fresh start, not a 10,000 aUEC "change".
        e.set_telemetry_paused(false);
        bal(80_000);
        assert_eq!(e.transactions().len(), 1);
        bal(81_000);
        assert_eq!(e.transactions().len(), 2);
    }

    #[test]
    fn touch_layouts_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let e = Arc::new(Engine::new(dir.path(), |_| {}).unwrap());
        assert!(e.touch_layouts().is_null());
        assert!(e.save_touch_layouts(&json!([1, 2])).is_err());
        let v = json!({ "v": 1, "mode": "cockpit", "cockpit": { "layouts": { "ship": { "tiles": [] } } } });
        e.save_touch_layouts(&v).unwrap();
        assert_eq!(e.touch_layouts(), v);
    }

    #[test]
    fn game_actions_are_one_checked_request() {
        let dir = tempfile::tempdir().unwrap();
        let e = Arc::new(Engine::new(dir.path(), |_| {}).unwrap());
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        // Not an action name: refused before anything is sent.
        assert!(rt.block_on(e.trigger_game_action("rm -rf /", None)).is_err());
        assert!(rt.block_on(e.trigger_game_action("", None)).is_err());
        // Telemetry off: game actions are off too.
        let mut s = e.settings();
        s.telemetry_enabled = false;
        *e.settings.write().unwrap() = s;
        let err = rt.block_on(e.trigger_game_action("v_toggle_landing_system", None)).unwrap_err().to_string();
        assert!(err.contains("telemetry"), "{err}");
        // The same key twice in a moment: the second tap is dropped here.
        let again = rt.block_on(e.trigger_game_action("v_toggle_landing_system", None)).unwrap();
        assert_eq!(again["status"], "rate_limited");
    }

    #[test]
    fn bug_reports_never_carry_the_telemetry_passphrase() {
        let dir = tempfile::tempdir().unwrap();
        let e = Arc::new(Engine::new(dir.path(), |_| {}).unwrap());
        let mut s = e.settings();
        s.telemetry_passphrases.insert("PTU".into(), "quartz-ultra-voyager".into());
        *e.settings.write().unwrap() = s;
        let inputs = e.bug_report_inputs("test", "what happened");
        let text = serde_json::to_string(&inputs.settings_json).unwrap();
        assert!(!text.contains("quartz"), "{text}");
        assert!(text.contains("(set)"));
    }
}
