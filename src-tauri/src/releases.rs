//! Updates from GitHub releases (0.3.0 and later), for everyone.
//!
//! A release workflow (.github/workflows/release.yml) builds Setup.exe on a
//! version tag, signs it with the update key (a GitHub secret) and publishes
//! it with a `latest.json` to this repo's Releases. Here Bastion reads that
//! file, downloads the new Setup.exe in the background, checks its signature
//! against the public key in `updater-pubkey.txt`, and installs it when asked
//! (Restart to update) or when Bastion closes. With no public key in that
//! file, updates are simply off ("not set up in this build").

use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

/// The repo the installers and latest.json are published to (its Releases).
pub const REPO: &str = "GameplayPatriot/Bastion-Companion-App";
/// The update key's public half (from `cargo tauri signer generate`).
const PUBKEY: &str = include_str!("../updater-pubkey.txt");
/// How often to look for a new version.
pub const CHECK_EVERY_SECS: u64 = 6 * 60 * 60;

pub fn configured() -> bool {
    !PUBKEY.trim().is_empty()
}

/// Stable reads the release marked Latest; beta reads a fixed "beta-channel"
/// release that the workflow refreshes on every release, stable or beta.
pub fn endpoint(channel: &str) -> String {
    if channel == "beta" {
        format!("https://github.com/{REPO}/releases/download/beta-channel/latest.json")
    } else {
        format!("https://github.com/{REPO}/releases/latest/download/latest.json")
    }
}

#[derive(Default)]
struct Inner {
    /// off | idle | checking | current | available | downloading | ready | installing | error
    status: &'static str,
    version: Option<String>,
    notes: Option<String>,
    progress: Option<f64>,
    error: Option<String>,
    checked_at: Option<i64>,
    update: Option<Update>,
    bytes: Option<Vec<u8>>,
}

#[derive(Default)]
pub struct Releases(Mutex<Inner>);

fn state(app: &AppHandle) -> tauri::State<'_, Releases> {
    app.state::<Releases>()
}

/// What the Updates card and banner show.
pub fn snapshot(app: &AppHandle) -> Value {
    let s = state(app);
    let i = s.0.lock().unwrap();
    json!({
        "configured": configured(),
        "status": if configured() { if i.status.is_empty() { "idle" } else { i.status } } else { "off" },
        "current": app.package_info().version.to_string(),
        "version": i.version,
        "notes": i.notes,
        "progress": i.progress,
        "error": i.error,
        "checked_at": i.checked_at,
        "repo": REPO,
    })
}

fn set(app: &AppHandle, f: impl FnOnce(&mut Inner)) {
    {
        let s = state(app);
        let mut i = s.0.lock().unwrap();
        f(&mut i);
    }
    let _ = app.emit("release", snapshot(app));
}

/// Look for a newer version on the given channel.
pub async fn check(app: &AppHandle, channel: &str) -> Value {
    if !configured() {
        return snapshot(app);
    }
    {
        let s = state(app);
        let i = s.0.lock().unwrap();
        if matches!(i.status, "downloading" | "ready" | "installing") {
            drop(i);
            return snapshot(app);
        }
    }
    set(app, |i| {
        i.status = "checking";
        i.error = None;
    });
    let result = async {
        let url = tauri::Url::parse(&endpoint(channel)).map_err(|e| e.to_string())?;
        let updater = app
            .updater_builder()
            .pubkey(PUBKEY.trim())
            .endpoints(vec![url])
            .map_err(|e| e.to_string())?
            .build()
            .map_err(|e| e.to_string())?;
        updater.check().await.map_err(|e| e.to_string())
    }
    .await;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    match result {
        Ok(Some(u)) => {
            pi_core::applog::info(&format!("Update {} is available", u.version));
            set(app, |i| {
                i.version = Some(u.version.clone());
                i.notes = u.body.clone();
                i.update = Some(u);
                i.status = "available";
                i.checked_at = Some(now);
            })
        }
        Ok(None) => set(app, |i| {
            i.status = "current";
            i.checked_at = Some(now);
        }),
        Err(e) => {
            pi_core::applog::info(&format!("Couldn't check for updates: {e}"));
            set(app, |i| {
                i.status = "error";
                i.error = Some(friendly(&e));
                i.checked_at = Some(now);
            })
        }
    }
    snapshot(app)
}

/// Download the update found by `check` and check its signature.
pub async fn download(app: &AppHandle) -> Result<(), String> {
    let update = {
        let s = state(app);
        let i = s.0.lock().unwrap();
        if i.status == "ready" {
            return Ok(());
        }
        i.update.clone().ok_or("There's no update to download")?
    };
    set(app, |i| {
        i.status = "downloading";
        i.progress = Some(0.0);
    });
    let mut got: u64 = 0;
    let mut last_pct = -1.0;
    let app2 = app.clone();
    let result = update
        .download(
            |chunk, total| {
                got += chunk as u64;
                if let Some(t) = total.filter(|t| *t > 0) {
                    let pct = (got as f64 / t as f64 * 100.0).floor();
                    if pct > last_pct {
                        last_pct = pct;
                        set(&app2, |i| i.progress = Some(pct));
                    }
                }
            },
            || {},
        )
        .await;
    match result {
        Ok(bytes) => {
            pi_core::applog::info(&format!("Update {} downloaded and its signature checked", update.version));
            set(app, |i| {
                i.bytes = Some(bytes);
                i.status = "ready";
                i.progress = Some(100.0);
            });
            // A card on the in-game overlay (it says it installs on close, never mid-game).
            let _ = app.emit_to(
                tauri::EventTarget::webview_window(crate::windows::OVERLAY),
                "core",
                json!({ "kind": "update_ready", "version": update.version }),
            );
            Ok(())
        }
        Err(e) => {
            let msg = friendly(&e.to_string());
            pi_core::applog::info(&format!("Update download failed: {e}"));
            set(app, |i| {
                i.status = "error";
                i.error = Some(msg.clone());
                i.progress = None;
            });
            Err(msg)
        }
    }
}

pub fn ready(app: &AppHandle) -> bool {
    state(app).0.lock().unwrap().status == "ready"
}

/// Run the downloaded installer. On Windows this starts it and quits Bastion;
/// `reopen` decides whether Bastion starts again afterwards.
pub fn install(app: &AppHandle, reopen: bool) -> Result<(), String> {
    let (update, bytes) = {
        let s = state(app);
        let i = s.0.lock().unwrap();
        match (&i.update, &i.bytes) {
            (Some(u), Some(b)) => (u.clone(), b.clone()),
            _ => return Err("The update isn't downloaded yet".into()),
        }
    };
    set(app, |i| i.status = "installing");
    pi_core::applog::info(&format!("Installing update {}", update.version));
    update.restart_after_install(reopen).install(bytes).map_err(|e| {
        let msg = friendly(&e.to_string());
        set(app, |i| {
            i.status = "error";
            i.error = Some(msg.clone());
        });
        msg
    })
}

/// Plain words for the usual failures.
fn friendly(e: &str) -> String {
    let l = e.to_ascii_lowercase();
    if l.contains("signature") {
        "The download didn't match Bastion's signature, so it wasn't installed.".into()
    } else if l.contains("404") || l.contains("not found") {
        "The update file wasn't found on GitHub (no release is published yet, or it was removed).".into()
    } else if l.contains("dns") || l.contains("connect") || l.contains("timed out") || l.contains("network") {
        "Couldn't reach GitHub. Check your internet connection.".into()
    } else {
        format!("Couldn't update: {e}")
    }
}
