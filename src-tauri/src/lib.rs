use pi_core::settings::Settings;
use pi_core::ships::OwnedShip;
use pi_core::Engine;
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::Arc;
use tauri::{Emitter, Manager, State};

mod auth;
mod server;
mod releases;
mod icon;
mod windows;
mod rsscan;
mod media;
mod streamer;
mod gamekeys;
mod watchdog;

type Eng<'a> = State<'a, Arc<Engine>>;
type Res<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    format!("{e:#}")
}

#[tauri::command]
fn app_version(app: tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
async fn check_update(app: tauri::AppHandle, engine: Eng<'_>) -> Res<pi_core::updater::UpdateCheck> {
    if !engine.admin_allowed() {
        return Err("Updates come from the Bastion download page.".into());
    }
    let engine = engine.inner().clone();
    let v = app.package_info().version.to_string();
    tauri::async_runtime::spawn_blocking(move || engine.check_update(&v)).await.map_err(err)
}

/// Start the update in the background (the app stays open while it builds).
#[tauri::command]
fn run_update(engine: Eng, zip: String) -> Res<()> {
    engine.launch_update(&zip).map_err(err)
}

#[tauri::command]
fn update_status(engine: Eng) -> Value {
    engine.update_status()
}

/// The updater is ready to install: close so the installer can replace the app.
#[tauri::command]
fn quit_for_update(app: tauri::AppHandle, engine: Eng) {
    engine.stop_services();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(400));
        app.exit(0);
    });
}

#[tauri::command]
fn finished_update(app: tauri::AppHandle, engine: Eng) -> Value {
    engine.finished_update(&app.package_info().version.to_string())
}

#[tauri::command]
fn get_autostart() -> bool {
    windows::autostart_on()
}

#[tauri::command]
fn set_autostart(on: bool) -> Res<bool> {
    windows::set_autostart(on).map_err(err)?;
    Ok(windows::autostart_on())
}

#[tauri::command]
fn rename_item(engine: Eng, class: String, name: Option<String>) {
    engine.rename_item(&class, name.as_deref())
}

#[tauri::command]
fn export_renames(engine: Eng) -> String {
    engine.export_renames()
}

#[tauri::command]
fn import_renames(engine: Eng, json: String) -> Res<usize> {
    engine.import_renames(&json).map_err(err)
}

/// Open a folder (or highlight a file) in File Explorer.
fn reveal(path: &std::path::Path, select: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = std::process::Command::new("explorer");
        if select {
            cmd.raw_arg(format!("/select,\"{}\"", path.display()));
        } else {
            cmd.arg(path);
        }
        cmd.spawn().map(|_| ()).map_err(err)
    }
    #[cfg(not(windows))]
    {
        let target = if select { path.parent().unwrap_or(path) } else { path };
        std::process::Command::new("xdg-open").arg(target).spawn().map(|_| ()).map_err(err)
    }
}

/// A wiki picture for the window, as a data: address (downloaded once, then from disk).
#[tauri::command]
async fn picture(url: String, engine: Eng<'_>) -> Res<Option<String>> {
    Ok(engine.picture(&url).await)
}

#[tauri::command]
async fn picture_file(url: String, engine: Eng<'_>) -> Res<Option<String>> {
    Ok(engine.picture_file(&url).await)
}

/// A picture only if it's already saved (no download), so pages can show a
/// saved copy straight away.
#[tauri::command]
fn picture_saved(url: String, engine: Eng) -> Option<String> {
    engine.picture_saved(&url)
}

/// Saved thumbnails for many ships or items at once: [[address, saved file], …].
#[tauri::command]
fn known_thumbs(keys: Vec<String>, px: u32, engine: Eng) -> Vec<(String, String)> {
    keys.iter().map(|k| engine.known_thumb(k, px)).collect()
}

#[tauri::command]
async fn catalog_status(engine: Eng<'_>) -> Res<Value> {
    Ok(engine.catalog_status())
}

#[tauri::command]
async fn ship_image(name: String, engine: Eng<'_>) -> Res<String> {
    Ok(engine.ship_image(&name).await)
}

#[tauri::command]
async fn item_image(uuid: String, engine: Eng<'_>) -> Res<String> {
    Ok(engine.item_image_by_uuid(&uuid).await)
}

#[tauri::command]
fn blueprints(engine: Eng) -> Value {
    engine.blueprints()
}

#[tauri::command]
async fn blueprint_detail(uuid: String, engine: Eng<'_>) -> Res<Value> {
    engine.blueprint_detail(&uuid).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn blueprint_item(uuid: String, engine: Eng<'_>) -> Res<Value> {
    engine.blueprint_item(&uuid).await.map_err(|e| e.to_string())
}

#[tauri::command]
fn set_blueprint_owned(uuid: String, owned: bool, engine: Eng) -> Res<()> {
    engine.set_blueprint_owned(&uuid, owned).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_blueprint_wanted(uuid: String, wanted: bool, engine: Eng) -> Res<()> {
    engine.set_blueprint_wanted(&uuid, wanted).map_err(|e| e.to_string())
}

#[tauri::command]
fn blueprint_import_preview(text: String, engine: Eng) -> Value {
    engine.blueprint_import_preview(&text)
}

#[tauri::command]
fn blueprint_import(uuids: Vec<String>, engine: Eng) -> Res<String> {
    engine.blueprint_import(&uuids).map_err(|e| e.to_string())
}

#[tauri::command]
fn blueprint_import_undo(id: String, engine: Eng) -> Res<usize> {
    engine.blueprint_import_undo(&id).map_err(|e| e.to_string())
}

#[tauri::command]
fn blueprint_resolve(name: String, uuid: Option<String>, engine: Eng) -> Res<()> {
    engine.blueprint_resolve(&name, uuid.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
fn blueprint_history(engine: Eng) -> Value {
    engine.blueprint_history()
}

#[tauri::command]
async fn scan_blueprint_logs(engine: Eng<'_>) -> Res<Value> {
    let e = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || e.scan_blueprint_logs()).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn scan_death_logs(engine: Eng<'_>) -> Res<Value> {
    let e = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || e.scan_death_logs()).await.map_err(|e| e.to_string())
}

#[tauri::command]
fn touch_layouts(engine: Eng) -> Value {
    engine.touch_layouts()
}

#[tauri::command]
fn save_touch_layouts(layouts: Value, engine: Eng) -> Res<()> {
    engine.save_touch_layouts(&layouts).map_err(|e| e.to_string())
}

#[tauri::command]
async fn game_actions(engine: Eng<'_>) -> Res<Value> {
    engine.game_actions().await.map_err(|e| e.to_string())
}

/// One game action for one tap on an action key (never repeated or timed).
#[tauri::command]
async fn trigger_game_action(name: String, hold_ms: Option<u32>, engine: Eng<'_>) -> Res<Value> {
    engine.trigger_game_action(&name, hold_ms).await.map_err(|e| e.to_string())
}

#[tauri::command]
fn cargo_layouts(engine: Eng) -> Value {
    engine.cargo_layouts()
}

#[tauri::command]
async fn cargo_ship(name: String, engine: Eng<'_>) -> Res<Value> {
    engine.cargo_ship(&name).await.map_err(|e| e.to_string())
}

#[tauri::command]
fn cargo_save_layout(ship: String, layout: Value, engine: Eng) -> Res<Value> {
    engine.cargo_save_layout(&ship, &layout).map_err(|e| e.to_string())
}

#[tauri::command]
fn cargo_delete_layout(ship: String, engine: Eng) -> Res<()> {
    engine.cargo_delete_layout(&ship).map_err(|e| e.to_string())
}

#[tauri::command]
fn cargo_export(engine: Eng) -> Res<String> {
    engine.cargo_export().map(|p| p.display().to_string()).map_err(|e| e.to_string())
}

#[tauri::command]
fn refresh_blueprints(engine: Eng) {
    engine.start_blueprints(true);
}

#[tauri::command]
fn search_items(query: String, limit: Option<usize>, engine: Eng) -> Value {
    engine.search_items(&query, limit.unwrap_or(8))
}

#[tauri::command]
async fn item_info(uuid: String, engine: Eng<'_>) -> Res<Value> {
    Ok(engine.item_info(&uuid).await)
}

#[tauri::command]
fn refinery_quotes(engine: Eng) -> Value {
    engine.refinery_quotes()
}

#[tauri::command]
fn add_refinery_quote(engine: Eng, quote: Value) -> Res<Value> {
    engine.add_refinery_quote(quote).map_err(err)
}

#[tauri::command]
fn remove_refinery_quote(engine: Eng, id: String) -> Res<()> {
    engine.remove_refinery_quote(&id).map_err(err)
}

#[tauri::command]
async fn loadout_ship(engine: Eng<'_>, name: String, refresh: Option<bool>) -> Res<Value> {
    engine.loadouts.ship(&name, refresh.unwrap_or(false)).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn loadout_parts(engine: Eng<'_>, kind: String, refresh: Option<bool>) -> Res<Value> {
    engine.loadouts.parts(&kind, refresh.unwrap_or(false)).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn loadout_part(engine: Eng<'_>, uuid: String) -> Res<Value> {
    engine.loadouts.part(&uuid).await.map_err(|e| e.to_string())
}

#[tauri::command]
fn loadouts_saved(engine: Eng) -> Value {
    Value::Array(engine.loadouts.saved())
}

#[tauri::command]
fn loadout_save(engine: Eng, loadout: Value) -> Res<Value> {
    engine.loadouts.save(&loadout).map_err(err)
}

#[tauri::command]
fn loadout_delete(engine: Eng, id: String) -> Res<()> {
    engine.loadouts.delete(&id).map_err(err)
}

/// A problem a window ran into (an error message, a failed request, the page
/// breaking): noted with a code shown on the message and in the log.
#[tauri::command]
fn ui_problem(source: String, place: String, text: String) -> String {
    pi_core::problems::record(&source, &place, &text)
}

#[tauri::command]
fn problems_list() -> Value {
    serde_json::to_value(pi_core::problems::list()).unwrap_or_default()
}

#[tauri::command]
fn problems_clear() {
    pi_core::problems::clear();
}

#[tauri::command]
fn shard_history(engine: Eng) -> Value {
    serde_json::to_value(engine.shard_history()).unwrap_or_default()
}

#[tauri::command]
async fn shard_scan(engine: Eng<'_>) -> Res<Value> {
    let e = engine.inner().clone();
    tokio::task::spawn_blocking(move || e.scan_shard_logs()).await.map_err(|e| e.to_string())
}

#[tauri::command]
fn timers_list(engine: Eng) -> Value {
    serde_json::to_value(engine.timers()).unwrap_or_default()
}

/// Every window keeps its timers from the "timers" event.
fn timers_changed(app: &tauri::AppHandle, list: Vec<pi_core::timers::Timer>) -> Value {
    let v = serde_json::to_value(list).unwrap_or_default();
    let _ = app.emit("timers", v.clone());
    v
}

#[tauri::command]
fn timer_add(app: tauri::AppHandle, engine: Eng, name: String, seconds: u64) -> Res<Value> {
    let list = engine.timers_change(|l, now| pi_core::timers::add(l, pi_core::store::new_id(), &name, seconds, now).map(|_| ())).map_err(err)?;
    pi_core::applog::info(&format!("Timer started: {} ({} s)", pi_core::timers::clean_name(&name), seconds));
    Ok(timers_changed(&app, list))
}

#[tauri::command]
fn timer_act(app: tauri::AppHandle, engine: Eng, id: String, act: String) -> Res<Value> {
    let list = engine.timers_change(|l, now| pi_core::timers::act(l, &id, &act, now)).map_err(err)?;
    Ok(timers_changed(&app, list))
}

#[tauri::command]
async fn counters_list(engine: Eng<'_>) -> Res<Value> {
    Ok(serde_json::to_value(engine.counters()).unwrap_or_default())
}

/// Every window keeps its counters from the "counters" event.
fn counters_changed(app: &tauri::AppHandle, list: Vec<pi_core::counters::Counter>) -> Value {
    let v = serde_json::to_value(list).unwrap_or_default();
    let _ = app.emit("counters", v.clone());
    v
}

#[tauri::command]
async fn counter_add(app: tauri::AppHandle, engine: Eng<'_>, name: String, goal: Option<u32>) -> Res<Value> {
    let list = engine.counters_change(|l, now| pi_core::counters::add(l, pi_core::store::new_id(), &name, goal, now).map(|_| ())).map_err(err)?;
    Ok(counters_changed(&app, list))
}

#[tauri::command]
async fn counter_act(app: tauri::AppHandle, engine: Eng<'_>, id: String, act: String) -> Res<Value> {
    let list = engine.counters_change(|l, now| pi_core::counters::act(l, &id, &act, now)).map_err(err)?;
    Ok(counters_changed(&app, list))
}

#[tauri::command]
async fn counter_edit(app: tauri::AppHandle, engine: Eng<'_>, id: String, name: String, goal: Option<u32>) -> Res<Value> {
    let list = engine.counters_change(|l, _| pi_core::counters::edit(l, &id, &name, goal)).map_err(err)?;
    Ok(counters_changed(&app, list))
}

#[tauri::command]
fn refinery_jobs(engine: Eng) -> Value {
    engine.refinery_jobs()
}

#[tauri::command]
fn add_refinery_job(engine: Eng, job: Value) -> Res<Value> {
    engine.add_refinery_job(job).map_err(err)
}

#[tauri::command]
fn remove_refinery_job(engine: Eng, id: String) -> Res<()> {
    engine.remove_refinery_job(&id).map_err(err)
}

#[tauri::command]
async fn wikelo_ships(engine: Eng<'_>) -> Res<Value> {
    Ok(engine.wikelo_ships())
}

#[tauri::command]
async fn pictures_size(engine: Eng<'_>) -> Res<u64> {
    Ok(engine.pictures_size())
}

#[tauri::command]
async fn pictures_plan(engine: Eng<'_>) -> Res<Value> {
    Ok(engine.pictures_plan())
}

#[tauri::command]
async fn download_all_pictures(engine: Eng<'_>) -> Res<()> {
    engine.inner().clone().download_all_pictures().map_err(err)
}

#[tauri::command]
fn cancel_picture_download(engine: Eng) {
    engine.cancel_picture_download()
}

#[tauri::command]
async fn clear_pictures(engine: Eng<'_>) -> Res<usize> {
    Ok(engine.clear_pictures())
}

#[tauri::command]
async fn export_diagnostics(app: tauri::AppHandle, engine: Eng<'_>) -> Res<String> {
    let engine = engine.inner().clone();
    let v = app.package_info().version.to_string();
    let path = tauri::async_runtime::spawn_blocking(move || engine.export_diagnostics(&v))
        .await
        .map_err(err)?
        .map_err(err)?;
    let _ = reveal(&path, true);
    Ok(path.display().to_string())
}

#[tauri::command]
async fn bug_report_preview(app: tauri::AppHandle, engine: Eng<'_>) -> Res<Value> {
    let engine = engine.inner().clone();
    let v = app.package_info().version.to_string();
    tauri::async_runtime::spawn_blocking(move || engine.bug_report_preview(&v)).await.map_err(err)
}

#[tauri::command]
async fn export_bug_report(app: tauri::AppHandle, engine: Eng<'_>, what: String, screenshots: Option<Vec<String>>) -> Res<String> {
    let engine = engine.inner().clone();
    let v = app.package_info().version.to_string();
    let shots = decode_shots(screenshots)?;
    let path = tauri::async_runtime::spawn_blocking(move || engine.export_bug_report(&v, &what, shots))
        .await
        .map_err(err)?
        .map_err(err)?;
    let _ = reveal(&path, true);
    Ok(path.display().to_string())
}

/// Screenshots from the bug report window: base64 JPEG or PNG, at most 3.
fn decode_shots(shots: Option<Vec<String>>) -> Res<Vec<Vec<u8>>> {
    use base64::Engine as _;
    let shots = shots.unwrap_or_default();
    if shots.len() > pi_core::bugreport::MAX_SHOTS {
        return Err(format!("At most {} screenshots.", pi_core::bugreport::MAX_SHOTS));
    }
    shots
        .iter()
        .map(|s| {
            let b = base64::engine::general_purpose::STANDARD.decode(s.trim()).map_err(|_| "A screenshot couldn't be read.".to_string())?;
            if b.len() > pi_core::bugreport::MAX_SHOT_BYTES {
                return Err("A screenshot is too big (2 MB at most).".to_string());
            }
            Ok(b)
        })
        .collect()
}

#[tauri::command]
async fn open_logs_folder(engine: Eng<'_>) -> Res<()> {
    let dir = engine.logs_dir();
    let _ = std::fs::create_dir_all(&dir);
    reveal(&dir, false)
}

#[tauri::command]
async fn get_inventory(engine: Eng<'_>) -> Res<Value> {
    Ok(engine.inventory())
}

#[tauri::command]
async fn keybinds(engine: Eng<'_>) -> Res<Value> {
    let e = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || e.keybinds()).await.map_err(err)
}

#[tauri::command]
fn inventory_manual(engine: Eng, key: String, name: String, delta: i64) -> Res<()> {
    engine.inventory_manual(&key, &name, delta).map_err(err)
}

/// Delete a whole place on the Inventory page.
#[tauri::command]
fn inventory_delete(engine: Eng, key: String) -> Res<()> {
    engine.inventory_delete(&key).map_err(err)
}

#[tauri::command]
fn inventory_remove(engine: Eng, key: String, class: String) -> Res<()> {
    engine.inventory_remove(&key, &class).map_err(err)
}

#[tauri::command]
fn dismiss_lost(engine: Eng, key: String) -> Res<()> {
    engine.dismiss_lost(&key).map_err(err)
}

#[tauri::command]
fn set_home(engine: Eng, key: Option<String>) -> Res<()> {
    engine.set_home(key).map_err(err)
}

#[tauri::command]
fn resolve_patch(engine: Eng, clear: bool) -> Res<()> {
    engine.resolve_patch(clear).map_err(err)
}

#[tauri::command]
fn set_kill_kind(engine: Eng, id: String, kind: String) -> Res<pi_core::events::KillRecord> {
    engine.set_kill_kind(&id, &kind).map_err(err)
}

#[tauri::command]
async fn get_state(engine: Eng<'_>) -> Res<Value> {
    Ok(engine.state())
}

#[tauri::command]
fn get_raw_telemetry(engine: Eng) -> Value {
    engine.raw_telemetry()
}

#[tauri::command]
async fn app_ready(app: tauri::AppHandle) {
    windows::app_ready(&app);
}

#[tauri::command]
fn set_nav(engine: Eng, style: String, grid: bool) -> Res<serde_json::Value> {
    engine.set_nav(&style, grid).map_err(err)
}

#[tauri::command]
fn set_afk(engine: Eng, afk: pi_core::settings::Afk) -> Res<pi_core::settings::Afk> {
    engine.set_afk(afk).map_err(err)
}

#[tauri::command]
fn wikelo(engine: Eng) -> Res<Value> {
    Ok(engine.wikelo())
}

#[tauri::command]
fn set_wikelo(engine: Eng, goals: Vec<String>, alerts: Vec<String>) -> Res<serde_json::Value> {
    engine.set_wikelo(&goals, &alerts).map_err(err)
}

#[tauri::command]
fn set_splash(engine: Eng, splash: String) -> Res<String> {
    engine.set_splash(&splash).map_err(err)
}

// Async: making a window from a plain (blocking) command deadlocks on Windows.
#[tauri::command]
async fn preview_splash(app: tauri::AppHandle, style: String) -> Res<()> {
    if style == "off" {
        return Ok(());
    }
    windows::open_splash(&app, &style, true).map_err(err)
}

#[tauri::command]
async fn close_splash(app: tauri::AppHandle) {
    windows::close_splash(&app);
}

/// The start-up screen asks this while it shows: true once the main window is
/// open, so a start-up screen that wasn't closed closes itself.
#[tauri::command]
fn splash_done() -> bool {
    windows::splash_done()
}

#[tauri::command]
fn finish_welcome(engine: Eng) -> Res<()> {
    engine.finish_welcome().map_err(err)
}

#[tauri::command]
fn set_theme(app: tauri::AppHandle, engine: Eng, theme: String) -> Res<String> {
    let t = engine.set_theme(&theme).map_err(err)?;
    icon::apply_everywhere(&app);
    Ok(t)
}

/// Staff: add or replace an item's picture. `data` is a WebP the window
/// already shrank, as base64. Returns the picture's address.
#[tauri::command]
async fn item_picture_upload(auth: AuthState<'_>, engine: Eng<'_>, uuid: String, name: String, data: String) -> Res<String> {
    use base64::Engine as _;
    if !engine.admin_allowed() {
        return Err("Only the Bastion team can add item pictures.".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.trim_start_matches("data:image/webp;base64,"))
        .map_err(|_| "That isn't a picture Bastion can use.".to_string())?;
    let url = server::item_picture_upload(auth.inner(), &uuid, &name, bytes).await?;
    engine.set_item_picture(&uuid, Some(url.clone()));
    Ok(url)
}

/// Staff: take an item's picture away; the Wiki's shows again.
#[tauri::command]
async fn item_picture_remove(auth: AuthState<'_>, engine: Eng<'_>, uuid: String) -> Res<()> {
    if !engine.admin_allowed() {
        return Err("Only the Bastion team can remove item pictures.".into());
    }
    server::item_picture_remove(auth.inner(), &uuid).await?;
    engine.set_item_picture(&uuid, None);
    Ok(())
}

/// Lookup edits from Bastion's server (public), page key → data.
#[tauri::command]
async fn lookup_edits() -> Res<serde_json::Value> {
    server::lookup_edits().await.map_err(err)
}

/// Admin: save a Lookup page's edits (null puts it back to the Wiki's data).
#[tauri::command]
async fn lookup_edit_save(auth: AuthState<'_>, engine: Eng<'_>, key: String, data: serde_json::Value) -> Res<serde_json::Value> {
    if !engine.admin_allowed() {
        return Err("Only the Bastion team can edit Lookup pages.".into());
    }
    server::lookup_edit(auth.inner(), "lookup_edit_set", serde_json::json!({ "p_key": key, "p_data": data })).await.map_err(err)
}

/// Admin: a Lookup page's change history (all pages with no key).
#[tauri::command]
async fn lookup_edit_history(auth: AuthState<'_>, engine: Eng<'_>, key: Option<String>) -> Res<serde_json::Value> {
    if !engine.admin_allowed() {
        return Err("Only the Bastion team can see Lookup changes.".into());
    }
    server::lookup_edit(auth.inner(), "lookup_edit_history", serde_json::json!({ "p_key": key })).await.map_err(err)
}

/// Admin: undo one Lookup change.
#[tauri::command]
async fn lookup_edit_undo(auth: AuthState<'_>, engine: Eng<'_>, id: i64) -> Res<serde_json::Value> {
    if !engine.admin_allowed() {
        return Err("Only the Bastion team can undo Lookup changes.".into());
    }
    server::lookup_edit(auth.inner(), "lookup_edit_undo", serde_json::json!({ "p_id": id })).await.map_err(err)
}

/// Streamer mode: on or off, why, and what it hides.
#[tauri::command]
fn streamer_status(app: tauri::AppHandle) -> serde_json::Value {
    streamer::status(&app)
}

/// Turn streamer mode on or off by hand.
#[tauri::command]
fn streamer_set(app: tauri::AppHandle, on: bool) -> serde_json::Value {
    streamer::set(&app, on, "button")
}

/// The language the windows show ("en", "es", "de", "fr", "ru"): the tray menu and
/// Windows notifications follow it.
#[tauri::command]
fn set_language(app: tauri::AppHandle, engine: Eng, lang: String) {
    if engine.lang() != pi_core::i18n::clean(&lang) {
        engine.set_language(&lang);
        windows::retitle_tray(&app, engine.lang());
    }
}

/// Play time for an install (LIVE by default): totals and recent sessions.
#[tauri::command]
fn play_time(engine: Eng, channel: Option<String>) -> serde_json::Value {
    engine.play_time(channel.as_deref())
}

/// Read the saved game logs again, then return play time.
#[tauri::command]
async fn rescan_play_time(engine: Eng<'_>, channel: Option<String>) -> Res<serde_json::Value> {
    let e = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        e.scan_play_logs();
        e.play_time(channel.as_deref())
    })
    .await
    .map_err(err)
}

/// The player's estimate of time before the saved logs (0 clears it).
#[tauri::command]
fn set_play_estimate(engine: Eng, channel: Option<String>, minutes: u64, since: String) -> Res<()> {
    engine.set_play_estimate(channel.as_deref(), minutes, &since).map_err(err)
}

/// Updates from GitHub releases: where things stand (for the Updates card and banner).
#[tauri::command]
fn release_status(app: tauri::AppHandle) -> Value {
    releases::snapshot(&app)
}

/// Look for a new version now; downloads it straight away if that's turned on.
#[tauri::command]
async fn release_check(app: tauri::AppHandle, engine: Eng<'_>) -> Res<Value> {
    let s = engine.settings();
    let v = releases::check(&app, &s.update_channel).await;
    if v["status"] == "available" && s.update_auto_download {
        let a = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = releases::download(&a).await;
        });
    }
    Ok(v)
}

#[tauri::command]
async fn release_download(app: tauri::AppHandle) -> Res<()> {
    releases::download(&app).await
}

/// Open Bastion's releases page on GitHub in the browser (a fixed address).
#[tauri::command]
fn open_releases_page() -> Res<()> {
    let url = format!("https://github.com/{}/releases", releases::REPO);
    #[cfg(windows)]
    {
        std::process::Command::new("explorer").arg(&url).spawn().map(|_| ()).map_err(err)
    }
    #[cfg(not(windows))]
    {
        let _ = url;
        Err("Only on Windows".into())
    }
}

// --- Social Tools sign-in (see auth.rs). Tokens stay in Rust; the page only
// ever sees who is signed in.

type AuthState<'a> = State<'a, Arc<auth::Auth>>;

/// Who is signed in (restores a saved sign-in the first time it's asked).
#[tauri::command]
async fn auth_status(auth: AuthState<'_>) -> Res<auth::Status> {
    Ok(auth.restore().await)
}

/// Open the browser at Discord and wait for the sign-in to come back.
#[tauri::command]
async fn auth_sign_in(app: tauri::AppHandle, auth: AuthState<'_>) -> Res<auth::Status> {
    let a = auth.inner().clone();
    let r = a.sign_in().await;
    let _ = app.emit("auth-changed", a.status());
    a.seen(&app.package_info().version.to_string()).await;
    r
}

/// Your Discord picture as a data: address (None if there isn't one).
#[tauri::command]
async fn auth_avatar(auth: AuthState<'_>) -> Res<Option<String>> {
    Ok(auth.avatar().await)
}

/// Another player's Discord picture as a data: address. Only
/// cdn.discordapp.com addresses are fetched; answers are kept for the run.
#[tauri::command]
async fn player_avatar(url: String) -> Res<Option<String>> {
    Ok(auth::player_avatar(&url).await)
}

/// Start adding an authenticator app: the QR code to scan.
#[tauri::command]
async fn auth_mfa_enroll(auth: AuthState<'_>, name: String) -> Res<auth::Enrollment> {
    auth.mfa_enroll(&name).await
}

/// Check a 6-digit code (to finish adding an app, or to finish signing in).
#[tauri::command]
async fn auth_mfa_verify(app: tauri::AppHandle, auth: AuthState<'_>, factor_id: Option<String>, code: String) -> Res<auth::Status> {
    let s = auth.mfa_verify(factor_id, &code).await?;
    let _ = app.emit("auth-changed", s.clone());
    auth.seen(&app.package_info().version.to_string()).await;
    Ok(s)
}

#[tauri::command]
async fn auth_mfa_remove(app: tauri::AppHandle, auth: AuthState<'_>, factor_id: String) -> Res<auth::Status> {
    let s = auth.mfa_remove(&factor_id).await?;
    let _ = app.emit("auth-changed", s.clone());
    Ok(s)
}

/// Your Social Tools profile from Bastion's server.
#[tauri::command]
async fn profile_get(auth: AuthState<'_>) -> Res<Value> {
    auth.profile().await
}

/// Save the look of your profile.
#[tauri::command]
async fn profile_save(auth: AuthState<'_>, changes: Value) -> Res<Value> {
    auth.save_profile(&changes).await
}

/// The RSI handle check: action "start" (with handle) or "check".
#[tauri::command]
async fn rsi_verify(auth: AuthState<'_>, action: String, handle: Option<String>) -> Res<Value> {
    auth.rsi(&action, handle).await
}

/// Open Bastion's Ko-fi page (a fixed address; pages can't pass another).
#[tauri::command]
fn open_kofi() -> Res<()> {
    auth::open_browser(auth::KOFI_URL)
}

/// Open RSI's profile page (to paste the handle-check code into the bio).
#[tauri::command]
fn open_rsi_profile() -> Res<()> {
    auth::open_browser(auth::RSI_PROFILE_EDIT)
}

/// Stop waiting for the browser.
#[tauri::command]
fn auth_cancel(auth: AuthState) {
    auth.cancel()
}

#[tauri::command]
async fn auth_delete_account(app: tauri::AppHandle, auth: AuthState<'_>) -> Res<auth::Status> {
    let s = auth.delete_account().await?;
    let _ = app.emit("auth-changed", s.clone());
    Ok(s)
}

#[tauri::command]
async fn auth_sign_out(app: tauri::AppHandle, auth: AuthState<'_>) -> Res<auth::Status> {
    let s = auth.sign_out().await;
    let _ = app.emit("auth-changed", s.clone());
    Ok(s)
}

// --- Bastion's server: check-ins, bug reports, the admin dashboard (server.rs).

/// Turn anonymous check-ins on or off, and/or mark the note about them as seen.
#[tauri::command]
fn set_checkins(engine: Eng, on: Option<bool>, note_seen: Option<bool>) -> Res<()> {
    let mut s = engine.settings();
    if let Some(on) = on {
        s.checkins = on;
    }
    if let Some(n) = note_seen {
        s.checkin_note_seen = n;
    }
    engine.save_settings(s).map_err(err)
}

/// Send a bug report to Bastion's server. Returns its number.
#[tauri::command]
async fn send_bug_report(
    app: tauri::AppHandle,
    engine: Eng<'_>,
    auth: AuthState<'_>,
    title: String,
    details: String,
    include_logs: bool,
    with_name: bool,
    screenshots: Option<Vec<String>>,
) -> Res<server::SentReport> {
    let engine = engine.inner().clone();
    let v = app.package_info().version.to_string();
    let shots = decode_shots(screenshots)?;
    let zip = if include_logs {
        let (e, v2, d) = (engine.clone(), v.clone(), details.clone());
        Some(tauri::async_runtime::spawn_blocking(move || e.bug_report_bytes(&v2, &d, shots)).await.map_err(err)?.map_err(err)?)
    } else if !shots.is_empty() {
        Some(pi_core::bugreport::screenshots_zip(&format!("{title}\n\n{details}"), &shots).map_err(err)?)
    } else {
        None
    };
    let channel = engine.settings().update_channel;
    let dir = engine.data_dir();
    let r = server::send_report(
        auth.inner(),
        &dir,
        server::Report { title: &title, details: &details, with_name, zip, version: &v, channel: &channel },
    )
    .await?;
    pi_core::applog::info(&format!("Bug report #{} sent", r.id));
    Ok(r)
}

/// The reports this PC sent, with their latest status if `refresh`.
#[tauri::command]
async fn my_bug_reports(engine: Eng<'_>, refresh: bool) -> Res<Vec<server::SentReport>> {
    let dir = engine.data_dir();
    if refresh {
        server::refresh_reports(&dir).await
    } else {
        Ok(server::my_reports(&dir))
    }
}

/// One of the org calls (your orgs, requests, and org admin tools).
#[tauri::command]
async fn org_call(auth: AuthState<'_>, name: String, args: Value) -> Res<Value> {
    server::org(auth.inner(), &name, args).await
}

/// Open an event's official link (RSI, the wiki or YouTube only).
#[tauri::command]
fn open_event_link(url: String) -> Res<()> {
    if !auth::event_link_ok(&url) {
        return Err("Bastion only opens links to RSI, the Star Citizen wiki or YouTube.".into());
    }
    auth::open_browser(&url)
}

/// Calendar, trade board, blocking and reporting (the server checks every rule).
#[tauri::command]
async fn social_call(auth: AuthState<'_>, name: String, args: Value) -> Res<Value> {
    server::social(auth.inner(), &name, args).await
}

/// Your staff role on Bastion's server ("owner"/"admin"), or nothing.
#[tauri::command]
async fn staff_role(auth: AuthState<'_>) -> Res<Option<String>> {
    server::staff_role(auth.inner()).await
}

/// One of the admin dashboard's calls (the server checks staff and two-step).
#[tauri::command]
async fn admin_call(auth: AuthState<'_>, name: String, args: Value) -> Res<Value> {
    server::admin(auth.inner(), &name, args).await
}

/// Save a report's zip to Downloads (it isn't opened) and show it in its folder.
#[tauri::command]
async fn admin_download_report(auth: AuthState<'_>, id: u64) -> Res<String> {
    let dir = pi_core::updater::downloads_dir().ok_or("No Downloads folder")?;
    let path = server::download_report(auth.inner(), id, &dir).await?;
    let _ = reveal(&path, true);
    Ok(path.display().to_string())
}

/// Restart to update: close Bastion, run the installer, reopen.
#[tauri::command]
fn release_install(app: tauri::AppHandle, engine: Eng) -> Res<()> {
    engine.stop_services();
    releases::install(&app, true)
}

/// Admin mode on/off: only offered when the game says the org admin is logged in.
#[tauri::command]
fn set_admin_mode(engine: Eng, on: bool) -> Res<()> {
    engine.set_admin_mode(on).map_err(err)
}

/// Ask "Admin or Public view?" at start-up (Settings), or always use the last one.
#[tauri::command]
fn set_admin_ask(engine: Eng, on: bool) -> Res<()> {
    engine.set_admin_ask(on).map_err(err)
}

/// Is the start-up screen waiting for "Admin or Public view?"
#[tauri::command]
fn startup_question() -> bool {
    windows::asking()
}

/// The answer from the start-up screen: set the mode, then open the main window.
#[tauri::command]
fn choose_mode(app: tauri::AppHandle, engine: Eng, admin: bool, remember: bool) -> Res<()> {
    let r = engine.set_admin_mode(admin).and_then(|_| if remember { engine.set_admin_ask(false) } else { Ok(()) });
    windows::answered(&app);
    r.map_err(err)
}

#[tauri::command]
fn get_settings(engine: Eng) -> Settings {
    engine.settings()
}

/// Every setting at its default, so Settings can show what was changed.
#[tauri::command]
fn default_settings() -> Settings {
    Settings::default()
}

#[tauri::command]
async fn save_settings(app: tauri::AppHandle, engine: Eng<'_>, settings: Settings) -> Res<()> {
    let before = engine.settings();
    engine.save_settings(settings).map_err(err)?;
    let after = engine.settings();
    if before.icon_follows_theme != after.icon_follows_theme || before.theme != after.theme {
        icon::apply_everywhere(&app);
    }
    // Switched between Stable and Beta: look for that channel's version now.
    if before.update_channel != after.update_channel && releases::configured() {
        let (app2, channel, auto) = (app.clone(), after.update_channel.clone(), after.update_auto_download);
        tauri::async_runtime::spawn(async move {
            let v = releases::check(&app2, &channel).await;
            if v["status"] == "available" && auto {
                let _ = releases::download(&app2).await;
            }
        });
    }
    if before.streamer != after.streamer {
        streamer::settings_changed(&app);
    }
    windows::apply_settings(&app)
}

// Window commands are async: creating or changing windows from a synchronous
// command can deadlock on Windows.
#[tauri::command]
async fn list_monitors(app: tauri::AppHandle) -> Vec<windows::MonitorInfo> {
    windows::monitors(&app)
}

#[tauri::command]
async fn set_touch_settings(app: tauri::AppHandle, engine: Eng<'_>, touch: pi_core::settings::Touch) -> Res<pi_core::settings::Touch> {
    let t = engine.set_touch(touch).map_err(err)?;
    let _ = windows::register_hotkey(&app);
    if windows::touch_open(&app) {
        windows::set_touch(&app, true)?;
    }
    Ok(t)
}

#[tauri::command]
async fn set_touch(app: tauri::AppHandle, on: bool) -> Res<()> {
    windows::set_touch(&app, on)
}

#[tauri::command]
async fn toggle_touch(app: tauri::AppHandle) -> Res<()> {
    windows::toggle_touch(&app)
}

#[tauri::command]
async fn touch_ready(app: tauri::AppHandle) {
    windows::touch_ready(&app)
}

#[tauri::command]
async fn toggle_dock(app: tauri::AppHandle) -> Res<()> {
    windows::toggle_dock(&app)
}

#[tauri::command]
async fn dock_ready(app: tauri::AppHandle) {
    windows::dock_ready(&app)
}

#[tauri::command]
async fn dock_is_open(app: tauri::AppHandle) -> bool {
    windows::dock_open(&app)
}

/// The dock page says how big it is now (a section opened or closed).
#[tauri::command]
async fn dock_layout(app: tauri::AppHandle, size: windows::DockSize) {
    windows::dock_place(&app, Some(size))
}

/// The dock's search box is being typed in (true), or is done (false).
#[tauri::command]
async fn dock_typing(app: tauri::AppHandle, on: bool) {
    windows::set_dock_typing(&app, on)
}

/// A search result picked in the dock: open it in the main window.
#[tauri::command]
async fn dock_open_in_main(app: tauri::AppHandle, target: serde_json::Value) {
    windows::set_dock_typing(&app, false);
    windows::show_main(&app);
    let _ = app.emit_to(tauri::EventTarget::webview_window("main"), "dock-open", target);
}

/// The dock's media ring: play/pause, next or previous on the player shown.
#[tauri::command]
async fn media_control(app: tauri::AppHandle, action: String) -> Res<()> {
    tauri::async_runtime::spawn_blocking(move || media::control(&app, &action)).await.map_err(|e| e.to_string())?
}

// RS scanning -------------------------------------------------------------

#[tauri::command]
fn rs_table(engine: Eng) -> serde_json::Value {
    engine.rs_table()
}

#[tauri::command]
async fn rs_refresh(engine: Eng<'_>, force: Option<bool>) -> Res<serde_json::Value> {
    engine.rs_refresh(force.unwrap_or(false)).await.map_err(|e| e.to_string())
}

/// What a signature is, as you type (nothing kept).
#[tauri::command]
fn rs_match(engine: Eng, value: u32) -> serde_json::Value {
    engine.rs_match(value)
}

/// A signature typed in (codex calculator, ring dock): match, log and show it.
#[tauri::command]
fn rs_typed(engine: Eng, value: u32) -> serde_json::Value {
    engine.rs_scan(value, "typed")
}

#[tauri::command]
fn rs_log(engine: Eng) -> serde_json::Value {
    engine.rs_log()
}

#[tauri::command]
fn rs_clear_log(engine: Eng) -> Res<()> {
    engine.rs_clear_log().map_err(|e| e.to_string())
}

#[tauri::command]
fn rs_scanning(engine: Eng) -> bool {
    engine.rs_scanning()
}

/// Open the scan window picker over a display (empty: the main one).
#[tauri::command]
async fn rs_pick_start(app: tauri::AppHandle, monitor: Option<String>) -> Res<()> {
    rsscan::pick_start(&app, monitor.as_deref().unwrap_or(""))
}

#[tauri::command]
async fn rs_pick_image(app: tauri::AppHandle) -> Res<serde_json::Value> {
    rsscan::pick_image(&app)
}

#[tauri::command]
async fn rs_pick_read(region: pi_core::settings::ScanRegion) -> serde_json::Value {
    tauri::async_runtime::spawn_blocking(move || rsscan::pick_read(region)).await.unwrap_or_else(|e| serde_json::json!({ "error": e.to_string() }))
}

#[tauri::command]
async fn rs_pick_save(app: tauri::AppHandle, region: pi_core::settings::ScanRegion) -> Res<()> {
    rsscan::pick_save(&app, region)
}

#[tauri::command]
async fn rs_pick_cancel(app: tauri::AppHandle) {
    rsscan::pick_cancel(&app)
}

#[tauri::command]
async fn touch_is_open(app: tauri::AppHandle) -> bool {
    windows::touch_open(&app)
}

#[tauri::command]
async fn set_overlay(app: tauri::AppHandle, engine: Eng<'_>, overlay: pi_core::settings::Overlay) -> Res<pi_core::settings::Overlay> {
    let o = engine.set_overlay(overlay).map_err(err)?;
    windows::sync_overlay(&app)?;
    let _ = windows::register_hotkey(&app);
    windows::overlay_tick(&app);
    Ok(o)
}

#[tauri::command]
fn overlay_test(style: String, engine: Eng) {
    engine.overlay_test(&style);
}

/// A Social Tools alert for the overlay (the main window knows about these).
#[tauri::command]
fn overlay_social(engine: Eng, alert: String, title: String, sub: Option<String>, pill: Option<String>, pill_sub: Option<String>) {
    engine.overlay_social(&alert, &title, sub.as_deref().unwrap_or(""), pill.as_deref().unwrap_or(""), pill_sub.as_deref().unwrap_or(""));
}

#[tauri::command]
fn overlay_in_front() -> bool {
    windows::game_in_front()
}

/// The overlay page is alive (sent every few seconds while it's shown).
#[tauri::command]
fn overlay_ping() {
    windows::overlay_ping();
}

/// A line for Bastion's log from the overlay: what it showed or skipped.
#[tauri::command]
fn overlay_note(text: String) {
    let t: String = text.chars().filter(|c| !c.is_control()).take(200).collect();
    pi_core::applog::info(&format!("Overlay: {t}"));
}

/// Why the overlay hotkey isn't working, if it isn't.
#[tauri::command]
fn overlay_hotkey_problem() -> Option<String> {
    windows::overlay_hotkey_problem()
}


/// Report a bug opens in its own window (or comes to the front if it's open).
/// Interface zoom for every Bastion window except the overlay, the ring dock
/// and the start-up screen (Settings › Appearance › Size). 1.0 = 100%. The
/// dock sizes its window from its own page; zooming it would clip it.
#[tauri::command]
async fn set_ui_zoom(app: tauri::AppHandle, zoom: f64) -> Res<()> {
    use tauri::Manager;
    let z = if zoom.is_finite() { zoom.clamp(0.7, 1.6) } else { 1.0 };
    for (label, w) in app.webview_windows() {
        if label == windows::OVERLAY || label == windows::DOCK || label == rsscan::PICK || label == "splash" {
            continue;
        }
        let _ = w.set_zoom(z);
    }
    Ok(())
}

#[tauri::command]
async fn open_report_window(app: tauri::AppHandle) -> Res<()> {
    windows::open_report(&app)
}



#[tauri::command]
async fn show_main(app: tauri::AppHandle) {
    windows::show_main(&app)
}

#[tauri::command]
async fn setup_schema(engine: Eng<'_>) -> Res<pi_core::schema::ExtractReport> {
    engine.setup_schema().await.map_err(err)
}

#[tauri::command]
fn enable_game_telemetry(engine: Eng) -> Vec<String> {
    engine.enable_game_telemetry()
}

#[tauri::command]
async fn get_kills(engine: Eng<'_>, channel: Option<String>) -> Res<Vec<pi_core::events::KillRecord>> {
    Ok(engine.kills_of(channel.as_deref()))
}

#[tauri::command]
fn clear_kills(engine: Eng) -> Res<()> {
    engine.clear_kills().map_err(err)
}

#[tauri::command]
async fn get_transactions(engine: Eng<'_>, channel: Option<String>) -> Res<Vec<pi_core::events::Transaction>> {
    Ok(engine.transactions_of(channel.as_deref()))
}

/// Which install to follow: "auto" (the one being played) or "LIVE", "PTU", …
#[tauri::command]
async fn switch_account(engine: Eng<'_>, name: String) -> Res<()> {
    let engine = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || engine.switch_account(&name)).await.map_err(err)?.map_err(err)
}

#[tauri::command]
async fn set_channel_mode(engine: Eng<'_>, mode: String) -> Res<String> {
    let engine = engine.inner().clone();
    tauri::async_runtime::spawn(async move { engine.set_channel_mode(&mode) }).await.map_err(err)?.map_err(err)
}

#[tauri::command]
fn annotate_transaction(engine: Eng, id: String, note: String) -> Res<()> {
    engine.annotate_transaction(&id, &note).map_err(err)
}

#[tauri::command]
fn add_transaction(engine: Eng, delta: i64, note: String, location: String, at: Option<String>) -> Res<pi_core::events::Transaction> {
    engine.add_transaction(delta, &note, &location, at.as_deref()).map_err(err)
}

#[tauri::command]
fn set_transaction_kind(engine: Eng, id: String, kind: String) -> Res<pi_core::events::Transaction> {
    engine.set_transaction_kind(&id, &kind).map_err(err)
}

/// The amount of a mission entry made from Game.log (telemetry-off mode).
#[tauri::command]
fn set_transaction_amount(engine: Eng, id: String, delta: i64) -> Res<pi_core::events::Transaction> {
    engine.set_transaction_amount(&id, delta).map_err(err)
}

/// Telemetry-off mode, from the Bastion-wide switch.
#[tauri::command]
fn set_telemetry_paused(engine: Eng, on: bool) {
    engine.set_telemetry_paused(on);
}

#[tauri::command]
fn remove_transaction(engine: Eng, id: String) -> Res<()> {
    engine.remove_transaction(&id).map_err(err)
}

#[tauri::command]
fn clear_transactions(engine: Eng) {
    engine.clear_transactions()
}

#[tauri::command]
async fn get_fleet(engine: Eng<'_>) -> Res<Value> {
    Ok(engine.fleet())
}

#[tauri::command]
fn add_ship(engine: Eng, ship: OwnedShip) -> Res<OwnedShip> {
    engine.add_ship(ship).map_err(err)
}

#[tauri::command]
fn contracts(engine: Eng) -> Res<Value> {
    Ok(engine.contracts())
}

#[tauri::command]
fn hide_contract(engine: Eng, id: String, title: String) -> Res<()> {
    engine.hide_contract(&id, &title);
    Ok(())
}

#[tauri::command]
fn remove_ship(engine: Eng, id: String) -> Res<()> {
    engine.remove_ship(&id).map_err(err)
}

#[tauri::command]
async fn uex(engine: Eng<'_>, resource: String, params: Option<BTreeMap<String, String>>) -> Res<Value> {
    let params = params.unwrap_or_default().into_iter().collect();
    engine.uex(&resource, params).await.map_err(err)
}

/// Write panics to crash.log in the app data folder so problems can be reported.
fn install_crash_log(path: std::path::PathBuf) {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let _ = std::fs::create_dir_all(path.parent().unwrap_or(std::path::Path::new(".")));
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
            use std::io::Write;
            let _ = writeln!(
                f,
                "[{}] v{} {}\n{}\n",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0),
                env!("CARGO_PKG_VERSION"),
                info,
                std::backtrace::Backtrace::force_capture()
            );
        }
        pi_core::applog::error(&format!("CRASH: {info}"));
        default(info);
    }));
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// The app ID Windows groups taskbar buttons and pins by. The installer gives
/// Bastion's shortcuts the bundle identifier as their ID, so the app claims the
/// same one: then a relaunch after an update (started straight from the .exe)
/// joins your pinned button instead of showing up as a second app.
/// Keep in step with "identifier" in tauri.conf.json.
pub const APP_USER_MODEL_ID: &str = "com.patriotindustries.bastion";
pub const APP_NAME: &str = "Bastion";

#[cfg(windows)]
fn claim_app_id() {
    #[link(name = "shell32")]
    unsafe extern "system" {
        fn SetCurrentProcessExplicitAppUserModelID(app_id: *const u16) -> i32;
    }
    let id: Vec<u16> = APP_USER_MODEL_ID.encode_utf16().chain(std::iter::once(0)).collect();
    // SAFETY: `id` is a NUL-terminated UTF-16 string that lives for the call.
    unsafe {
        SetCurrentProcessExplicitAppUserModelID(id.as_ptr());
    }
}

async fn tokio_sleep_secs(s: u64) {
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(s));
        let _ = tx.send(());
    });
    let _ = tauri::async_runtime::spawn_blocking(move || rx.recv()).await;
}

/// Gives the generated command handler its type, so it can be wrapped.
fn handler_type<F: Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static>(f: F) -> F {
    f
}

pub fn run() {
    #[cfg(windows)]
    claim_app_id();
    tauri::Builder::default()
        .plugin(windows::global_shortcut_plugin())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                // The overlay always covers the main screen; don't remember it.
                .with_denylist(&[windows::OVERLAY])
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .manage(releases::Releases::default())
        .manage(Arc::new(auth::Auth::default()))
        .on_window_event(windows::on_window_event)
        // Saved wiki pictures, served straight from disk: piimg://localhost/<file>
        .register_asynchronous_uri_scheme_protocol("piimg", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            let name = request.uri().path().trim_start_matches('/').to_string();
            std::thread::spawn(move || {
                let found = app.try_state::<Arc<Engine>>().and_then(|e| e.saved_picture(&name));
                let resp = match found {
                    Some((bytes, mime)) => tauri::http::Response::builder()
                        .header("Content-Type", mime)
                        .header("Cache-Control", "max-age=31536000, immutable")
                        .header("Access-Control-Allow-Origin", "*")
                        .body(bytes),
                    None => tauri::http::Response::builder().status(404).body(Vec::new()),
                };
                responder.respond(resp.unwrap_or_else(|_| tauri::http::Response::new(Vec::new())));
            });
        })
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            // Bastion Admin and Bastion are one app now: bring Bastion Admin's
            // data over (once, before anything opens files here), then remove it.
            if windows::merge_admin_data(&dir) {
                pi_core::applog::info("Brought Bastion Admin's data over");
            }
            windows::remove_admin_install();
            windows::tidy_renamed_exe();
            install_crash_log(dir.join("crash.log"));
            let handle = app.handle().clone();
            let engine = Engine::new(dir, move |ev| {
                let _ = handle.emit("core", pi_core::events::to_window_json(&ev));
            })?;
            app.manage(engine.clone());
            let engine_for_splash = engine.clone();
            // Leftovers from the removed screen-scan feature.
            if let Ok(dir) = app.path().app_data_dir() {
                let _ = std::fs::remove_file(dir.join("scan-helper.ps1"));
                let _ = std::fs::remove_dir_all(dir.join("scan"));
            }
            {
                // Look for updates a little after start-up, then every 15 minutes.
                let app = app.handle().clone();
                let engine = engine.clone();
                tauri::async_runtime::spawn(async move {
                    if !releases::configured() {
                        return;
                    }
                    tokio_sleep_secs(25).await;
                    loop {
                        let s = engine.settings();
                        let v = releases::check(&app, &s.update_channel).await;
                        if v["status"] == "available" && s.update_auto_download {
                            let _ = releases::download(&app).await;
                        }
                        tokio_sleep_secs(releases::CHECK_EVERY_SECS).await;
                    }
                });
            }
            {
                // Anonymous check-in a minute after start-up, then every 6 hours
                // (unless turned off in Settings). Signed-in players are also
                // noted as seen, separately and with the sign-in.
                let engine = engine.clone();
                let app_h = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let version = app_h.package_info().version.to_string();
                    let windows = tauri::async_runtime::spawn_blocking(server::windows_name).await.unwrap_or_default();
                    tokio_sleep_secs(60).await;
                    loop {
                        let s = engine.settings();
                        if s.checkins {
                            let id = server::install_id(&engine.data_dir());
                            if let Err(e) = server::checkin(&id, &version, &s.update_channel, &windows).await {
                                pi_core::applog::info(&format!("Check-in didn't go through: {e}"));
                            }
                        }
                        let auth = app_h.state::<Arc<auth::Auth>>().inner().clone();
                        auth.restore().await;
                        auth.seen(&version).await;
                        // The Bastion team's item pictures (a short list of ids).
                        match server::item_pictures().await {
                            Ok(list) => engine.set_item_pictures(list),
                            Err(e) => pi_core::applog::info(&format!("Item pictures list didn't load: {e}")),
                        }
                        tokio_sleep_secs(server::CHECKIN_EVERY_SECS).await;
                    }
                });
            }
            tauri::async_runtime::spawn(async move {
                engine.start_services();
                engine.start_channel_watch();
                engine.start_catalog();
                engine.start_blueprints(false);
            });
            gamekeys::start(app.handle());
            // Notice (and remember) if the windows freeze.
            watchdog::check_last_run(&engine_for_splash.data_dir());
            watchdog::start(app.handle(), engine_for_splash.data_dir());
            if let Err(e) = windows::register_hotkey(app.handle()) {
                eprintln!("{e}");
            }
            if let Err(e) = windows::create_tray(app.handle()) {
                eprintln!("Tray icon unavailable: {e}");
            }
            // The app icon in the theme's colours (shortcuts in the background).
            icon::apply_everywhere(app.handle());
            // RS scanning: reads the scan window only while you scan (and it's on).
            rsscan::start(app.handle().clone());
            // Signature values for RS scans: new places from an update, a while after start.
            {
                let e = app.state::<Arc<Engine>>().inner().clone();
                tauri::async_runtime::spawn(async move {
                    tokio_sleep_secs(30).await;
                    let _ = e.rs_refresh(false).await;
                });
            }
            // The ring dock's media ring: what's playing, while the dock is open.
            media::start(app.handle().clone());
            // Streamer mode: on at start if asked, and on while streaming software runs.
            streamer::start(app.handle());
            // The overlay: opened if it's on, and shown or hidden every second
            // depending on which window is in front.
            {
                let h = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio_sleep_secs(3).await;
                    let _ = windows::sync_overlay(&h);
                    let mut n: u64 = 0;
                    loop {
                        windows::overlay_tick(&h);
                        windows::dock_tick(&h);
                        // The AFK warning checks every 5 seconds.
                        if n % 5 == 0 {
                            windows::afk_tick(&h);
                        }
                        n += 1;
                        tokio_sleep_secs(1).await;
                    }
                });
            }
            // The main window starts hidden: show the start-up screen (or the main
            // window), unless started with Windows (then it stays in the tray).
            windows::start_up(app.handle(), &engine_for_splash.settings().splash, engine_for_splash.ask_admin_mode());
            Ok(())
        })
        .invoke_handler({
            let handler = handler_type(tauri::generate_handler![
            streamer_status,
            streamer_set,
            app_version,
            picture,
            update_status,
            quit_for_update,
            finished_update,
            get_autostart,
            set_autostart,
            picture_file,
            picture_saved,
            known_thumbs,
            catalog_status,
            ship_image,
            item_image,
            refinery_jobs,
            timers_list,
            shard_history,
            ui_problem,
            problems_list,
            problems_clear,
            loadout_ship,
            loadout_parts,
            loadout_part,
            loadouts_saved,
            loadout_save,
            loadout_delete,
            shard_scan,
            timer_add,
            counters_list,
            counter_add,
            counter_act,
            counter_edit,
            timer_act,
            refinery_quotes,
            add_refinery_quote,
            remove_refinery_quote,
            add_refinery_job,
            remove_refinery_job,
            item_info,
            search_items,
            blueprints,
            blueprint_detail,
            set_blueprint_owned,
            set_blueprint_wanted,
            blueprint_import_preview,
            blueprint_import,
            blueprint_import_undo,
            blueprint_resolve,
            blueprint_history,
            blueprint_item,
            refresh_blueprints,
            scan_blueprint_logs,
            scan_death_logs,
            cargo_layouts,
            touch_layouts,
            save_touch_layouts,
            game_actions,
            trigger_game_action,
            cargo_ship,
            cargo_save_layout,
            cargo_delete_layout,
            cargo_export,
            wikelo_ships,
            wikelo,
            set_wikelo,
            set_afk,
            pictures_size,
            clear_pictures,
            pictures_plan,
            download_all_pictures,
            cancel_picture_download,
            export_diagnostics,
            bug_report_preview,
            export_bug_report,
            open_logs_folder,
            open_report_window,
            set_ui_zoom,
            list_monitors,
            set_touch_settings,
            set_touch,
            toggle_touch,
            toggle_dock,
            media_control,
            rs_table,
            rs_refresh,
            rs_match,
            rs_typed,
            rs_log,
            rs_clear_log,
            rs_scanning,
            rs_pick_start,
            rs_pick_image,
            rs_pick_read,
            rs_pick_save,
            rs_pick_cancel,
            dock_ready,
            dock_is_open,
            dock_layout,
            dock_typing,
            dock_open_in_main,
            touch_ready,
            touch_is_open,
            set_overlay,
            overlay_test,
            overlay_social,
            overlay_in_front,
            overlay_ping,
            overlay_note,
            overlay_hotkey_problem,
            show_main,
            get_inventory,
            keybinds,
            inventory_manual,
            inventory_delete,
            inventory_remove,
            set_home,
            dismiss_lost,
            resolve_patch,
            set_kill_kind,
            rename_item,
            export_renames,
            import_renames,
            check_update,
            run_update,
            get_state,
            get_raw_telemetry,
            get_settings,
            default_settings,
            set_theme,
            set_language,
            item_picture_upload,
            lookup_edits,
            lookup_edit_save,
            lookup_edit_history,
            lookup_edit_undo,
            item_picture_remove,
            set_nav,
            set_admin_mode,
            release_status,
            release_check,
            release_download,
            release_install,
            open_releases_page,
            auth_status,
            auth_sign_in,
            set_checkins,
            send_bug_report,
            my_bug_reports,
            staff_role,
            org_call,
            social_call,
            open_event_link,
            admin_call,
            admin_download_report,
            auth_cancel,
            auth_avatar,
            player_avatar,
            auth_mfa_enroll,
            auth_mfa_verify,
            auth_mfa_remove,
            profile_get,
            profile_save,
            rsi_verify,
            open_rsi_profile,
            open_kofi,
            auth_sign_out,
            auth_delete_account,
            play_time,
            set_play_estimate,
            rescan_play_time,
            set_admin_ask,
            startup_question,
            choose_mode,
            set_channel_mode,
            switch_account,
            set_splash,
            preview_splash,
            close_splash,
            splash_done,
            finish_welcome,
            app_ready,
            save_settings,
            setup_schema,
            enable_game_telemetry,
            get_kills,
            clear_kills,
            get_transactions,
            annotate_transaction,
            clear_transactions,
            add_transaction,
            set_transaction_amount,
            set_telemetry_paused,
            remove_transaction,
            set_transaction_kind,
            get_fleet,
            add_ship,
            remove_ship,
            hide_contract,
            contracts,
            uex,
        ]);
            // Each request is noted, so a freeze can say what was asked last.
            move |invoke: tauri::ipc::Invoke| {
                watchdog::note(invoke.message.command());
                handler(invoke)
            }
        })
        .build(tauri::generate_context!())
        .expect("error while running the app")
        .run(|app, event| {
            // A downloaded update installs when Bastion closes (if that's on),
            // without reopening it afterwards.
            if let tauri::RunEvent::Exit = event {
                // Show friends and org members that you've gone at once,
                // rather than "online" for the next few minutes. Sends no place;
                // the server only stores it if you share your status.
                if let Some(auth) = app.try_state::<Arc<auth::Auth>>() {
                    let auth = auth.inner().clone();
                    if auth.status().signed_in {
                        let _ = tauri::async_runtime::block_on(async move {
                            tokio::time::timeout(std::time::Duration::from_secs(2), server::social(&auth, "presence_update", serde_json::json!({ "p": { "status": "off" } }))).await
                        });
                    }
                }
                let on = app.try_state::<Arc<Engine>>().map(|e| e.settings().update_install_on_close).unwrap_or(false);
                if on && releases::ready(app) {
                    let _ = releases::install(app, false);
                }
            }
        });
}

#[cfg(test)]
mod app_id_tests {
    /// Taskbar grouping depends on these two matching: the installer gives
    /// shortcuts the bundle identifier as their app ID, and the app claims
    /// APP_USER_MODEL_ID when it starts.
    #[test]
    fn app_id_matches_bundle_identifier() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["identifier"].as_str(), Some(super::APP_USER_MODEL_ID));
        assert_eq!(conf["productName"].as_str(), Some(super::APP_NAME));
    }

    #[test]
    fn updater_config_loads_and_points_at_the_public_repo() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        // The plugin reads this at start-up; if it didn't parse, Bastion wouldn't open.
        let up: Result<tauri_plugin_updater::Config, _> = serde_json::from_value(conf["plugins"]["updater"].clone());
        assert!(up.is_ok(), "{:?}", up.err());
        assert_eq!(crate::releases::endpoint("stable"), "https://github.com/GameplayPatriot/Bastion-Companion-App/releases/latest/download/latest.json");
        assert_eq!(crate::releases::endpoint("beta"), "https://github.com/GameplayPatriot/Bastion-Companion-App/releases/download/beta-channel/latest.json");
        // Local builds don't make signed update files; only the release workflow does.
        assert!(conf["bundle"].get("createUpdaterArtifacts").is_none());
        let rel: serde_json::Value = serde_json::from_str(include_str!("../tauri.release.conf.json")).unwrap();
        assert_eq!(rel["bundle"]["createUpdaterArtifacts"], true);
    }

    #[test]
    fn brings_bastion_admin_data_over_once() {
        let root = tempfile::tempdir().unwrap();
        let admin = root.path().join("com.patriotindustries.companion");
        let here = root.path().join("com.patriotindustries.bastion");
        std::fs::create_dir_all(admin.join("channels/PTU")).unwrap();
        std::fs::write(admin.join("settings.json"), "{\"handle\":\"me\"}").unwrap();
        std::fs::write(admin.join("channels/PTU/ledger.json"), "[]").unwrap();
        std::fs::create_dir_all(&here).unwrap();
        std::fs::write(here.join("settings.json"), "{\"handle\":\"test\"}").unwrap();
        assert!(crate::windows::merge_admin_data(&here));
        assert_eq!(std::fs::read_to_string(here.join("settings.json")).unwrap(), "{\"handle\":\"me\"}");
        assert!(here.join("channels/PTU/ledger.json").exists());
        // The public test copy's data is kept aside; Bastion Admin's is left as it was.
        assert!(root.path().join("com.patriotindustries.bastion-public-test/settings.json").exists());
        assert!(admin.join("settings.json").exists());
        // Only once.
        std::fs::write(here.join("settings.json"), "{}").unwrap();
        assert!(!crate::windows::merge_admin_data(&here));
        assert_eq!(std::fs::read_to_string(here.join("settings.json")).unwrap(), "{}");
        // Someone who never had Bastion Admin: nothing to do.
        let other = tempfile::tempdir().unwrap();
        assert!(!crate::windows::merge_admin_data(&other.path().join("com.patriotindustries.bastion")));
    }
}
