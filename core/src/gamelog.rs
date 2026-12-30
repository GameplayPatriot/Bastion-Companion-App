//! Game.log tailer and parser (kill feed + handle detection).

use crate::events::{SourceState, Status};
use once_cell::sync::Lazy;
use regex::Regex;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::time::Duration;
use tokio::sync::mpsc::UnboundedSender;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, PartialEq)]
pub enum LogEvent {
    Status(Status),
    /// A new game session started (Game.log was recreated).
    NewSession,
    /// Started (true) / finished (false) reading the existing log backlog.
    CatchUp(bool),
    Login { handle: String },
    Death(DeathLine),
    /// `<RequestLocationInventory> Player[X] requested inventory for Location[CODE]`
    Location { at: String, player: String, code: String },
    Jurisdiction { at: String, name: String },
    Armistice { at: String, inside: bool },
    Shop(ShopLine),
    /// `<AttachmentReceived> Player[X] Attachment[instance, class, id] … Port[port]`
    Attach { at: String, player: String, class: String, port: String },
    /// `<AttachmentRemoved/Detached>` (if the game logs it)
    Detach { player: String, port: String },
    /// A worn item with storage being opened: `Inventory Token Flow … Inventory[class_id, id]`
    WornContainer { at: String, player: String, class: String, id: String },
    /// `<Add Inventory Management Move> New Request[N] … Type[Store|Move|Interaction] …`
    InvRequest(InvRequest),
    /// `<Inventory Mgmt Request Queued> Queued Request[N] … Source[class] amount[K]`
    InvAmount { req: u64, amount: i64 },
    /// `<StoreItem> Request[N] … ItemsCount[K]`
    InvStoreCount { req: u64, count: i64 },
    /// `<Inventory Request Completed> Request[N] Player[P] Result[succeed|…]`
    InvDone { at: String, req: u64, player: String, ok: bool },
    /// `<Query Inventory> Request[N] Inventory[PID:Location:LID]`
    InvQuery { at: String, inventory: String },
    /// Game version from the log header.
    GameVersion { version: String, branch: String, build: String },
    /// `Added notification "Received Blueprint: Spectre: "`
    BlueprintReceived { at: String, name: String, mission: String },
    /// Any "<phrase>: <name>: " notification. In another game language the
    /// blueprint unlock has its own phrase; the engine decides by the name.
    NamedNotice { at: String, phrase: String, name: String, mission: String },
    /// The session's first timestamp and the latest one (sent when the minute
    /// changes, and when the backlog has been read): how long it's been going.
    Clock { first: String, last: String },
    /// The game said it's quitting.
    GameQuit { at: String },
    /// `<Join PU> address[…] port[…] shard[pub_use1b_13165946_490]`: you joined a server.
    /// Only the shard name is read, never the address.
    ShardJoin { at: String, shard: String },
    /// Your in-game party: `<name> has joined the party.` / `has left the party.`
    /// (the second line of the "New Member Joined" / "Member Left" notices).
    /// `id` is the notice's number: the game repeats each notice, sometimes
    /// out of order, so each is counted once. No name: you left, or the party
    /// ended.
    Party { at: String, name: Option<String>, joined: bool, id: Option<u32> },
    /// Since 4.4 the game logs no kill lines; deaths are pieced together from these.
    /// "Standby, Local Emergency Services Are En Route" (English game text): you're downed.
    Downed { at: String },
    /// `[CSessionManager::OnClientSpawned] Spawned!`: logged in, or respawned.
    Spawned { at: String },
    /// Your character's game ID, from `<Player Inventory Request Complete> … for 'Handle' [2047…]` (ship lines name owners by ID).
    PlayerId { handle: String, id: String },
    /// `<[ActorState] Dead> … Actor 'X' [id] ejected from zone 'SHIP_123' [123] … destroyed vehicle`
    Ejected { at: String, actor: String, actor_id: String, ship: String, ship_id: String },
    /// `<Vehicle Destroyed> Vehicle 'SHIP_123' [123] class 'SHIP' (owner player [id], driver [id]) destroyed: reason [R] level [a] -> [b] … killer 'K' [id]`
    ShipDestroyed(ShipLine),
    /// `[VEHICLE SPAWN] Vehicle Destroyed (SHIP_123). Killed by (K). Reason: R` (late-2026 builds; no owner)
    ShipDestroyedShort { at: String, ship_id: String, killer: String, reason: String },
    /// `ScheduleRespawn] player:X id:N reason:OnPlayerDeath` (builds from late 2025 to November 2026)
    Respawn { at: String, player: String, player_id: String, reason: String },
    /// `<Update Inventory Location> Player [X] is changing location. Landing [A] -> [B].`
    /// B is the landing zone (station, city) you're now at, or "0" when you've left.
    Landing { at: String, player: String, landing: String },
    /// `<OnRequestFetchVehicles> Fetching player vehicle list`: a ship terminal
    /// (retrieve or claim a ship) was opened.
    ShipTerminal { at: String },
    /// `SetVehicleSpawningInformations - VehicleEntityId: [N]`: a ship was sent to your pad or hangar.
    ShipSpawned { at: String, vehicle_id: String },
    /// A ship named with its game ID on a navigation line (`| RSI_Meteor_123[123]`).
    VehicleSeen { vehicle_id: String, class: String },
    /// `Added notification "Contract Accepted:  Claim #64382: Origin 315p Salvage Rights: "`
    /// (English game text). Some contracts cost money to take, like salvage rights.
    ContractAccepted { at: String, name: String, mission: String },
    /// Any other notice about a contract or its objectives: "New Objective: …",
    /// "Objective Complete: …", "Contract Failed: …", "Contract Abandoned: …".
    ContractNotice { at: String, mission: String, phrase: String, text: String },
    /// `<EndMission> Ending mission for player. MissionId[…] … CompletionType[Abandon] Reason[Player left]`:
    /// how a contract ended (Complete, Abandon, Fail, …). Live 4.10 and 5.0 both write it.
    ContractEnded { at: String, mission: String, how: String },
    /// "Contract Complete: Retake Boarded Vessel:" (the reward follows).
    ContractComplete { at: String, name: String, mission: String },
    /// `Added notification "You have joined channel 'RSI Ursa Medivac : Owner'.`
    /// (or "left the channel"): you got in (or out of) a ship or vehicle.
    /// Telemetry sends nothing for ground vehicles, so this is how Bastion
    /// knows you're in one. `owner` is the handle after the colon.
    ShipChannel { at: String, ship: String, owner: String, joined: bool },
}

#[derive(Debug, Clone, PartialEq)]
pub struct ShipLine {
    pub at: String,
    pub ship_id: String,
    pub class: String,
    pub owner_id: String,
    pub driver_id: String,
    pub reason: String,
    pub level_to: u8,
    pub killer: String,
    pub killer_id: String,
}

/// The blueprint name from a "Received Blueprint: …" notification text.
pub fn blueprint_from_notification(text: &str) -> Option<String> {
    let rest = text.trim().strip_prefix("Received Blueprint:")?;
    let name = rest.trim().trim_end_matches(':').trim();
    (!name.is_empty()).then(|| name.to_string())
}

#[derive(Debug, Clone, PartialEq)]
pub struct InvRequest {
    pub at: String,
    pub req: u64,
    pub player: String,
    /// "Store", "Move", "Interaction", …
    pub kind: String,
    pub source: String,
    pub target: String,
    pub class: String,
    /// The item was taken off your body (e.g. storing a worn helmet).
    pub detached: bool,
    pub caller: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ShopLine {
    pub at: String,
    /// "buy" or "sell"
    pub kind: String,
    pub item: String,
    pub quantity: String,
    pub price: Option<f64>,
    pub shop: String,
    /// Star Citizen item GUID, used to look up a proper name on UEX.
    pub guid: Option<String>,
    /// The game's internal item name, e.g. "Food_burrito_01_beef_a".
    pub class: String,
    /// Commodity (cargo) trade rather than a personal item.
    pub commodity: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DeathLine {
    pub at: String,
    pub victim: String,
    pub zone: String,
    pub killer: String,
    pub weapon: String,
    pub damage_type: String,
}

static TS: Lazy<Regex> = Lazy::new(|| Regex::new(r"^<(\d{4}-\d\d-\d\dT[^>]+)>").unwrap());
static DEATH: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"<Actor Death> CActor::Kill: '(?P<victim>[^']+)' \[\d+\] in zone '(?P<zone>[^']*)' killed by '(?P<killer>[^']+)' \[\d+\] using '(?P<weapon>[^']*)'(?: \[Class [^\]]*\])? with damage type '(?P<dtype>[^']*)'",
    )
    .unwrap()
});
static DOWNED: Lazy<Regex> = Lazy::new(|| Regex::new(r#"Added notification "Standby, Local Emergency Services Are En Route"#).unwrap());
static PLAYER_ID: Lazy<Regex> = Lazy::new(|| Regex::new(r"<Player Inventory Request Complete> Request\[\d+\] for '(?P<h>[^']+)' \[(?P<id>\d+)\]").unwrap());
static EJECTED: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"<\[ActorState\] Dead>.*? Actor '(?P<a>[^']+)' \[(?P<aid>\d+)\] ejected from zone '(?P<z>[^']+)' \[(?P<zid>\d+)\]").unwrap()
});
static SHIP_DESTROYED: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"<Vehicle Destroyed> Vehicle '[^']+' \[(?P<vid>\d+)\] class '(?P<cls>[^']+)' \(owner player \[(?P<owner>\d+)\], driver \[(?P<driver>\d+)\]\) destroyed: reason \[(?P<reason>[^\]]*)\] level \[\d+\] -> \[(?P<to>\d+)\].*? killer '(?P<k>[^']*)' \[(?P<kid>\d+)\]").unwrap()
});
static SHIP_SHORT: Lazy<Regex> = Lazy::new(|| Regex::new(r"Vehicle Destroyed \((?P<v>[^)]+)\)\. Killed by \((?P<k>[^)]*)\)\. Reason: (?P<r>\S+)").unwrap());
static RESPAWN: Lazy<Regex> = Lazy::new(|| Regex::new(r"ScheduleRespawn\] player:(?P<p>\S+) id:(?P<id>\d+) reason:(?P<r>\S+)").unwrap());
static HANDLE: Lazy<Regex> = Lazy::new(|| Regex::new(r"Login Success.*?Handle\[(?P<h>[^\]]+)\]").unwrap());
static LOCATION: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"<RequestLocationInventory> Player\[(?P<p>[^\]]+)\] requested inventory for Location\[(?P<l>[^\]]+)\]").unwrap()
});
static NOTIFY: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"<SHUDEvent_OnNotification> Added notification "(?P<t>[^"]*)""#).unwrap());
/// The ship's voice channel (English game text). The text runs onto the
/// next line, so this doesn't need the closing quote that NOTIFY does.
static SHIP_CHANNEL: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"<SHUDEvent_OnNotification> Added notification "You have (?P<j>joined|left) (?:the )?channel '(?P<s>[^':]+?) : (?P<o>[^']+?)'"#).unwrap()
});
static NAMED: Lazy<Regex> = Lazy::new(|| Regex::new(r"^(?P<p>[^:]{2,60}):\s+(?P<n>[^:]+?):\s*$").unwrap());
static MARKUP: Lazy<Regex> = Lazy::new(|| Regex::new(r"</?[A-Za-z][A-Za-z0-9]*>").unwrap());

/// The game's text formatting out: "Salvage Rights <EM4>[100/150/200 Rep]</EM4>"
/// becomes "Salvage Rights [100/150/200 Rep]".
pub fn plain(text: &str) -> String {
    MARKUP.replace_all(text, "").split_whitespace().collect::<Vec<_>>().join(" ")
}

static END_MISSION: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"<EndMission> .*?MissionId\[(?P<m>[0-9a-fA-F-]+)\].*?CompletionType\[(?P<h>[A-Za-z]+)\]").unwrap());
static MISSION: Lazy<Regex> = Lazy::new(|| Regex::new(r"MissionId: \[(?P<m>[0-9a-fA-F-]+)\]").unwrap());
static JURIS: Lazy<Regex> = Lazy::new(|| Regex::new(r"^Entered (?P<j>.+?) Jurisdiction").unwrap());
static SHOP: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"<[^>]*::Send\w*?(?P<k>Buy|Sell)Request>").unwrap());
static FIELD: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?P<k>[A-Za-z_]+)\[(?P<v>[^\]]*)\]").unwrap());
static ATTACH: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"<Attachment(?P<kind>Received|Removed|Detached)> Player\[(?P<p>[^\]]+)\] Attachment\[[^,\]]*, (?P<c>[^,\]]+), \d+\](?: Status\[(?P<st>[^\]]*)\])?.*?Port\[(?P<port>[^\]]*)\]").unwrap()
});
static TOKEN: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"<Inventory Token Flow> Requesting access token for User\[(?P<p>[^,\]]+), \d+\] on Inventory\[(?P<i>[^,\]]+), (?P<id>\d+)\]").unwrap()
});
static INV_ADD: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"<Add Inventory Management Move> New Request\[(?P<r>\d+)\] Player\[(?P<p>[^\]]+)\] Type\[(?P<t>[^\]]+)\] SourceInventory\[(?P<s>[^\]]*)\] TargetInventory\[(?P<g>[^\]]*)\] ItemClass\[(?P<c>[^\]]*)\].*?LocallyDetached\[(?P<d>\w+)\](?:.*?Caller\[(?P<caller>[^\]]*)\])?").unwrap()
});
static INV_QUEUED: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"<Inventory Mgmt Request Queued> Queued Request\[(?P<r>\d+)\].*?\. Source\[(?P<c>[^\]]*)\] amount\[(?P<a>-?\d+)\]").unwrap());
static INV_STORE: Lazy<Regex> = Lazy::new(|| Regex::new(r"<StoreItem> Request\[(?P<r>\d+)\].*?ItemsCount\[(?P<n>\d+)\]").unwrap());
static INV_DONE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"<Inventory Request Completed> Request\[(?P<r>\d+)\] Player\[(?P<p>[^\]]+)\] Result\[(?P<res>\w+)\]").unwrap()
});
static INV_QUERY: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"<Query Inventory> Request\[\d+\] Inventory\[(?P<i>[^\]]*:Location:[^\]]*)\]").unwrap());
static FILE_VERSION: Lazy<Regex> = Lazy::new(|| Regex::new(r"^<[^>]+> FileVersion: (?P<v>[\d.]+)").unwrap());
static BRANCH: Lazy<Regex> = Lazy::new(|| Regex::new(r"^<[^>]+> Branch: (?P<b>\S+)").unwrap());
static BUILD: Lazy<Regex> = Lazy::new(|| Regex::new(r"Build\((?P<n>\d+)\)").unwrap());
static LANDING: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"<Update Inventory Location> Player \[(?P<p>[^\]]+)\] is changing location\. Landing \[\d+\] -> \[(?P<l>\d+)\]").unwrap()
});
static SHIP_SPAWN: Lazy<Regex> = Lazy::new(|| Regex::new(r"SetVehicleSpawningInformations - VehicleEntityId: \[(?P<v>\d+)\]").unwrap());
static NAV_SHIP: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"\| (?P<c>[A-Z][A-Za-z0-9]*_[A-Za-z0-9_]+?)_(?P<id>\d{9,})\[(?P<id2>\d+)\]").unwrap());
static NUM_SUFFIX: Lazy<Regex> = Lazy::new(|| Regex::new(r"_\d{6,}$").unwrap());

static PARTY_MEMBER: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"^<(?P<ts>[^>]+)>\s+(?P<n>[A-Za-z0-9_\-]{2,32}) has (?P<w>joined|left) the party\.(?::\s*"\s*\[(?P<id>\d+)\])?"#).unwrap()
});
static PARTY_GONE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?i)^<(?P<ts>[^>]+)>\s+(?:You have left the party|You have been (?:removed|kicked) from the party|(?:The )?party (?:has been )?disbanded)\b(?:[^\[]*\[(?P<id>\d+)\])?"#).unwrap()
});

pub fn parse_line(line: &str) -> Option<LogEvent> {
    if line.contains("<SystemQuit>") || line.contains("CSystem::Quit") {
        let at = TS.captures(line).map(|t| t[1].to_string()).unwrap_or_else(|| chrono::Utc::now().to_rfc3339());
        return Some(LogEvent::GameQuit { at });
    }
    if let Some(c) = PARTY_MEMBER.captures(line) {
        return Some(LogEvent::Party {
            at: c["ts"].to_string(),
            name: Some(c["n"].to_string()),
            joined: &c["w"] == "joined",
            id: c.name("id").and_then(|m| m.as_str().parse().ok()),
        });
    }
    if let Some(c) = PARTY_GONE.captures(line) {
        return Some(LogEvent::Party { at: c["ts"].to_string(), name: None, joined: false, id: c.name("id").and_then(|m| m.as_str().parse().ok()) });
    }
    if let Some(c) = DEATH.captures(line) {
        let at = TS
            .captures(line)
            .map(|t| t[1].to_string())
            .unwrap_or_else(|| chrono::Utc::now().to_rfc3339());
        return Some(LogEvent::Death(DeathLine {
            at,
            victim: c["victim"].to_string(),
            zone: clean_id(&c["zone"]),
            killer: c["killer"].to_string(),
            weapon: clean_id(&c["weapon"]),
            damage_type: c["dtype"].to_string(),
        }));
    }
    let at = || {
        TS.captures(line)
            .map(|t| t[1].to_string())
            .unwrap_or_else(|| chrono::Utc::now().to_rfc3339())
    };
    if line.contains("<EndMission>") {
        if let Some(c) = END_MISSION.captures(line) {
            return Some(LogEvent::ContractEnded { at: at(), mission: c["m"].to_string(), how: c["h"].to_string() });
        }
    }
    // Deaths since 4.4 (no kill lines): cheap checks first, these are rare.
    if line.contains("Emergency Services Are En Route") && DOWNED.is_match(line) {
        return Some(LogEvent::Downed { at: at() });
    }
    if line.contains("<Join PU>") {
        if let Some(s) = line.split("shard[").nth(1).and_then(|r| r.split(']').next()).map(str::trim).filter(|s| !s.is_empty()) {
            return Some(LogEvent::ShardJoin { at: at(), shard: s.to_string() });
        }
    }
    if line.contains("OnClientSpawned] Spawned!") {
        return Some(LogEvent::Spawned { at: at() });
    }
    if line.contains("<Update Inventory Location>") {
        if let Some(c) = LANDING.captures(line) {
            return Some(LogEvent::Landing { at: at(), player: c["p"].to_string(), landing: c["l"].to_string() });
        }
    }
    if line.contains("<OnRequestFetchVehicles> Fetching player vehicle list") {
        return Some(LogEvent::ShipTerminal { at: at() });
    }
    if line.contains("SetVehicleSpawningInformations") {
        if let Some(c) = SHIP_SPAWN.captures(line) {
            return Some(LogEvent::ShipSpawned { at: at(), vehicle_id: c["v"].to_string() });
        }
    }
    if line.contains("[ItemNavigation]") {
        if let Some(c) = NAV_SHIP.captures(line) {
            if c["id"] == c["id2"] {
                return Some(LogEvent::VehicleSeen { vehicle_id: c["id"].to_string(), class: c["c"].to_string() });
            }
        }
    }
    if line.contains("[ActorState] Dead") {
        if let Some(c) = EJECTED.captures(line) {
            return Some(LogEvent::Ejected { at: at(), actor: c["a"].to_string(), actor_id: c["aid"].to_string(), ship: clean_id(&c["z"]), ship_id: c["zid"].to_string() });
        }
    }
    if line.contains("Vehicle Destroyed") {
        if let Some(c) = SHIP_DESTROYED.captures(line) {
            return Some(LogEvent::ShipDestroyed(ShipLine {
                at: at(),
                ship_id: c["vid"].to_string(),
                class: clean_id(&c["cls"]),
                owner_id: c["owner"].to_string(),
                driver_id: c["driver"].to_string(),
                reason: c["reason"].to_string(),
                level_to: c["to"].parse().unwrap_or(2),
                killer: c["k"].to_string(),
                killer_id: c["kid"].to_string(),
            }));
        }
        if let Some(c) = SHIP_SHORT.captures(line) {
            let v = &c["v"];
            let id = v.rsplit('_').next().filter(|s| s.len() >= 6 && s.chars().all(|c| c.is_ascii_digit())).unwrap_or("").to_string();
            return Some(LogEvent::ShipDestroyedShort { at: at(), ship_id: id, killer: c["k"].to_string(), reason: c["r"].to_string() });
        }
    }
    if line.contains("ScheduleRespawn]") {
        if let Some(c) = RESPAWN.captures(line) {
            return Some(LogEvent::Respawn { at: at(), player: c["p"].to_string(), player_id: c["id"].to_string(), reason: c["r"].to_string() });
        }
    }
    if line.contains("<Player Inventory Request Complete>") {
        if let Some(c) = PLAYER_ID.captures(line) {
            return Some(LogEvent::PlayerId { handle: c["h"].to_string(), id: c["id"].to_string() });
        }
    }
    if let Some(c) = INV_ADD.captures(line) {
        return Some(LogEvent::InvRequest(InvRequest {
            at: at(),
            req: c["r"].parse().unwrap_or(0),
            player: c["p"].to_string(),
            kind: c["t"].to_string(),
            source: c["s"].to_string(),
            target: c["g"].to_string(),
            class: c["c"].to_string(),
            detached: c["d"].eq_ignore_ascii_case("yes"),
            caller: c.name("caller").map(|m| m.as_str().to_string()).unwrap_or_default(),
        }));
    }
    if let Some(c) = INV_QUEUED.captures(line) {
        if &c["c"] == "NULL" {
            return None;
        }
        return Some(LogEvent::InvAmount { req: c["r"].parse().unwrap_or(0), amount: c["a"].parse().unwrap_or(1) });
    }
    if let Some(c) = INV_STORE.captures(line) {
        return Some(LogEvent::InvStoreCount { req: c["r"].parse().unwrap_or(0), count: c["n"].parse().unwrap_or(0) });
    }
    if let Some(c) = INV_DONE.captures(line) {
        return Some(LogEvent::InvDone {
            at: at(),
            req: c["r"].parse().unwrap_or(0),
            player: c["p"].to_string(),
            ok: c["res"].eq_ignore_ascii_case("succeed") || c["res"].eq_ignore_ascii_case("success"),
        });
    }
    if let Some(c) = INV_QUERY.captures(line) {
        return Some(LogEvent::InvQuery { at: at(), inventory: c["i"].to_string() });
    }
    if let Some(c) = FILE_VERSION.captures(line) {
        return Some(LogEvent::GameVersion { version: c["v"].to_string(), branch: String::new(), build: String::new() });
    }
    if let Some(c) = BRANCH.captures(line) {
        return Some(LogEvent::GameVersion { version: String::new(), branch: c["b"].to_string(), build: String::new() });
    }
    if line.contains("BackupNameAttachment") {
        if let Some(c) = BUILD.captures(line) {
            return Some(LogEvent::GameVersion { version: String::new(), branch: String::new(), build: c["n"].to_string() });
        }
    }
    if let Some(c) = ATTACH.captures(line) {
        let (player, port) = (c["p"].to_string(), c["port"].to_string());
        // "local" attachments are placeholders shown while a move is in progress.
        if c.name("st").map(|m| m.as_str() == "local").unwrap_or(false) {
            return None;
        }
        return Some(if &c["kind"] == "Received" {
            LogEvent::Attach { at: at(), player, class: c["c"].to_string(), port }
        } else {
            LogEvent::Detach { player, port }
        });
    }
    if let Some(c) = TOKEN.captures(line) {
        // "rrs_specialist_heavy_core_05_01_01_976728617719" -> drop the trailing instance id
        let class = c["i"].strip_suffix(&format!("_{}", &c["id"])).unwrap_or(&c["i"]).to_string();
        return Some(LogEvent::WornContainer { at: at(), player: c["p"].to_string(), class, id: c["id"].to_string() });
    }
    if let Some(c) = LOCATION.captures(line) {
        return Some(LogEvent::Location { at: at(), player: c["p"].to_string(), code: c["l"].to_string() });
    }
    if line.contains("channel '") {
        if let Some(c) = SHIP_CHANNEL.captures(line) {
            let ship = c["s"].trim();
            // A ship is "Maker Model": one word is some other kind of channel.
            if ship.split_whitespace().count() >= 2 {
                return Some(LogEvent::ShipChannel { at: at(), ship: ship.to_string(), owner: c["o"].trim().to_string(), joined: &c["j"] == "joined" });
            }
        }
    }
    if let Some(c) = NOTIFY.captures(line) {
        let t = c["t"].trim();
        if t.starts_with("Entering Armistice Zone") {
            return Some(LogEvent::Armistice { at: at(), inside: true });
        }
        if t.starts_with("Leaving Armistice Zone") || t.starts_with("Exiting Armistice Zone") {
            return Some(LogEvent::Armistice { at: at(), inside: false });
        }
        if let Some(j) = JURIS.captures(t) {
            return Some(LogEvent::Jurisdiction { at: at(), name: j["j"].trim().to_string() });
        }
        // The contract a notification belongs to (all zeros when there's none).
        let mission = MISSION
            .captures(line)
            .map(|m| m["m"].to_string())
            .filter(|m| m.chars().any(|c| c != '0' && c != '-'))
            .unwrap_or_default();
        if let Some(rest) = t.strip_prefix("Contract Complete:") {
            let name = plain(rest.trim().trim_end_matches(':').trim());
            return Some(LogEvent::ContractComplete { at: at(), name, mission });
        }
        if let Some(rest) = t.strip_prefix("Contract Accepted:") {
            let name = plain(rest.trim().trim_end_matches(':').trim());
            return Some(LogEvent::ContractAccepted { at: at(), name, mission });
        }
        if !mission.is_empty() {
            if let Some((p, rest)) = t.split_once(':') {
                let pl = p.to_lowercase();
                if pl.contains("objective") || pl.starts_with("contract ") {
                    let text = plain(rest.trim().trim_end_matches(':').trim());
                    return Some(LogEvent::ContractNotice { at: at(), mission, phrase: p.trim().to_string(), text });
                }
            }
        }
        if let Some(name) = blueprint_from_notification(t) {
            return Some(LogEvent::BlueprintReceived { at: at(), name, mission });
        }
        if let Some(c) = NAMED.captures(t) {
            return Some(LogEvent::NamedNotice { at: at(), phrase: c["p"].trim().to_string(), name: c["n"].trim().to_string(), mission });
        }
        return None;
    }
    if let Some(k) = SHOP.captures(line) {
        let mut f = std::collections::HashMap::new();
        for c in FIELD.captures_iter(line) {
            f.insert(c["k"].to_ascii_lowercase(), c["v"].to_string());
        }
        let pick = |keys: &[&str]| keys.iter().find_map(|k| f.get(*k).filter(|v| !v.is_empty()).cloned());
        let raw = pick(&["itemname", "commodityname", "resourcename", "itemclassname", "commodity", "item"]).unwrap_or_default();
        let item = if raw.is_empty() { "item".to_string() } else { crate::places::item_name(&raw) };
        return Some(LogEvent::Shop(ShopLine {
            at: at(),
            kind: if &k["k"] == "Buy" { "buy".into() } else { "sell".into() },
            item,
            quantity: pick(&["quantity", "amount", "count"]).unwrap_or_default(),
            price: pick(&["client_price", "price", "totalprice", "total_price"]).and_then(|p| p.parse().ok()),
            shop: pick(&["shopname", "kioskname", "shop"]).map(|s| crate::places::shop_name(&s)).unwrap_or_default(),
            guid: pick(&["itemclassguid", "resourceguid", "commodityguid", "itemguid"]),
            class: raw,
            commodity: line.contains("Commodity"),
        }));
    }
    if let Some(c) = HANDLE.captures(line) {
        return Some(LogEvent::Login { handle: c["h"].to_string() });
    }
    None
}

/// "ANVL_Arrow_1234567890" -> "ANVL Arrow"
pub fn clean_id(s: &str) -> String {
    NUM_SUFFIX.replace(s, "").replace('_', " ").trim().to_string()
}

/// Rough check for NPC actor names (players can't have these patterns).
pub fn is_npc(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n.starts_with("pu_")
        || n.starts_with("npc_")
        || n.contains("_npc")
        || n.starts_with("kopion")
        || n.starts_with("quasigrazer")
        || n.starts_with("vlk_")
        || NUM_SUFFIX.is_match(name)
}

fn status(state: SourceState, detail: impl Into<String>) -> LogEvent {
    LogEvent::Status(Status { source: "gamelog".into(), state, detail: detail.into() })
}

/// Follow Game.log. Reads the whole current session first, then new lines.
/// Polling (rather than file-watch APIs) is the most reliable way to follow a
/// file another process holds open on Windows.
///
/// Reading is done in chunks with linear line splitting, so a log of hundreds
/// of megabytes (a long session) is caught up on in seconds.
pub async fn run(path: PathBuf, tx: UnboundedSender<LogEvent>, cancel: CancellationToken) {
    const CHUNK: u64 = 8 * 1024 * 1024;
    let mut pos: u64 = 0;
    let mut carry: Vec<u8> = Vec::new();
    let mut found = None;
    let mut caught_up = false;
    // Session clock: first timestamp, and the last one sent (to the minute).
    let mut first_ts: Option<String> = None;
    let mut last_ts = String::new();
    let mut sent_min = String::new();
    // The start of the file being read, to notice a new Game.log that's
    // already longer than the old one (the length alone misses that).
    let mut head: Vec<u8> = Vec::new();
    // The file went away after being read: when it's back, it's a new session.
    let mut lost = false;
    loop {
        match std::fs::metadata(&path) {
            Ok(meta) => {
                let len = meta.len();
                if found != Some(true) {
                    let _ = tx.send(status(SourceState::Connected, format!("Reading {}", path.display())));
                    found = Some(true);
                }
                // A new log: shorter than what was read, back after going
                // missing (the game moves the old one to logbackups), or
                // starting differently from the one being read.
                let differs = pos > 0 && !head.is_empty() && len >= head.len() as u64
                    && read_range(&path, 0, head.len() as u64).is_ok_and(|b| b != head);
                let back = std::mem::take(&mut lost);
                if len < pos || differs || back {
                    head.clear();
                    // The game recreated the log: a new session.
                    pos = 0;
                    carry.clear();
                    first_ts = None;
                    last_ts.clear();
                    sent_min.clear();
                    let _ = tx.send(LogEvent::NewSession);
                }
                let backlog = !caught_up && len > pos;
                if backlog {
                    let _ = tx.send(LogEvent::CatchUp(true));
                }
                while len > pos {
                    if cancel.is_cancelled() {
                        return;
                    }
                    let to = (pos + CHUNK).min(len);
                    let Ok(chunk) = read_range(&path, pos, to) else { break };
                    if head.len() < 128 && pos < 128 {
                        head.extend(chunk.iter().take(128 - head.len()));
                    }
                    pos = to;
                    carry.extend_from_slice(&chunk);
                    let mut start = 0;
                    for nl in memchr::memchr_iter(b'\n', &carry) {
                        let line = String::from_utf8_lossy(&carry[start..nl]);
                        if let Some(ts) = crate::playtime::ts_of(&line) {
                            if first_ts.is_none() {
                                first_ts = Some(ts.to_string());
                            }
                            if ts.get(..16) != sent_min.get(..16) || sent_min.is_empty() {
                                sent_min = ts.to_string();
                                let _ = tx.send(LogEvent::Clock { first: first_ts.clone().unwrap_or_default(), last: ts.to_string() });
                            }
                            last_ts.clear();
                            last_ts.push_str(ts);
                        }
                        if let Some(ev) = parse_line(line.trim_end()) {
                            if tx.send(ev).is_err() {
                                return;
                            }
                        }
                        start = nl + 1;
                    }
                    carry.drain(..start); // once per chunk, not once per line
                    tokio::task::yield_now().await;
                }
                // The exact last time, once the new lines have been read.
                if let Some(f) = &first_ts {
                    if !last_ts.is_empty() && last_ts != sent_min {
                        sent_min = last_ts.clone();
                        let _ = tx.send(LogEvent::Clock { first: f.clone(), last: last_ts.clone() });
                    }
                }
                if !caught_up {
                    caught_up = true;
                    if backlog {
                        let _ = tx.send(LogEvent::CatchUp(false));
                    }
                }
            }
            Err(_) => {
                if found != Some(false) {
                    let _ = tx.send(status(
                        SourceState::Waiting,
                        format!("Game.log not found at {} — start the game or fix the path in Settings", path.display()),
                    ));
                    found = Some(false);
                }
                if pos > 0 {
                    lost = true;
                }
                pos = 0;
                carry.clear();
                head.clear();
            }
        }
        tokio::select! {
            _ = cancel.cancelled() => return,
            _ = tokio::time::sleep(Duration::from_millis(500)) => {}
        }
    }
}

fn read_range(path: &PathBuf, from: u64, to: u64) -> std::io::Result<Vec<u8>> {
    let mut f = std::fs::File::open(path)?;
    f.seek(SeekFrom::Start(from))?;
    let mut buf = Vec::with_capacity((to - from) as usize);
    f.take(to - from).read_to_end(&mut buf)?;
    Ok(buf)
}

#[cfg(test)]
mod tests {
    #[test]
    fn reads_the_shard_not_the_address() {
        let l = "<2026-12-15T15:51:43.439Z> <Join PU> address[136.107.206.206] port[64352] shard[pub_use1b_13165946_490]";
        match parse_line(l) {
            Some(LogEvent::ShardJoin { at, shard }) => { assert_eq!(shard, "pub_use1b_13165946_490"); assert!(at.starts_with("2026-12-15T15:51:43")); }
            other => panic!("{other:?}"),
        }
        assert!(parse_line("<2026-12-15T15:51:43.439Z> <Join PU> address[1.2.3.4] port[1]").is_none());
    }

    #[test]
    fn ship_channels() {
        use super::{parse_line, LogEvent};
        let j = r#"<2026-12-23T02:00:53.871Z> [Notice] <SHUDEvent_OnNotification> Added notification "You have joined channel 'RSI Ursa Medivac : Pilot'."#;
        match parse_line(j) {
            Some(LogEvent::ShipChannel { ship, owner, joined, at }) => {
                assert_eq!((ship.as_str(), owner.as_str(), joined), ("RSI Ursa Medivac", "Pilot", true));
                assert_eq!(at, "2026-12-23T02:00:53.871Z");
            }
            e => panic!("{e:?}"),
        }
        let l = r#"<2026-12-23T02:01:47.137Z> [Notice] <SHUDEvent_OnNotification> Added notification "You have left the channel 'RSI Ursa Medivac : Pilot'."#;
        assert!(matches!(parse_line(l), Some(LogEvent::ShipChannel { joined: false, .. })));
        // The same text repeated by the queue isn't a second event.
        let again = r#"<2026-12-23T02:01:57.144Z> [Notice] <UpdateNotificationItem> Notification "You have left the channel 'RSI Ursa Medivac : Pilot'."#;
        assert!(!matches!(parse_line(again), Some(LogEvent::ShipChannel { .. })));
        // One word isn't a ship.
        let party = r#"<2026-12-23T02:01:57.144Z> [Notice] <SHUDEvent_OnNotification> Added notification "You have joined channel 'Party : Pilot'."#;
        assert!(!matches!(parse_line(party), Some(LogEvent::ShipChannel { .. })));
    }

    #[test]
    fn death_lines_since_4_4() {
        let d = r#"<2026-12-13T23:17:48.077Z> [Notice] <SHUDEvent_OnNotification> Added notification "Standby, Local Emergency Services Are En Route: " [37] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#;
        assert_eq!(parse_line(d), Some(LogEvent::Downed { at: "2026-12-13T23:17:48.077Z".into() }));
        // The fade/remove lines for the same notice aren't a second one.
        let fade = r#"<2026-12-13T23:17:53.098Z> [Notice] <UpdateNotificationItem> Notification "Standby, Local Emergency Services Are En Route: " [37], Action: StartFade [Team_CoreGameplayFeatures][Missions][Comms]"#;
        assert_eq!(parse_line(fade), None);
        assert_eq!(parse_line("<2026-12-13T23:18:13.142Z> [CSessionManager::OnClientSpawned] Spawned!"), Some(LogEvent::Spawned { at: "2026-12-13T23:18:13.142Z".into() }));
    }

    #[test]
    fn contract_accepted() {
        // From a real 4.10.2 log (15 Dec 2026): a salvage rights contract, which cost 150 aUEC.
        let l = r#"<2026-12-15T17:43:40.182Z> [Notice] <SHUDEvent_OnNotification> Added notification "Contract Accepted:  Claim #64382: Origin 315p Salvage Rights: " [3] to queue. New queue size: 1, MissionId: [3aa461eb-b50d-4e80-8348-d7d99d54ae6f], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#;
        assert_eq!(parse_line(l), Some(LogEvent::ContractAccepted { at: "2026-12-15T17:43:40.182Z".into(), name: "Claim #64382: Origin 315p Salvage Rights".into(), mission: "3aa461eb-b50d-4e80-8348-d7d99d54ae6f".into() }));
    }

    #[test]
    fn contract_names_lose_the_games_formatting() {
        // From a real 5.0 log (report 1003).
        let l = r#"<2026-12-19T22:14:30.100Z> [Notice] <SHUDEvent_OnNotification> Added notification "Contract Accepted: Claim #33532: Crusader M2 Hercules Starlifter Salvage Rights <EM4>[100/150/200 Rep]</EM4>: " [9] to queue. New queue size: 1, MissionId: [1aa461eb-b50d-4e80-8348-d7d99d54ae6f], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#;
        match parse_line(l) {
            Some(LogEvent::ContractAccepted { name, .. }) => assert_eq!(name, "Claim #33532: Crusader M2 Hercules Starlifter Salvage Rights [100/150/200 Rep]"),
            other => panic!("{other:?}"),
        }
        assert_eq!(plain("No <b>tags</b> here"), "No tags here");
        assert_eq!(plain("5 < 6 and 7 > 2"), "5 < 6 and 7 > 2");
    }

    #[test]
    fn contract_ended() {
        // From a real 5.0 PTU log (18 Dec 2026): abandoning a contract.
        let l = "<2026-12-18T10:44:23.591Z> [Notice] <EndMission> Ending mission for player. MissionId[dbf3a40f-a5ea-4ce8-b709-74b0a9b66f35] Player[Someone] PlayerId[201990715813] CompletionType[Abandon] Reason[Player left] [Team_MissionFeatures][Missions]";
        assert_eq!(parse_line(l), Some(LogEvent::ContractEnded { at: "2026-12-18T10:44:23.591Z".into(), mission: "dbf3a40f-a5ea-4ce8-b709-74b0a9b66f35".into(), how: "Abandon".into() }));
    }

    #[test]
    fn contract_objectives() {
        // From a real 5.0 PTU log (18 Dec 2026).
        let l = r#"<2026-12-18T10:40:15.153Z> [Notice] <SHUDEvent_OnNotification> Added notification "New Objective: Deliver 0/24 SCU of Distilled Spirits to Stanton System: " [4] to queue. New queue size: 2, MissionId: [dbf3a40f-a5ea-4ce8-b709-74b0a9b66f35], ObjectiveId: [dropoff_6b98ba] [Team_CoreGameplayFeatures][Missions][Comms]"#;
        assert_eq!(parse_line(l), Some(LogEvent::ContractNotice { at: "2026-12-18T10:40:15.153Z".into(), mission: "dbf3a40f-a5ea-4ce8-b709-74b0a9b66f35".into(), phrase: "New Objective".into(), text: "Deliver 0/24 SCU of Distilled Spirits to Stanton System".into() }));
        // Notices with no contract (all zeros) aren't contract notices.
        let l = r#"<2026-12-18T10:38:25.545Z> [Notice] <SHUDEvent_OnNotification> Added notification "Objective Thing: x: " [0] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#;
        assert!(!matches!(parse_line(l), Some(LogEvent::ContractNotice { .. })));
    }

    #[test]
    fn landing_ship_terminal_and_spawn_lines() {
        // From a real 4.10.2 log (15 Dec 2026).
        assert_eq!(
            parse_line("<2026-12-15T16:06:43.353Z> [Notice] <Update Inventory Location> Player [GameplayPatriot] is changing location. Landing [3723364946] -> [3723364946]. Location [2627827560] -> [3723364946]. Pending [0] [Team_CoreGameplayFeatures][Inventory]"),
            Some(LogEvent::Landing { at: "2026-12-15T16:06:43.353Z".into(), player: "GameplayPatriot".into(), landing: "3723364946".into() })
        );
        assert_eq!(
            parse_line("<2026-12-15T16:00:03.394Z> [Notice] <Update Inventory Location> Player [GameplayPatriot] is changing location. Landing [3723364946] -> [0]. Location [3723364946] -> [2627827560]. Pending [0] [Team_CoreGameplayFeatures][Inventory]"),
            Some(LogEvent::Landing { at: "2026-12-15T16:00:03.394Z".into(), player: "GameplayPatriot".into(), landing: "0".into() })
        );
        assert_eq!(
            parse_line("<2026-12-15T15:57:57.271Z> [Notice] <OnRequestFetchVehicles> Fetching player vehicle list [Team_GameServices][ASOP][Entitlement][Insurance]"),
            Some(LogEvent::ShipTerminal { at: "2026-12-15T15:57:57.271Z".into() })
        );
        assert_eq!(
            parse_line("<2026-12-15T15:58:11.181Z> [Notice] <CEntityComponentShipListProvider::SetVehicleSpawningInformations> SetVehicleSpawningInformations - VehicleEntityId: [984651790585], LandingArea: GameplayPatriot's"),
            Some(LogEvent::ShipSpawned { at: "2026-12-15T15:58:11.181Z".into(), vehicle_id: "984651790585".into() })
        );
        assert_eq!(
            parse_line("<2026-12-15T15:59:15.707Z> [Notice] <Failed to get starmap route data!> [ItemNavigation][CL][28296] | NOT AUTH | RSI_Meteor_984651790585[984651790585]|CSCItemNavigation::GetStarmapRouteSegmentData|No Route loaded! [Team_CGP4][QuantumTravel]"),
            Some(LogEvent::VehicleSeen { vehicle_id: "984651790585".into(), class: "RSI_Meteor".into() })
        );
        assert_eq!(parse_line("<2026-12-15T15:55:01.298Z> [Notice] <Local Route Guard - Server Rerouted> [ItemNavigation][CL][28296] | NOT AUTH | DRAK_Ironclad_982145317862[982145317862]|CSCItemNavigation::PostInitialize::<lambda_1>::operator ()|FinalStop=0 [Team_CGP4][QuantumTravel]"),
            Some(LogEvent::VehicleSeen { vehicle_id: "982145317862".into(), class: "DRAK_Ironclad".into() }));
        let ej = "<2026-12-13T22:17:33.016Z> [Notice] <[ActorState] Dead> [ACTOR STATE][CSCActorControlStateDead::PrePhysicsUpdate] Actor 'GameplayPatriot' [204727352568] ejected from zone 'RSI_Meteor_982400088938' [982400088938] to zone 'SolarSystem_955853568839' [955853568839] due to previous zone being in a destroyed vehicle with detached interior. [Team_ActorFeatures][Actor]";
        assert_eq!(parse_line(ej), Some(LogEvent::Ejected { at: "2026-12-13T22:17:33.016Z".into(), actor: "GameplayPatriot".into(), actor_id: "204727352568".into(), ship: "RSI Meteor".into(), ship_id: "982400088938".into() }));
        let sd = "<2026-12-13T22:17:32.772Z> [Notice] <Vehicle Destroyed> Vehicle 'RSI_Meteor_982400088938' [982400088938] class 'RSI_Meteor' (owner player [204727352568], driver [0]) destroyed: reason [SelfDestruct] level [0] -> [2] flags [2022] killer 'AvlerActual' [205621714439] authority [0] [Team_CGP4][Vehicle]";
        match parse_line(sd) {
            Some(LogEvent::ShipDestroyed(s)) => {
                assert_eq!((s.ship_id.as_str(), s.class.as_str(), s.owner_id.as_str(), s.driver_id.as_str()), ("982400088938", "RSI Meteor", "204727352568", "0"));
                assert_eq!((s.reason.as_str(), s.level_to, s.killer.as_str(), s.killer_id.as_str()), ("SelfDestruct", 2, "AvlerActual", "205621714439"));
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(parse_line("<2026-11-29T07:19:53.086Z> [VEHICLE SPAWN] Vehicle Destroyed (DRAK_Marauder_200000304938). Killed by (GameplayPatriot). Reason: Collision"),
            Some(LogEvent::ShipDestroyedShort { at: "2026-11-29T07:19:53.086Z".into(), ship_id: "200000304938".into(), killer: "GameplayPatriot".into(), reason: "Collision".into() }));
        let rs = "<2026-11-29T07:17:21.345Z> [Notice] <[EASpawn] ScheduleRespawn> [EASpawn][EASpawn::CRespawnScheduler::ScheduleRespawn] player:GameplayPatriot id:204727352568 reason:OnPlayerDeath scheduleSpawnType:SignalRespawn [Team_CGP5][EA]";
        assert_eq!(parse_line(rs), Some(LogEvent::Respawn { at: "2026-11-29T07:17:21.345Z".into(), player: "GameplayPatriot".into(), player_id: "204727352568".into(), reason: "OnPlayerDeath".into() }));
        let id = "<2026-12-13T23:18:47.235Z> [Notice] <Player Inventory Request Complete> Request[59] for 'GameplayPatriot' [204727352568] Type[QueryInventory] Result[Succeed] Item[0] CanLockQueue[No]. [Team_CoreGameplayFeatures][Inventory]";
        assert_eq!(parse_line(id), Some(LogEvent::PlayerId { handle: "GameplayPatriot".into(), id: "204727352568".into() }));
    }

    #[test]
    fn unlocks_in_other_languages_and_their_mission() {
        let de = r#"<2026-12-09T19:03:25.566Z> [Notice] <SHUDEvent_OnNotification> Added notification "Bauplan erhalten: Spectre: " [69] to queue. New queue size: 2, MissionId: [6a1b2c3d-0000-4e5f-8a9b-1234567890ab], ObjectiveId: []"#;
        assert_eq!(parse_line(de), Some(LogEvent::NamedNotice { at: "2026-12-09T19:03:25.566Z".into(), phrase: "Bauplan erhalten".into(), name: "Spectre".into(), mission: "6a1b2c3d-0000-4e5f-8a9b-1234567890ab".into() }));
        // One-colon notices (jurisdictions) aren't mistaken for one.
        let j = r#"<2026-12-11T10:23:33.161Z> [Notice] <SHUDEvent_OnNotification> Added notification "Entered microTech Jurisdiction: " [2] to queue."#;
        assert!(matches!(parse_line(j), Some(LogEvent::Jurisdiction { .. })));
    }

    #[test]
    fn blueprint_received() {
        let l = r#"<2026-12-09T19:03:25.566Z> [Notice] <SHUDEvent_OnNotification> Added notification "Received Blueprint: Spectre: " [69] to queue. New queue size: 2, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#;
        assert_eq!(parse_line(l), Some(LogEvent::BlueprintReceived { at: "2026-12-09T19:03:25.566Z".into(), name: "Spectre".into(), mission: String::new() }));
        // The same notification's later updates aren't new rewards.
        let u = r#"<2026-12-09T19:03:31.099Z> [Notice] <UpdateNotificationItem> Notification "Received Blueprint: Spectre: " [69], Action: Next [Team_CoreGameplayFeatures][Missions][Comms]"#;
        assert_eq!(parse_line(u), None);
        assert_eq!(blueprint_from_notification("Received Blueprint: P4-AR Rifle"), Some("P4-AR Rifle".into()));
        assert_eq!(blueprint_from_notification("Received Blueprint: : "), None);
    }

    use super::*;

    #[test]
    fn parses_contract_complete() {
        let l = r#"<2026-12-16T13:41:53.184Z> [Notice] <SHUDEvent_OnNotification> Added notification "Contract Complete: Retake Boarded Vessel: " [21] to queue. New queue size: 1, MissionId: [0cd176a0-307b-4d5a-9809-f093cbc522e4], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#;
        assert_eq!(parse_line(l), Some(LogEvent::ContractComplete {
            at: "2026-12-16T13:41:53.184Z".into(), name: "Retake Boarded Vessel".into(), mission: "0cd176a0-307b-4d5a-9809-f093cbc522e4".into() }));
    }

    #[test]
    fn parses_death() {
        let line = "<2026-12-10T21:14:03.123Z> [Notice] <Actor Death> CActor::Kill: 'PU_Human_Enemy_GroundCombat_NPC_Pilot_123456789012' [200146296317] in zone 'ANVL_Arrow_2001462963' killed by 'PatriotPilot' [201990715813] using 'KLWE_LaserRepeater_S3_2001462964' [Class unknown] with damage type 'VehicleDestruction' from direction x: 0, y: 0, z: 0 [Team_ActorTech][Actor]";
        match parse_line(line) {
            Some(LogEvent::Death(d)) => {
                assert_eq!(d.killer, "PatriotPilot");
                assert_eq!(d.zone, "ANVL Arrow");
                assert_eq!(d.weapon, "KLWE LaserRepeater S3");
                assert_eq!(d.damage_type, "VehicleDestruction");
                assert_eq!(d.at, "2026-12-10T21:14:03.123Z");
                assert!(is_npc(&d.victim));
                assert!(!is_npc(&d.killer));
            }
            other => panic!("got {other:?}"),
        }
    }

    #[test]
    fn parses_login() {
        let line = "<2026-12-10T20:00:00.000Z> [Notice] <Legacy login response> [CIG-net] User Login Success - Handle[PatriotPilot] - Time[123]";
        assert_eq!(parse_line(line), Some(LogEvent::Login { handle: "PatriotPilot".into() }));
    }

    #[test]
    fn parses_location_lines() {
        let l = "<2026-12-11T10:23:33.723Z> [Notice] <RequestLocationInventory> Player[GameplayPatriot] requested inventory for Location[RR_MIC_LEO] [Team_CoreGameplayFeatures][Inventory]";
        assert_eq!(parse_line(l), Some(LogEvent::Location { at: "2026-12-11T10:23:33.723Z".into(), player: "GameplayPatriot".into(), code: "RR_MIC_LEO".into() }));
        let j = r#"<2026-12-11T10:23:33.161Z> [Notice] <SHUDEvent_OnNotification> Added notification "Entered microTech Jurisdiction: " [2] to queue. New queue size: 3, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#;
        assert_eq!(parse_line(j), Some(LogEvent::Jurisdiction { at: "2026-12-11T10:23:33.161Z".into(), name: "microTech".into() }));
        let a = r#"<2026-12-11T10:23:31.772Z> [Notice] <SHUDEvent_OnNotification> Added notification "Entering Armistice Zone - Combat Prohibited: " [1] to queue."#;
        assert!(matches!(parse_line(a), Some(LogEvent::Armistice { inside: true, .. })));
        // The repeated queue listing and fade lines must not count again.
        assert_eq!(parse_line(r#"<2026-12-11T10:23:33.161Z>    "Entered microTech Jurisdiction: " [2]"#), None);
        assert_eq!(parse_line(r#"<2026-12-11T10:23:43.028Z> [Notice] <UpdateNotificationItem> Notification "Entering Armistice Zone - Combat Prohibited: " [1], Action: Remove"#), None);
        let shop = "<2026-12-11T10:30:00.000Z> [Notice] <CEntityComponentShopUIProvider::SendShopBuyRequest> Sending SShopBuyRequest - playerId[1] shopId[2] shopName[SCShop_GarrityDefense_PortTressler] kioskId[3] client_price[4675.000000] itemClassGUID[x] itemName[behr_rifle_ballistic_01] quantity[1]";
        match parse_line(shop) {
            Some(LogEvent::Shop(s)) => {
                assert_eq!(s.kind, "buy");
                assert_eq!(s.item, "Behr Rifle Ballistic");
                assert_eq!(s.price, Some(4675.0));
                assert_eq!(s.quantity, "1");
            }
            other => panic!("{other:?}"),
        }
        // Real 4.10.3 line.
        let real = "<2026-12-11T10:38:14.622Z> [Notice] <CEntityComponentShoppingProvider::SendStandardItemBuyRequest> Sending SShopBuyRequest - playerId[204727352568] shopId[955851328101] shopName[SCShop_BurritoBar_Food_RestStop] kioskId[0] client_price[18.000000] itemClassGUID[1dfebe81-c6b7-4102-9b5e-0ebe2faa44d3] itemName[Food_burrito_01_beef_a] quantity[1] currencyType[UEC] [Team_CoreGameplayFeatures][Shops][UI]";
        match parse_line(real) {
            Some(LogEvent::Shop(s)) => {
                assert_eq!(s.kind, "buy");
                assert_eq!(s.item, "Burrito Beef");
                assert_eq!(s.shop, "Burrito Bar Food Rest Stop");
                assert_eq!(s.price, Some(18.0));
                assert_eq!(s.guid.as_deref(), Some("1dfebe81-c6b7-4102-9b5e-0ebe2faa44d3"));
            }
            other => panic!("{other:?}"),
        }
        // Inventory lines nearby must not be mistaken for purchases.
        assert_eq!(parse_line("<2026-12-11T10:23:33.723Z> [Notice] <Inventory Mgmt Request Process> Processing Request[4] Type[QueryInventory]"), None);
    }

    #[test]
    fn parses_gear_lines() {
        let a = "<2026-12-11T11:02:02.135Z> [Notice] <AttachmentReceived> Player[GameplayPatriot] Attachment[qrt_mask_01_01_04_978102957868, qrt_mask_01_01_04, 978102957868] Status[persistent] Port[Hat_ItemPort] Elapsed[0.000212] [Team_CoreGameplayFeatures][Inventory]";
        assert_eq!(parse_line(a), Some(LogEvent::Attach { at: "2026-12-11T11:02:02.135Z".into(), player: "GameplayPatriot".into(), class: "qrt_mask_01_01_04".into(), port: "Hat_ItemPort".into() }));
        let t = "<2026-12-11T11:02:02.508Z> [Notice] <Inventory Token Flow> Requesting access token for User[GameplayPatriot, 204727352568] on Inventory[rrs_specialist_heavy_core_05_01_01_976728617719, 976728617719] [Team_CoreGameplayFeatures][Inventory]";
        assert_eq!(parse_line(t), Some(LogEvent::WornContainer { at: "2026-12-11T11:02:02.508Z".into(), player: "GameplayPatriot".into(), class: "rrs_specialist_heavy_core_05_01_01".into(), id: "976728617719".into() }));
    }

    #[test]
    fn parses_inventory_and_version_lines() {
        let mv = "<2026-12-11T11:47:52.673Z> [Notice] <Add Inventory Management Move> New Request[37] Player[GameplayPatriot] Type[Move] SourceInventory[204727352568:Location:2147648880] TargetInventory[976728617725:Container:0] ItemClass[rrs_specialist_heavy_helmet_05_01_01] StoredEntity[NULL] LocallyDetached[No] LocalAttached[NULL, ] PendingMoves[1, ] Caller[CSCLocalPlayerPersonalThoughtComponent::OnInventoryMoveItemOntoUnoccupiedPosition] [Team_CoreGameplayFeatures][Inventory]";
        match parse_line(mv) {
            Some(LogEvent::InvRequest(r)) => {
                assert_eq!((r.req, r.kind.as_str()), (37, "Move"));
                assert_eq!(r.source, "204727352568:Location:2147648880");
                assert_eq!(r.target, "976728617725:Container:0");
                assert_eq!(r.class, "rrs_specialist_heavy_helmet_05_01_01");
                assert!(!r.detached);
            }
            other => panic!("{other:?}"),
        }
        let q = "<2026-12-11T11:47:52.675Z> [Notice] <Inventory Mgmt Request Queued> Queued Request[37] Type[Move] for 'GameplayPatriot' [204727352568] Source Inventory[204727352568:Location:2147648880] Target Inventory[976728617725:Container:0]. Source[rrs_specialist_heavy_helmet_05_01_01] amount[1] rank[amszdsyaplbsu]. Target[NULL] amount[0] rank[amszdhyqsppmu]. Item[NONE] action[None]. RequestInProgress[0] CurrentProcess[] [Team_CoreGameplayFeatures][Inventory]";
        assert_eq!(parse_line(q), Some(LogEvent::InvAmount { req: 37, amount: 1 }));
        let d = "<2026-12-11T11:47:53.224Z> [Notice] <Inventory Request Completed> Request[37] Player[GameplayPatriot] Result[succeed] Elapsed[0.551445] PendingMoves[1] [Team_CoreGameplayFeatures][Inventory]";
        assert_eq!(parse_line(d), Some(LogEvent::InvDone { at: "2026-12-11T11:47:53.224Z".into(), req: 37, player: "GameplayPatriot".into(), ok: true }));
        let st = "<2026-12-11T11:48:04.989Z> [Notice] <StoreItem> Request[39] store 'rrs_specialist_heavy_helmet_05_01_01_976728617746' [976728617746] by 'GameplayPatriot' [204727352568] To Inventory[INVALID] Class[rrs_specialist_heavy_helmet_05_01_01] Rank[amszdsyaplbsu] ItemsCount[17] [Team_CoreGameplayFeatures][Inventory]";
        assert_eq!(parse_line(st), Some(LogEvent::InvStoreCount { req: 39, count: 17 }));
        let local = "<2026-12-11T11:47:54.710Z> [Notice] <AttachmentReceived> Player[GameplayPatriot] Attachment[FP_Visor_23556, FP_Visor, 23556] Status[local] Port[helmet_visor] Elapsed[2.037081] [Team_CoreGameplayFeatures][Inventory]";
        assert_eq!(parse_line(local), None);
        assert_eq!(parse_line("<2026-12-11T10:21:53.648Z> FileVersion: 4.10.201.48085"),
            Some(LogEvent::GameVersion { version: "4.10.201.48085".into(), branch: String::new(), build: String::new() }));
        assert_eq!(parse_line("<2026-12-11T10:21:53.939Z> Branch: sc-alpha-4.10.0"),
            Some(LogEvent::GameVersion { version: String::new(), branch: "sc-alpha-4.10.0".into(), build: String::new() }));
        assert!(matches!(parse_line(r#"<2026-12-11T10:21:53.648Z> BackupNameAttachment=" Build(13220821) 11 Dec 26 (04 21 47)"  -- used by backup system"#),
            Some(LogEvent::GameVersion { ref build, .. }) if build == "13220821"));
        let qi = "<2026-12-11T10:23:33.723Z> [Notice] <Query Inventory> Request[3] Inventory[204727352568:Location:2147648880] [Team_CoreGameplayFeatures][Inventory]";
        assert_eq!(parse_line(qi), Some(LogEvent::InvQuery { at: "2026-12-11T10:23:33.723Z".into(), inventory: "204727352568:Location:2147648880".into() }));
    }

    #[test]
    fn reads_party_changes() {
        let j = r#"<2026-12-30T19:33:40.041Z> Avidicus has joined the party.: " [94] to queue. New queue size: 2, MissionId: [00000000-0000-0000-0000-000000000000], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]"#;
        assert_eq!(parse_line(j), Some(LogEvent::Party { at: "2026-12-30T19:33:40.041Z".into(), name: Some("Avidicus".into()), joined: true, id: Some(94) }));
        let l = r#"<2026-12-30T19:33:28.157Z> Avidicus has left the party.: " [93]"#;
        assert_eq!(parse_line(l), Some(LogEvent::Party { at: "2026-12-30T19:33:28.157Z".into(), name: Some("Avidicus".into()), joined: false, id: Some(93) }));
        let gone = r#"<2026-12-30T19:40:00.000Z> You have left the party.: " [95]"#;
        assert_eq!(parse_line(gone), Some(LogEvent::Party { at: "2026-12-30T19:40:00.000Z".into(), name: None, joined: false, id: Some(95) }));
        // The notice's first line isn't a party change by itself.
        assert_eq!(parse_line(r#"<2026-12-30T19:33:40.041Z> [Notice] <SHUDEvent_OnNotification> Added notification "New Member Joined"#), None);
    }

    #[tokio::test]
    async fn a_longer_new_log_or_one_back_after_going_missing_is_a_new_session() {
        for missing in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("Game.log");
            std::fs::write(&path, "<2026-12-10T20:00:00.000Z> Login Success - Handle[A]\n").unwrap();
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
            let cancel = CancellationToken::new();
            let task = tokio::spawn(run(path.clone(), tx, cancel.clone()));
            let mut got = Vec::new();
            let deadline = tokio::time::Instant::now() + Duration::from_secs(6);
            let mut step = 0;
            while tokio::time::Instant::now() < deadline && !got.contains(&LogEvent::NewSession) {
                if let Ok(Some(ev)) = tokio::time::timeout(Duration::from_millis(700), rx.recv()).await {
                    got.push(ev);
                }
                if step == 0 && got.iter().any(|e| matches!(e, LogEvent::Login { .. })) {
                    if missing {
                        std::fs::remove_file(&path).unwrap();
                        tokio::time::sleep(Duration::from_millis(1200)).await;
                    }
                    // The new log is already longer than the old one.
                    std::fs::write(&path, format!("<2026-12-11T09:00:00.000Z> New run {}\n", "x".repeat(200))).unwrap();
                    step = 1;
                }
            }
            cancel.cancel();
            let _ = task.await;
            assert!(got.contains(&LogEvent::NewSession), "missing={missing}");
        }
    }

    #[tokio::test]
    async fn tails_file_and_detects_new_session() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Game.log");
        std::fs::write(&path, "<2026-12-10T20:00:00.000Z> Login Success - Handle[A]\n").unwrap();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let cancel = CancellationToken::new();
        let task = tokio::spawn(run(path.clone(), tx, cancel.clone()));
        let mut got = Vec::new();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        let mut wrote = false;
        while tokio::time::Instant::now() < deadline {
            if let Ok(Some(ev)) = tokio::time::timeout(Duration::from_millis(700), rx.recv()).await {
                got.push(ev);
            }
            if !wrote && got.iter().any(|e| matches!(e, LogEvent::Login { .. })) {
                std::fs::write(&path, "x\n").unwrap(); // shorter file = new session
                wrote = true;
            }
            if got.contains(&LogEvent::NewSession) {
                break;
            }
        }
        cancel.cancel();
        let _ = task.await;
        assert!(got.contains(&LogEvent::Login { handle: "A".into() }));
        assert!(got.contains(&LogEvent::NewSession));
    }
}
