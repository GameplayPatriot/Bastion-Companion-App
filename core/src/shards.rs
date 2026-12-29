//! Which game servers (shards) you've been on, from Game.log's
//! `<Join PU> … shard[pub_use1b_13165946_490]` lines. Only the shard name is
//! kept: never the server's address.

use serde::{Deserialize, Serialize};

/// Joins kept per account.
pub const MAX: usize = 300;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Join {
    /// When you joined (the log line's time).
    pub at: String,
    pub shard: String,
    #[serde(default)]
    pub channel: String,
}

/// Add a join, newest first. The same line read twice (catching up on the
/// log again) is kept once. Returns whether anything changed.
pub fn record(list: &mut Vec<Join>, at: &str, shard: &str, channel: &str) -> bool {
    let shard = shard.trim();
    if shard.is_empty() || list.iter().any(|j| j.at == at && j.shard == shard) {
        return false;
    }
    let j = Join { at: at.to_string(), shard: shard.to_string(), channel: channel.to_string() };
    let i = list.iter().position(|o| o.at.as_str() < at).unwrap_or(list.len());
    list.insert(i, j);
    list.truncate(MAX);
    true
}

/// "pub_use1b_13165946_490" → ("US East", "use1b", "13165946_490").
pub fn parts(shard: &str) -> (String, String, String) {
    let bits: Vec<&str> = shard.split('_').collect();
    let (zone, rest) = match bits.as_slice() {
        [_, zone, rest @ ..] if !rest.is_empty() => (zone.to_string(), rest.join("_")),
        _ => (String::new(), shard.to_string()),
    };
    let z = zone.to_ascii_lowercase();
    let region = [("use", "US East"), ("usw", "US West"), ("usc", "US Central"), ("euw", "EU West"), ("euc", "EU Central"), ("eun", "EU North"),
        ("apse", "Asia Pacific"), ("apne", "Asia Pacific"), ("aps", "Asia Pacific"), ("sae", "South America")]
        .iter().find(|(p, _)| z.starts_with(p)).map(|(_, r)| r.to_string()).unwrap_or_default();
    (region, zone, rest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_each_join_once_newest_first() {
        let mut l = vec![];
        assert!(record(&mut l, "2026-12-29T10:00:00Z", "pub_use1b_1_490", "LIVE"));
        assert!(!record(&mut l, "2026-12-29T10:00:00Z", "pub_use1b_1_490", "LIVE"));
        assert!(record(&mut l, "2026-12-29T12:00:00Z", "pub_euw1a_2_12", "LIVE"));
        assert!(record(&mut l, "2026-12-29T11:00:00Z", "pub_use1b_3_7", "LIVE"));
        assert_eq!(l.iter().map(|j| j.at.as_str()).collect::<Vec<_>>(), ["2026-12-29T12:00:00Z", "2026-12-29T11:00:00Z", "2026-12-29T10:00:00Z"]);
        assert!(!record(&mut l, "x", " ", "LIVE"));
    }

    #[test]
    fn names_the_region() {
        assert_eq!(parts("pub_use1b_13165946_490"), ("US East".into(), "use1b".into(), "13165946_490".into()));
        assert_eq!(parts("pub_euw1a_99_1").0, "EU West");
        assert_eq!(parts("odd").0, "");
        assert_eq!(parts("odd").2, "odd");
    }
}
