use serde::{Deserialize, Serialize};

/// Everything the engine reports to the UI.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CoreEvent {
    Status(Status),
    Telemetry(Snapshot),
    Kill(KillRecord),
    Transaction(Transaction),
    GameEvent { event_type: String, at: String },
    ShipSeen { name: String },
    Gear { slots: Vec<GearSlot> },
    /// Something in the stash changed; the UI re-fetches it.
    InventoryChanged,
    /// New ship pictures arrived; the UI re-fetches the fleet.
    FleetChanged,
    /// The blueprint list finished downloading, or owned blueprints changed.
    BlueprintsChanged,
    /// Game.log says you just received a blueprint.
    /// `wanted`: it was on your wanted list. `set`: the set it belongs to,
    /// with how many of it you now own ("Morozov-SH", 4, 4 = complete).
    BlueprintReceived { name: String, wanted: bool, set: Option<(String, usize, usize)>, mission: String },
    /// Finished catching up on the log backlog: the UI reloads everything once.
    Resync,
    /// Now following another install (LIVE, PTU, …).
    ChannelChanged { channel: String, from: String },
    /// The overlay's settings changed (the overlay window redraws).
    OverlayChanged,
    /// Ask the overlay to show a sample pop-up in this style.
    OverlayTest { style: String },
    /// A Social Tools alert from the main window (reminder, trade message,
    /// friend request, …). `alert` is its overlay setting's name.
    OverlaySocial { alert: String, title: String, sub: String, pill: String, pill_sub: String },
    /// A radar signature was read (from the scan window) or typed in, and what
    /// it most likely is (see `rs::match_value`). `source`: "screen" or "typed";
    /// `show`: where the player wants it shown (overlay, dock, touch, app).
    RsScan { value: u32, source: String, result: serde_json::Value, show: serde_json::Value, at: i64 },
    /// The scan window couldn't read a number for a while during a scan.
    RsUnreadable,
    /// The theme changed (so the pop-out switches too).
    ThemeChanged { theme: String },
    /// AFK warning: "off", "active", "warn" or "last"; minutes since your last
    /// input; whether Star Citizen is in front.
    Afk { state: String, minutes: u64, front: bool },
    /// Where your helmet is: "head", "hip", "off" or "unknown". `remind`
    /// is set when Bastion reminds you (leaving a station, a ship delivered).
    Helmet { at: String, name: String, remind: Option<String> },
}

/// One row of the Equipped gear card, e.g. Core → [Morozov-SH-I Core Gideon].
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct GearSlot {
    pub slot: String,
    pub items: Vec<GearItem>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct GearItem {
    pub name: String,
    /// Internal game name, used for renaming.
    pub class: String,
    pub count: u32,
    pub manufacturer: String,
    /// "renamed", "built-in", "wiki" or "guess"
    pub source: String,
    /// Wiki picture address, or "".
    pub image: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SourceState {
    Disabled,
    Waiting,
    Connected,
    Error,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Status {
    /// "telemetry" or "gamelog"
    pub source: String,
    pub state: SourceState,
    pub detail: String,
}

/// The parts of the telemetry stream the app cares about, already pulled out
/// of the raw message tree.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct Snapshot {
    pub player_name: Option<String>,
    pub uec_balance: Option<i64>,
    /// Location hierarchy, outermost first (e.g. Stanton › Hurston › Lorville).
    pub location: Vec<String>,
    pub jurisdiction: Option<String>,
    pub armistice: Option<bool>,
    pub vehicle: Option<String>,
    pub vehicle_manufacturer: Option<String>,
    pub qt_destination: Option<String>,
    /// "telemetry" or "gamelog"
    pub location_source: Option<String>,
    /// Your RSI accounts: main, alts, which is shown, who's logged in, recording.
    #[serde(default)]
    pub account: Option<serde_json::Value>,
    /// The place from Game.log only (never telemetry): the one status sharing may send.
    #[serde(default)]
    pub log_place: Option<String>,
    /// When the location was last reported (Game.log locations only update
    /// at certain moments, e.g. arriving at a station).
    pub location_at: Option<String>,
    /// "On foot", "Seated", … from telemetry.
    pub locomotion: Option<String>,
    /// Raw vitals and environment blocks from telemetry (health, oxygen, …).
    pub vitals: Option<serde_json::Value>,
    pub environment: Option<serde_json::Value>,
    /// Newer telemetry (PTU, December 2026 and later). All None when the game
    /// doesn't send them (Live at the time of writing).
    /// Your CrimeStat.
    #[serde(default)]
    pub crime_stat: Option<u32>,
    /// What you're doing: "Flight", "Combat", "Turret", "Missiles", "Scanning",
    /// "Mining", "Quantum", "Refuel" or "Salvage".
    #[serde(default)]
    pub doing: Option<String>,
    /// The contract tracked in the game: title, giver, objective, done, total, ends_at (ms).
    #[serde(default)]
    pub contract: Option<serde_json::Value>,
    /// Ship details: shields (0–1) and faces, hull (0–1), mode, spooled,
    /// quantum (state, spool, calibration, destination, eta_s, left_m),
    /// hydrogen, quantum_fuel (0–1), speed (m/s), landed.
    #[serde(default)]
    pub ship: Option<serde_json::Value>,
    /// Game: state ("In game", "Loading", "Main menu"), menu_open, mode, and
    /// debug (fps, frame/main/render/gpu ms, vram, ping, loss, bps, server fps,
    /// hitches, shard) when "Game Telemetry Debug Info" is on.
    #[serde(default)]
    pub game: Option<serde_json::Value>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct KillRecord {
    pub id: String,
    pub at: String,
    pub killer: String,
    pub victim: String,
    pub weapon: String,
    pub damage_type: String,
    pub zone: String,
    /// "kill" (you killed someone), "death" (you died), "backspace" (respawn), or "other".
    /// Older records may say "suicide", which means backspace.
    pub kind: String,
    pub killer_npc: bool,
    pub victim_npc: bool,
    /// "gamelog" or "telemetry"
    pub source: String,
    /// The kind was guessed (telemetry deaths have no cause); you can correct it.
    #[serde(default)]
    pub guessed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Transaction {
    pub id: String,
    pub at: String,
    pub delta: i64,
    pub balance: i64,
    pub location: String,
    pub vehicle: Option<String>,
    pub note: String,
    /// What it was, as far as Bastion can tell: "shop", "services" (repair,
    /// refuel or rearm: the game doesn't say which), "claim" (insurance
    /// claim), "contract" (taking a contract that costs money, like salvage
    /// rights), "mission" (the reward for a contract you completed),
    /// "manual" (added by you, not seen in the game) or "" (unknown).
    #[serde(default)]
    pub kind: String,
    /// Where it came from: "" (a change in the balance telemetry reported),
    /// or "gamelog" (a Game.log line, while telemetry is paused; no balance).
    #[serde(default)]
    pub source: String,
}


/// The event as the windows get it. `kind` says what the event is, but kill
/// records and transactions have a `kind` of their own, which would clash
/// (the window saw a transaction's "services" and a death's "death" instead
/// of "transaction" and "kill"), so theirs goes in `record_kind`.
pub fn to_window_json(ev: &CoreEvent) -> serde_json::Value {
    let with = |tag: &str, v: serde_json::Value| {
        let mut v = v;
        if let Some(o) = v.as_object_mut() {
            let own = o.remove("kind").unwrap_or(serde_json::Value::String(String::new()));
            o.insert("record_kind".into(), own);
            o.insert("kind".into(), serde_json::Value::String(tag.into()));
        }
        v
    };
    match ev {
        CoreEvent::Kill(r) => with("kill", serde_json::to_value(r).unwrap_or_default()),
        CoreEvent::Transaction(t) => with("transaction", serde_json::to_value(t).unwrap_or_default()),
        _ => serde_json::to_value(ev).unwrap_or_default(),
    }
}

#[cfg(test)]
mod window_json_tests {
    use super::*;
    #[test]
    fn records_keep_their_own_kind_apart() {
        let t = Transaction { id: "a".into(), at: "b".into(), delta: -5, balance: 1, location: "".into(), vehicle: None, note: "".into(), kind: "services".into(), source: String::new() };
        let v = to_window_json(&CoreEvent::Transaction(t));
        assert_eq!((v["kind"].as_str(), v["record_kind"].as_str(), v["delta"].as_i64()), (Some("transaction"), Some("services"), Some(-5)));
        let s = serde_json::to_string(&v).unwrap();
        assert_eq!(s.matches("\"kind\"").count(), 1, "{s}");
        let k = KillRecord { id: "k".into(), at: "".into(), killer: "".into(), victim: "Me".into(), weapon: "".into(), damage_type: "".into(), zone: "".into(), kind: "death".into(), killer_npc: false, victim_npc: false, source: "gamelog".into(), guessed: false };
        let v = to_window_json(&CoreEvent::Kill(k));
        assert_eq!((v["kind"].as_str(), v["record_kind"].as_str()), (Some("kill"), Some("death")));
        assert_eq!(to_window_json(&CoreEvent::Resync)["kind"], "resync");
    }
}
