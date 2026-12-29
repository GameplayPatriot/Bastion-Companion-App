//! Client for the game's local gRPC telemetry stream.
//!
//! The schema is loaded at runtime (see `schema.rs`), so messages are handled
//! as `DynamicMessage`s and turned into JSON for the rest of the app.

use crate::events::{Snapshot, SourceState, Status};
use crate::json::{as_i64, as_label, lookup};
use anyhow::{Context, Result};
use prost::Message;
use prost_reflect::{DynamicMessage, MessageDescriptor, MethodDescriptor, SerializeOptions};
use serde_json::Value;
use std::time::Duration;
use tokio::sync::mpsc::UnboundedSender;
use tokio_util::sync::CancellationToken;
use tonic::codec::{Codec, DecodeBuf, Decoder, EncodeBuf, Encoder};
use tonic::transport::Endpoint;

/// What the telemetry task sends to the engine.
#[derive(Debug)]
pub enum TelemetryMsg {
    Status(Status),
    Message(Value),
}

// --- A tonic codec for messages whose type is only known at runtime ---------

#[derive(Clone)]
pub struct DynCodec {
    pub response: MessageDescriptor,
}

pub struct DynEncoder;
pub struct DynDecoder(MessageDescriptor);

impl Codec for DynCodec {
    type Encode = DynamicMessage;
    type Decode = DynamicMessage;
    type Encoder = DynEncoder;
    type Decoder = DynDecoder;
    fn encoder(&mut self) -> DynEncoder {
        DynEncoder
    }
    fn decoder(&mut self) -> DynDecoder {
        DynDecoder(self.response.clone())
    }
}

impl Encoder for DynEncoder {
    type Item = DynamicMessage;
    type Error = tonic::Status;
    fn encode(&mut self, item: DynamicMessage, dst: &mut EncodeBuf<'_>) -> Result<(), tonic::Status> {
        item.encode(dst).map_err(|e| tonic::Status::internal(e.to_string()))
    }
}

impl Decoder for DynDecoder {
    type Item = DynamicMessage;
    type Error = tonic::Status;
    fn decode(&mut self, src: &mut DecodeBuf<'_>) -> Result<Option<DynamicMessage>, tonic::Status> {
        DynamicMessage::decode(self.0.clone(), src)
            .map(Some)
            .map_err(|e| tonic::Status::internal(e.to_string()))
    }
}

pub fn message_to_json(msg: &DynamicMessage) -> Value {
    let opts = SerializeOptions::new().skip_default_fields(true);
    msg.serialize_with_options(serde_json::value::Serializer, &opts)
        .unwrap_or(Value::Null)
}

fn status(state: SourceState, detail: impl Into<String>) -> TelemetryMsg {
    TelemetryMsg::Status(Status { source: "telemetry".into(), state, detail: detail.into() })
}

/// How long a quiet link waits before the system checks the game is still
/// there (TCP keepalive, the value CIG's SDK uses since sc-5.0.5). Windows
/// then checks every second and gives up after 10 unanswered checks.
pub const KEEPALIVE_IDLE: Duration = Duration::from_secs(10);

/// After Game.log shows the game starting, retry this often until it answers.
pub const FAST_RETRY: Duration = Duration::from_secs(1);
/// …for this long after the nudge.
pub const FAST_FOR: Duration = Duration::from_secs(180);

/// Waits between tries: 2 s doubling to 10 s, back to 2 s after a real
/// connection, and FAST_RETRY while the game has just started.
fn next_delay(delay: Duration, connected: bool, fast: bool) -> (Duration, Duration) {
    let base = if connected { Duration::from_secs(2) } else { delay };
    let wait = if fast { FAST_RETRY } else { base };
    (wait, (base * 2).min(Duration::from_secs(10)))
}

/// Connect, stream, and reconnect until cancelled. `wake` carries "retry
/// fast until": Game.log sets it when the game starts, so telemetry goes
/// live within a second or so of the game opening its server.
pub async fn run(
    addr: String,
    passphrase: Option<String>,
    method: MethodDescriptor,
    tx: UnboundedSender<TelemetryMsg>,
    cancel: CancellationToken,
    mut wake: tokio::sync::watch::Receiver<std::time::Instant>,
) {
    let mut delay = Duration::from_secs(2);
    // When the game first refused us, in this run of refusals.
    let mut refused_since: Option<std::time::Instant> = None;
    loop {
        let _ = tx.send(status(SourceState::Waiting, format!("Connecting to {addr}…")));
        let mut connected = false;
        let result = tokio::select! {
            _ = cancel.cancelled() => return,
            r = stream_once(&addr, passphrase.as_deref(), &method, &tx, &mut connected) => r,
        };
        let (state, detail) = match result {
            Ok(()) => {
                refused_since = None;
                (SourceState::Waiting, "Stream ended (game closed?). Retrying…".to_string())
            }
            Err(e) if is_passphrase_error(&e) => {
                let since = *refused_since.get_or_insert_with(std::time::Instant::now);
                refusal(since.elapsed(), passphrase.is_some())
            }
            Err(e) => {
                refused_since = None;
                (SourceState::Waiting, friendly_error(&e))
            }
        };
        let _ = tx.send(status(state, detail));
        let fast = std::time::Instant::now() < *wake.borrow_and_update();
        let (wait, next) = next_delay(delay, connected, fast);
        delay = next;
        tokio::select! {
            _ = cancel.cancelled() => return,
            _ = tokio::time::sleep(wait) => {}
            // The game just started: try again now.
            r = wake.changed() => { if r.is_err() { tokio::time::sleep(wait).await; } }
        }
    }
}

/// The names of the fields in a telemetry message, for bug reports: no values.
pub fn field_paths(v: &Value) -> Vec<String> {
    fn walk(v: &Value, pre: &str, out: &mut Vec<String>, depth: usize) {
        match v {
            Value::Object(m) if depth < 8 => {
                for (k, x) in m {
                    let p = if pre.is_empty() { k.clone() } else { format!("{pre}.{k}") };
                    walk(x, &p, out, depth + 1);
                }
            }
            Value::Array(a) => match a.first() {
                Some(first @ Value::Object(_)) => walk(first, &format!("{pre}[{}]", a.len()), out, depth + 1),
                _ => out.push(format!("{pre}[{}]", a.len())),
            },
            _ => out.push(pre.to_string()),
        }
    }
    let mut out = vec![];
    walk(v, "", &mut out, 0);
    out.retain(|p| !p.is_empty());
    out.sort();
    out
}

/// While the game is starting it refuses everyone for a moment, before it has
/// read its passphrase setting. Only say the passphrase is wrong once it has
/// kept refusing this long (by time: retries come every second while the game
/// starts, so a count of tries would run out in seconds).
const REFUSING_BEFORE_WARNING: Duration = Duration::from_secs(30);

fn refusal(for_how_long: Duration, had_one: bool) -> (SourceState, String) {
    if for_how_long < REFUSING_BEFORE_WARNING {
        (SourceState::Waiting, "The game isn't ready yet. Retrying…".to_string())
    } else {
        (SourceState::Error, passphrase_message(had_one))
    }
}

/// The game refused us: no passphrase, or not the one it has now.
fn is_passphrase_error(e: &anyhow::Error) -> bool {
    if let Some(st) = e.downcast_ref::<tonic::Status>() {
        if st.code() == tonic::Code::Unauthenticated {
            return true;
        }
    }
    let s = format!("{e:#}").to_lowercase();
    s.contains("unauthenticated") || s.contains("passphrase")
}

pub const PASSPHRASE_WHERE: &str = "In Star Citizen: Options › Comms, FOIP, VR & Head Tracking › Game Telemetry Passphrase";

fn passphrase_message(had_one: bool) -> String {
    if had_one {
        format!("The telemetry passphrase doesn't match (was it regenerated?). Paste the current one in Bastion's Settings. {PASSPHRASE_WHERE}.")
    } else {
        format!("The game wants a telemetry passphrase. Paste it in Bastion's Settings. {PASSPHRASE_WHERE}.")
    }
}

/// The header the game asks for. None when the passphrase can't be sent as-is.
pub fn auth_header(passphrase: &str) -> Option<tonic::metadata::MetadataValue<tonic::metadata::Ascii>> {
    let p = passphrase.trim();
    if p.is_empty() || p.len() > 200 {
        return None;
    }
    format!("Bearer {p}").parse().ok()
}

fn friendly_error(e: &anyhow::Error) -> String {
    let s = format!("{e:#}");
    if s.contains("Connection refused") || s.contains("tcp connect error") || s.contains("transport error") {
        "Game not running, or telemetry not enabled. Retrying…".into()
    } else {
        format!("{s}. Retrying…")
    }
}

async fn stream_once(addr: &str, passphrase: Option<&str>, method: &MethodDescriptor, tx: &UnboundedSender<TelemetryMsg>, connected: &mut bool) -> Result<()> {
    let channel = Endpoint::from_shared(addr.to_string())?
        .connect_timeout(Duration::from_secs(3))
        .tcp_keepalive(Some(KEEPALIVE_IDLE))
        .connect()
        .await
        .context("tcp connect error")?;
    let mut grpc = tonic::client::Grpc::new(channel);
    grpc.ready().await.context("transport error")?;
    let path = http::uri::PathAndQuery::from_maybe_shared(format!(
        "/{}/{}",
        method.parent_service().full_name(),
        method.name()
    ))?;
    let mut request = tonic::Request::new(DynamicMessage::new(method.input()));
    if let Some(p) = passphrase {
        match auth_header(p) {
            Some(v) => {
                request.metadata_mut().insert("authorization", v);
            }
            None => anyhow::bail!("passphrase can't be sent: use the one the game shows (letters, numbers and dashes)"),
        }
    }
    let codec = DynCodec { response: method.output() };
    let mut stream = grpc.server_streaming(request, path, codec).await?.into_inner();
    let _ = tx.send(status(SourceState::Connected, "Live telemetry"));
    *connected = true;
    while let Some(msg) = stream.message().await? {
        if tx.send(TelemetryMsg::Message(message_to_json(&msg))).is_err() {
            break;
        }
    }
    Ok(())
}

/// One request, one answer (TriggerGameAction, ListTriggerableActions).
pub async fn unary(addr: &str, passphrase: Option<&str>, method: &MethodDescriptor, request: DynamicMessage) -> Result<Value> {
    let channel = Endpoint::from_shared(addr.to_string())?
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(5))
        .connect()
        .await
        .context("tcp connect error")?;
    let mut grpc = tonic::client::Grpc::new(channel);
    grpc.ready().await.context("transport error")?;
    let path = http::uri::PathAndQuery::from_maybe_shared(format!("/{}/{}", method.parent_service().full_name(), method.name()))?;
    let mut request = tonic::Request::new(request);
    if let Some(p) = passphrase {
        match auth_header(p) {
            Some(v) => {
                request.metadata_mut().insert("authorization", v);
            }
            None => anyhow::bail!("passphrase can't be sent: use the one the game shows (letters, numbers and dashes)"),
        }
    }
    let codec = DynCodec { response: method.output() };
    let resp = grpc.unary(request, path, codec).await?;
    Ok(message_to_json(&resp.into_inner()))
}

/// "TRIGGER_GAME_ACTION_STATUS_MAP_INACTIVE" -> "map_inactive"; missing means unspecified.
pub fn action_status(v: &Value) -> String {
    v.get("status").and_then(|s| s.as_str()).map(|s| s.trim_start_matches("TRIGGER_GAME_ACTION_STATUS_").to_lowercase()).unwrap_or_else(|| "unspecified".into())
}

/// The game's list of actions a device may trigger, as {name, category, holdable}.
pub fn actions_list(v: &Value) -> Vec<Value> {
    v.get("actions").and_then(|a| a.as_array()).map(|a| a.iter().filter_map(|x| {
        let name = x.get("actionName").or_else(|| x.get("action_name")).and_then(|n| n.as_str())?.to_string();
        Some(serde_json::json!({
            "name": name,
            "category": x.get("category").and_then(|c| c.as_str()).unwrap_or(""),
            "holdable": x.get("holdable").and_then(|h| h.as_bool()).unwrap_or(false),
        }))
    }).collect()).unwrap_or_default()
}

/// Values where "zero" or "off" matters. Zero values are left out of the
/// JSON (so frames that only carry changes don't wipe what we have), so when
/// the block they live in is sent, a missing value here means zero/off.
const ZERO_WHEN_PARENT_SENT: [(&[&str], &str, fn() -> Value); 15] = [
    (&["actor", "state"], "crimeStat", || Value::from(0)),
    // false isn't sent: leaving Armistice just stops saying true.
    (&["actor", "state", "location"], "armisticeZone", || Value::from(false)),
    (&["actor", "state"], "operatorMode", || Value::from("ACTOR_OPERATOR_MODE_UNSPECIFIED")),
    (&["actor", "state", "trackedContract", "details"], "objectivesCompleted", || Value::from(0)),
    (&["vehicle", "state", "masterMode"], "spooled", || Value::from(false)),
    (&["vehicle", "state", "masterMode"], "mode", || Value::from("VEHICLE_MASTER_MODE_UNSPECIFIED")),
    (&["vehicle", "state", "quantumTravel"], "state", || Value::from("QUANTUM_TRAVEL_STATE_UNSPECIFIED")),
    (&["vehicle", "state", "quantumTravel"], "spoolRatio", || Value::from(0.0)),
    (&["vehicle", "state", "quantumTravel"], "calibrationRatio", || Value::from(0.0)),
    (&["vehicle", "state", "quantumTravel"], "etaSeconds", || Value::from(0.0)),
    (&["vehicle", "state", "quantumTravel"], "remainingDistanceM", || Value::from(0.0)),
    (&["vehicle", "state", "shields"], "level", || Value::from(0.0)),
    (&["vehicle", "state", "flight", "state"], "isLanded", || Value::from(false)),
    (&["game"], "menuOpen", || Value::from(false)),
    (&["game"], "state", || Value::from("GAME_STATE_UNSPECIFIED")),
];
/// Blocks that are replaced, not merged, when sent: a contract you stop
/// tracking or a jump that ends must not leave old values behind.
const REPLACE_WHEN_SENT: [&[&str]; 3] = [
    // Leaving a jurisdiction or place leaves it out: no old values may stay.
    &["actor", "state", "location"],
    &["vehicle", "state", "quantumTravel"],
    &["vehicle", "state", "shields"],
];

fn path_mut<'a>(v: &'a mut Value, path: &[&str]) -> Option<&'a mut Value> {
    let mut cur = v;
    for k in path {
        cur = cur.get_mut(*k)?;
    }
    Some(cur)
}

/// Whether the game's telemetry format has the newer fields (CrimeStat,
/// contracts, game state, …). Only then do missing values mean zero.
pub fn has_newer_fields(method: &MethodDescriptor) -> bool {
    method.output().get_field_by_name("game").is_some()
}

/// Fold one telemetry message into the running state. `newer`: the format
/// has the newer fields (see has_newer_fields).
pub fn merge_message(raw: &mut Value, msg: &Value, newer: bool) {
    let mut msg = msg.clone();
    for (parent, key, zero) in ZERO_WHEN_PARENT_SENT.iter() {
        if !newer {
            break;
        }
        if let Some(Value::Object(m)) = path_mut(&mut msg, parent) {
            m.entry(key.to_string()).or_insert_with(zero);
        }
    }
    // The tracked contract's details come once per revision (CIG's docs: "keep
    // the last details received until the revision changes"). Frames after that
    // carry only the revision, so keep what we have until it changes.
    const TC: [&str; 3] = ["actor", "state", "trackedContract"];
    let kept = crate::json::get_path(raw, &TC).cloned();
    let sent = crate::json::get_path(&msg, &TC).cloned();
    crate::json::deep_merge(raw, &msg);
    if let Some(sent) = sent {
        let rev = |v: &Value| v.get("revision").cloned().unwrap_or(Value::Null);
        let mut next = sent.clone();
        if sent.get("details").is_none() {
            if let Some(old) = kept.as_ref().filter(|o| rev(o) == rev(&sent)) {
                if let (Some(d), Some(m)) = (old.get("details"), next.as_object_mut()) {
                    m.insert("details".into(), d.clone());
                }
            }
        }
        if let Some(Value::Object(m)) = path_mut(raw, &TC[..2]) {
            m.insert("trackedContract".into(), next);
        }
    }
    for path in REPLACE_WHEN_SENT {
        if let Some(v) = crate::json::get_path(&msg, path) {
            let (last, parent) = path.split_last().unwrap();
            if let Some(Value::Object(m)) = path_mut(raw, parent) {
                m.insert(last.to_string(), v.clone());
            }
        }
    }
}

/// An enum value as words, or None when the game left it unset.
fn enum_word(v: Option<&Value>, prefix: &str) -> Option<String> {
    let s = v?.as_str()?;
    if s.is_empty() || s.ends_with("_UNSPECIFIED") {
        return None;
    }
    Some(pretty_enum(s, prefix))
}
/// 0–1 from a value that might be 0–1 or 0–100.
fn ratio(v: Option<&Value>) -> Option<f64> {
    let x = v.and_then(as_f64)?;
    Some(if x > 1.5 { (x / 100.0).clamp(0.0, 1.0) } else { x.clamp(0.0, 1.0) })
}
fn as_f64(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.parse().ok(),
        _ => None,
    }
}

fn doing(state: &Value) -> Option<String> {
    let w = enum_word(lookup(state, &["actor", "state", "operatorMode"]), "ACTOR_OPERATOR_MODE_")?;
    Some(match w.as_str() {
        "Inactive" => return None,
        "Missile" => "Missiles".into(),
        "Quantum navigation" => "Quantum".into(),
        _ => w,
    })
}

fn contract(state: &Value) -> Option<Value> {
    let d = crate::json::get_path(state, &["actor", "state", "trackedContract", "details"])?;
    // Some contracts come with no title: still show them if there's anything to show.
    let objective = crate::json::get_path(d, &["currentObjective", "text"]).and_then(as_label);
    let title = d.get("title").and_then(as_label).or_else(|| objective.as_ref().map(|_| "Contract".to_string()))?;
    let ends = d.get("endsAtUnixMs").and_then(as_i64).filter(|t| *t > 0);
    Some(serde_json::json!({
        "id": d.get("contractId").and_then(as_label),
        "title": title,
        "giver": d.get("giverName").and_then(as_label),
        "objective": objective,
        "done": d.get("objectivesCompleted").and_then(as_i64).unwrap_or(0),
        "total": d.get("objectivesTotal").and_then(as_i64).unwrap_or(0),
        "ends_at": ends,
    }))
}

fn ship(state: &Value) -> Option<Value> {
    let v = crate::json::get_path(state, &["vehicle", "state"])?;
    v.get("name").and_then(as_label)?;
    let qt = v.get("quantumTravel");
    let qstate = enum_word(qt.and_then(|q| q.get("state")), "QUANTUM_TRAVEL_STATE_");
    let ins = crate::json::get_path(v, &["flight", "instruments"]);
    let faces: Vec<f64> = v.get("shields").and_then(|s| s.get("faces")).and_then(|f| f.as_array())
        .map(|a| a.iter().filter_map(|x| ratio(Some(x))).collect()).unwrap_or_default();
    Some(serde_json::json!({
        "shields": v.get("shields").and_then(|s| ratio(s.get("level"))),
        "faces": faces,
        "hull": ratio(v.get("health")).filter(|_| v.get("health").is_some()),
        "mode": enum_word(crate::json::get_path(v, &["masterMode", "mode"]), "VEHICLE_MASTER_MODE_").map(|m| if m == "Scm" { "SCM".to_string() } else if m == "Navigation" { "NAV".to_string() } else { m }),
        "spooled": crate::json::get_path(v, &["masterMode", "spooled"]).and_then(|b| b.as_bool()),
        "quantum": qt.map(|q| serde_json::json!({
            "state": qstate,
            "spool": ratio(q.get("spoolRatio")),
            "calibration": ratio(q.get("calibrationRatio")),
            "destination": q.get("destination").and_then(as_label),
            "eta_s": q.get("etaSeconds").and_then(as_f64),
            "left_m": q.get("remainingDistanceM").and_then(as_f64),
        })),
        "hydrogen": ins.and_then(|i| ratio(i.get("hydrogenFuel"))),
        "quantum_fuel": ins.and_then(|i| ratio(i.get("quantumFuel"))),
        "speed": ins.and_then(|i| i.get("speed")).and_then(as_f64),
        "landed": crate::json::get_path(v, &["flight", "state", "isLanded"]).and_then(|b| b.as_bool()),
        // Landing gear: "Retracted", "Deploying", "Deployed" or "Retracting".
        "gear": enum_word(crate::json::get_path(v, &["flight", "state", "gear"]), "VEHICLE_COMPONENT_DEPLOYMENT_STATE_"),
    }))
}

fn game(state: &Value) -> Option<Value> {
    let g = state.get("game")?;
    let d = g.get("debug");
    let f = |k: &str| d.and_then(|d| crate::json::get_path(d, &k.split('.').collect::<Vec<_>>())).and_then(as_f64);
    let has_debug = f("fps").map(|x| x > 0.0).unwrap_or(false);
    Some(serde_json::json!({
        "state": enum_word(g.get("state"), "GAME_STATE_").map(|s| match s.as_str() { "Front end" => "Main menu".to_string(), _ => s }),
        "menu_open": g.get("menuOpen").and_then(|b| b.as_bool()).unwrap_or(false),
        "mode": g.get("gameMode").and_then(as_label),
        "debug": if has_debug { serde_json::json!({
            "fps": f("fps"), "frame_ms": f("frameTimeMs"), "main_ms": f("mainThreadMs"), "render_ms": f("renderThreadMs"), "gpu_ms": f("gpuMs"),
            "vram_used_mb": f("vram.usedMb"), "vram_budget_mb": f("vram.budgetMb"),
            "ping_ms": f("network.pingMs"), "loss_pct": f("network.packetLossPercent"),
            "bps_in": f("network.bitsPerSecondIn"), "bps_out": f("network.bitsPerSecondOut"),
            "server_fps": f("server.fps"), "server_max_ms": f("server.maxFrameTimeMs"), "hitches": f("server.hitchCount"),
            "shard": d.and_then(|d| d.get("shardName")).and_then(as_label).or_else(|| d.and_then(|d| d.get("shardId")).and_then(as_label)),
        }) } else { Value::Null },
    }))
}

/// Pull the fields the app uses out of the merged telemetry state.
pub fn snapshot_from_state(state: &Value) -> Snapshot {
    let s = |path: &[&str]| lookup(state, path).and_then(as_label);
    let location = lookup(state, &["actor", "state", "location", "hierarchy"])
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(as_label).collect())
        .unwrap_or_default();
    Snapshot {
        player_name: s(&["actor", "state", "playerName"]),
        uec_balance: lookup(state, &["actor", "state", "uecBalance"]).and_then(as_i64),
        location,
        jurisdiction: s(&["actor", "state", "location", "jurisdiction"]),
        armistice: lookup(state, &["actor", "state", "location", "armisticeZone"]).and_then(|v| v.as_bool()),
        vehicle: crate::json::get_path(state, &["vehicle", "state", "name"])
            .and_then(as_label)
            .map(|n| crate::places::ship_name(&n)),
        vehicle_manufacturer: crate::json::get_path(state, &["vehicle", "state", "manufacturer"]).and_then(as_label),
        qt_destination: s(&["vehicle", "state", "quantumTravel", "destination"]),
        location_source: None,
        log_place: None,
        account: None,
        location_at: None,
        locomotion: enum_word(crate::json::get_path(state, &["actor", "state", "locomotion"]), "ACTOR_LOCOMOTION_STATE_"),
        vitals: crate::json::get_path(state, &["actor", "vitals"]).cloned(),
        environment: crate::json::get_path(state, &["actor", "environment"]).cloned(),
        // Only newer games send a CrimeStat; with zeros kept, its presence says so.
        crime_stat: lookup(state, &["actor", "state", "crimeStat"]).and_then(as_i64).map(|n| n.max(0) as u32),
        doing: doing(state),
        contract: contract(state),
        ship: ship(state),
        game: game(state),
        updated_at: chrono::Utc::now().to_rfc3339(),
    }
}

/// "ACTOR_LOCOMOTION_STATE_ON_FOOT" -> "On foot"
pub fn pretty_enum(v: &str, prefix: &str) -> String {
    let s = v.strip_prefix(prefix).unwrap_or(v).replace('_', " ").to_lowercase();
    let mut c = s.chars();
    match c.next() {
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
        None => s,
    }
}

/// Split events out of an incoming message so they're handled once and not
/// merged into the long-lived state. Returns the event type names.
pub fn take_events(msg: &mut Value) -> Vec<String> {
    let mut types = Vec::new();
    fn walk(v: &mut Value, types: &mut Vec<String>) {
        if let Value::Object(map) = v {
            if let Some(ev) = map.remove("events") {
                collect(&ev, types);
            }
            for child in map.values_mut() {
                walk(child, types);
            }
        }
    }
    fn collect(v: &Value, types: &mut Vec<String>) {
        match v {
            Value::Array(arr) => arr.iter().for_each(|e| collect(e, types)),
            Value::Object(m) => {
                if let Some(t) = m.get("type").and_then(as_label) {
                    types.push(t);
                } else if let Some(inner) = m.get("events") {
                    collect(inner, types);
                }
            }
            _ => {}
        }
    }
    walk(msg, &mut types);
    types
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_waits() {
        let s = Duration::from_secs;
        // Game not running: 2, 4, 8, 10, 10…
        let (w, d) = next_delay(s(2), false, false); assert_eq!((w, d), (s(2), s(4)));
        let (w, d) = next_delay(s(8), false, false); assert_eq!((w, d), (s(8), s(10)));
        let (w, _) = next_delay(s(10), false, false); assert_eq!(w, s(10));
        // A real session resets the wait.
        let (w, d) = next_delay(s(10), true, false); assert_eq!((w, d), (s(2), s(4)));
        // Game just started: every second.
        let (w, _) = next_delay(s(10), false, true); assert_eq!(w, FAST_RETRY);
    }
    use serde_json::json;

    #[test]
    fn snapshot_and_events() {
        let mut msg = json!({
            "actor": {"state": {"playerName": "Pilot", "uecBalance": "125000",
                "location": {"hierarchy": [{"id": "1", "displayName": "Stanton"}, {"displayName": "Hurston"}, {"displayName": "Lorville"}],
                             "jurisdiction": {"displayName": "Hurston Dynamics"}, "armisticeZone": true}}},
            "vehicle": {"state": {"name": "Drake Cutlass Black"}},
            "events": {"events": [{"type": "ACTOR_DEAD"}, {"type": "ACTOR_RESPAWN"}]}
        });
        let ev = take_events(&mut msg);
        assert_eq!(ev, vec!["ACTOR_DEAD", "ACTOR_RESPAWN"]);
        assert!(msg.get("events").is_none());
        let s = snapshot_from_state(&msg);
        assert_eq!(s.uec_balance, Some(125000));
        assert_eq!(s.location, vec!["Stanton", "Hurston", "Lorville"]);
        assert_eq!(s.jurisdiction.as_deref(), Some("Hurston Dynamics"));
        assert_eq!(s.vehicle.as_deref(), Some("Drake Cutlass Black"));
        assert_eq!(pretty_enum("ACTOR_LOCOMOTION_STATE_ON_FOOT", "ACTOR_LOCOMOTION_STATE_"), "On foot");
        assert_eq!(s.armistice, Some(true));
    }
}

#[cfg(test)]
mod passphrase_tests {
    use super::*;

    #[test]
    fn reads_game_action_answers() {
        assert_eq!(action_status(&serde_json::json!({"status": "TRIGGER_GAME_ACTION_STATUS_MAP_INACTIVE"})), "map_inactive");
        assert_eq!(action_status(&serde_json::json!({})), "unspecified");
        let l = actions_list(&serde_json::json!({"actions": [{"actionName": "v_toggle_landing_system", "category": "Flight", "holdable": true}, {"actionName": "v_lights"}]}));
        assert_eq!(l.len(), 2);
        assert_eq!(l[0]["holdable"], true);
        assert_eq!(l[1]["category"], "");
    }

    #[test]
    fn sends_the_header_the_game_asks_for() {
        assert_eq!(auth_header(" quartz-ultra-voyager ").unwrap().to_str().unwrap(), "Bearer quartz-ultra-voyager");
        assert!(auth_header("").is_none());
        assert!(auth_header("bad\nline").is_none(), "a newline can't go in a header");
    }

    #[test]
    fn spots_the_games_refusal() {
        let st = tonic::Status::unauthenticated("Missing or wrong telemetry passphrase. Send 'authorization: Bearer <passphrase>'.");
        let e: anyhow::Error = st.into();
        assert!(is_passphrase_error(&e));
        assert!(!is_passphrase_error(&anyhow::anyhow!("tcp connect error: Connection refused")));
        assert!(passphrase_message(false).contains("wants a telemetry passphrase"));
        assert!(passphrase_message(true).contains("doesn't match"));
        assert!(passphrase_message(true).contains("Comms, FOIP, VR & Head Tracking"));
        // Bug reports get field names, never values.
        let f = field_paths(&serde_json::json!({"actor": {"state": {"playerName": "Secret", "crimeStat": 2}}, "vehicle": {"state": {"shields": {"faces": [0.5, 1]}}}}));
        assert_eq!(f, vec!["actor.state.crimeStat", "actor.state.playerName", "vehicle.state.shields.faces[2]"]);
        assert!(!f.join(" ").contains("Secret"));
        // One or two refusals while the game starts aren't worth a warning.
        let s = Duration::from_secs;
        // A few seconds of refusals while the game starts: still waiting.
        assert_eq!(refusal(s(0), true).0, SourceState::Waiting);
        assert_eq!(refusal(s(6), true).0, SourceState::Waiting);
        assert_eq!(refusal(s(29), true).0, SourceState::Waiting);
        assert_eq!(refusal(s(30), true).0, SourceState::Error);
        assert!(refusal(s(31), true).1.contains("doesn't match"));
    }
}


#[cfg(test)]
mod ptu_probe {
    use super::*;
    #[test]
    fn ptu_fields_flow_through() {
        // Needs a PTU schema extracted from the game, which isn't kept in the repo.
        let Ok(path) = std::env::var("BASTION_PTU_PROTOSET") else { return };
        let pool = crate::schema::load_protoset(std::path::Path::new(&path)).unwrap();
        let d = pool.get_message_by_name("sc.game.telemetry.v1.TelemetryStreamResponse").unwrap();
        let sample = serde_json::json!({
          "header": {"sequence": "7", "gameTimeUnixMs": "1797590000000"},
          "actor": {"state": {"uecBalance": "125000", "playerName": "PatriotPilot", "operatorMode": "ACTOR_OPERATOR_MODE_MINING", "crimeStat": 2,
              "location": {"hierarchy": [{"id": "stanton", "displayName": "Stanton"}, {"id": "crusader", "displayName": "Crusader"}], "jurisdiction": {"displayName": "Crusader Industries"}, "armisticeZone": true},
              "trackedContract": {"revision": 3, "details": {"contractId": "c1", "title": "Covalex: Hurston to ArcCorp", "giverName": "Covalex", "currentObjective": {"text": "Deliver Agricium"}, "objectivesCompleted": 0, "objectivesTotal": 4, "endsAtUnixMs": "1797596000000"}}}},
          "vehicle": {"state": {"name": "Drake Cutlass Black", "shields": {"level": 0.8, "faces": [1.0, 0.0, 0.6, 0.9]}, "health": 0.42,
              "masterMode": {"mode": "VEHICLE_MASTER_MODE_SCM", "spooled": true},
              "quantumTravel": {"state": "QUANTUM_TRAVEL_STATE_TRAVELING", "spoolRatio": 1.0, "calibrationRatio": 1.0, "destination": {"displayName": "ARC-L1"}, "etaSeconds": 42.0, "remainingDistanceM": 9800000000.0},
              "flight": {"instruments": {"speed": 120.0, "hydrogenFuel": 0.72, "quantumFuel": 0.58}, "state": {"isLanded": false}}}},
          "game": {"state": "GAME_STATE_IN_GAME", "menuOpen": false, "gameMode": "PU", "debug": {"fps": 58.0, "gpuMs": 14.8, "vram": {"usedMb": 9900, "budgetMb": 12000}, "network": {"pingMs": 41.0, "packetLossPercent": 0.2}, "server": {"fps": 28.0, "hitchCount": 7}, "shardName": "US-East-042"}}
        });
        let msg = prost_reflect::DynamicMessage::deserialize(d.clone(), sample).expect("every field name exists in the PTU format");
        let mut raw = Value::Null;
        merge_message(&mut raw, &message_to_json(&msg), true);
        let s = snapshot_from_state(&raw);
        assert_eq!(s.crime_stat, Some(2));
        assert_eq!(s.doing.as_deref(), Some("Mining"));
        assert_eq!(s.location, vec!["Stanton", "Crusader"]);
        assert_eq!(s.qt_destination.as_deref(), Some("ARC-L1"));
        let c = s.contract.unwrap(); assert_eq!(c["done"], 0); assert_eq!(c["total"], 4);
        let sh = s.ship.unwrap(); assert_eq!(sh["faces"][1], 0.0); assert_eq!(sh["mode"], "SCM"); assert_eq!(sh["quantum"]["state"], "Traveling");
        assert_eq!(s.game.unwrap()["debug"]["shard"], "US-East-042");
        // Next frame: CrimeStat cleared, the contract sent again but empty.
        let next = serde_json::json!({"actor": {"state": {"uecBalance": "125000", "crimeStat": 0, "trackedContract": {"revision": 4}}}});
        let msg2 = prost_reflect::DynamicMessage::deserialize(d, next).unwrap();
        merge_message(&mut raw, &message_to_json(&msg2), true);
        let s2 = snapshot_from_state(&raw);
        assert_eq!(s2.crime_stat, Some(0));
        assert!(s2.contract.is_none());
        assert_eq!(s2.location, vec!["Stanton", "Crusader"], "location wasn't in that frame, so it's kept");
        assert!(s2.ship.is_some(), "the vehicle frame wasn't in this message, so it stays");
    }
}

#[cfg(test)]
mod frame_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn landing_gear_state() {
        let mut raw = Value::Null;
        merge_message(&mut raw, &json!({"vehicle": {"state": {"name": "Drake Cutlass Black",
            "flight": {"instruments": {"speed": 80.0}, "state": {"isLanded": false, "gear": "VEHICLE_COMPONENT_DEPLOYMENT_STATE_DEPLOYED"}}}}}), true);
        let sh = snapshot_from_state(&raw).ship.unwrap();
        assert_eq!((sh["gear"].as_str(), sh["landed"].as_bool()), (Some("Deployed"), Some(false)));
        merge_message(&mut raw, &json!({"vehicle": {"state": {"flight": {"state": {"gear": "VEHICLE_COMPONENT_DEPLOYMENT_STATE_RETRACTED"}}}}}), true);
        assert_eq!(snapshot_from_state(&raw).ship.unwrap()["gear"], "Retracted");
    }

    #[test]
    fn whole_frames_replace_and_zeros_stick() {
        let mut raw = Value::Null;
        merge_message(&mut raw, &json!({"actor": {"state": {"crimeStat": 3, "uecBalance": "10", "playerName": "Me",
            "location": {"hierarchy": [{"displayName": "Stanton"}]}, "operatorMode": "ACTOR_OPERATOR_MODE_QUANTUM_NAVIGATION",
            "trackedContract": {"revision": 1, "details": {"title": "Haul", "objectivesTotal": 2}}}},
            "vehicle": {"state": {"name": "Drake Cutlass Black", "health": 0.3}}}), true);
        let s = snapshot_from_state(&raw);
        assert_eq!((s.crime_stat, s.doing.as_deref()), (Some(3), Some("Quantum")));
        assert_eq!(s.contract.unwrap()["done"], 0);
        // A frame with only changes: CrimeStat back to 0 (left out as a zero), doing nothing.
        merge_message(&mut raw, &json!({"actor": {"state": {"uecBalance": "20", "operatorMode": "ACTOR_OPERATOR_MODE_INACTIVE"}}}), true);
        let s = snapshot_from_state(&raw);
        assert_eq!(s.crime_stat, Some(0), "a zero isn't sent, but the block was");
        assert!(s.doing.is_none());
        assert_eq!(s.location, vec!["Stanton"], "not in this frame, so kept");
        assert_eq!(s.player_name.as_deref(), Some("Me"));
        assert!(s.contract.is_some(), "not in this frame, so kept");
        // Leaving Armistice and a jurisdiction: the game just stops sending them.
        let mut loc = json!({});
        merge_message(&mut loc, &json!({"actor": {"state": {"location": {"hierarchy": [{"id": "a", "displayName": "Stanton"}, {"id": "b", "displayName": "Lorville"}], "jurisdiction": {"displayName": "Hurston Dynamics"}, "armisticeZone": true}}}}), true);
        assert_eq!(snapshot_from_state(&loc).armistice, Some(true));
        merge_message(&mut loc, &json!({"actor": {"state": {"location": {"hierarchy": [{"id": "a", "displayName": "Stanton"}]}}}}), true);
        let left = snapshot_from_state(&loc);
        assert_eq!(left.armistice, Some(false));
        assert!(left.jurisdiction.is_none(), "{:?}", left.jurisdiction);
        assert_eq!(left.location, vec!["Stanton".to_string()]);
        // Later frames carry only the revision: the details are kept (sent once per revision).
        merge_message(&mut raw, &json!({"actor": {"state": {"trackedContract": {"revision": 1}}}}), true);
        assert_eq!(snapshot_from_state(&raw).contract.unwrap()["title"], "Haul");
        // A new revision without details yet: no contract until they come.
        merge_message(&mut raw, &json!({"actor": {"state": {"trackedContract": {"revision": 2}}}}), true);
        assert!(snapshot_from_state(&raw).contract.is_none());
        merge_message(&mut raw, &json!({"actor": {"state": {"trackedContract": {"revision": 2, "details": {"title": "Next one", "currentObjective": {"text": "Go"}}}}}}), true);
        merge_message(&mut raw, &json!({"actor": {"state": {"trackedContract": {"revision": 2}}}}), true);
        let c = snapshot_from_state(&raw).contract.unwrap();
        assert_eq!((c["title"].as_str(), c["objective"].as_str()), (Some("Next one"), Some("Go")));
        assert!((s.ship.unwrap()["hull"].as_f64().unwrap() - 0.3).abs() < 1e-9, "vehicle frame kept");
    }

    #[test]
    fn older_games_have_none_of_the_new_fields() {
        let mut raw = Value::Null;
        merge_message(&mut raw, &json!({"actor": {"state": {"uecBalance": "10", "locomotion": "ACTOR_LOCOMOTION_STATE_ON_FOOT"}}}), false);
        let s = snapshot_from_state(&raw);
        assert_eq!(s.locomotion.as_deref(), Some("On foot"));
        assert!(s.crime_stat.is_none() && s.doing.is_none() && s.contract.is_none() && s.ship.is_none() && s.game.is_none());
    }
}
