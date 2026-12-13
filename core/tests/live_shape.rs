//! Uses the real 4.10.3 LIVE telemetry shape (no location) and real Game.log
//! lines from a player's session.
use pi_core::events::CoreEvent;
use pi_core::gamelog::parse_line;
use pi_core::Engine;
use std::sync::{Arc, Mutex};

#[tokio::test]
async fn location_from_log_and_purchase_labels() {
    let dir = tempfile::tempdir().unwrap();
    let events: Arc<Mutex<Vec<CoreEvent>>> = Arc::default();
    let ev = events.clone();
    let engine = Engine::new(dir.path(), move |e| ev.lock().unwrap().push(e)).unwrap();
    engine.names().set_offline(true);

    let tele = |bal: &str| serde_json::json!({
      "actor": {
        "environment": {"breathableAtmosphere": true, "externalTemperature": 20.9999942779541},
        "state": {"locomotion": "ACTOR_LOCOMOTION_STATE_ON_FOOT", "uecBalance": bal},
        "vitals": {"health": {"current": 100, "max": 100}, "heartRate": 61.19, "oxygen": {"current": 1, "max": 1}}
      }
    });
    engine.on_telemetry(tele("1345045"));

    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
    for line in [
        format!(r#"<{now}> [Notice] <SHUDEvent_OnNotification> Added notification "Entering Armistice Zone - Combat Prohibited: " [1] to queue. New queue size: 2"#),
        format!(r#"<{now}> [Notice] <SHUDEvent_OnNotification> Added notification "Entered microTech Jurisdiction: " [2] to queue. New queue size: 3"#),
        format!("<{now}> [Notice] <RequestLocationInventory> Player[GameplayPatriot] requested inventory for Location[RR_MIC_LEO] [Team_CoreGameplayFeatures][Inventory]"),
    ] {
        engine.on_log_event(parse_line(&line).expect("parsed"));
    }

    let st = engine.state();
    let snap = &st["snapshot"];
    assert_eq!(snap["location"], serde_json::json!(["Stanton", "microTech", "Port Tressler"]));
    assert_eq!(snap["location_source"], "gamelog");
    assert_eq!(snap["jurisdiction"], "microTech");
    assert_eq!(snap["armistice"], true);
    assert_eq!(snap["player_name"], "GameplayPatriot");
    assert_eq!(snap["locomotion"], "On foot");
    assert_eq!(snap["vitals"]["health"]["current"], 100);

    // Purchase line first, balance change right after → labelled.
    let shop = format!("<{now}> [Notice] <CEntityComponentShopUIProvider::SendShopBuyRequest> Sending SShopBuyRequest - shopName[Garrity Defense] client_price[4675.000000] itemName[behr_rifle_ballistic_01] quantity[1]");
    engine.on_log_event(parse_line(&shop).unwrap());
    engine.on_telemetry(tele("1340370"));
    let txs = engine.transactions();
    assert_eq!(txs.last().unwrap().delta, -4675);
    assert_eq!(txs.last().unwrap().note, "Bought Behr Rifle Ballistic at Garrity Defense");
    assert_eq!(txs.last().unwrap().location, "Stanton › microTech › Port Tressler");

    // Balance change first, purchase line after → also labelled.
    engine.on_telemetry(tele("1350370"));
    let sell = format!("<{now}> [Notice] <CEntityComponentCommodityUIProvider::SendCommoditySellRequest> commodityName[Laranite] quantity[4] price[10000]");
    engine.on_log_event(parse_line(&sell).unwrap());
    assert_eq!(engine.transactions().last().unwrap().note, "Sold 4 × Laranite");

    // Leaving the armistice zone keeps system + planet only.
    let leave = format!(r#"<{now}> [Notice] <SHUDEvent_OnNotification> Added notification "Leaving Armistice Zone - Combat Allowed: " [3] to queue."#);
    engine.on_log_event(parse_line(&leave).unwrap());
    assert_eq!(engine.state()["snapshot"]["location"], serde_json::json!(["Stanton", "microTech"]));

    // The real 4.10.3 purchase line (a burrito) → labelled even if UEX is unreachable.
    let burrito = format!("<{now}> [Notice] <CEntityComponentShoppingProvider::SendStandardItemBuyRequest> Sending SShopBuyRequest - playerId[204727352568] shopId[955851328101] shopName[SCShop_BurritoBar_Food_RestStop] kioskId[0] client_price[18.000000] itemClassGUID[1dfebe81-c6b7-4102-9b5e-0ebe2faa44d3] itemName[Food_burrito_01_beef_a] quantity[1] currencyType[UEC] [Team_CoreGameplayFeatures][Shops][UI]");
    engine.on_log_event(parse_line(&burrito).unwrap());
    engine.on_telemetry(tele("1350352"));
    let t = engine.transactions().last().unwrap().clone();
    assert_eq!(t.delta, -18);
    assert!(t.note.starts_with("Bought ") && t.note.ends_with(" at Burrito Bar Food Rest Stop"), "{}", t.note);

    // Old (replayed) shop lines must not label anything.
    let old = "<2020-01-01T00:00:00.000Z> [Notice] <CEntityComponentShopUIProvider::SendShopBuyRequest> itemName[old_thing] client_price[1]";
    engine.on_log_event(parse_line(old).unwrap());
    engine.on_telemetry(tele("1350000"));
    let _ = &engine;
    assert_eq!(engine.transactions().last().unwrap().note, "");

    // Equipped gear from the real character-load lines.
    for line in [
        "<2026-12-11T11:02:02.135Z> [Notice] <AttachmentReceived> Player[GameplayPatriot] Attachment[behr_rifle_ballistic_03_mag_979490665066, behr_rifle_ballistic_03_mag, 979490665066] Status[persistent] Port[magazine_attach_5] Elapsed[0.000127] [Team_CoreGameplayFeatures][Inventory]",
        "<2026-12-11T11:02:02.135Z> [Notice] <AttachmentReceived> Player[GameplayPatriot] Attachment[behr_rifle_ballistic_03_mag_979490665029, behr_rifle_ballistic_03_mag, 979490665029] Status[persistent] Port[magazine_attach_4] Elapsed[0.000137] [Team_CoreGameplayFeatures][Inventory]",
        "<2026-12-11T11:02:02.135Z> [Notice] <AttachmentReceived> Player[GameplayPatriot] Attachment[PU_Protos_Head_926022347462, PU_Protos_Head, 926022347462] Status[persistent] Port[Head_ItemPort] Elapsed[0.000172] [Team_CoreGameplayFeatures][Inventory]",
        "<2026-12-11T11:02:02.135Z> [Notice] <AttachmentReceived> Player[GameplayPatriot] Attachment[behr_rifle_ballistic_03_mag_979490665010, behr_rifle_ballistic_03_mag, 979490665010] Status[persistent] Port[magazine_attach_3] Elapsed[0.000145] [Team_CoreGameplayFeatures][Inventory]",
        "<2026-12-11T11:02:02.135Z> [Notice] <AttachmentReceived> Player[GameplayPatriot] Attachment[r6p_glasses_01_01_01_926162928708, r6p_glasses_01_01_01, 926162928708] Status[persistent] Port[Eye_Accessories_ItemPort] Elapsed[0.000183] [Team_CoreGameplayFeatures][Inventory]",
        "<2026-12-11T11:02:02.135Z> [Notice] <AttachmentReceived> Player[GameplayPatriot] Attachment[Head_Teeth_926022347463, Head_Teeth, 926022347463] Status[persistent] Port[Teeth_ItemPort] Elapsed[0.000203] [Team_CoreGameplayFeatures][Inventory]",
        "<2026-12-11T11:02:02.135Z> [Notice] <AttachmentReceived> Player[GameplayPatriot] Attachment[qrt_mask_01_01_04_978102957868, qrt_mask_01_01_04, 978102957868] Status[persistent] Port[Hat_ItemPort] Elapsed[0.000212] [Team_CoreGameplayFeatures][Inventory]",
        "<2026-12-11T11:02:02.135Z> [Notice] <AttachmentReceived> Player[GameplayPatriot] Attachment[MobiGlas_926022347459, MobiGlas, 926022347459] Status[persistent] Port[mobiglas_attach] Elapsed[0.000319] [Team_CoreGameplayFeatures][Inventory]",
        "<2026-12-11T11:02:02.185Z> [Notice] <Inventory Token Flow> Requesting access token for User[GameplayPatriot, 204727352568] on Inventory[rrs_specialist_heavy_legs_05_01_01_976728617734, 976728617734] [Team_CoreGameplayFeatures][Inventory]",
        "<2026-12-11T11:02:02.508Z> [Notice] <Inventory Token Flow> Requesting access token for User[GameplayPatriot, 204727352568] on Inventory[rrs_specialist_heavy_core_05_01_01_976728617719, 976728617719] [Team_CoreGameplayFeatures][Inventory]",
        "<2026-12-11T11:02:02.632Z> [Notice] <Inventory Token Flow> Requesting access token for User[GameplayPatriot, 204727352568] on Inventory[rrs_combat_heavy_backpack_05_01_01_976728617725, 976728617725] [Team_CoreGameplayFeatures][Inventory]",
        "<2026-12-11T11:02:03.000Z> [Notice] <AttachmentReceived> Player[SomeoneElse] Attachment[cds_helmet_01_123, cds_helmet_01, 123] Status[persistent] Port[Armor_Helmet] Elapsed[0.1]",
    ] {
        engine.on_log_event(parse_line(line).expect("parsed"));
    }
    let gear: Vec<(String, Vec<(String, u32, String)>)> = engine
        .gear()
        .into_iter()
        .map(|g| (g.slot, g.items.into_iter().map(|i| (i.name, i.count, i.source)).collect()))
        .collect();
    let guess = |n: &str, c: u32| (n.to_string(), c, "guess".to_string());
    assert_eq!(gear, vec![
        ("Headwear".to_string(), vec![guess("QRT Mask", 1)]),
        ("Eyewear".to_string(), vec![guess("R6P Glasses", 1)]),
        ("Core".to_string(), vec![guess("RRS Specialist Heavy Core", 1)]),
        ("Legs".to_string(), vec![guess("RRS Specialist Heavy Legs", 1)]),
        ("Backpack".to_string(), vec![guess("RRS Combat Heavy Backpack", 1)]),
        ("Magazines".to_string(), vec![guess("BEHR Rifle Ballistic Mag", 3)]),
    ]);

    // Wiki names and renames replace the guesses.
    engine.names().remember("rrs_specialist_heavy_core_05_01_01", Some(pi_core::names::WikiItem {
        name: "Morozov-SH-I Core Gideon".into(), manufacturer: "Roussimoff Rehabilitation Systems".into(), kind: "Torso (Armor)".into(), image: "https://media.starcitizen.tools/x/core.webp".into(), info: serde_json::Value::Null }));
    engine.rename_item("qrt_mask_01_01_04", Some("Kiba Mask Greed"));
    let g = engine.gear();
    let core = &g.iter().find(|s| s.slot == "Core").unwrap().items[0];
    assert_eq!((core.name.as_str(), core.source.as_str()), ("Morozov-SH-I Core Gideon", "wiki"));
    let mask = &g.iter().find(|s| s.slot == "Headwear").unwrap().items[0];
    assert_eq!((mask.name.as_str(), mask.source.as_str()), ("Kiba Mask Greed", "renamed"));

    // Backspace guess: full health right before death, not downed.
    std::thread::sleep(std::time::Duration::from_millis(400));
    assert_eq!(engine.guess_death_kind(), "backspace");
    // Downed first → a real death.
    engine.on_telemetry(serde_json::json!({"events": {"events": [{"type": "ACTOR_DOWNED"}]}}));
    assert_eq!(engine.guess_death_kind(), "death");
}
