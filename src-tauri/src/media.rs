//! The ring dock's media ring: what's playing, through Windows' own media
//! controls (the same thing the volume pop-up and media keys use).
//!
//! Bastion reads the song, artist, album, cover and position of the session
//! Windows reports, and sends play/pause, next and previous back the same way.
//! It never touches the music app or the game, and nothing is sent anywhere.
//! Only runs while the dock is open with the media ring on. Windows only.

// Most of this only runs on Windows.
#![cfg_attr(not(windows), allow(dead_code, unused_imports))]

use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

/// The last cover sent, so it's only read again when the song changes.
static LAST: Mutex<Option<(String, Value)>> = Mutex::new(None);

/// Which players count: "music" = Spotify and the YouTube Music apps; "any" =
/// anything that tells Windows it's playing (browsers included).
pub fn wanted(app_id: &str, which: &str) -> bool {
    if which == "any" {
        return true;
    }
    let a = app_id.to_ascii_lowercase();
    a.contains("spotify") || a.contains("youtube music") || a.contains("youtube-music") || a.contains("youtubemusic") || a.contains("ytmusic") || a.contains("ytmdesktop")
}

/// A short name for the player, for the dock: "Spotify", "YouTube Music", or the app's own id tidied up.
pub fn player_name(app_id: &str) -> String {
    let a = app_id.to_ascii_lowercase();
    if a.contains("spotify") {
        return "Spotify".into();
    }
    if a.contains("youtube") || a.contains("ytm") {
        return "YouTube Music".into();
    }
    for (k, v) in [("chrome", "Chrome"), ("msedge", "Edge"), ("firefox", "Firefox"), ("opera", "Opera"), ("brave", "Brave"), ("vlc", "VLC")] {
        if a.contains(k) {
            return v.into();
        }
    }
    let base = app_id.rsplit(['\\', '/', '!']).next().unwrap_or(app_id);
    base.trim_end_matches(".exe").trim_end_matches(".EXE").to_string()
}

#[cfg(windows)]
mod win {
    use ::windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session, GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    };
    use ::windows::Storage::Streams::DataReader;

    pub struct Now {
        pub app: String,
        pub title: String,
        pub artist: String,
        pub album: String,
        pub playing: bool,
        pub pos_s: f64,
        pub len_s: f64,
    }

    fn com() {
        unsafe {
            windows_sys::Win32::System::Com::CoInitializeEx(std::ptr::null(), windows_sys::Win32::System::Com::COINIT_MULTITHREADED as u32);
        }
    }

    fn manager() -> ::windows::core::Result<Manager> {
        com();
        Manager::RequestAsync()?.join()
    }

    /// The session to show: Windows' current one if it's a wanted player, else
    /// a wanted one that's playing, else any wanted one.
    pub fn pick(which: &str) -> Option<Session> {
        let m = manager().ok()?;
        let ok = |s: &Session| s.SourceAppUserModelId().map(|a| super::wanted(&a.to_string(), which)).unwrap_or(false);
        if let Ok(s) = m.GetCurrentSession() {
            if ok(&s) {
                return Some(s);
            }
        }
        let list = m.GetSessions().ok()?;
        let all: Vec<Session> = (0..list.Size().unwrap_or(0)).filter_map(|i| list.GetAt(i).ok()).filter(|s| ok(s)).collect();
        let playing = all.iter().find(|s| s.GetPlaybackInfo().and_then(|p| p.PlaybackStatus()).map(|x| x == Status::Playing).unwrap_or(false)).cloned();
        playing.or_else(|| all.into_iter().next())
    }

    /// 100 ns ticks since 1601 (Windows' clock) for now.
    fn now_ticks() -> i64 {
        let unix = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as i64 / 100).unwrap_or(0);
        unix + 116_444_736_000_000_000
    }

    pub fn read(s: &Session) -> Option<Now> {
        let props = s.TryGetMediaPropertiesAsync().ok()?.join().ok()?;
        let title = props.Title().map(|x| x.to_string()).unwrap_or_default();
        if title.trim().is_empty() {
            return None;
        }
        let playing = s.GetPlaybackInfo().and_then(|p| p.PlaybackStatus()).map(|x| x == Status::Playing).unwrap_or(false);
        let (mut pos_s, mut len_s) = (0.0, 0.0);
        if let Ok(t) = s.GetTimelineProperties() {
            let pos = t.Position().map(|d| d.Duration).unwrap_or(0) as f64 / 1e7;
            let end = t.EndTime().map(|d| d.Duration).unwrap_or(0) as f64 / 1e7;
            let start = t.StartTime().map(|d| d.Duration).unwrap_or(0) as f64 / 1e7;
            // Position is as of LastUpdatedTime; add the time since while playing.
            let since = t.LastUpdatedTime().map(|d| (now_ticks() - d.UniversalTime) as f64 / 1e7).unwrap_or(0.0);
            len_s = (end - start).max(0.0);
            pos_s = (pos - start + if playing && since > 0.0 && since < 3600.0 { since } else { 0.0 }).clamp(0.0, if len_s > 0.0 { len_s } else { f64::MAX });
        }
        Some(Now {
            app: s.SourceAppUserModelId().map(|x| x.to_string()).unwrap_or_default(),
            title,
            artist: props.Artist().map(|x| x.to_string()).unwrap_or_default(),
            album: props.AlbumTitle().map(|x| x.to_string()).unwrap_or_default(),
            playing,
            pos_s,
            len_s,
        })
    }

    /// The cover as (content type, bytes), at most 2 MB.
    pub fn cover(s: &Session) -> Option<(String, Vec<u8>)> {
        let props = s.TryGetMediaPropertiesAsync().ok()?.join().ok()?;
        let st = props.Thumbnail().ok()?.OpenReadAsync().ok()?.join().ok()?;
        let size = st.Size().ok()?;
        if size == 0 || size > 2_000_000 {
            return None;
        }
        let kind = st.ContentType().map(|x| x.to_string()).unwrap_or_else(|_| "image/png".into());
        let reader = DataReader::CreateDataReader(&st.GetInputStreamAt(0).ok()?).ok()?;
        let got = reader.LoadAsync(size as u32).ok()?.join().ok()?;
        let mut buf = vec![0u8; got as usize];
        reader.ReadBytes(&mut buf).ok()?;
        Some((kind, buf))
    }

    pub fn control(which: &str, action: &str) -> Result<(), String> {
        let s = pick(which).ok_or("Nothing is playing")?;
        let e = |x: ::windows::core::Error| x.message().to_string();
        let ok = match action {
            "play_pause" => s.TryTogglePlayPauseAsync().map_err(e)?.join().map_err(e)?,
            "next" => s.TrySkipNextAsync().map_err(e)?.join().map_err(e)?,
            "previous" => s.TrySkipPreviousAsync().map_err(e)?.join().map_err(e)?,
            _ => return Err("Unknown action".into()),
        };
        if ok { Ok(()) } else { Err("The player didn't accept that".into()) }
    }
}

/// What's playing now, for the dock (null when nothing wanted is).
#[cfg(windows)]
fn now(which: &str) -> Value {
    use base64::Engine as _;
    let Some(s) = win::pick(which) else { return Value::Null };
    let Some(n) = win::read(&s) else { return Value::Null };
    let key = format!("{}\u{1}{}\u{1}{}\u{1}{}", n.app, n.title, n.artist, n.album);
    let cover = {
        let mut last = LAST.lock().unwrap();
        match last.as_ref() {
            Some((k, c)) if *k == key => c.clone(),
            _ => {
                let c = win::cover(&s).map(|(kind, bytes)| Value::String(format!("data:{};base64,{}", if kind.starts_with("image/") { kind } else { "image/png".into() }, base64::engine::general_purpose::STANDARD.encode(bytes)))).unwrap_or(Value::Null);
                *last = Some((key.clone(), c.clone()));
                c
            }
        }
    };
    json!({ "player": player_name(&n.app), "title": n.title, "artist": n.artist, "album": n.album, "playing": n.playing,
        "pos_s": n.pos_s.round(), "len_s": n.len_s.round(), "cover": cover, "key": key })
}

#[cfg(not(windows))]
fn now(_which: &str) -> Value {
    Value::Null
}

/// Play/pause, next or previous on the player shown.
pub fn control(app: &AppHandle, action: &str) -> Result<(), String> {
    let which = which(app);
    #[cfg(windows)]
    {
        win::control(&which, action)
    }
    #[cfg(not(windows))]
    {
        let _ = (which, action);
        Err("Media controls work on Windows only".into())
    }
}

fn which(app: &AppHandle) -> String {
    app.state::<std::sync::Arc<pi_core::engine::Engine>>().settings().dock.media.clone()
}

/// Runs for the life of the app: once a second while the dock is open and
/// the media ring is on, tell the dock what's playing (only when it changed).
pub fn start(app: AppHandle) {
    std::thread::Builder::new()
        .name("dock-media".into())
        .spawn(move || {
            let mut sent = Value::Bool(false);
            loop {
                std::thread::sleep(std::time::Duration::from_millis(1000));
                let w = which(&app);
                if w == "off" || !crate::windows::dock_open(&app) {
                    if sent != Value::Bool(false) {
                        sent = Value::Bool(false);
                        let _ = app.emit_to(tauri::EventTarget::webview_window(crate::windows::DOCK), "dock-media", Value::Null);
                    }
                    continue;
                }
                let v = now(&w);
                if v != sent {
                    sent = v.clone();
                    let _ = app.emit_to(tauri::EventTarget::webview_window(crate::windows::DOCK), "dock-media", v);
                }
            }
        })
        .ok();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_music_players() {
        assert!(wanted("Spotify.exe", "music"));
        assert!(wanted("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify", "music"));
        assert!(wanted("com.github.th-ch.youtube-music", "music"));
        assert!(!wanted("Chrome", "music"));
        assert!(wanted("Chrome", "any"));
        assert_eq!(player_name("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify"), "Spotify");
        assert_eq!(player_name("com.github.th-ch.youtube-music"), "YouTube Music");
        assert_eq!(player_name("MSEdge"), "Edge");
        assert_eq!(player_name("C:\\Apps\\foobar2000.exe"), "foobar2000");
    }
}
