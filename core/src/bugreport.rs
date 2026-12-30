//! "Make a bug report": a small zip people can drop into the Discord
//! bug-reports channel. Everything that could say who they are is taken out
//! first: their handle and other players' names (swapped for Player, Player2,
//! …), player and account numbers, the Windows user name in file paths, IP
//! and email addresses, login tokens and session numbers, the org name and
//! the UEX token. What's left is what's needed to find the bug.

use anyhow::{Context, Result};
use once_cell::sync::Lazy;
use regex::{Captures, Regex};
use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;

/// How much of Game.log goes in.
pub const GAME_LOG_LINES: usize = 3000;
/// Bastion's own logs: this many days.
pub const APP_LOG_DAYS: usize = 7;

static NAME_SOURCES: Lazy<Vec<Regex>> = Lazy::new(|| {
    [
        r"Player\s?\[(?P<n>[A-Za-z0-9_\-]{3,32})\]",
        r"Handle\[(?P<n>[A-Za-z0-9_\-]{3,32})\]",
        r"player:(?P<n>[A-Za-z0-9_\-]{3,32})\b",
        r"for '(?P<n>[A-Za-z0-9_\-]{3,32})' \[",
        r"Actor '(?P<n>[A-Za-z0-9_\-]{3,32})' \[",
        r"<Actor Death> CActor::Kill: '(?P<n>[A-Za-z0-9_\-]{3,32})'",
        r"killed by '(?P<n>[A-Za-z0-9_\-]{3,32})'",
        r" - name (?P<n>[A-Za-z0-9_\-]{3,32}) - state",
        r"channel '[^':]+ : (?P<n>[A-Za-z0-9_\-]{3,32})'",
        r"\((?P<n>[A-Za-z0-9_\-]{3,32}) → ",
        r" → (?P<n>[A-Za-z0-9_\-]{3,32}),",
        r"(?m)^(?:<[^>]+>\s+)?(?P<n>[A-Za-z0-9_\-]{3,32}) has (?:joined|left) the party",
    ]
    .iter()
    .map(|r| Regex::new(r).unwrap())
    .collect()
});
/// NPCs and things that aren't people (kept, they help find bugs).
static NOT_A_PERSON: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)^(unknown|player|npc|none|null|pu_|aimodule|kopion|vlk|.*_\d{6,}$|.*npc.*|.*ai_.*)").unwrap());
static USER_PATH: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)([A-Z]:[\\/]+Users[\\/]+)([^\\/\r\n]+)").unwrap());
static IPV4: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b").unwrap());
static EMAIL: Lazy<Regex> = Lazy::new(|| Regex::new(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}").unwrap());
static JWT: Lazy<Regex> = Lazy::new(|| Regex::new(r"[A-Za-z0-9_\-]{20,}\.[A-Za-z0-9_\-]{20,}\.[A-Za-z0-9_\-]{10,}").unwrap());
static ACCOUNT: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?i)(accountId[ :=\[]+|geid[ :=\[]+|playerGEID=|player \[|SessionId[:=]\s*"?|sessionId="|subscribing player |Time\[)([0-9a-fA-F\-]{6,})"#).unwrap()
});
/// Discord IDs are 17 to 20 digits long.
static LONG_NUMBER: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b\d{17,20}\b").unwrap());

/// Takes personal details out of log text.
pub struct Anonymizer {
    /// Lower-case name -> what it becomes.
    names: BTreeMap<String, String>,
    /// Your own numbers (player ID etc.).
    ids: Vec<String>,
    org: Option<String>,
    pub replaced: usize,
}

impl Anonymizer {
    /// `me` is your handle (becomes "Player"); `ids` your player numbers.
    pub fn new(me: Option<&str>, ids: &[String], org: Option<&str>) -> Self {
        let mut names = BTreeMap::new();
        if let Some(m) = me.map(str::trim).filter(|m| !m.is_empty()) {
            names.insert(m.to_ascii_lowercase(), "Player".to_string());
        }
        Self {
            names,
            ids: ids.iter().filter(|i| i.len() >= 6).cloned().collect(),
            org: org.map(str::trim).filter(|o| o.len() >= 3).map(str::to_string),
            replaced: 0,
        }
    }

    /// Your other accounts: "PlayerAlt1", "PlayerAlt2", …
    pub fn add_alts(&mut self, alts: &[String]) {
        for (i, a) in alts.iter().map(|a| a.trim()).filter(|a| !a.is_empty()).enumerate() {
            self.names.entry(a.to_ascii_lowercase()).or_insert_with(|| format!("PlayerAlt{}", i + 1));
        }
    }

    /// Find the people named in `text` (before cleaning it), so each gets the
    /// same stand-in everywhere: Player2, Player3, …
    pub fn learn(&mut self, text: &str) {
        for re in NAME_SOURCES.iter() {
            for c in re.captures_iter(text) {
                let n = &c["n"];
                if NOT_A_PERSON.is_match(n) {
                    continue;
                }
                let key = n.to_ascii_lowercase();
                if !self.names.contains_key(&key) {
                    let others = self.names.values().filter(|v| v.strip_prefix("Player").is_some_and(|r| r.chars().all(|c| c.is_ascii_digit()))).count();
                    let next = format!("Player{}", others + 1);
                    let next = if next == "Player1" { "Player".to_string() } else { next };
                    self.names.insert(key, next);
                }
            }
        }
    }

    pub fn clean(&mut self, text: &str) -> String {
        let mut n = 0usize;
        let mut t = USER_PATH.replace_all(text, |c: &Captures| { n += 1; format!("{}(user)", &c[1]) }).into_owned();
        t = JWT.replace_all(&t, |_: &Captures| { n += 1; "(token removed)".to_string() }).into_owned();
        t = EMAIL.replace_all(&t, |_: &Captures| { n += 1; "(email removed)".to_string() }).into_owned();
        t = IPV4
            .replace_all(&t, |c: &Captures| {
                let ok = (1..=4).all(|i| c[i].parse::<u16>().map(|v| v <= 255).unwrap_or(false))
                    && !matches!(&c[0], "127.0.0.1" | "0.0.0.0");
                if ok { n += 1; "(ip removed)".to_string() } else { c[0].to_string() }
            })
            .into_owned();
        t = ACCOUNT.replace_all(&t, |c: &Captures| { n += 1; format!("{}(removed)", &c[1]) }).into_owned();
        for id in &self.ids {
            let c = t.matches(id.as_str()).count();
            if c > 0 {
                n += c;
                t = t.replace(id.as_str(), "(id)");
            }
        }
        t = LONG_NUMBER.replace_all(&t, |_: &Captures| { n += 1; "(id)".to_string() }).into_owned();
        if let Some(org) = &self.org {
            let re = Regex::new(&format!("(?i){}", regex::escape(org))).unwrap();
            t = re.replace_all(&t, |_: &Captures| { n += 1; "(org)".to_string() }).into_owned();
        }
        // Longest names first, so "Bob" doesn't eat part of "Bobby".
        let mut names: Vec<(&String, &String)> = self.names.iter().collect();
        names.sort_by_key(|(k, _)| std::cmp::Reverse(k.len()));
        for (name, to) in names {
            let re = Regex::new(&format!(r"(?i)(^|[^A-Za-z0-9_\-]){}($|[^A-Za-z0-9_\-])", regex::escape(name))).unwrap();
            // Run twice: neighbouring matches share the character between them.
            for _ in 0..2 {
                t = re.replace_all(&t, |c: &Captures| { n += 1; format!("{}{}{}", &c[1], to, &c[2]) }).into_owned();
            }
        }
        self.replaced += n;
        t
    }
}

pub struct Inputs<'a> {
    pub data_dir: &'a Path,
    pub game_log: PathBuf,
    pub app_version: String,
    pub game_version: String,
    /// Settings with tokens and names already taken out.
    pub settings_json: serde_json::Value,
    pub what_happened: String,
    pub me: Option<String>,
    pub my_ids: Vec<String>,
    pub org: Option<String>,
    /// The names of the telemetry fields the game sent (no values).
    pub telemetry_fields: Vec<String>,
    /// Screenshots the player added (JPEG or PNG), sent as they are.
    pub screenshots: Vec<Vec<u8>>,
    /// Your other RSI accounts: taken out like your main handle.
    pub alts: Vec<String>,
}

/// At most this many screenshots, each at most this big.
pub const MAX_SHOTS: usize = 3;
pub const MAX_SHOT_BYTES: usize = 2 * 1024 * 1024;

/// The screenshots worth keeping: JPEG or PNG only, within the limits.
/// Returns (file name, bytes).
pub fn screenshot_files(shots: &[Vec<u8>]) -> Vec<(String, &[u8])> {
    shots
        .iter()
        .filter(|b| b.len() <= MAX_SHOT_BYTES)
        .filter_map(|b| {
            let ext = if b.starts_with(&[0xFF, 0xD8, 0xFF]) {
                "jpg"
            } else if b.starts_with(&[0x89, b'P', b'N', b'G']) {
                "png"
            } else {
                return None;
            };
            Some((ext, b.as_slice()))
        })
        .take(MAX_SHOTS)
        .enumerate()
        .map(|(i, (ext, b))| (format!("screenshots/screenshot-{}.{ext}", i + 1), b))
        .collect()
}

/// A zip with only the screenshots and what happened, for a report sent
/// without logs.
pub fn screenshots_zip(what: &str, shots: &[Vec<u8>]) -> Result<Vec<u8>> {
    let mut buf = std::io::Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut buf);
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        zip.start_file("report.txt", opts)?;
        zip.write_all(format!("Bastion bug report (no logs, screenshots only)\n\nWhat happened:\n{}\n", what.trim()).as_bytes())?;
        for (name, b) in screenshot_files(shots) {
            zip.start_file(name, opts)?;
            zip.write_all(b)?;
        }
        zip.finish()?;
    }
    Ok(buf.into_inner())
}

/// Overlay alerts made from telemetry, or that can be (contracts come from
/// either it or Game.log). The rest come from Game.log or Bastion itself.
const TELEMETRY_ALERTS: [&str; 10] = ["money", "armistice", "quantum", "crimestat", "shield_face", "hull_low", "master_mode", "gear_down", "contract_new", "objective"];

/// A line of Bastion's own log that was made from the game's telemetry: your
/// balance, health, ship, or an overlay alert about them. Kept on the PC.
/// Every log line built from telemetry must match here (see the test).
pub fn from_telemetry(line: &str) -> bool {
    // The text after "<date> <time> [LEVEL] ".
    let msg = line.split_once("] ").map(|(_, m)| m).unwrap_or(line);
    if ["Balance ", "New ship seen: ", "Telemetry: died", "Downed (health"].iter().any(|p| msg.starts_with(p)) {
        return true;
    }
    if let Some(o) = msg.strip_prefix("Overlay: ") {
        if o.starts_with("money under the minimum") {
            return true;
        }
        let o = o.strip_prefix("not ready, skipped ").or_else(|| o.strip_prefix("menu open, holding ")).unwrap_or(o);
        let kind = o.split([':', ' ']).next().unwrap_or("");
        return TELEMETRY_ALERTS.contains(&kind);
    }
    false
}

/// The cleaned logs, for the preview and the zip.
pub struct Cleaned {
    pub game_log: String,
    pub app_logs: Vec<(String, String)>,
    pub replaced: usize,
}

pub fn clean_logs(inputs: &Inputs) -> Cleaned {
    let game = crate::diagnostics::tail_lines(&inputs.game_log, GAME_LOG_LINES).unwrap_or_else(|e| format!("(Couldn't read Game.log: {e})"));
    let mut logs: Vec<PathBuf> = std::fs::read_dir(inputs.data_dir.join("logs"))
        .map(|r| r.flatten().map(|e| e.path()).collect())
        .unwrap_or_default();
    logs.retain(|p| p.file_name().map(|f| f.to_string_lossy().starts_with("app-")).unwrap_or(false));
    logs.sort();
    let logs: Vec<PathBuf> = logs.into_iter().rev().take(APP_LOG_DAYS).collect();
    // The "waiting for the game" lines repeat every few seconds: keep one of each run.
    let app: Vec<(String, String)> = logs
        .iter()
        .filter_map(|p| {
            let text = std::fs::read_to_string(p).ok()?;
            let mut out: Vec<String> = Vec::new();
            let (mut waiting, mut skipped, mut tele) = (false, 0usize, 0usize);
            for line in text.lines() {
                // CIG's Developer Terms keep telemetry on the player's PC: lines
                // made from it (balances, ship alerts…) never go in a report.
                if from_telemetry(line) {
                    tele += 1;
                    continue;
                }
                let w = line.contains(" is Waiting: ");
                if w && waiting {
                    skipped += 1;
                    continue;
                }
                if skipped > 0 {
                    out.push(format!("    (… {skipped} more lines of waiting for the game …)"));
                    skipped = 0;
                }
                waiting = w;
                out.push(line.to_string());
            }
            if skipped > 0 {
                out.push(format!("    (… {skipped} more lines of waiting for the game …)"));
            }
            if tele > 0 {
                out.push(format!("    ({tele} {} made from the game's telemetry left out: it stays on the player's PC)", if tele == 1 { "line" } else { "lines" }));
            }
            Some((p.file_name()?.to_string_lossy().to_string(), out.join("\n")))
        })
        .collect();
    let mut a = Anonymizer::new(inputs.me.as_deref(), &inputs.my_ids, inputs.org.as_deref());
    a.add_alts(&inputs.alts);
    a.learn(&game);
    for (_, t) in &app {
        a.learn(t);
    }
    let game_log = a.clean(&game);
    let app_logs = app.into_iter().map(|(n, t)| (n, a.clean(&t))).collect();
    Cleaned { game_log, app_logs, replaced: a.replaced }
}

/// Write the zip to `out`.
pub fn export(inputs: &Inputs, out: &Path) -> Result<PathBuf> {
    if let Some(parent) = out.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let c = clean_logs(inputs);
    let file = std::fs::File::create(out).with_context(|| format!("Can't create {}", out.display()))?;
    let mut zip = zip::ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut add = |name: &str, bytes: &[u8]| -> Result<()> {
        zip.start_file(name, opts)?;
        zip.write_all(bytes)?;
        Ok(())
    };
    let mut a = Anonymizer::new(inputs.me.as_deref(), &inputs.my_ids, inputs.org.as_deref());
    a.add_alts(&inputs.alts);
    let what = a.clean(inputs.what_happened.trim());
    let info = format!(
        "Bastion bug report\n\
         Made: {}\n\
         Bastion: {}\n\
         Game: {}\n\
         Windows/OS: {} {}\n\
         Names and numbers taken out: {}\n\n\
         What happened:\n{}\n\n{}",
        chrono::Local::now().format("%Y-%m-%d %H:%M %z"),
        inputs.app_version,
        if inputs.game_version.is_empty() { "unknown" } else { &inputs.game_version },
        std::env::consts::OS,
        std::env::consts::ARCH,
        c.replaced,
        if what.is_empty() { "(not filled in)" } else { &what },
        a.clean(&crate::problems::summary()),
    );
    add("report.txt", info.as_bytes())?;
    add("settings.json", serde_json::to_string_pretty(&inputs.settings_json)?.as_bytes())?;
    if !inputs.telemetry_fields.is_empty() {
        let text = format!("Telemetry fields the game sent (names only, no values):\n\n{}\n", inputs.telemetry_fields.join("\n"));
        add("telemetry fields.txt", text.as_bytes())?;
    }
    add(&format!("Game.log (last {GAME_LOG_LINES} lines).txt"), c.game_log.as_bytes())?;
    // The RS signature values Bastion knows (from the Star Citizen Wiki), so a
    // "No match" can be checked: names and numbers only.
    let rs: crate::rs::Table = std::fs::read(inputs.data_dir.join("rs_signatures.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    if !rs.sigs.is_empty() {
        let mut lines: Vec<String> = rs.sigs.iter().map(|s| format!("{:>7}  {} ({})", s.signature, s.name, s.kind)).collect();
        lines.sort();
        add("RS signatures.txt", format!("RS signature values Bastion knows ({}), one rock each:\n\n{}\n", lines.len(), lines.join("\n")).as_bytes())?;
    }
    // Frames the RS scanner couldn't read cleanly: only the scan window the
    // player picked (the signature number), with what each read as.
    // Sent only with the logs.
    if let Ok(rd) = std::fs::read_dir(inputs.data_dir.join("rs_frames")).map_err(|_| ()).and_then(|r| if c.app_logs.is_empty() { Err(()) } else { Ok(r) }) {
        let mut files: Vec<PathBuf> = rd.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "png" || x == "txt")).collect();
        files.sort();
        for f in files.into_iter().take(8) {
            if let (Some(name), Ok(b)) = (f.file_name().and_then(|n| n.to_str()), std::fs::read(&f)) {
                if b.len() < 2_000_000 {
                    add(&format!("RS frames/{name}"), &b)?;
                }
            }
        }
    }
    for (name, text) in &c.app_logs {
        add(&format!("bastion-log/{name}"), text.as_bytes())?;
    }
    for (name, b) in screenshot_files(&inputs.screenshots) {
        add(&name, b)?;
    }
    zip.finish()?;
    Ok(out.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_out_party_members_names() {
        let log = "<2026-12-30T19:33:40.041Z> [Notice] <SHUDEvent_OnNotification> Added notification \"New Member Joined\n<2026-12-30T19:33:40.041Z> Avidicus has joined the party.: \" [94] to queue.\n";
        let mut a = Anonymizer::new(Some("GameplayPatriot"), &[], None);
        a.learn(log);
        let out = a.clean(log);
        assert!(!out.contains("Avidicus"), "{out}");
        assert!(out.contains("Player2 has joined the party"), "{out}");
    }

    #[test]
    fn takes_out_names_numbers_paths_and_addresses() {
        let log = "\
<2026-12-15T15:50:52.538Z> Character: createdAt 1 - updatedAt 2 - geid 204727352568 - accountId 5117576 - name GameplayPatriot - state STATE_CURRENT
<2026-12-15T15:50:53.032Z> [CIG-net] User Login Success - Handle[GameplayPatriot] - Time[171780640]
<2026-12-15T15:51:43.439Z> <Join PU> address[136.107.206.206] port[64352] shard[pub_use1b_13165946_490]
<2026-12-15T15:51:44.000Z> Loading C:\\Users\\Jacob\\AppData\\Local\\thing and C:/Users/Jacob/Saved
<2026-12-15T15:52:20.225Z> <RequestLocationInventory> Player[GameplayPatriot] requested inventory for Location[RR_ARC_LEO]
<2026-12-15T15:53:00.000Z> <Actor Death> CActor::Kill: 'SomeOtherGuy' [200000000002] in zone 'x' killed by 'GameplayPatriot' [204727352568]
<2026-12-15T15:53:01.000Z> <Actor Death> CActor::Kill: 'PU_Human_Enemy_GroundCombat_NPC_Pyro_123456789' [1] killed by 'SomeOtherGuy' [2]
<2026-12-15T15:58:59.379Z> Added notification \"You have joined channel 'RSI Meteor : GameplayPatriot'.
<2026-12-15T15:59:00.000Z> mail me at someone@example.com, token abcdefghijklmnopqrstuvwxyz.abcdefghijklmnopqrstuvwxyz.abcdefghijkl, discord 123456789012345678
<2026-12-15T15:59:01.000Z> Game version 4.10.201.48085 from Patriot Industries HQ";
        let mut a = Anonymizer::new(Some("GameplayPatriot"), &["204727352568".into()], Some("Patriot Industries"));
        a.add_alts(&["SecondPilot".into()]);
        assert_eq!(a.clean("Login Success Handle[SecondPilot]"), "Login Success Handle[PlayerAlt1]");
        a.learn(log);
        let out = a.clean(log);
        for gone in ["GameplayPatriot", "gameplaypatriot", "204727352568", "5117576", "136.107.206.206", "Jacob", "SomeOtherGuy", "someone@example.com", "abcdefghijklmnopqrstuvwxyz.", "123456789012345678", "Patriot Industries", "171780640"] {
            assert!(!out.contains(gone), "{gone} is still in:\n{out}");
        }
        assert!(out.contains("Player[Player]"), "{out}");
        assert!(out.contains("'Player2'"), "other players get their own stand-in: {out}");
        assert!(out.contains("PU_Human_Enemy_GroundCombat_NPC_Pyro"), "NPCs are kept: {out}");
        assert!(out.contains("C:\\Users\\(user)\\AppData") && out.contains("C:/Users/(user)/Saved"), "{out}");
        assert!(out.contains("4.10.201.48085"), "version numbers aren't IP addresses: {out}");
        assert!(out.contains("Location[RR_ARC_LEO]"), "places are kept: {out}");
        assert!(a.replaced >= 12);
    }

    #[test]
    fn zip_has_the_report_logs_and_settings() {
        let data = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(data.path().join("logs")).unwrap();
        std::fs::write(
            data.path().join("logs").join("app-2026-12-15.log"),
            "2026-12-15 09:00:00.000 [INFO] telemetry is Waiting: Retrying…\n2026-12-15 09:00:10.000 [INFO] telemetry is Waiting: Retrying…\n2026-12-15 09:53:41.009 [INFO] Combat: death (Unknown → GameplayPatriot, gamelog)\n",
        )
        .unwrap();
        let game = data.path().join("Game.log");
        std::fs::write(&game, "<t> Player[GameplayPatriot] did a thing\n").unwrap();
        let out = data.path().join("out").join("report.zip");
        let inputs = Inputs {
            data_dir: data.path(),
            game_log: game,
            app_version: "0.3.9".into(),
            game_version: "4.10.2".into(),
            settings_json: serde_json::json!({"theme": "teal"}),
            telemetry_fields: vec!["actor.state.crimeStat".into()],
            screenshots: vec![vec![0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3], b"not an image".to_vec()],
            alts: vec!["SecondPilot".into()],
            what_happened: "GameplayPatriot's repair didn't show".into(),
            me: Some("GameplayPatriot".into()),
            my_ids: vec![],
            org: None,
        };
        export(&inputs, &out).unwrap();
        let mut z = zip::ZipArchive::new(std::fs::File::open(&out).unwrap()).unwrap();
        let mut all = String::new();
        for i in 0..z.len() {
            let mut f = z.by_index(i).unwrap();
            all.push_str(f.name());
            all.push('\n');
            if f.name().starts_with("screenshots/") {
                continue; // pictures, not text
            }
            std::io::Read::read_to_string(&mut f, &mut all).unwrap();
        }
        assert!(all.contains("report.txt") && all.contains("bastion-log/app-2026-12-15.log") && all.contains("Game.log (last 3000 lines).txt"));
        // The JPEG screenshot goes in; the file that isn't a picture doesn't.
        assert!(all.contains("screenshots/screenshot-1.jpg") && !all.contains("screenshot-2"));
        assert!(!all.contains("GameplayPatriot"), "{all}");
        assert!(all.contains("Player's repair didn't show"));
        assert_eq!(all.matches("is Waiting").count(), 1, "repeats are dropped");
    }
}

#[cfg(test)]
mod telemetry_lines {
    use super::from_telemetry;

    #[test]
    fn telemetry_lines_stay_on_the_pc() {
        // Every app-log line Bastion builds from telemetry (engine.rs emit(),
        // the Downed and died lines, and the overlay's notes for its telemetry alerts).
        for l in [
            "2026-12-20 22:07:22.209 [INFO] Balance -10 → 1542544 at Nyx System › Nyx › Station Bought a drink",
            "2026-12-20 22:07:22.209 [INFO] New ship seen: Drake Clipper",
            "2026-12-20 22:07:22.209 [INFO] Telemetry: died (guessed ship)",
            "2026-12-20 22:07:22.209 [INFO] Downed (health just before: 12%)",
            "2026-12-20 22:39:29.988 [INFO] Overlay: shield_face: A shield face is down",
            "2026-12-21 15:38:14.704 [INFO] Overlay: quantum: Quantum jump arrived (overlay hidden)",
            "2026-12-21 15:38:14.704 [INFO] Overlay: money: +5,000 aUEC",
            "2026-12-21 15:38:14.704 [INFO] Overlay: money is off, skipped: +5,000 aUEC",
            "2026-12-21 15:38:14.704 [INFO] Overlay: money under the minimum, skipped: 10",
            "2026-12-21 15:38:14.704 [INFO] Overlay: menu open, holding hull_low: Hull 20%",
            "2026-12-21 15:38:14.704 [INFO] Overlay: not ready, skipped crimestat: CrimeStat is now 2",
            "2026-12-21 15:38:14.704 [INFO] Overlay: armistice: Entered Armistice",
            "2026-12-21 15:38:14.704 [INFO] Overlay: master_mode: SCM mode",
            "2026-12-21 15:38:14.704 [INFO] Overlay: objective: Objective 1 of 2 done",
            "2026-12-21 15:38:14.704 [INFO] Overlay: contract_new: Remove Hostile Forces",
        ] {
            assert!(from_telemetry(l), "{l}");
        }
        // Game.log and Bastion's own lines stay: they're what makes a report useful.
        for l in [
            "2026-12-20 22:07:22.209 [INFO] Contract accepted: Cargo delivery",
            "2026-12-20 22:07:22.209 [INFO] Blueprint received: Something",
            "2026-12-20 22:07:22.209 [INFO] Overlay: blueprint: Blueprint received: Something",
            "2026-12-20 22:07:22.209 [INFO] Overlay: kills: You were killed",
            "2026-12-20 22:07:22.209 [INFO] Overlay on",
            "2026-12-20 22:07:22.209 [INFO] Combat: death (A → B, gamelog)",
            "2026-12-20 22:07:22.209 [INFO] telemetry is Connected: streaming",
            "2026-12-20 22:07:22.209 [INFO] Transaction added by hand: +500",
        ] {
            assert!(!from_telemetry(l), "{l}");
        }
    }

    #[test]
    fn reports_leave_them_out() {
        let data = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(data.path().join("logs")).unwrap();
        std::fs::write(
            data.path().join("logs").join("app-2026-12-22.log"),
            "2026-12-22 10:00:00.000 [INFO] Balance -10 → 1542544 at Levski Bought a drink\n2026-12-22 10:00:01.000 [INFO] Contract accepted: Cargo delivery\n",
        )
        .unwrap();
        let inputs = super::Inputs {
            data_dir: data.path(),
            game_log: data.path().join("Game.log"),
            app_version: "0.4.3".into(),
            game_version: "5.0".into(),
            settings_json: serde_json::json!({}),
            telemetry_fields: vec![],
            screenshots: vec![],
            alts: vec![],
            what_happened: String::new(),
            me: None,
            my_ids: vec![],
            org: None,
        };
        let c = super::clean_logs(&inputs);
        let t = &c.app_logs[0].1;
        assert!(!t.contains("1542544") && !t.contains("Levski"), "{t}");
        assert!(t.contains("Contract accepted") && t.contains("1 line made from the game's telemetry left out"), "{t}");
    }
}

#[cfg(test)]
mod real_logs {
    /// Runs only when given real logs: BASTION_REAL_GAMELOG and BASTION_REAL_APPLOG.
    #[test]
    fn real_logs_come_out_clean() {
        let (Ok(g), Ok(a)) = (std::env::var("BASTION_REAL_GAMELOG"), std::env::var("BASTION_REAL_APPLOG")) else { return };
        let data = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(data.path().join("logs")).unwrap();
        std::fs::copy(&a, data.path().join("logs").join("app-2026-12-15.log")).unwrap();
        let inputs = super::Inputs {
            data_dir: data.path(),
            game_log: g.into(),
            app_version: "0.3.9".into(),
            game_version: "4.10.2".into(),
            settings_json: serde_json::json!({}),
            telemetry_fields: vec![],
            screenshots: vec![],
            alts: vec![],
            what_happened: String::new(),
            me: Some("GameplayPatriot".into()),
            my_ids: vec!["204727352568".into()],
            org: Some("Patriot Industries".into()),
        };
        let c = super::clean_logs(&inputs);
        let all = format!("{}\n{}", c.game_log, c.app_logs.iter().map(|(_, t)| t.as_str()).collect::<Vec<_>>().join("\n"));
        std::fs::write(std::env::temp_dir().join("bastion-cleaned.txt"), &all).unwrap();
        for gone in ["GameplayPatriot", "204727352568", "5117576", "136.107.206.206"] {
            assert!(!all.to_ascii_lowercase().contains(&gone.to_ascii_lowercase()), "{gone} left in");
        }
        eprintln!("replaced {}", c.replaced);
    }
    #[test]
    fn screenshots_go_in_their_own_folder() {
        let jpg = vec![0xFF, 0xD8, 0xFF, 0xE0, 9];
        let png = b"\x89PNG\r\n".to_vec();
        let shots = vec![jpg.clone(), b"GIF89a".to_vec(), png, jpg.clone(), jpg.clone(), vec![0xFF, 0xD8, 0xFF]];
        let files = super::screenshot_files(&shots);
        // Only JPEG and PNG, and three at most.
        let names: Vec<_> = files.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, ["screenshots/screenshot-1.jpg", "screenshots/screenshot-2.png", "screenshots/screenshot-3.jpg"]);
        let too_big = vec![0xFFu8; super::MAX_SHOT_BYTES + 1];
        assert!(super::screenshot_files(&[too_big]).is_empty());
        let z = super::screenshots_zip("It broke", &shots).unwrap();
        let mut a = zip::ZipArchive::new(std::io::Cursor::new(z)).unwrap();
        let mut names: Vec<String> = (0..a.len()).map(|i| a.by_index(i).unwrap().name().to_string()).collect();
        names.sort();
        assert_eq!(names, ["report.txt", "screenshots/screenshot-1.jpg", "screenshots/screenshot-2.png", "screenshots/screenshot-3.jpg"]);
    }
}
