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
    /// The theme changed (so the pop-out switches too).
    ThemeChanged { theme: String },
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
    /// When the location was last reported (Game.log locations only update
    /// at certain moments, e.g. arriving at a station).
    pub location_at: Option<String>,
    /// "On foot", "Seated", … from telemetry.
    pub locomotion: Option<String>,
    /// Raw vitals and environment blocks from telemetry (health, oxygen, …).
    pub vitals: Option<serde_json::Value>,
    pub environment: Option<serde_json::Value>,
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
}
