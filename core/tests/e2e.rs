//! End to end: fake StarCitizen.exe with an embedded schema → schema
//! extraction → fake game gRPC server → engine → snapshot, ledger, kill feed.

use pi_core::events::CoreEvent;
use pi_core::settings::Settings;
use pi_core::telemetry::DynCodec;
use pi_core::Engine;
use prost::Message;
use prost_reflect::{DescriptorPool, DynamicMessage, MethodDescriptor};
use std::convert::Infallible;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;
use tokio_stream::StreamExt;

const TYPES: &str = r#"
syntax = "proto3";
package sc.game.telemetry.v1;
message LocationName { string id = 1; string display_name = 2; }
message Location { repeated LocationName hierarchy = 1; LocationName jurisdiction = 2; bool armistice_zone = 3; }
message ActorState { string player_name = 1; int64 uec_balance = 2; Location location = 3; }
message Actor { ActorState state = 1; }
message VehicleState { string name = 1; string manufacturer = 2; }
message Vehicle { VehicleState state = 1; }
enum EventType { EVENT_TYPE_UNSPECIFIED = 0; ACTOR_SPAWN = 1; ACTOR_DEAD = 2; }
"#;

const SERVICE: &str = r#"
syntax = "proto3";
package sc.game.telemetry.v1;
import "sc/game/telemetry/v1/types.proto";
import "google/protobuf/timestamp.proto";
message Event { EventType type = 1; google.protobuf.Timestamp time = 2; }
message Events { repeated Event events = 1; }
message TelemetryStreamRequest {}
message TelemetryStreamResponse { Actor actor = 1; Vehicle vehicle = 2; Events events = 3; }
service GameTelemetryService {
  rpc TelemetryStream(TelemetryStreamRequest) returns (stream TelemetryStreamResponse);
}
"#;

const UNRELATED: &str = r#"
syntax = "proto3";
package cig.other;
message Unrelated { string a = 1; }
"#;

fn compile() -> prost_types::FileDescriptorSet {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("sc/game/telemetry/v1");
    std::fs::create_dir_all(&p).unwrap();
    std::fs::write(p.join("types.proto"), TYPES).unwrap();
    std::fs::write(p.join("service.proto"), SERVICE).unwrap();
    std::fs::write(dir.path().join("unrelated.proto"), UNRELATED).unwrap();
    protox::compile(
        ["sc/game/telemetry/v1/service.proto", "unrelated.proto"],
        [dir.path()],
    )
    .unwrap()
}

/// Bytes that look like an exe: junk with the descriptors scattered inside.
fn fake_exe(set: &prost_types::FileDescriptorSet) -> Vec<u8> {
    let mut out = Vec::new();
    let mut seed: u32 = 12345;
    let mut junk = |n: usize, out: &mut Vec<u8>| {
        for _ in 0..n {
            seed = seed.wrapping_mul(1103515245).wrapping_add(12345);
            out.push((seed >> 16) as u8);
        }
    };
    junk(50_000, &mut out);
    out.extend_from_slice(b"\x0a\x0bfake.proto junk that is not a descriptor");
    for f in set.file.iter().rev() {
        junk(7_777, &mut out);
        out.extend(f.encode_to_vec());
    }
    junk(20_000, &mut out);
    out
}

// --- a minimal dynamic gRPC server standing in for the game -----------------

/// Frames the test sends, waiting for whichever client is connected now.
/// Bastion's telemetry client reconnects if a connection drops (GitHub's slow
/// Windows machines do this), so a reconnecting client must still get every
/// frame it hasn't received yet.
#[derive(Default)]
struct Relay {
    pending: std::collections::VecDeque<DynamicMessage>,
    client: Option<mpsc::Sender<DynamicMessage>>,
    /// How many times a client connected (shown if the test fails).
    connects: usize,
    /// Frames handed to a client.
    delivered: usize,
}

impl Relay {
    fn flush(&mut self) {
        while let Some(f) = self.pending.pop_front() {
            let Some(c) = &self.client else {
                self.pending.push_front(f);
                return;
            };
            match c.try_send(f) {
                Ok(()) => self.delivered += 1,
                Err(mpsc::error::TrySendError::Full(f)) => {
                    self.pending.push_front(f);
                    return;
                }
                Err(mpsc::error::TrySendError::Closed(f)) => {
                    self.pending.push_front(f);
                    self.client = None;
                    return;
                }
            }
        }
    }
}

type Frames = Arc<Mutex<Relay>>;

#[derive(Clone)]
struct FakeGame {
    method: MethodDescriptor,
    frames: Frames,
}

impl tonic::server::NamedService for FakeGame {
    const NAME: &'static str = "sc.game.telemetry.v1.GameTelemetryService";
}

struct StreamSvc(Frames);

type RespStream = Pin<Box<dyn tokio_stream::Stream<Item = Result<DynamicMessage, tonic::Status>> + Send>>;

impl tonic::server::ServerStreamingService<DynamicMessage> for StreamSvc {
    type Response = DynamicMessage;
    type ResponseStream = RespStream;
    type Future = Pin<Box<dyn Future<Output = Result<tonic::Response<RespStream>, tonic::Status>> + Send>>;
    fn call(&mut self, _req: tonic::Request<DynamicMessage>) -> Self::Future {
        // A new (or reconnecting) client takes over the frames still to send.
        let (tx, rx) = mpsc::channel(64);
        {
            let mut relay = self.0.lock().unwrap();
            relay.client = Some(tx);
            relay.connects += 1;
            relay.flush();
        }
        Box::pin(async move {
            let s: RespStream = Box::pin(ReceiverStream::new(rx).map(Ok));
            Ok(tonic::Response::new(s))
        })
    }
}

impl<B> tower_service::Service<http::Request<B>> for FakeGame
where
    B: http_body::Body + Send + 'static,
    B::Error: Into<Box<dyn std::error::Error + Send + Sync>> + Send + 'static,
{
    type Response = http::Response<tonic::body::BoxBody>;
    type Error = Infallible;
    type Future = Pin<Box<dyn Future<Output = Result<Self::Response, Infallible>> + Send>>;
    fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<Result<(), Infallible>> {
        Poll::Ready(Ok(()))
    }
    fn call(&mut self, req: http::Request<B>) -> Self::Future {
        let codec = DynCodec { response: self.method.input() };
        let svc = StreamSvc(self.frames.clone());
        Box::pin(async move {
            let mut grpc = tonic::server::Grpc::new(codec);
            Ok(grpc.server_streaming(svc, req).await)
        })
    }
}

fn frame(pool: &DescriptorPool, json: serde_json::Value) -> DynamicMessage {
    let desc = pool.get_message_by_name("sc.game.telemetry.v1.TelemetryStreamResponse").unwrap();
    DynamicMessage::deserialize(desc, json).unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn full_flow() {
    let set = compile();
    let root = tempfile::tempdir().unwrap();
    let live = root.path().join("LIVE");
    std::fs::create_dir_all(live.join("Bin64")).unwrap();
    std::fs::write(live.join("Bin64/StarCitizen.exe"), fake_exe(&set)).unwrap();
    std::fs::write(
        live.join("Game.log"),
        "<2026-12-10T20:00:00.000Z> [Notice] <Legacy login response> [CIG-net] User Login Success - Handle[PatriotPilot] - Time[1]\n\
<2026-12-10T21:14:03.123Z> [Notice] <Actor Death> CActor::Kill: 'PU_Human_Enemy_GroundCombat_NPC_123456789012' [1] in zone 'ANVL_Arrow_2001462963' killed by 'PatriotPilot' [2] using 'KLWE_LaserRepeater_S3_2001462964' [Class unknown] with damage type 'VehicleDestruction' from direction x: 0\n\
<2026-12-10T21:20:00.000Z> [Notice] <Actor Death> CActor::Kill: 'PatriotPilot' [2] in zone 'Stanton2' killed by 'SomeRival' [3] using 'BEHR_P4AR_123456789' [Class unknown] with damage type 'Bullet' from direction x: 0\n",
    )
    .unwrap();

    // Fake game server
    let pool = {
        let mut p = DescriptorPool::global();
        p.add_file_descriptor_set(set.clone()).unwrap();
        p
    };
    let method = pi_core::schema::find_stream_method(&pool).unwrap();
    let (frame_tx, frame_rx) = mpsc::channel(16);
    let relay: Frames = Arc::default();
    {
        let relay = relay.clone();
        let mut frame_rx = frame_rx;
        tokio::spawn(async move {
            while let Some(f) = frame_rx.recv().await {
                let mut r = relay.lock().unwrap();
                r.pending.push_back(f);
                r.flush();
            }
        });
    }
    let game = FakeGame { method, frames: relay.clone() };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(
        tonic::transport::Server::builder()
            .add_service(game)
            .serve_with_incoming(tokio_stream::wrappers::TcpListenerStream::new(listener)),
    );

    // Engine
    let data = root.path().join("appdata");
    let events: Arc<Mutex<Vec<CoreEvent>>> = Arc::default();
    let ev2 = events.clone();
    let engine = Engine::new(&data, move |e| ev2.lock().unwrap().push(e)).unwrap();
    // The fake game uses its own small schema: hand it to Bastion the way a
    // schema file picked in Settings is (the built-in one is CIG's official).
    let schema_file = root.path().join("fake.protoset");
    std::fs::write(&schema_file, prost::Message::encode_to_vec(&set)).unwrap();
    let settings = Settings {
        sc_path: live.to_string_lossy().into(),
        grpc_addr: format!("http://{addr}"),
        schema_path: schema_file.to_string_lossy().into(),
        ..Settings::default()
    };
    engine.save_settings(settings).unwrap();

    let wait_for = |pred: Box<dyn Fn(&[CoreEvent]) -> bool>| {
        let events = events.clone();
        async move {
            // Up to 30 s: GitHub's shared Windows runners can be slow to start
            // the fake telemetry server. Returns as soon as the event arrives.
            // Up to 90 s: GitHub's Windows machines are sometimes very slow.
            for _ in 0..900 {
                if pred(&events.lock().unwrap()) {
                    return true;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            false
        }
    };

    // The three frames. On a slow machine they can reach the connection before
    // Bastion is ready to read them, so if none of them has shown up after a
    // while they're sent again (the real game sends updates all the time).
    // Never re-sent once any arrived, so the balances below stay exact.
    let send_frames = || async {
        frame_tx.send(frame(&pool, serde_json::json!({
            "actor": {"state": {"playerName": "PatriotPilot", "uecBalance": "100000",
                "location": {"hierarchy": [{"displayName": "Stanton"}, {"displayName": "Hurston"}, {"displayName": "Lorville"}],
                             "jurisdiction": {"displayName": "Hurston Dynamics"}, "armisticeZone": true}}}
        }))).await.unwrap();
        frame_tx.send(frame(&pool, serde_json::json!({
            "actor": {"state": {"uecBalance": "99000"}},
            "vehicle": {"state": {"name": "Drake Cutlass Black", "manufacturer": "Drake"}}
        }))).await.unwrap();
        frame_tx.send(frame(&pool, serde_json::json!({
            "events": {"events": [{"type": "ACTOR_SPAWN"}]}
        }))).await.unwrap();
    };
    let telemetry_seen = |e: &[CoreEvent]| e.iter().any(|x| matches!(x, CoreEvent::Telemetry(_) | CoreEvent::GameEvent { .. }));
    send_frames().await;
    for _ in 0..8 {
        let mut seen = false;
        for _ in 0..100 {
            if telemetry_seen(&events.lock().unwrap()) { seen = true; break; }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        if seen { break; }
        send_frames().await;
    }

    if !wait_for(Box::new(|e| e.iter().any(|x| matches!(x, CoreEvent::GameEvent { event_type, .. } if event_type == "ACTOR_SPAWN")))).await {
        // Say what the connection was doing, so a failure on GitHub can be fixed.
        let seen = events.lock().unwrap();
        let statuses: Vec<String> = seen
            .iter()
            .filter_map(|x| match x {
                CoreEvent::Status(s) => Some(format!("  {} {:?}: {}", s.source, s.state, s.detail)),
                _ => None,
            })
            .collect();
        let games = seen.iter().filter(|x| matches!(x, CoreEvent::GameEvent { .. })).count();
        let r = relay.lock().unwrap();
        panic!(
            "telemetry events arrive: none after 90 s.\nFake server: {} connection(s), {} frame(s) delivered, {} waiting.\nGame events seen: {games}; events seen in all: {}.\nStatus updates, oldest first:\n{}",
            r.connects,
            r.delivered,
            r.pending.len(),
            seen.len(),
            statuses.join("\n")
        );
    }
    // Old Game.log lines are caught up on quietly, then one Resync is sent.
    assert!(wait_for(Box::new(|e| e.iter().any(|x| matches!(x, CoreEvent::Resync)))).await, "log backlog caught up");
    assert!(!events.lock().unwrap().iter().any(|x| matches!(x, CoreEvent::Kill(_))), "no per-line UI flood during catch-up");

    let state = engine.state();
    let snap = &state["snapshot"];
    assert_eq!(snap["uec_balance"], 99000);
    assert_eq!(snap["location"], serde_json::json!(["Stanton", "Hurston", "Lorville"]));
    assert_eq!(snap["vehicle"], "Drake Cutlass Black");
    assert_eq!(state["statuses"]["telemetry"]["state"], "connected");
    assert_eq!(state["statuses"]["gamelog"]["state"], "connected");
    assert_eq!(state["session_net"], -1000);

    // On a slow runner the frames can be sent twice (see send_frames), and both
    // copies may arrive: 100,000 → 99,000 → 100,000 → 99,000. Whatever arrived,
    // the balance changes must add up to the one real change, and end on it.
    let txs = engine.transactions();
    assert!(!txs.is_empty());
    assert_eq!(txs.iter().map(|t| t.delta).sum::<i64>(), -1000);
    assert_eq!(txs.len() % 2, 1, "changes come in -1000/+1000 pairs plus the real one: {txs:?}");
    let txs = vec![txs.last().unwrap().clone()];
    assert_eq!(txs[0].delta, -1000);
    assert_eq!(txs[0].location, "Stanton › Hurston › Lorville");

    let kills = engine.kills();
    let kinds: Vec<_> = kills.iter().map(|k| k.kind.as_str()).collect();
    assert_eq!(kinds, vec!["kill", "death"]);
    assert!(kills[0].victim_npc);
    assert_eq!(kills[1].killer, "SomeRival");
    assert_eq!(kills[1].weapon, "BEHR P4AR");

    assert!(engine.fleet()["seen"][0]["name"] == "Drake Cutlass Black");

    // Saving settings from a non-async thread (like Tauri's UI thread) must work.
    let e2 = engine.clone();
    std::thread::spawn(move || e2.save_settings(e2.settings()).unwrap()).join().expect("save from UI thread");
    // Restarting re-reads Game.log; kills must not duplicate.
    engine.start_services();
    tokio::time::sleep(Duration::from_millis(1500)).await;
    assert_eq!(engine.kills().len(), 2);
    engine.stop_services();
}
