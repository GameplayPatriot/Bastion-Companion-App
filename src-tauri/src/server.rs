//! Bastion's server, beyond sign-in: anonymous check-ins, sending bug reports,
//! the status of reports you sent, and the admin dashboard.
//!
//! Check-ins send a random install ID (made on this PC, not tied to anything),
//! the Bastion version, the update channel and the Windows version. Nothing
//! else. They can be turned off in Settings. They are sent without the
//! sign-in, so the server can't tie them to an account.

use crate::auth::{Auth, SUPABASE_KEY, SUPABASE_URL};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// How often a running Bastion checks in (the server counts each install once a day).
pub const CHECKIN_EVERY_SECS: u64 = 6 * 3600;
/// Biggest zip the server takes.
pub const MAX_ZIP: usize = 8 * 1024 * 1024;

fn http(timeout: u64) -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout))
        .user_agent(concat!("Bastion/", env!("CARGO_PKG_VERSION")))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

fn random_hex(bytes: usize) -> String {
    let mut b = vec![0u8; bytes];
    let _ = getrandom::fill(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// A random version-4 UUID.
fn new_uuid() -> String {
    let mut b = [0u8; 16];
    let _ = getrandom::fill(&mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

fn is_uuid(s: &str) -> bool {
    s.len() == 36
        && s.char_indices().all(|(i, c)| if matches!(i, 8 | 13 | 18 | 23) { c == '-' } else { c.is_ascii_hexdigit() })
}

/// This install's random ID, made the first time it's needed.
pub fn install_id(dir: &Path) -> String {
    let p = dir.join("install-id");
    if let Ok(s) = std::fs::read_to_string(&p) {
        let s = s.trim().to_ascii_lowercase();
        if is_uuid(&s) {
            return s;
        }
    }
    let id = new_uuid();
    let _ = std::fs::create_dir_all(dir);
    let _ = std::fs::write(&p, &id);
    id
}

/// "Windows 11 (26100)" from the output of `ver`.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn windows_label(ver_output: &str) -> String {
    // "Microsoft Windows [Version 10.0.26100.2605]"
    let build = ver_output
        .split(|c: char| !(c.is_ascii_digit() || c == '.'))
        .find(|s| s.matches('.').count() >= 2)
        .and_then(|v| v.split('.').nth(2))
        .and_then(|b| b.parse::<u32>().ok())
        .unwrap_or(0);
    match build {
        0 => "Windows".into(),
        b if b >= 22000 => format!("Windows 11 ({b})"),
        b => format!("Windows 10 ({b})"),
    }
}

#[cfg(windows)]
pub fn windows_name() -> String {
    use std::os::windows::process::CommandExt;
    std::process::Command::new("cmd")
        .args(["/C", "ver"])
        .creation_flags(0x0800_0000) // no console window
        .output()
        .map(|o| windows_label(&String::from_utf8_lossy(&o.stdout)))
        .unwrap_or_else(|_| "Windows".into())
}

#[cfg(not(windows))]
pub fn windows_name() -> String {
    "Not Windows".into()
}

fn server_words(status: u16, text: &str) -> String {
    let v: Value = serde_json::from_str(text).unwrap_or(Value::Null);
    let msg = ["error", "message", "msg"]
        .iter()
        .find_map(|k| v.get(*k).and_then(|x| x.as_str()))
        .map(str::to_string)
        .unwrap_or_else(|| text.chars().take(160).collect());
    format!("Bastion's server said no ({status}): {msg}")
}

/// Count this install as active today (no sign-in sent).
pub async fn checkin(install: &str, version: &str, channel: &str, windows: &str) -> Result<(), String> {
    let resp = http(20)
        .post(format!("{SUPABASE_URL}/rest/v1/rpc/checkin"))
        .header("apikey", SUPABASE_KEY)
        .json(&json!({ "p_install": install, "p_version": version, "p_channel": channel, "p_windows": windows }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let s = resp.status();
    if !s.is_success() {
        return Err(server_words(s.as_u16(), &resp.text().await.unwrap_or_default()));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Bug reports
// ---------------------------------------------------------------------------

/// A report this PC sent: its number and the secret to look up its status.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct SentReport {
    pub id: u64,
    pub key: String,
    pub title: String,
    pub sent_at: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub note: Option<String>,
}

fn reports_file(dir: &Path) -> PathBuf {
    dir.join("my-reports.json")
}

pub fn my_reports(dir: &Path) -> Vec<SentReport> {
    std::fs::read_to_string(reports_file(dir)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn save_reports(dir: &Path, list: &[SentReport]) {
    let _ = std::fs::create_dir_all(dir);
    if let Ok(s) = serde_json::to_string_pretty(list) {
        let _ = std::fs::write(reports_file(dir), s);
    }
}

pub struct Report<'a> {
    pub title: &'a str,
    pub details: &'a str,
    pub with_name: bool,
    pub zip: Option<Vec<u8>>,
    pub version: &'a str,
    pub channel: &'a str,
}

/// Send a report. Returns it (with its number) and remembers it on this PC.
pub async fn send_report(auth: &Auth, dir: &Path, r: Report<'_>) -> Result<SentReport, String> {
    let title: String = r.title.trim().chars().filter(|c| !c.is_control()).take(120).collect();
    if title.is_empty() {
        return Err("Say what went wrong first.".into());
    }
    let details: String = r.details.chars().take(4000).collect();
    if r.zip.as_ref().map(|z| z.len() > MAX_ZIP).unwrap_or(false) {
        return Err("The report is too big to send (8 MB at most). Save it as a file instead.".into());
    }
    let key = random_hex(32);
    let mut form = reqwest::multipart::Form::new()
        .text("title", title.clone())
        .text("details", details)
        .text("version", r.version.to_string())
        .text("channel", r.channel.to_string())
        .text("windows", windows_name())
        .text("install", install_id(dir))
        .text("key", key.clone())
        .text("with_name", if r.with_name { "1" } else { "0" });
    if let Some(z) = r.zip {
        let part = reqwest::multipart::Part::bytes(z).file_name("bastion-report.zip").mime_str("application/zip").map_err(|e| e.to_string())?;
        form = form.part("file", part);
    }
    let mut req = http(120).post(format!("{SUPABASE_URL}/functions/v1/bug-report")).header("apikey", SUPABASE_KEY);
    if r.with_name {
        let token = auth.access_token().await.map_err(|_| "Sign in to Social Tools to include your name, or turn that off.".to_string())?;
        req = req.bearer_auth(token);
    }
    let resp = req.multipart(form).send().await.map_err(|e| format!("Couldn't reach Bastion's server: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(server_words(status.as_u16(), &text));
    }
    let v: Value = serde_json::from_str(&text).map_err(|e| format!("Unexpected answer from Bastion's server: {e}"))?;
    let id = v.get("id").and_then(|x| x.as_u64()).ok_or("Bastion's server didn't give the report a number.")?;
    let sent = SentReport {
        id,
        key,
        title,
        sent_at: chrono::Utc::now().to_rfc3339(),
        status: "new".into(),
        note: if v.get("zip") == Some(&Value::Bool(false)) { Some("Sent without the zip.".into()) } else { None },
    };
    let mut list = my_reports(dir);
    list.insert(0, sent.clone());
    list.truncate(50);
    save_reports(dir, &list);
    Ok(sent)
}

/// Fill in the latest status of the reports this PC sent.
pub async fn refresh_reports(dir: &Path) -> Result<Vec<SentReport>, String> {
    let mut list = my_reports(dir);
    if list.is_empty() {
        return Ok(list);
    }
    let items: Vec<Value> = list.iter().map(|r| json!({ "id": r.id, "key": r.key })).collect();
    let resp = http(20)
        .post(format!("{SUPABASE_URL}/rest/v1/rpc/report_status"))
        .header("apikey", SUPABASE_KEY)
        .json(&json!({ "p_items": items }))
        .send()
        .await
        .map_err(|e| format!("Couldn't reach Bastion's server: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(server_words(status.as_u16(), &text));
    }
    let got: Vec<Value> = serde_json::from_str(&text).unwrap_or_default();
    apply_statuses(&mut list, &got);
    save_reports(dir, &list);
    Ok(list)
}

pub fn apply_statuses(list: &mut [SentReport], got: &[Value]) {
    for g in got {
        let Some(id) = g.get("id").and_then(|x| x.as_u64()) else { continue };
        if let Some(r) = list.iter_mut().find(|r| r.id == id) {
            if let Some(s) = g.get("status").and_then(|x| x.as_str()) {
                r.status = s.to_string();
            }
            r.note = g.get("note").and_then(|x| x.as_str()).map(str::to_string);
        }
    }
}

// ---------------------------------------------------------------------------
// The admin dashboard
// ---------------------------------------------------------------------------

/// The dashboard calls the page may make (the server checks staff and two-step).
pub const ADMIN_CALLS: [&str; 17] = [
    "admin_overview",
    "admin_flag_set",
    "admin_events",
    "admin_event_save",
    "admin_event_delete",
    "admin_flags",
    "admin_flag_done",
    "admin_orgs",
    "admin_decide_org",
    "admin_close_org",
    "admin_accounts",
    "admin_account",
    "admin_set_suspended",
    "admin_reports",
    "admin_report",
    "admin_update_report",
    "admin_log",
];

/// Org calls a player may make (the server checks membership and org admin).
pub const ORG_CALLS: [&str; 9] = [
    "my_orgs",
    "org_request_admin",
    "org_request_join",
    "org_cancel_request",
    "org_leave",
    "org_roster",
    "org_decide_join",
    "org_set_role",
    "org_remove",
];

/// Calendar, trade board, blocking and reporting calls a player may make.
pub const SOCIAL_CALLS: [&str; 44] = [
    "app_flags_get",
    "trade_mark_sold",
    "share_settings",
    "share_settings_set",
    "presence_update",
    "fleet_update",
    "stats_update",
    "org_crew",
    "org_fleet",
    "org_stats",
    "member_profile",
    "friend_request",
    "friend_answer",
    "friends_list",
    "party_ask",
    "party_answer",
    "party_cancel",
    "party_list",
    "party_list_v2",
    "party_say",
    "org_directory",
    "org_listing",
    "org_listing_set",
    "events_list",
    "event_rsvp",
    "org_event_save",
    "org_event_delete",
    "trade_list",
    "trade_mine",
    "trade_post",
    "trade_close",
    "trade_open_chat",
    "trade_chats_list",
    "trade_messages_list",
    "trade_send",
    "block_player",
    "my_blocks",
    "flag_submit",
    "my_orgs",
    "org_roster",
    "org_request_join",
    "refinery_share",
    "refinery_unshare",
    "refinery_shared_list",
];

pub async fn social(auth: &Auth, name: &str, args: Value) -> Result<Value, String> {
    if !SOCIAL_CALLS.contains(&name) {
        return Err("Unknown action".into());
    }
    let args = if args.is_object() { args } else { json!({}) };
    // Star Citizen events show without an account.
    let st = auth.status();
    if (name == "events_list" || name == "refinery_shared_list") && (!st.signed_in || st.needs_code) {
        return public_rpc(name, args).await;
    }
    // Bastion-wide switches: the same for everyone, signed in or not.
    if name == "app_flags_get" {
        return public_rpc(name, json!({})).await;
    }
    auth.rpc(name, args).await
}

/// A server function anyone may call (no sign-in sent).
async fn public_rpc(name: &str, args: Value) -> Result<Value, String> {
    let resp = http(20)
        .post(format!("{SUPABASE_URL}/rest/v1/rpc/{name}"))
        .header("apikey", SUPABASE_KEY)
        .json(&args)
        .send()
        .await
        .map_err(|e| format!("Couldn't reach Bastion's server: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(server_words(status.as_u16(), &text));
    }
    if text.trim().is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_str(&text).map_err(|e| format!("Unexpected answer from Bastion's server: {e}"))
}

pub async fn org(auth: &Auth, name: &str, args: Value) -> Result<Value, String> {
    if !ORG_CALLS.contains(&name) {
        return Err("Unknown org action".into());
    }
    let args = if args.is_object() { args } else { json!({}) };
    auth.rpc(name, args).await
}

/// Your staff role ("owner" or "admin"), or None.
pub async fn staff_role(auth: &Auth) -> Result<Option<String>, String> {
    let st = auth.status();
    if !st.signed_in {
        return Ok(None);
    }
    let v = auth.rpc("staff_role", json!({})).await?;
    Ok(v.as_str().map(str::to_string))
}

pub async fn admin(auth: &Auth, name: &str, args: Value) -> Result<Value, String> {
    if !ADMIN_CALLS.contains(&name) {
        return Err("Unknown admin action".into());
    }
    if auth.status().level.as_deref() != Some("aal2") {
        return Err("Enter your two-step code to open the admin dashboard.".into());
    }
    let args = if args.is_object() { args } else { json!({}) };
    auth.rpc(name, args).await
}

/// The Bastion team's item pictures: item id → picture address (with its
/// version, so a replaced picture is fetched anew). Public, no sign-in.
pub async fn item_pictures() -> Result<std::collections::HashMap<String, String>, String> {
    let v = public_rpc("item_pictures_list", json!({})).await?;
    let mut out = std::collections::HashMap::new();
    if let Some(m) = v.as_object() {
        for (id, ver) in m {
            if pi_core::names::is_uuid(id) {
                out.insert(id.to_ascii_lowercase(), picture_url(id, ver.as_i64().unwrap_or(1)));
            }
        }
    }
    Ok(out)
}

/// Lookup edits (the Bastion team's changes to ship and item pages): page
/// key → its data. Public, no sign-in.
pub async fn lookup_edits() -> Result<Value, String> {
    public_rpc("lookup_edits_list", json!({})).await
}

/// Staff: save, list or undo Lookup edits. Needs two-step.
pub async fn lookup_edit(auth: &Auth, name: &str, args: Value) -> Result<Value, String> {
    if !["lookup_edit_set", "lookup_edit_history", "lookup_edit_undo"].contains(&name) {
        return Err("Unknown Lookup action".into());
    }
    if auth.status().level.as_deref() != Some("aal2") {
        return Err("Enter your two-step code first (Social Tools sign-in).".into());
    }
    auth.rpc(name, args).await
}

fn picture_url(id: &str, version: i64) -> String {
    format!("{}{}.webp?v={version}", pi_core::images::ITEM_PICTURES, id.to_ascii_lowercase())
}

/// Staff: upload a picture for an item (WebP, at most 2 MB) and record it.
/// Returns its picture address.
pub async fn item_picture_upload(auth: &Auth, uuid: &str, name: &str, webp: Vec<u8>) -> Result<String, String> {
    let id = uuid.trim().to_ascii_lowercase();
    if !pi_core::names::is_uuid(&id) {
        return Err("This item has no game id, so a picture can't be added for it.".into());
    }
    if auth.status().level.as_deref() != Some("aal2") {
        return Err("Enter your two-step code first (Social Tools sign-in).".into());
    }
    if webp.len() > 2 * 1024 * 1024 {
        return Err("That picture is over 2 MB even after shrinking. Try a smaller one.".into());
    }
    if webp.len() < 12 || &webp[0..4] != b"RIFF" || &webp[8..12] != b"WEBP" {
        return Err("That isn't a picture Bastion can use.".into());
    }
    let token = auth.access_token().await?;
    let resp = http(60)
        .post(format!("{SUPABASE_URL}/storage/v1/object/item-images/{id}.webp"))
        .header("apikey", SUPABASE_KEY)
        .bearer_auth(&token)
        .header("x-upsert", "true")
        .header("content-type", "image/webp")
        .header("cache-control", "max-age=31536000")
        .body(webp)
        .send()
        .await
        .map_err(|e| format!("Couldn't reach Bastion's server: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(server_words(status.as_u16(), &text));
    }
    let ver = auth.rpc("item_picture_set", json!({ "p_uuid": id, "p_name": name.chars().take(120).collect::<String>() })).await?;
    Ok(picture_url(&id, ver.as_i64().unwrap_or(1)))
}

/// Staff: take an item's picture away (the record, then the file).
pub async fn item_picture_remove(auth: &Auth, uuid: &str) -> Result<(), String> {
    let id = uuid.trim().to_ascii_lowercase();
    if !pi_core::names::is_uuid(&id) {
        return Err("That isn't an item id.".into());
    }
    if auth.status().level.as_deref() != Some("aal2") {
        return Err("Enter your two-step code first (Social Tools sign-in).".into());
    }
    auth.rpc("item_picture_remove", json!({ "p_uuid": id })).await?;
    let token = auth.access_token().await?;
    let _ = http(30)
        .delete(format!("{SUPABASE_URL}/storage/v1/object/item-images/{id}.webp"))
        .header("apikey", SUPABASE_KEY)
        .bearer_auth(&token)
        .send()
        .await;
    Ok(())
}

/// Download a report's zip into Downloads (never opened). Returns the path.
pub async fn download_report(auth: &Auth, id: u64, downloads: &Path) -> Result<PathBuf, String> {
    let path = admin_file_path(auth, id).await?;
    if !path.split('/').all(|p| !p.is_empty() && p != ".." && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')) {
        return Err("The server gave an odd file name.".into());
    }
    let token = auth.access_token().await?;
    let resp = http(120)
        .get(format!("{SUPABASE_URL}/storage/v1/object/authenticated/bug-reports/{path}"))
        .header("apikey", SUPABASE_KEY)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("Couldn't reach Bastion's server: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(server_words(status.as_u16(), &resp.text().await.unwrap_or_default()));
    }
    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    std::fs::create_dir_all(downloads).map_err(|e| e.to_string())?;
    let out = downloads.join(format!("Bastion-report-{id}.zip"));
    std::fs::write(&out, &bytes).map_err(|e| e.to_string())?;
    Ok(out)
}

async fn admin_file_path(auth: &Auth, id: u64) -> Result<String, String> {
    if auth.status().level.as_deref() != Some("aal2") {
        return Err("Enter your two-step code first.".into());
    }
    let v = auth.rpc("admin_report_file", json!({ "p_id": id })).await?;
    v.as_str().map(str::to_string).ok_or_else(|| "That report has no zip.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn install_id_is_made_once_and_kept() {
        let d = tempfile::tempdir().unwrap();
        let a = install_id(d.path());
        assert!(is_uuid(&a), "{a}");
        assert_eq!(a.as_bytes()[14], b'4');
        assert_eq!(install_id(d.path()), a);
        std::fs::write(d.path().join("install-id"), "rubbish").unwrap();
        let b = install_id(d.path());
        assert!(is_uuid(&b) && b != a);
    }

    #[test]
    fn reads_the_windows_version() {
        assert_eq!(windows_label("\r\nMicrosoft Windows [Version 10.0.26100.2605]\r\n"), "Windows 11 (26100)");
        assert_eq!(windows_label("Microsoft Windows [Version 10.0.19045.5247]"), "Windows 10 (19045)");
        assert_eq!(windows_label(""), "Windows");
    }

    #[test]
    fn statuses_land_on_the_right_reports() {
        let r = |id| SentReport { id, key: "k".into(), title: "t".into(), sent_at: "s".into(), status: "new".into(), note: None };
        let mut list = vec![r(1001), r(1002)];
        apply_statuses(&mut list, &[json!({ "id": 1002, "status": "fixed", "note": "Fixed in beta.6" }), json!({ "id": 9 })]);
        assert_eq!(list[0].status, "new");
        assert_eq!(list[1].status, "fixed");
        assert_eq!(list[1].note.as_deref(), Some("Fixed in beta.6"));
    }

    #[test]
    fn sent_reports_round_trip() {
        let d = tempfile::tempdir().unwrap();
        assert!(my_reports(d.path()).is_empty());
        let r = SentReport { id: 1001, key: random_hex(32), title: "x".into(), sent_at: "now".into(), status: "new".into(), note: None };
        save_reports(d.path(), &[r.clone()]);
        assert_eq!(my_reports(d.path()), vec![r]);
    }

    #[test]
    fn only_dashboard_calls_are_allowed() {
        assert!(ADMIN_CALLS.iter().all(|c| c.starts_with("admin_")));
        assert!(!ADMIN_CALLS.contains(&"admin_report_file"));
        assert!(ORG_CALLS.iter().all(|c| c.starts_with("org_") || *c == "my_orgs"));
        assert!(!ORG_CALLS.iter().any(|c| c.starts_with("admin_")));
        assert!(!SOCIAL_CALLS.iter().any(|c| c.starts_with("admin_") || c.contains("tidy") || c.contains("json") || c.contains("check")));
    }
}
