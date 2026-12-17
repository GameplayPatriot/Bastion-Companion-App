//! Social Tools sign-in: Discord through Supabase.
//!
//! How it works:
//! 1. Bastion makes a one-time secret (the PKCE verifier) and keeps it in memory.
//!    Only its SHA-256 hash leaves the PC.
//! 2. A listener starts on 127.0.0.1 (reachable from this PC only) and the
//!    player's browser opens at Supabase, which sends them to Discord.
//! 3. Discord sends them back through Supabase to the listener with a one-time
//!    code. Bastion swaps the code plus the secret for a session, so a code
//!    stolen on the way is useless.
//!
//! The tokens never reach the page. The short-lived access token stays in
//! memory; the long-lived refresh token is kept in Windows Credential Manager,
//! is replaced every time it's used, and is dropped after 30 days unused.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Notify;

/// Bastion's Supabase project. Both values are public by design: what keeps
/// data safe is the database's own rules, not these.
pub const SUPABASE_URL: &str = "https://ksbbkmvgcuqknfjxftxy.supabase.co";
pub const SUPABASE_KEY: &str = "sb_publishable_M8zXAOxctQtuv7avlxSf7Q_0se4WfDE";

/// The two return addresses allowed in Supabase (Authentication › URL Configuration).
pub const PORTS: [u16; 2] = [47823, 47824];
const CALLBACK_PATH: &str = "/auth/callback";
/// How long to wait for the browser to come back.
const WAIT: Duration = Duration::from_secs(10 * 60);
/// Sign-ins unused for this long are forgotten.
const UNUSED_LIMIT_SECS: u64 = 30 * 24 * 3600;

/// Who is signed in: public profile details only, never tokens.
#[derive(Clone, Debug, Default, Serialize, PartialEq)]
pub struct User {
    pub id: String,
    /// The display name (Discord's global name, else the username).
    pub name: String,
    /// The Discord username.
    pub username: String,
    pub avatar: Option<String>,
}

/// What the page is told.
#[derive(Clone, Debug, Serialize)]
pub struct Status {
    pub signed_in: bool,
    /// Waiting for the browser to come back.
    pub waiting: bool,
    pub user: Option<User>,
    /// "aal1" after Discord only, "aal2" after an authenticator code too.
    pub level: Option<String>,
}

#[derive(Default)]
struct Inner {
    access: Option<String>,
    expires_at: u64,
    user: Option<User>,
    level: Option<String>,
    waiting: bool,
    /// Tried to restore a saved sign-in since Bastion started.
    restored: bool,
    /// The Discord picture, as a data: address (fetched once per sign-in).
    avatar: Option<(String, String)>,
}

#[derive(Default)]
pub struct Auth {
    inner: Mutex<Inner>,
    cancel: Arc<Notify>,
    /// Only one sign-in at a time.
    busy: tokio::sync::Mutex<()>,
}

/// What's kept in Credential Manager.
#[derive(Serialize, Deserialize, Debug, PartialEq)]
struct Saved {
    refresh_token: String,
    last_used: u64,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    refresh_token: String,
    expires_in: u64,
    #[serde(default)]
    user: Value,
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn http() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent(concat!("Bastion/", env!("CARGO_PKG_VERSION")))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

// ---------------------------------------------------------------------------
// PKCE and the hand-back
// ---------------------------------------------------------------------------

/// A fresh verifier (43 URL-safe characters from 32 random bytes) and its challenge.
pub fn pkce_pair() -> Result<(String, String), String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| format!("No random numbers available: {e}"))?;
    let verifier = URL_SAFE_NO_PAD.encode(bytes);
    let challenge = pkce_challenge(&verifier);
    Ok((verifier, challenge))
}

/// The S256 challenge for a verifier (RFC 7636).
pub fn pkce_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

fn redirect_to(port: u16) -> String {
    format!("http://127.0.0.1:{port}{CALLBACK_PATH}")
}

/// Percent-encode a query value.
fn enc(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// Decode a percent-encoded query value ('+' is a space).
fn dec(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < b.len() => {
                let hex = std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok());
                match hex {
                    Some(v) => {
                        out.push(v);
                        i += 2;
                    }
                    None => out.push(b'%'),
                }
            }
            c => out.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The address the browser opens.
pub fn authorize_url(port: u16, challenge: &str) -> String {
    format!(
        "{SUPABASE_URL}/auth/v1/authorize?provider=discord&redirect_to={}&code_challenge={}&code_challenge_method=s256",
        enc(&redirect_to(port)),
        enc(challenge)
    )
}

/// What the browser brought back.
#[derive(Debug, PartialEq)]
pub enum Callback {
    /// The one-time code to swap for a session.
    Code(String),
    /// The player said no on Discord, or something went wrong (Supabase's words).
    Refused(String),
    /// Not the hand-back (a favicon request, a stray visit): ignore it.
    Other,
}

/// Read the request line of what the browser sent to the listener.
pub fn parse_callback(head: &str) -> Callback {
    let line = head.lines().next().unwrap_or("");
    let mut parts = line.split_whitespace();
    if parts.next() != Some("GET") {
        return Callback::Other;
    }
    let target = parts.next().unwrap_or("");
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    if path != CALLBACK_PATH {
        return Callback::Other;
    }
    let mut code = None;
    let mut error = None;
    let mut detail = None;
    for pair in query.split('&') {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        match k {
            "code" => code = Some(dec(v)),
            "error" => error = Some(dec(v)),
            "error_description" => detail = Some(dec(v)),
            _ => {}
        }
    }
    if let Some(c) = code {
        let ok = !c.is_empty() && c.len() <= 512 && c.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.~".contains(&b));
        return if ok { Callback::Code(c) } else { Callback::Refused("The sign-in code didn't look right.".into()) };
    }
    if error.is_some() || detail.is_some() {
        let words = detail.or(error).unwrap_or_default();
        // Keep it short and plain: it's shown in Bastion.
        let clean: String = words.chars().filter(|c| !c.is_control()).take(200).collect();
        return Callback::Refused(clean);
    }
    Callback::Other
}

const PAGE_OK: &str = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Bastion</title></head>\
<body style=\"background:#0a1222;color:#e6ecf5;font:16px system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0\">\
<div style=\"text-align:center\"><h1 style=\"color:#d23545\">Signed in to Bastion</h1><p>You can close this tab and go back to Bastion.</p></div></body></html>";
const PAGE_FAIL: &str = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Bastion</title></head>\
<body style=\"background:#0a1222;color:#e6ecf5;font:16px system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0\">\
<div style=\"text-align:center\"><h1 style=\"color:#d23545\">Sign-in didn't finish</h1><p>Close this tab and try again from Bastion.</p></div></body></html>";

async fn respond(stream: &mut TcpStream, status: &str, body: &str) {
    let msg = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(msg.as_bytes()).await;
    let _ = stream.shutdown().await;
}

/// Read the request head (up to 8 KB, 5 seconds).
async fn read_head(stream: &mut TcpStream) -> String {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    let read = async {
        loop {
            match stream.read(&mut chunk).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    buf.extend_from_slice(&chunk[..n]);
                    if buf.windows(4).any(|w| w == b"\r\n\r\n") || buf.len() > 8192 {
                        break;
                    }
                }
            }
        }
    };
    let _ = tokio::time::timeout(Duration::from_secs(5), read).await;
    String::from_utf8_lossy(&buf).into_owned()
}

async fn bind() -> Result<(TcpListener, u16), String> {
    for port in PORTS {
        if let Ok(l) = TcpListener::bind(("127.0.0.1", port)).await {
            return Ok((l, port));
        }
    }
    Err(format!(
        "Couldn't start sign-in: ports {} and {} are both in use by other programs.",
        PORTS[0], PORTS[1]
    ))
}

fn open_browser(url: &str) -> Result<(), String> {
    // Only ever Bastion's own sign-in address.
    if !url.starts_with(SUPABASE_URL) {
        return Err("Refused to open an unexpected address.".into());
    }
    // Windows: ask the shell to open it in the default browser. (Handing it to
    // File Explorer breaks on the "?" and "&" in the address and opens the
    // Documents folder instead.)
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
        let (verb, file) = (wide("open"), wide(url));
        let r = unsafe {
            ShellExecuteW(std::ptr::null_mut(), verb.as_ptr(), file.as_ptr(), std::ptr::null(), std::ptr::null(), SW_SHOWNORMAL)
        };
        // Values above 32 mean it worked.
        if r as usize > 32 {
            Ok(())
        } else {
            Err(format!("Couldn't open your browser (Windows error {}).", r as usize))
        }
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("xdg-open").arg(url).spawn().map(|_| ()).map_err(|e| e.to_string())
    }
}

// ---------------------------------------------------------------------------
// Tokens and the user
// ---------------------------------------------------------------------------

/// The "aal" claim from an access token (it isn't verified here: the server
/// checks the token itself on every request; this is only for showing status).
pub fn token_level(access: &str) -> Option<String> {
    let payload = access.split('.').nth(1)?;
    let bytes = URL_SAFE_NO_PAD.decode(payload.trim_end_matches('=')).ok()?;
    let v: Value = serde_json::from_slice(&bytes).ok()?;
    v.get("aal").and_then(|a| a.as_str()).map(str::to_string)
}

/// The public details of the Supabase user record.
pub fn user_from(v: &Value) -> Option<User> {
    let id = v.get("id")?.as_str()?.to_string();
    let meta = v.get("user_metadata").cloned().unwrap_or(Value::Null);
    let s = |k: &str| meta.get(k).and_then(|x| x.as_str()).filter(|x| !x.is_empty()).map(str::to_string);
    let global = meta.get("custom_claims").and_then(|c| c.get("global_name")).and_then(|x| x.as_str()).filter(|x| !x.is_empty()).map(str::to_string);
    let username = s("full_name").or_else(|| s("name")).or_else(|| s("user_name")).unwrap_or_default();
    let name = global.or_else(|| s("name")).unwrap_or_else(|| username.clone());
    let avatar = s("avatar_url").filter(|u| u.starts_with("https://cdn.discordapp.com/"));
    Some(User { id, name, username, avatar })
}

async fn token_request(grant: &str, body: Value) -> Result<TokenResponse, String> {
    let resp = http()
        .post(format!("{SUPABASE_URL}/auth/v1/token?grant_type={grant}"))
        .header("apikey", SUPABASE_KEY)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Couldn't reach Bastion's server: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        let msg = v
            .get("msg")
            .or_else(|| v.get("error_description"))
            .or_else(|| v.get("message"))
            .and_then(|m| m.as_str())
            .unwrap_or("unknown error")
            .chars()
            .take(200)
            .collect::<String>();
        return Err(format!("Bastion's server said no ({}): {msg}", status.as_u16()));
    }
    resp.json::<TokenResponse>().await.map_err(|e| format!("Unexpected answer from Bastion's server: {e}"))
}

impl Auth {
    pub fn status(&self) -> Status {
        let g = self.inner.lock().unwrap();
        Status { signed_in: g.user.is_some(), waiting: g.waiting, user: g.user.clone(), level: g.level.clone() }
    }

    fn take_session(&self, t: TokenResponse) -> Result<Status, String> {
        store::save(&Saved { refresh_token: t.refresh_token.clone(), last_used: now() })?;
        let level = token_level(&t.access_token);
        let mut g = self.inner.lock().unwrap();
        if let Some(u) = user_from(&t.user) {
            g.user = Some(u);
        }
        g.access = Some(t.access_token);
        g.expires_at = now() + t.expires_in;
        g.level = level;
        g.restored = true;
        drop(g);
        Ok(self.status())
    }

    fn forget(&self) {
        let _ = store::delete();
        let mut g = self.inner.lock().unwrap();
        g.access = None;
        g.expires_at = 0;
        g.user = None;
        g.level = None;
        g.avatar = None;
    }

    /// Bring back a saved sign-in (once per run), dropping it if unused for 30 days.
    pub async fn restore(&self) -> Status {
        {
            let mut g = self.inner.lock().unwrap();
            if g.restored {
                drop(g);
                return self.status();
            }
            g.restored = true;
        }
        let saved = match store::load() {
            Some(s) => s,
            None => return self.status(),
        };
        if now().saturating_sub(saved.last_used) > UNUSED_LIMIT_SECS {
            self.forget();
            return self.status();
        }
        match token_request("refresh_token", serde_json::json!({ "refresh_token": saved.refresh_token })).await {
            Ok(t) => self.take_session(t).unwrap_or_else(|_| self.status()),
            Err(e) => {
                // A refused token (signed out elsewhere, or reused) is gone for good;
                // a network problem keeps it for next time.
                if e.contains("server said no") {
                    self.forget();
                }
                self.status()
            }
        }
    }

    /// A valid access token for calls to Bastion's server, refreshing if needed.
    /// Not used by the page; for Social Tools calls made from Rust.
    #[allow(dead_code)]
    pub async fn access_token(&self) -> Result<String, String> {
        {
            let g = self.inner.lock().unwrap();
            if let Some(a) = &g.access {
                if g.expires_at > now() + 60 {
                    return Ok(a.clone());
                }
            }
        }
        let saved = store::load().ok_or("Not signed in")?;
        match token_request("refresh_token", serde_json::json!({ "refresh_token": saved.refresh_token })).await {
            Ok(t) => {
                self.take_session(t)?;
                self.inner.lock().unwrap().access.clone().ok_or_else(|| "Not signed in".into())
            }
            Err(e) => {
                if e.contains("server said no") {
                    self.forget();
                }
                Err(e)
            }
        }
    }

    /// The signed-in player's Discord picture as a data: address, so the page
    /// never loads anything from the web. Only Discord's own image server is
    /// asked, and only for a small picture.
    pub async fn avatar(&self) -> Option<String> {
        let url = {
            let g = self.inner.lock().unwrap();
            let url = g.user.as_ref()?.avatar.clone()?;
            if let Some((u, data)) = &g.avatar {
                if *u == url {
                    return Some(data.clone());
                }
            }
            url
        };
        let data = fetch_avatar(&url).await?;
        self.inner.lock().unwrap().avatar = Some((url, data.clone()));
        Some(data)
    }

    pub fn cancel(&self) {
        self.cancel.notify_waiters();
    }

    /// The whole sign-in: open the browser, wait for the hand-back, swap the code.
    pub async fn sign_in(&self) -> Result<Status, String> {
        let _one = self.busy.try_lock().map_err(|_| "Sign-in is already waiting for your browser.".to_string())?;
        let (verifier, challenge) = pkce_pair()?;
        let (listener, port) = bind().await?;
        open_browser(&authorize_url(port, &challenge))?;
        self.inner.lock().unwrap().waiting = true;
        let result = self.wait_for_code(&listener).await;
        self.inner.lock().unwrap().waiting = false;
        drop(listener);
        let code = result?;
        let t = token_request("pkce", serde_json::json!({ "auth_code": code, "code_verifier": verifier })).await?;
        self.take_session(t)
    }

    async fn wait_for_code(&self, listener: &TcpListener) -> Result<String, String> {
        let cancel = self.cancel.clone();
        let accept_loop = async {
            loop {
                let (mut stream, peer) = match listener.accept().await {
                    Ok(x) => x,
                    Err(_) => continue,
                };
                if !peer.ip().is_loopback() {
                    continue;
                }
                let head = read_head(&mut stream).await;
                match parse_callback(&head) {
                    Callback::Code(c) => {
                        respond(&mut stream, "200 OK", PAGE_OK).await;
                        return Ok(c);
                    }
                    Callback::Refused(why) => {
                        respond(&mut stream, "200 OK", PAGE_FAIL).await;
                        return Err(if why.is_empty() { "Sign-in was cancelled.".into() } else { format!("Sign-in didn't finish: {why}") });
                    }
                    Callback::Other => respond(&mut stream, "404 Not Found", "").await,
                }
            }
        };
        tokio::select! {
            r = accept_loop => r,
            _ = cancel.notified() => Err("Sign-in cancelled.".into()),
            _ = tokio::time::sleep(WAIT) => Err("Stopped waiting for your browser after 10 minutes. Try again.".into()),
        }
    }

    pub async fn sign_out(&self) -> Status {
        let access = self.inner.lock().unwrap().access.clone();
        if let Some(a) = access {
            // End this session on the server too (other PCs stay signed in).
            let _ = http()
                .post(format!("{SUPABASE_URL}/auth/v1/logout?scope=local"))
                .header("apikey", SUPABASE_KEY)
                .bearer_auth(a)
                .send()
                .await;
        }
        self.forget();
        self.status()
    }
}

/// Download a Discord picture (128 px, at most 512 KB) as a data: address.
async fn fetch_avatar(url: &str) -> Option<String> {
    if !url.starts_with("https://cdn.discordapp.com/") {
        return None;
    }
    let base = url.split('?').next().unwrap_or(url);
    let resp = http().get(format!("{base}?size=128")).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let kind = resp.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let kind = match kind.split(';').next().unwrap_or("").trim() {
        k @ ("image/png" | "image/jpeg" | "image/webp" | "image/gif") => k.to_string(),
        _ => return None,
    };
    let bytes = resp.bytes().await.ok()?;
    if bytes.is_empty() || bytes.len() > 512 * 1024 {
        return None;
    }
    Some(format!("data:{kind};base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes)))
}

// ---------------------------------------------------------------------------
// Where the refresh token is kept
// ---------------------------------------------------------------------------

mod store {
    use super::Saved;

    #[cfg(windows)]
    fn entry() -> Result<keyring::Entry, String> {
        keyring::Entry::new("Bastion Social Tools", "session").map_err(|e| e.to_string())
    }

    #[cfg(windows)]
    pub fn save(s: &Saved) -> Result<(), String> {
        let json = serde_json::to_string(s).map_err(|e| e.to_string())?;
        entry()?.set_password(&json).map_err(|e| format!("Couldn't save your sign-in in Windows Credential Manager: {e}"))
    }

    #[cfg(windows)]
    pub fn load() -> Option<Saved> {
        let json = entry().ok()?.get_password().ok()?;
        serde_json::from_str(&json).ok()
    }

    #[cfg(windows)]
    pub fn delete() -> Result<(), String> {
        match entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }

    // Elsewhere (tests, and Linux until it's supported) the sign-in lasts
    // until Bastion closes.
    #[cfg(not(windows))]
    static MEM: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

    #[cfg(not(windows))]
    pub fn save(s: &Saved) -> Result<(), String> {
        *MEM.lock().unwrap() = Some(serde_json::to_string(s).map_err(|e| e.to_string())?);
        Ok(())
    }

    #[cfg(not(windows))]
    pub fn load() -> Option<Saved> {
        MEM.lock().unwrap().as_deref().and_then(|j| serde_json::from_str(j).ok())
    }

    #[cfg(not(windows))]
    pub fn delete() -> Result<(), String> {
        *MEM.lock().unwrap() = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_matches_the_rfc_example() {
        // RFC 7636, Appendix B.
        assert_eq!(pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    }

    #[test]
    fn pkce_pairs_are_fresh_and_valid() {
        let (v1, c1) = pkce_pair().unwrap();
        let (v2, _) = pkce_pair().unwrap();
        assert_ne!(v1, v2);
        assert_eq!(v1.len(), 43);
        assert_eq!(pkce_challenge(&v1), c1);
    }

    #[test]
    fn authorize_url_carries_the_return_address_and_challenge() {
        let u = authorize_url(47823, "abc_DEF-123");
        assert!(u.starts_with("https://ksbbkmvgcuqknfjxftxy.supabase.co/auth/v1/authorize?provider=discord&"));
        assert!(u.contains("redirect_to=http%3A%2F%2F127.0.0.1%3A47823%2Fauth%2Fcallback"));
        assert!(u.contains("code_challenge=abc_DEF-123&code_challenge_method=s256"));
    }

    #[test]
    fn reads_the_hand_back() {
        assert_eq!(
            parse_callback("GET /auth/callback?code=4f2a-9c1e_ab HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"),
            Callback::Code("4f2a-9c1e_ab".into())
        );
        assert_eq!(
            parse_callback("GET /auth/callback?error=access_denied&error_description=The+user+denied+the+request HTTP/1.1\r\n\r\n"),
            Callback::Refused("The user denied the request".into())
        );
        assert_eq!(parse_callback("GET /favicon.ico HTTP/1.1\r\n\r\n"), Callback::Other);
        assert_eq!(parse_callback("POST /auth/callback?code=x HTTP/1.1\r\n\r\n"), Callback::Other);
        assert_eq!(parse_callback("GET /auth/callbackX?code=x HTTP/1.1\r\n\r\n"), Callback::Other);
        // Anything odd in the code is refused rather than sent on.
        assert!(matches!(parse_callback("GET /auth/callback?code=%3Cscript%3E HTTP/1.1\r\n\r\n"), Callback::Refused(_)));
    }

    #[test]
    fn reads_the_level_from_a_token() {
        let payload = URL_SAFE_NO_PAD.encode(br#"{"sub":"u1","aal":"aal2"}"#);
        assert_eq!(token_level(&format!("x.{payload}.y")).as_deref(), Some("aal2"));
        assert_eq!(token_level("not-a-token"), None);
    }

    #[test]
    fn takes_only_public_details_from_the_user() {
        let v = serde_json::json!({
            "id": "11111111-2222",
            "email": "someone@example.com",
            "user_metadata": {
                "full_name": "gameplaypatriot",
                "avatar_url": "https://cdn.discordapp.com/avatars/1/abc.png",
                "custom_claims": { "global_name": "GameplayPatriot" },
                "email": "someone@example.com"
            }
        });
        let u = user_from(&v).unwrap();
        assert_eq!(u, User {
            id: "11111111-2222".into(),
            name: "GameplayPatriot".into(),
            username: "gameplaypatriot".into(),
            avatar: Some("https://cdn.discordapp.com/avatars/1/abc.png".into()),
        });
        // An avatar from anywhere else isn't shown.
        let v2 = serde_json::json!({ "id": "x", "user_metadata": { "avatar_url": "https://evil.example/a.png", "name": "n" } });
        assert_eq!(user_from(&v2).unwrap().avatar, None);
    }

    #[test]
    fn decodes_query_values() {
        assert_eq!(dec("a+b%20c%2Fd"), "a b c/d");
        assert_eq!(dec("100%"), "100%");
        assert_eq!(dec("%zz"), "%zz");
    }

    #[test]
    fn saved_sign_in_round_trips() {
        let s = Saved { refresh_token: "r1".into(), last_used: 5 };
        store::save(&s).unwrap();
        assert_eq!(store::load(), Some(s));
        store::delete().unwrap();
        assert_eq!(store::load(), None);
    }

    #[tokio::test]
    async fn listener_hands_back_the_code_and_ignores_strays() {
        let auth = Auth::default();
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let client = tokio::spawn(async move {
            async fn get(port: u16, path: &str) -> String {
                let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
                s.write_all(format!("GET {path} HTTP/1.1\r\nHost: x\r\n\r\n").as_bytes()).await.unwrap();
                let mut out = String::new();
                s.read_to_string(&mut out).await.unwrap();
                out
            }
            let stray = get(port, "/favicon.ico").await;
            let ok = get(port, "/auth/callback?code=abc123").await;
            (stray, ok)
        });
        let code = auth.wait_for_code(&listener).await.unwrap();
        let (stray, ok) = client.await.unwrap();
        assert_eq!(code, "abc123");
        assert!(stray.starts_with("HTTP/1.1 404"));
        assert!(ok.contains("Signed in to Bastion"));
        assert!(!ok.contains("abc123"), "the page never repeats the code");
    }

    #[tokio::test]
    async fn avatar_only_from_discord() {
        assert_eq!(fetch_avatar("https://evil.example/a.png").await, None);
        assert_eq!(fetch_avatar("http://cdn.discordapp.com/a.png").await, None);
    }

    #[tokio::test]
    async fn cancel_stops_waiting() {
        let auth = Arc::new(Auth::default());
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let a2 = auth.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(50)).await;
            a2.cancel();
        });
        assert_eq!(auth.wait_for_code(&listener).await, Err("Sign-in cancelled.".into()));
    }
}
