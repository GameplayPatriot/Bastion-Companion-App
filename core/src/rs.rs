//! RS scanning: what a radar signature (RS) number means.
//!
//! When you scan in Star Citizen, a group of rocks (or salvage) shows one
//! signature: one rock's value times the number of rocks. 17,080 is Iron
//! (4,270 each) × 4. The values per material come from the Star Citizen Wiki
//! API (`/api/locations/{slug}?include=resources`, credited in the app), kept
//! in the app's data folder and refreshed weekly. Nothing here is shipped with
//! the app or read from the game's files.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const LOCATION_URL: &str = "https://api.star-citizen.wiki/api/locations";
/// Locations always looked up, so the table isn't empty before you've been
/// anywhere with resources. More are added as you play (where you are).
/// Between them these cover every ship, ROC and hand-mined material; a name
/// the Wiki doesn't have a page for is skipped for a week.
pub const SEED_LOCATIONS: [&str; 26] = [
    "mining-base-x92-iva", "yela", "daymar", "cellin", "aberdeen", "arial", "ita", "magda", "lyria", "wala",
    "calliope", "clio", "euterpe", "hurston", "microtech", "arccorp", "crusader",
    "pyro-i", "monox", "bloom", "pyro-iv", "pyro-v", "pyro-vi", "terminus", "ignis", "vatra",
];
/// The most rocks one signature is read as.
const MAX_ROCKS: u32 = 40;

/// One kind of rock or salvage and its signature per piece.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Sig {
    /// As the wiki names it: "Iron (Ore)", "Raw Ice", "Debris (C2)".
    pub name: String,
    pub signature: u32,
    /// "ship", "roc", "hand" or "salvage".
    pub kind: String,
    /// How many usually come together, when the wiki says.
    #[serde(default)]
    pub min: Option<u32>,
    #[serde(default)]
    pub max: Option<u32>,
}

/// The signatures Bastion knows, and where they came from.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Table {
    #[serde(default)]
    pub sigs: Vec<Sig>,
    /// Wiki location slugs already looked up, with when (unix seconds).
    #[serde(default)]
    pub sources: std::collections::BTreeMap<String, i64>,
}

impl Table {
    /// Add what a location has, keeping one entry per name and signature.
    pub fn merge(&mut self, slug: &str, sigs: Vec<Sig>, now: i64) {
        for s in sigs {
            match self.sigs.iter_mut().find(|o| o.name == s.name && o.signature == s.signature) {
                Some(o) => {
                    o.min = match (o.min, s.min) { (Some(a), Some(b)) => Some(a.min(b)), (a, b) => a.or(b) };
                    o.max = match (o.max, s.max) { (Some(a), Some(b)) => Some(a.max(b)), (a, b) => a.or(b) };
                }
                None => self.sigs.push(s),
            }
        }
        self.sigs.sort_by(|a, b| a.kind.cmp(&b.kind).then(a.name.cmp(&b.name)));
        self.sources.insert(slug.to_string(), now);
    }
}

fn kind_of(mining_type: &str, resource_kind: &str, group: &str) -> &'static str {
    let t = format!("{mining_type} {resource_kind} {group}").to_ascii_lowercase();
    if t.contains("salvage") {
        "salvage"
    } else if t.contains("ground") || t.contains("vehicle") || t.contains("roc") {
        "roc"
    } else if t.contains("fps") || t.contains("hand") {
        "hand"
    } else {
        "ship"
    }
}

/// The signatures in a wiki location answer (`include=resources`).
pub fn parse_location(v: &Value) -> Vec<Sig> {
    let mut out = Vec::new();
    let groups = v.pointer("/data/resources").and_then(|g| g.as_array()).cloned().unwrap_or_default();
    for g in groups {
        let gs = |k: &str| g.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
        let kind = kind_of(&gs("mining_type"), &gs("resource_kind"), &gs("group_name"));
        for r in g.get("resources").and_then(|x| x.as_array()).cloned().unwrap_or_default() {
            let Some(sig) = r.get("signature").and_then(|x| x.as_f64()).filter(|x| *x > 0.0 && *x < 1e7) else { continue };
            let name = r.get("name").or_else(|| r.get("label")).and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
            if name.is_empty() {
                continue;
            }
            let c = r.get("clustering");
            let n = |k: &str| c.and_then(|c| c.get(k)).and_then(|x| x.as_u64()).map(|x| x as u32).filter(|x| *x > 0);
            out.push(Sig { name, signature: sig.round() as u32, kind: kind.into(), min: n("min_size"), max: n("max_size") });
        }
    }
    out
}

/// The wiki's slug for a place name: "Mining Base #X92-IVA" → "mining-base-x92-iva".
pub fn slug(name: &str) -> String {
    let mut s = String::new();
    for c in name.trim().chars() {
        if c.is_ascii_alphanumeric() {
            s.push(c.to_ascii_lowercase());
        } else if !s.ends_with('-') && !s.is_empty() && (c == ' ' || c == '-' || c == '_' || c == '\'' || c == '.') {
            if c != '\'' && c != '.' {
                s.push('-');
            }
        }
    }
    s.trim_matches('-').to_string()
}

/// A short name for show: "Iron (Ore)" → "Iron", "Raw Ice" → "Ice".
pub fn short(name: &str) -> String {
    let n = name.split(" (").next().unwrap_or(name).trim();
    n.strip_prefix("Raw ").unwrap_or(n).to_string()
}

/// What a signature most likely is. `tolerance` is a fraction (0.0 = exact,
/// 0.01 = within 1%). The best is marked exact when it matches to the unit;
/// a near one only counts within the tolerance (and never further than 2%).
pub fn match_value(table: &Table, value: u32, tolerance: f64) -> Value {
    let v = value as i64;
    let mut c: Vec<(i64, &Sig, u32)> = Vec::new();
    for s in &table.sigs {
        if s.signature == 0 {
            continue;
        }
        let top = s.max.map(|m| (m * 3).max(MAX_ROCKS / 4)).unwrap_or(MAX_ROCKS).min(MAX_ROCKS);
        let n = ((value as f64) / (s.signature as f64)).round().clamp(1.0, top as f64) as u32;
        for k in [n.saturating_sub(1).max(1), n, (n + 1).min(top)] {
            let d = (s.signature as i64 * k as i64 - v).abs();
            if !c.iter().any(|(_, o, ok)| std::ptr::eq(*o, s) && *ok == k) {
                c.push((d, s, k));
            }
        }
    }
    c.sort_by(|a, b| a.0.cmp(&b.0).then(a.2.cmp(&b.2)));
    let item = |(d, s, k): &(i64, &Sig, u32)| {
        json!({
            "name": s.name, "short": short(&s.name), "kind": s.kind, "rocks": k, "each": s.signature,
            "total": s.signature as u64 * *k as u64, "off": (s.signature as i64 * *k as i64) - v, "exact": *d == 0,
        })
    };
    let allowed = ((value as f64) * tolerance.clamp(0.0, 0.02)).round() as i64;
    let best = c.first().filter(|(d, _, _)| *d <= allowed).map(item);
    let others: Vec<Value> = c.iter().skip(if best.is_some() { 1 } else { 0 }).take(3).map(item).collect();
    json!({ "value": value, "best": best, "others": others, "known": table.sigs.len() })
}

/// Other numbers a misread might really be, most likely first: a lone 1-like
/// mark just before the number joined on ("i 7.200" → 17200), then one digit
/// swapped for the one it's most often mistaken for (1↔7, 3↔8, 5↔6, 6↔8, 0↔8).
/// Used only to find a known signature when the plain reading has none.
pub fn alternatives(text: &str, read: u32) -> Vec<u32> {
    let mut out: Vec<u32> = Vec::new();
    let mut add = |v: u32| { if v != read && (100..=9_999_999).contains(&v) && !out.contains(&v) { out.push(v); } };
    // A 1 read as a letter, cut off by a space: "i 7.200", "l 4,270".
    let s = read.to_string();
    for w in text.split_whitespace().collect::<Vec<_>>().windows(2) {
        let lone = matches!(w[0], "i" | "l" | "I" | "|" | "!" | "1");
        let next: String = w[1].chars().filter(|c| c.is_ascii_digit()).collect();
        if lone && next == s {
            if let Ok(v) = format!("1{s}").parse() { add(v); }
        }
    }
    const SWAP: &[(char, char)] = &[('1', '7'), ('7', '1'), ('3', '8'), ('8', '3'), ('5', '6'), ('6', '5'), ('6', '8'), ('8', '6'), ('0', '8'), ('8', '0')];
    let ch: Vec<char> = s.chars().collect();
    for i in 0..ch.len() {
        for (a, b) in SWAP {
            if ch[i] == *a {
                let mut t = ch.clone();
                t[i] = *b;
                if let Ok(v) = t.iter().collect::<String>().parse() { add(v); }
            }
        }
    }
    out
}

/// The reading to use: the plain one if it's a known signature, else the one
/// alternative that is (only when exactly one is), else the plain one.
/// Returns the value and whether it matched a known signature.
pub fn best_reading(table: &Table, text: &str, read: u32, tolerance: f64) -> (u32, bool) {
    let known = |v: u32| match_value(table, v, tolerance).get("best").is_some_and(|b| !b.is_null());
    if known(read) {
        return (read, true);
    }
    let hits: Vec<u32> = alternatives(text, read).into_iter().filter(|v| known(*v)).collect();
    if hits.len() == 1 { (hits[0], true) } else { (read, false) }
}

/// What each character read from the HUD could really be. A real digit is
/// itself; a letter is the digits it's mistaken for; anything else unknown.
fn could_be(c: char) -> Option<&'static [u8]> {
    Some(match c {
        '0' => b"0", '1' => b"1", '2' => b"2", '3' => b"3", '4' => b"4",
        '5' => b"5", '6' => b"6", '7' => b"7", '8' => b"8", '9' => b"9",
        'o' | 'O' | 'D' | 'Q' | 'U' | 'u' => b"0836",
        's' | 'S' | '$' => b"568",
        'l' | 'I' | 'i' | '|' | '!' | '\'' | '`' | 'j' | 'J' | 'f' | 'r' => b"17",
        't' | 'T' | 'v' | 'V' | 'y' | 'Y' | '/' | '?' => b"71",
        'z' | 'Z' => b"2",
        'B' | '&' => b"83",
        'e' | 'E' | 'c' | 'C' => b"6830",
        'g' | 'q' => b"9",
        'b' | 'G' => b"60",
        'a' | 'A' | 'h' => b"4",
        'n' => b"0",
        _ => return None,
    })
}

/// Known signatures a badly read grouped number could be: in "0,s7t" or
/// "o,sve" each letter stands for the digits it looks like, a first digit
/// read as 0 could be any digit, and one unreadable mark could be any digit.
/// Only words shaped like a grouped number (1–3 then groups of 3), or 4–5
/// marks with at least two real digits, are tried. Every match is a known
/// signature (exactly, or within the tolerance).
pub fn pattern_values(table: &Table, text: &str, tolerance: f64) -> Vec<u32> {
    let mut hits: Vec<u32> = Vec::new();
    if table.sigs.is_empty() {
        return hits;
    }
    for word in text.split(|c: char| c.is_whitespace()) {
        let word = word.trim_matches(|c: char| matches!(c, '"' | '(' | ')' | ':' | ';'));
        let groups: Vec<&str> = word.split([',', '.']).collect();
        let grouped = groups.len() >= 2 && (1..=3).contains(&groups[0].chars().count()) && groups[1..].iter().all(|g| g.chars().count() == 3);
        let flat = groups.len() == 1 && (4..=5).contains(&word.chars().count()) && word.chars().filter(|c| c.is_ascii_digit()).count() >= 2;
        if !grouped && !flat {
            continue;
        }
        let marks: Vec<char> = groups.concat().chars().collect();
        if marks.len() < 4 || marks.iter().all(|c| c.is_ascii_digit()) {
            continue;
        }
        let mut sets: Vec<Vec<u8>> = Vec::new();
        let mut unknown = 0;
        for (i, c) in marks.iter().enumerate() {
            let set: Vec<u8> = match could_be(*c) {
                // A first digit can't be 0: read as 0 or o, it's really another digit.
                Some(d) if i == 0 && d.iter().all(|x| *x == b'0' || !c.is_ascii_digit()) && (*c == '0' || d.contains(&b'0')) => b"123456789".to_vec(),
                Some(d) => d.to_vec(),
                None => {
                    unknown += 1;
                    b"0123456789".to_vec()
                }
            };
            sets.push(set);
        }
        let combos: usize = sets.iter().map(|s| s.len()).product();
        if unknown > 1 || combos > 20_000 {
            continue;
        }
        let mut idx = vec![0usize; sets.len()];
        'all: loop {
            let digits: String = idx.iter().zip(&sets).map(|(i, s)| s[*i] as char).collect();
            if !digits.starts_with('0') {
                if let Ok(v) = digits.parse::<u32>() {
                    if !hits.contains(&v) && match_value(table, v, tolerance).get("best").is_some_and(|b| !b.is_null()) {
                        hits.push(v);
                    }
                }
            }
            for k in (0..idx.len()).rev() {
                idx[k] += 1;
                if idx[k] < sets[k].len() {
                    continue 'all;
                }
                idx[k] = 0;
            }
            break;
        }
    }
    hits
}

/// One frame's text, read as a signature.
#[derive(Debug, Clone, PartialEq)]
pub struct Reading {
    /// The plain reading if it's a known signature or nothing better was
    /// found; else the known signatures it could be (at most six), any of
    /// which the next frames can confirm.
    pub values: Vec<u32>,
    /// The values are known signatures.
    pub known: bool,
    /// They had to be put right from what was read.
    pub fixed: bool,
}

/// One frame's text, read as a signature. The plain reading wins when it's
/// known; else the known values that a misread digit (see `alternatives`)
/// or a badly read grouped number (see `pattern_values`) could be, when
/// there are six or fewer; else the plain reading as it is.
pub fn resolve(table: &Table, text: &str, tolerance: f64) -> Option<Reading> {
    let plain = digits(text);
    let known = |v: u32| match_value(table, v, tolerance).get("best").is_some_and(|b| !b.is_null());
    // "0,s10" reads plainly as 510, but the 0 before the comma says a digit was lost.
    let lost_lead = text.split_whitespace().any(|w| {
        let g: Vec<&str> = w.split([',', '.']).collect();
        g.len() >= 2 && matches!(g[0], "0" | "o" | "O")
    });
    if let Some(v) = plain {
        if known(v) && !lost_lead {
            return Some(Reading { values: vec![v], known: true, fixed: false });
        }
    }
    let mut hits: Vec<u32> = plain.map(|v| alternatives(text, v).into_iter().filter(|a| known(*a)).collect()).unwrap_or_default();
    for v in pattern_values(table, text, tolerance) {
        if !hits.contains(&v) {
            hits.push(v);
        }
    }
    if (1..=6).contains(&hits.len()) {
        hits.sort_unstable();
        return Some(Reading { values: hits, known: true, fixed: true });
    }
    plain.map(|v| Reading { values: vec![v], known: false, fixed: false })
}

/// Pick what a few seconds of frames agree on. Each frame gives the values it
/// could be; a value counts once per frame. A known signature read cleanly
/// is shown at once; a put-right one needs two frames and more frames than
/// any other put-right value; an unknown number needs three frames.
pub fn agree(frames: &[Reading]) -> Option<(u32, bool)> {
    let last = frames.last()?;
    if last.known && !last.fixed {
        return Some((last.values[0], true));
    }
    let count = |v: u32, fixed: bool| frames.iter().filter(|f| f.fixed == fixed && f.known == fixed && f.values.contains(&v)).count()
        + frames.iter().filter(|f| f.known && !f.fixed && f.values.contains(&v)).count() * usize::from(fixed);
    if last.fixed {
        let mut best: Vec<(usize, u32)> = last.values.iter().map(|v| (count(*v, true), *v)).collect();
        best.sort_by(|a, b| b.cmp(a));
        let top = best[0];
        if top.0 >= 2 && best.get(1).is_none_or(|b| b.0 < top.0) {
            return Some((top.1, true));
        }
        return None;
    }
    let v = last.values[0];
    (frames.iter().filter(|f| !f.known && f.values == [v]).count() >= 3).then_some((v, false))
}

/// Digits in a line of text read from the screen: "17,080" or "RS 17080" → 17080.
/// Only a run of 3 to 7 digits (with thousands separators) counts.
pub fn digits(text: &str) -> Option<u32> {
    // Text recognition sometimes reads HUD digits as look-alike letters
    // ("1O,84O", "l2 840"): next to a digit, read those as digits.
    let look = |c: char| match c { 'O' | 'o' | 'D' | 'Q' => Some('0'), 'l' | 'I' | '|' | 'i' | '!' => Some('1'), 'S' | 's' => Some('5'), 'B' => Some('8'), 'Z' | 'z' => Some('2'), _ => None };
    // A whole word shaped like a grouped number ("z,ooo", "l2.84O") is one,
    // even with no real digit in it: 2,000.
    let grouped = |w: &str| {
        let m: String = w.chars().map(|c| if c.is_ascii_digit() || c == ',' || c == '.' { c } else { look(c).unwrap_or('x') }).collect();
        let parts: Vec<&str> = m.split([',', '.']).collect();
        let ok = parts.len() >= 2 && (1..=3).contains(&parts[0].len()) && parts[1..].iter().all(|p| p.len() == 3)
            && parts.iter().all(|p| p.chars().all(|c| c.is_ascii_digit()));
        ok.then_some(m)
    };
    let text: String = text.split(' ').map(|w| grouped(w).unwrap_or_else(|| w.to_string())).collect::<Vec<_>>().join(" ");
    let raw: Vec<char> = text.chars().collect();
    let fixed: String = raw.iter().enumerate().map(|(i, &c)| {
        let near = |j: Option<usize>| j.and_then(|j| raw.get(j)).is_some_and(|n| n.is_ascii_digit());
        match look(c) {
            Some(d) if near(i.checked_sub(1)) || near(Some(i + 1)) => d,
            _ => c,
        }
    }).collect();
    let text = fixed.as_str();
    let mut best: Option<String> = None;
    let mut cur = String::new();
    let flush = |cur: &mut String, best: &mut Option<String>| {
        if cur.len() >= 3 && cur.len() <= 7 && best.as_ref().map(|b| cur.len() > b.len()).unwrap_or(true) {
            *best = Some(cur.clone());
        }
        cur.clear();
    };
    let chars: Vec<char> = text.chars().collect();
    for (i, ch) in chars.iter().enumerate() {
        if ch.is_ascii_digit() {
            cur.push(*ch);
        } else if (*ch == ',' || *ch == '.' || *ch == ' ' || *ch == '\u{a0}') && !cur.is_empty() && cur.len() <= 4
            && (1..=3).all(|k| chars.get(i + k).is_some_and(|n| n.is_ascii_digit()))
            && !chars.get(i + 4).is_some_and(|n| n.is_ascii_digit())
        {
            // thousands separator (a group of exactly three digits follows): keep going
        } else {
            flush(&mut cur, &mut best);
        }
    }
    flush(&mut cur, &mut best);
    best.and_then(|b| b.parse().ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_look_alike_letters_next_to_digits() {
        assert_eq!(digits("1O,84O"), Some(10840));
        assert_eq!(digits("RS l7,080"), Some(17080));
        assert_eq!(digits("RS 3S55"), Some(3555));
        // Words stay words.
        assert_eq!(digits("SOLD 4270"), Some(4270));
        // The HUD's pin icon read as a "9" doesn't join the number.
        assert_eq!(digits("9 12.000"), Some(12000));
        assert_eq!(digits("\" 9 15,600 ."), Some(15600));
        assert_eq!(digits("9S 12000"), Some(12000));
        // A grouped number read entirely as letters, after the pin icon.
        assert_eq!(digits("2 z,ooo"), Some(2000));
        assert_eq!(digits("9 z,ooo"), Some(2000));
        assert_eq!(digits("q lz,ooo"), Some(12000));
        // Words without that shape stay words.
        assert_eq!(digits("Zoo"), None);
    }

    #[test]
    fn misreads_find_the_known_signature() {
        let t = table();
        // 17,200 = Raw Ice ×4. A 7 read as a 1, and a 1 read as "i" before a space.
        assert_eq!(best_reading(&t, "9 11,200", 11200, 0.0), (17200, true));
        assert_eq!(best_reading(&t, "i 7.200", 7200, 0.0), (17200, true));
        // Already known: kept.
        assert_eq!(best_reading(&t, "9 17,080", 17080, 0.0), (17080, true));
        // Nothing near: kept as read, not known.
        assert_eq!(best_reading(&t, "999", 999, 0.0), (999, false));
        assert!(alternatives("i 7.200", 7200).contains(&17200));
    }

    #[test]
    fn badly_read_grouped_numbers_find_the_known_signature() {
        let mut t = table();
        t.merge("y", vec![Sig { name: "Borase (Ore)".into(), signature: 3570, kind: "ship".into(), min: None, max: None }], 1);
        let r = |s: &str| resolve(&t, s, 0.0).unwrap();
        // 3,570 with the 3 read as 0 / o and the 5 as s: a few known values it could be.
        let a = r("9 0,s70");
        assert!(a.known && a.fixed && a.values.contains(&3570), "{a:?}");
        let b = r("Q 3,s7o");
        assert!(b.values.contains(&3570), "{b:?}");
        // Two frames that could each be 3,570 or 8,570 (Aluminum ×2) don't pick one.
        let c = r("Q o,s7o");
        assert!(c.values.contains(&3570) && c.values.contains(&8570), "{c:?}");
        assert_eq!(agree(&[a.clone(), c.clone()]), None);
        // Read cleanly: kept, not "put right".
        assert_eq!(r("9 3,570"), Reading { values: vec![3570], known: true, fixed: false });
        assert_eq!(r("9 17,200").values, vec![17200]);
        // Old fixes still work.
        assert_eq!(r("9 11,200"), Reading { values: vec![17200], known: true, fixed: true });
        // Nothing it could be: the plain reading, not known.
        assert_eq!(r("999"), Reading { values: vec![999], known: false, fixed: false });
        assert_eq!(resolve(&t, "hello", 0.0), None);
        assert!(pattern_values(&t, "Solo Tool", 0.0).is_empty());
        // Frames agree on the value they share.
        assert_eq!(agree(&[a.clone()]), None);
        assert_eq!(agree(&[a.clone(), b.clone()]), Some((3570, true)));
        // A clean known reading shows at once; an unknown number needs three.
        assert_eq!(agree(&[r("9 3,570")]), Some((3570, true)));
        assert_eq!(agree(&[r("999"), r("999")]), None);
        assert_eq!(agree(&[r("999"), r("999"), r("999")]), Some((999, false)));
    }

    fn table() -> Table {
        let mut t = Table::default();
        let s = |n: &str, v: u32| Sig { name: n.into(), signature: v, kind: "ship".into(), min: Some(4), max: Some(6) };
        t.merge("x", vec![s("Iron (Ore)", 4270), s("Copper (Ore)", 4240), s("Aluminum (Ore)", 4285), s("Raw Ice", 4300), s("Raw Silicon", 4255)], 1);
        t
    }

    #[test]
    fn reads_multiples() {
        let m = match_value(&table(), 17080, 0.0);
        assert_eq!(m["best"]["short"], "Iron");
        assert_eq!(m["best"]["rocks"], 4);
        assert_eq!(m["best"]["exact"], true);
        assert_eq!(m["others"].as_array().unwrap().len(), 3);
        // 12,840 is no exact match: nothing counts at "exact", Aluminum ×3 within 1%.
        assert!(match_value(&table(), 12840, 0.0)["best"].is_null());
        let near = match_value(&table(), 12840, 0.01);
        assert_eq!(near["best"]["short"], "Aluminum");
        assert_eq!(near["best"]["off"], 15);
        assert_eq!(match_value(&table(), 12900, 0.0)["best"]["short"], "Ice");
    }

    #[test]
    fn reads_wiki_answers() {
        let v = json!({"data": {"resources": [
            {"group_name": "SpaceShip_Mineables", "mining_type": "ship", "resource_kind": "mineable", "resources": [
                {"name": "Iron (Ore)", "signature": 4270, "clustering": {"min_size": 4, "max_size": 6}},
                {"name": "", "signature": 1}]},
            {"group_name": "Salvage_BrokenShips_Normal", "resource_kind": "salvage", "resources": [
                {"name": "Debris (C2)", "signature": 2400, "clustering": null}]}]}});
        let s = parse_location(&v);
        assert_eq!(s.len(), 2);
        assert_eq!((s[0].signature, s[0].kind.as_str(), s[0].max), (4270, "ship", Some(6)));
        assert_eq!((s[1].kind.as_str(), s[1].min), ("salvage", None));
        assert_eq!(slug("Mining Base #X92-IVA"), "mining-base-x92-iva");
        assert_eq!(slug("Adair's Retreat"), "adairs-retreat");
        assert_eq!(short("Raw Ice"), "Ice");
    }

    #[test]
    fn finds_the_number() {
        assert_eq!(digits("17,080"), Some(17080));
        assert_eq!(digits("SIGNATURE 17080"), Some(17080));
        assert_eq!(digits("RS: 8 600"), Some(8600));
        assert_eq!(digits("12"), None);
        assert_eq!(digits(""), None);
    }
}

