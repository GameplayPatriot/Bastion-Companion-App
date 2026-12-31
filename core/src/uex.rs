//! UEX Corp API client (community trade and vehicle data).
//! Docs: https://uexcorp.space/api

use anyhow::{anyhow, bail, Result};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const BASE: &str = "https://api.uexcorp.uk/2.0/";

/// Only these read-only resources can be requested from the UI.
const ALLOWED: &[&str] = &[
    "categories",
    "commodities",
    "commodities_prices",
    "items",
    "items_prices",
    "vehicles",
    "vehicles_purchases_prices",
    "vehicles_rentals_prices",
    "terminals",
    "terminals_distances",
    "star_systems",
    "refineries_methods",
    "refineries_yields",
    "refineries_audits",
    "refineries_capacities",
    "game_versions",
];

pub struct Uex {
    http: reqwest::Client,
    cache: Mutex<HashMap<String, (Instant, Value)>>,
}

impl Default for Uex {
    fn default() -> Self {
        Self {
            http: reqwest::Client::builder()
                .user_agent("Bastion/0.1 (Star Citizen companion)")
                .timeout(Duration::from_secs(20))
                .build()
                .expect("http client"),
            cache: Mutex::new(HashMap::new()),
        }
    }
}

fn ttl(resource: &str) -> Duration {
    if resource.ends_with("_prices") || resource == "refineries_yields" || resource == "refineries_audits" || resource == "refineries_capacities" || resource == "game_versions" {
        Duration::from_secs(30 * 60) // UEX refreshes prices hourly
    } else {
        Duration::from_secs(12 * 60 * 60)
    }
}

pub fn build_url(resource: &str, params: &[(String, String)]) -> Result<String> {
    if !ALLOWED.contains(&resource) {
        bail!("Unknown UEX resource: {resource}");
    }
    let mut url = reqwest::Url::parse(BASE)?.join(resource)?;
    {
        let mut q = url.query_pairs_mut();
        for (k, v) in params {
            q.append_pair(k, v);
        }
    }
    Ok(url.to_string().trim_end_matches('?').to_string())
}

impl Uex {
    pub async fn get(&self, resource: &str, params: &[(String, String)], token: &str) -> Result<Value> {
        let url = build_url(resource, params)?;
        if let Some((at, v)) = self.cache.lock().unwrap().get(&url) {
            if at.elapsed() < ttl(resource) {
                return Ok(v.clone());
            }
        }
        let mut req = self.http.get(&url);
        if !token.trim().is_empty() {
            req = req.bearer_auth(token.trim());
        }
        let resp = req.send().await.map_err(|e| {
            crate::applog::warn(&format!("UEX request failed ({resource}): {e}"));
            anyhow!("Can't reach UEX: {e}")
        })?;
        let http = resp.status();
        // What was asked, for the log (never the token: that's a header, not part of the address).
        let what = || format!("{resource}{}", if params.is_empty() { String::new() } else { format!(" {}", params.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join("&")) });
        let text = resp.text().await.map_err(|e| { crate::applog::warn(&format!("UEX: no answer for {} ({http}): {e}", what())); anyhow!("Bad response from UEX: {e}") })?;
        let body: Value = serde_json::from_str(&text).map_err(|e| {
            let start: String = text.trim().chars().take(120).collect();
            crate::applog::warn(&format!("UEX: answer for {} wasn't data ({http}): {start:?}", what()));
            anyhow!("Bad response from UEX ({http}): {e}")
        })?;
        match body.get("status").and_then(|s| s.as_str()) {
            Some("ok") => {
                let mut data = body.get("data").cloned().unwrap_or(Value::Null);
                // UEX sends some names HTML-encoded ("Grey&apos;s Market").
                unescape_all(&mut data);
                self.cache.lock().unwrap().insert(url, (Instant::now(), data.clone()));
                Ok(data)
            }
            Some("requests_limit_reached") => {
                crate::applog::warn("UEX rate limit reached");
                bail!("UEX rate limit reached — wait a minute")
            }
            other => {
                // UEX sometimes sends an empty message: fall back to its status, then the HTTP code.
                let msg = body.get("message").and_then(|m| m.as_str()).map(str::trim).filter(|m| !m.is_empty())
                    .or(other.map(str::trim).filter(|m| !m.is_empty()))
                    .map(|m| m.replace('_', " "))
                    .unwrap_or_else(|| format!("no answer (HTTP {})", http.as_u16()));
                crate::applog::warn(&format!("UEX error for {} ({http}): {msg}", what()));
                bail!("UEX error: {msg}")
            }
        }
    }
}

/// "Grey&apos;s Market" -> "Grey's Market": the few HTML codes UEX uses.
pub fn unescape_html(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = s.to_string();
    for (code, ch) in [("&apos;", "'"), ("&#39;", "'"), ("&#039;", "'"), ("&quot;", "\""), ("&#34;", "\""), ("&lt;", "<"), ("&gt;", ">"), ("&nbsp;", " ")] {
        out = out.replace(code, ch);
    }
    // Last, so "&amp;apos;" becomes "&apos;" and not "'".
    out.replace("&amp;", "&")
}

/// Unescape every string in a JSON value, in place.
pub fn unescape_all(v: &mut Value) {
    match v {
        Value::String(s) => {
            if s.contains('&') {
                *s = unescape_html(s);
            }
        }
        Value::Array(a) => a.iter_mut().for_each(unescape_all),
        Value::Object(o) => o.values_mut().for_each(unescape_all),
        _ => {}
    }
}

/// The item name from an `items_prices` answer, but only if every row is the
/// same item (a filtered lookup); None for empty or mixed answers.
pub fn single_item_name(rows: &[Value]) -> Option<String> {
    let first = rows.first()?;
    let id = first.get("id_item")?;
    if rows.iter().any(|r| r.get("id_item") != Some(id)) {
        return None;
    }
    first.get("item_name").and_then(|v| v.as_str()).map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn html_codes() {
        assert_eq!(unescape_html("Grey&apos;s Market"), "Grey's Market");
        assert_eq!(unescape_html("Kruger &amp; Sons"), "Kruger & Sons");
        assert_eq!(unescape_html("A &amp;apos; B"), "A &apos; B");
        let mut v = serde_json::json!([{"company_name": "Grey&#39;s Market", "n": 3}]);
        unescape_all(&mut v);
        assert_eq!(v[0]["company_name"], "Grey's Market");
    }

    #[test]
    fn urls() {
        assert_eq!(build_url("vehicles", &[]).unwrap(), "https://api.uexcorp.uk/2.0/vehicles");
        assert_eq!(
            build_url("items_prices", &[("id_item".into(), "42".into())]).unwrap(),
            "https://api.uexcorp.uk/2.0/items_prices?id_item=42"
        );
        assert!(build_url("../user", &[]).is_err());
        // Route Planner: one distance per pair of terminals.
        assert_eq!(
            build_url("terminals_distances", &[("id_terminal_origin".into(), "12".into()), ("id_terminal_destination".into(), "34".into())]).unwrap(),
            "https://api.uexcorp.uk/2.0/terminals_distances?id_terminal_origin=12&id_terminal_destination=34"
        );
    }

    #[test]
    fn single_item_only() {
        use serde_json::json;
        let one = vec![json!({"id_item": 7, "item_name": "Pips A20"}), json!({"id_item": 7, "item_name": "Pips A20"})];
        assert_eq!(single_item_name(&one).as_deref(), Some("Pips A20"));
        let mixed = vec![json!({"id_item": 7, "item_name": "Pips A20"}), json!({"id_item": 9, "item_name": "Other"})];
        assert_eq!(single_item_name(&mixed), None);
        assert_eq!(single_item_name(&[]), None);
    }
}
