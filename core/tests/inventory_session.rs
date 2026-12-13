//! Replays real Game.log lines from a 4.10.3 session (storing, moving and
//! equipping a helmet at Port Tressler) through the engine.
use pi_core::gamelog::parse_line;
use pi_core::Engine;

const LOG: &str = include_str!("fixtures/session_2026-12-11.log");

#[tokio::test]
async fn real_session_inventory() {
    let dir = tempfile::tempdir().unwrap();
    let engine = Engine::new(dir.path(), |_| {}).unwrap();
    engine.names().set_offline(true);
    for line in LOG.lines() {
        if let Some(ev) = parse_line(line) {
            engine.on_log_event(ev);
        }
    }
    let inv = engine.inventory();

    // Game version and the station storage id -> Port Tressler.
    assert_eq!(inv["game_version"], "4.10.201.48085");
    assert_eq!(inv["branch"], "sc-alpha-4.10.0");
    assert_eq!(inv["known_locations"][0]["title"], "Port Tressler");

    // Stored, moved to backpack, equipped, stored again, equipped again:
    // the helmet ends up on your head and nowhere in storage.
    let hist = inv["history"].as_array().unwrap();
    let kinds: Vec<&str> = hist.iter().rev().map(|h| h["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, vec!["stored", "moved", "equipped", "stored", "equipped"]);
    assert_eq!(hist[0]["from"], "Port Tressler");
    let moved = hist.iter().find(|h| h["kind"] == "moved").unwrap();
    assert_eq!((moved["from"].as_str(), moved["to"].as_str()), (Some("Port Tressler"), Some("Backpack")));

    let station = inv["inventories"].as_array().unwrap().iter().find(|i| i["title"] == "Port Tressler").unwrap();
    assert_eq!(station["tracked"], 0);
    assert_eq!(station["game_count"], 17);
    assert_eq!(station["subtitle"], "Stanton › microTech");

    let gear = engine.gear();
    assert!(gear.iter().any(|g| g.slot == "Helmet" && g.items[0].class == "rrs_specialist_heavy_helmet_05_01_01"));
    // The placeholder visor/necksock attachments are ignored.
    assert!(!gear.iter().flat_map(|g| g.items.iter()).any(|i| i.class.contains("visor") || i.class.contains("necksock")));

    // Replaying the same log again (app restart) changes nothing.
    for line in LOG.lines() {
        if let Some(ev) = parse_line(line) {
            engine.on_log_event(ev);
        }
    }
    assert_eq!(engine.inventory()["history"].as_array().unwrap().len(), 5);

    // Hand-added items and the home star.
    engine.inventory_manual("loc:2147648880", "Kiba Mask Greed", 1).unwrap();
    engine.set_home(Some("loc:2147648880".into())).unwrap();
    let inv = engine.inventory();
    let station = inv["inventories"].as_array().unwrap().iter().find(|i| i["title"] == "Port Tressler").unwrap();
    assert_eq!(station["home"], true);
    assert_eq!(station["items"][0]["name"], "Kiba Mask Greed");

    // A purchase at Levski before its storage id is known, then the id is learned.
    let lines = [
        "<2026-12-11T12:40:00.000Z> [Notice] <RequestLocationInventory> Player[GameplayPatriot] requested inventory for Location[Nyx_Levski] [Team_CoreGameplayFeatures][Inventory]",
        "<2026-12-11T12:41:00.000Z> [Notice] <CEntityComponentShoppingProvider::SendStandardItemBuyRequest> Sending SShopBuyRequest - playerId[204727352568] shopId[1] shopName[SCShop_Armor_Levski] kioskId[0] client_price[5000.000000] itemClassGUID[x] itemName[cds_helmet_01_01_01] quantity[1] currencyType[UEC] [Team_CoreGameplayFeatures][Shops][UI]",
        "<2026-12-11T12:41:05.000Z> [Notice] <CEntityComponentShoppingProvider::SendStandardItemBuyRequest> Sending SShopBuyRequest - playerId[204727352568] shopId[2] shopName[SCShop_Food] kioskId[0] client_price[18.000000] itemClassGUID[y] itemName[Food_burrito_01_beef_a] quantity[1] currencyType[UEC] [Team_CoreGameplayFeatures][Shops][UI]",
        "<2026-12-11T12:42:00.000Z> [Notice] <RequestLocationInventory> Player[GameplayPatriot] requested inventory for Location[Nyx_Levski] [Team_CoreGameplayFeatures][Inventory]",
        "<2026-12-11T12:42:00.001Z> [Notice] <Query Inventory> Request[69] Inventory[204727352568:Location:3723364946] [Team_CoreGameplayFeatures][Inventory]",
    ];
    for l in lines {
        engine.on_log_event(parse_line(l).expect("parsed"));
    }
    let inv = engine.inventory();
    let levski = inv["inventories"].as_array().unwrap().iter().find(|i| i["title"] == "Levski").expect("levski card");
    assert_eq!(levski["key"], "loc:3723364946");
    assert_eq!(levski["subtitle"], "Nyx › Delamar");
    let items = levski["items"].as_array().unwrap();
    assert_eq!(items.len(), 1, "burrito not added: {items:?}");
    assert_eq!(items[0]["class"], "cds_helmet_01_01_01");
    assert_eq!(items[0]["bought"], 1);

    // Move the new helmet into the backpack, then die: it's recorded as lost.
    for l in [
        "<2026-12-11T12:43:00.000Z> [Notice] <Add Inventory Management Move> New Request[90] Player[GameplayPatriot] Type[Move] SourceInventory[204727352568:Location:3723364946] TargetInventory[976728617725:Container:0] ItemClass[cds_helmet_01_01_01] StoredEntity[NULL] LocallyDetached[No] LocalAttached[NULL, ] PendingMoves[1, ] Caller[X]",
        "<2026-12-11T12:43:00.500Z> [Notice] <Inventory Request Completed> Request[90] Player[GameplayPatriot] Result[succeed] Elapsed[0.5] PendingMoves[1]",
    ] {
        engine.on_log_event(parse_line(l).expect("parsed"));
    }
    engine.on_telemetry(serde_json::json!({"events": {"events": [{"type": "ACTOR_DEAD"}]}}));
    let inv = engine.inventory();
    let cards = inv["inventories"].as_array().unwrap();
    let lost = cards.iter().find(|i| i["kind"] == "lost").expect("lost card");
    assert_eq!(lost["items"][0]["class"], "cds_helmet_01_01_01");
    assert!(!cards.iter().any(|i| i["title"] == "Backpack" && !i["items"].as_array().unwrap().is_empty()));
    engine.dismiss_lost(lost["key"].as_str().unwrap()).unwrap();
    assert!(!engine.inventory()["inventories"].as_array().unwrap().iter().any(|i| i["kind"] == "lost"));
}
