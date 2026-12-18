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

/// Connect, stream, and reconnect until cancelled.
pub async fn run(
    addr: String,
    passphrase: Option<String>,
    method: MethodDescriptor,
    tx: UnboundedSender<TelemetryMsg>,
    cancel: CancellationToken,
) {
    let mut delay = Duration::from_secs(2);
    loop {
        let _ = tx.send(status(SourceState::Waiting, format!("Connecting to {addr}…")));
        let result = tokio::select! {
            _ = cancel.cancelled() => return,
            r = stream_once(&addr, passphrase.as_deref(), &method, &tx) => r,
        };
        let (state, detail) = match result {
            Ok(()) => (SourceState::Waiting, "Stream ended (game closed?). Retrying…".to_string()),
            Err(e) if is_passphrase_error(&e) => (SourceState::Error, passphrase_message(passphrase.is_some())),
            Err(e) => (SourceState::Waiting, friendly_error(&e)),
        };
        let _ = tx.send(status(state, detail));
        tokio::select! {
            _ = cancel.cancelled() => return,
            _ = tokio::time::sleep(delay) => {}
        }
        delay = (delay * 2).min(Duration::from_secs(10));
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

async fn stream_once(addr: &str, passphrase: Option<&str>, method: &MethodDescriptor, tx: &UnboundedSender<TelemetryMsg>) -> Result<()> {
    let channel = Endpoint::from_shared(addr.to_string())?
        .connect_timeout(Duration::from_secs(3))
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
    while let Some(msg) = stream.message().await? {
        if tx.send(TelemetryMsg::Message(message_to_json(&msg))).is_err() {
            break;
        }
    }
    Ok(())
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
        location_at: None,
        locomotion: crate::json::get_path(state, &["actor", "state", "locomotion"])
            .and_then(as_label)
            .map(|l| pretty_enum(&l, "ACTOR_LOCOMOTION_STATE_")),
        vitals: crate::json::get_path(state, &["actor", "vitals"]).cloned(),
        environment: crate::json::get_path(state, &["actor", "environment"]).cloned(),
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
    }
}
