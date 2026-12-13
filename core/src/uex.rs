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
        let body: Value = resp.json().await.map_err(|e| anyhow!("Bad response from UEX: {e}"))?;
        match body.get("status").and_then(|s| s.as_str()) {
            Some("ok") => {
                let data = body.get("data").cloned().unwrap_or(Value::Null);
                self.cache.lock().unwrap().insert(url, (Instant::now(), data.clone()));
                Ok(data)
            }
            Some("requests_limit_reached") => {
                crate::applog::warn("UEX rate limit reached");
                bail!("UEX rate limit reached — wait a minute")
            }
            other => bail!(
                "UEX error: {}",
                body.get("message").and_then(|m| m.as_str()).or(other).unwrap_or("unknown")
            ),
        }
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
    fn urls() {
        assert_eq!(build_url("vehicles", &[]).unwrap(), "https://api.uexcorp.uk/2.0/vehicles");
        assert_eq!(
            build_url("items_prices", &[("id_item".into(), "42".into())]).unwrap(),
            "https://api.uexcorp.uk/2.0/items_prices?id_item=42"
        );
        assert!(build_url("../user", &[]).is_err());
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
