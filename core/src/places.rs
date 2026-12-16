//! Turn Game.log location codes (e.g. `RR_MIC_LEO`, `Stanton4_NewBabbage`)
//! into readable places. Unknown codes are tidied up rather than dropped.

#[derive(Debug, Clone, PartialEq)]
pub struct Place {
    pub system: String,
    pub planet: Option<String>,
    pub name: String,
}

impl Place {
    /// Outermost first, without repeats: ["Stanton", "microTech", "Port Tressler"].
    pub fn hierarchy(&self) -> Vec<String> {
        let mut v = vec![self.system.clone()];
        if let Some(p) = &self.planet {
            v.push(p.clone());
        }
        if !v.contains(&self.name) && !self.name.is_empty() {
            v.push(self.name.clone());
        }
        v
    }
}

fn planet_from_abbrev(a: &str) -> Option<&'static str> {
    Some(match a.to_ascii_uppercase().as_str() {
        "HUR" => "Hurston",
        "CRU" => "Crusader",
        "ARC" => "ArcCorp",
        "MIC" => "microTech",
        _ => return None,
    })
}

fn stanton_body(code: &str) -> Option<(&'static str, Option<&'static str>)> {
    // (planet, moon)
    Some(match code.to_ascii_lowercase().as_str() {
        "stanton1" => ("Hurston", None),
        "stanton1a" => ("Hurston", Some("Arial")),
        "stanton1b" => ("Hurston", Some("Aberdeen")),
        "stanton1c" => ("Hurston", Some("Magda")),
        "stanton1d" => ("Hurston", Some("Ita")),
        "stanton2" => ("Crusader", None),
        "stanton2a" => ("Crusader", Some("Cellin")),
        "stanton2b" => ("Crusader", Some("Daymar")),
        "stanton2c" => ("Crusader", Some("Yela")),
        "stanton3" => ("ArcCorp", None),
        "stanton3a" => ("ArcCorp", Some("Lyria")),
        "stanton3b" => ("ArcCorp", Some("Wala")),
        "stanton4" => ("microTech", None),
        "stanton4a" => ("microTech", Some("Calliope")),
        "stanton4b" => ("microTech", Some("Clio")),
        "stanton4c" => ("microTech", Some("Euterpe")),
        _ => return None,
    })
}

fn station(planet: &str, point: &str) -> Option<&'static str> {
    Some(match (planet, point.to_ascii_uppercase().as_str()) {
        ("HUR", "LEO") => "Everus Harbor",
        ("CRU", "LEO") => "Seraphim Station",
        ("ARC", "LEO") => "Baijini Point",
        ("MIC", "LEO") => "Port Tressler",
        ("HUR", "L1") => "HUR-L1 Green Glade Station",
        ("HUR", "L2") => "HUR-L2 Faithful Dream Station",
        ("HUR", "L3") => "HUR-L3 Thundering Express Station",
        ("HUR", "L4") => "HUR-L4 Melodic Fields Station",
        ("HUR", "L5") => "HUR-L5 High Course Station",
        ("CRU", "L1") => "CRU-L1 Ambitious Dream Station",
        ("CRU", "L4") => "CRU-L4 Shallow Fields Station",
        ("CRU", "L5") => "CRU-L5 Beautiful Glen Station",
        ("ARC", "L1") => "ARC-L1 Wide Forest Station",
        ("ARC", "L2") => "ARC-L2 Lively Pathway Station",
        ("ARC", "L3") => "ARC-L3 Modern Express Station",
        ("ARC", "L4") => "ARC-L4 Faint Glen Station",
        ("ARC", "L5") => "ARC-L5 Yellow Core Station",
        ("MIC", "L1") => "MIC-L1 Shallow Frontier Station",
        ("MIC", "L2") => "MIC-L2 Long Forest Station",
        ("MIC", "L3") => "MIC-L3 Endless Odyssey Station",
        ("MIC", "L4") => "MIC-L4 Red Crossroads Station",
        ("MIC", "L5") => "MIC-L5 Modern Icarus Station",
        _ => return None,
    })
}

/// "NewBabbage" / "New_Babbage" / "area18" -> "New Babbage" / "Area18"
pub fn tidy(s: &str) -> String {
    let known = [
        ("newbabbage", "New Babbage"),
        ("lorville", "Lorville"),
        ("orison", "Orison"),
        ("area18", "Area18"),
        ("grimhex", "GrimHEX"),
        ("ruinstation", "Ruin Station"),
        ("checkmate", "Checkmate"),
        ("orbituary", "Orbituary"),
    ];
    let key: String = s.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_ascii_lowercase();
    if let Some((_, v)) = known.iter().find(|(k, _)| *k == key) {
        return v.to_string();
    }
    // Split on underscores and on lower→Upper boundaries.
    let mut out = String::new();
    let mut prev_lower = false;
    for c in s.chars() {
        if c == '_' || c == '-' {
            if !out.ends_with(' ') {
                out.push(' ');
            }
            prev_lower = false;
            continue;
        }
        if c.is_ascii_uppercase() && prev_lower {
            out.push(' ');
        }
        prev_lower = c.is_ascii_lowercase();
        out.push(c);
    }
    out.trim().to_string()
}

pub fn resolve(code: &str) -> Place {
    let parts: Vec<&str> = code.split('_').filter(|p| !p.is_empty()).collect();

    // R&R stations: RR_MIC_LEO, RR_HUR_L1
    if parts.len() >= 3 && parts[0].eq_ignore_ascii_case("RR") {
        let p = parts[1].to_ascii_uppercase();
        if let Some(planet) = planet_from_abbrev(&p) {
            let name = station(&p, parts[2])
                .map(str::to_string)
                .unwrap_or_else(|| format!("{}-{} station", p, parts[2..].join(" ")));
            return Place { system: "Stanton".into(), planet: Some(planet.into()), name };
        }
    }

    // Stanton bodies: Stanton4_NewBabbage, Stanton2b_Shubin_SMCa6
    if let Some(first) = parts.first() {
        if let Some((planet, moon)) = stanton_body(first) {
            let rest = tidy(&parts[1..].join("_"));
            let name = if rest.is_empty() { moon.unwrap_or(planet).to_string() } else { rest };
            let planet = match moon {
                Some(m) => format!("{planet} › {m}"),
                None => planet.to_string(),
            };
            return Place { system: "Stanton".into(), planet: Some(planet), name };
        }
    }

    let lower = code.to_ascii_lowercase();
    if lower.contains("levski") {
        return Place { system: "Nyx".into(), planet: Some("Delamar".into()), name: "Levski".into() };
    }
    let system = if code.to_ascii_lowercase().contains("pyro") {
        "Pyro"
    } else if code.to_ascii_lowercase().contains("nyx") {
        "Nyx"
    } else {
        "Stanton"
    };
    Place { system: system.into(), planet: None, name: tidy(code) }
}

fn title(w: &str) -> String {
    let mut c = w.chars();
    match c.next() {
        Some(f) if w.chars().any(|x| x.is_ascii_uppercase()) && w.len() > 1 => f.to_string() + c.as_str(),
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
        None => String::new(),
    }
}

/// "Food_burrito_01_beef_a" -> "Burrito Beef"; "behr_rifle_ballistic_01" -> "Behr Rifle Ballistic"
pub fn item_name(raw: &str) -> String {
    let generic = ["food", "drink", "item", "consumable", "util"];
    let parts: Vec<&str> = raw
        .split(['_', ' '])
        .filter(|p| !p.is_empty())
        .filter(|p| !p.chars().all(|c| c.is_ascii_digit()))
        .filter(|p| p.len() > 1)
        .collect();
    let parts: Vec<&str> = match parts.first() {
        Some(f) if parts.len() > 1 && generic.contains(&f.to_ascii_lowercase().as_str()) => parts[1..].to_vec(),
        _ => parts,
    };
    if parts.is_empty() {
        return raw.to_string();
    }
    parts.iter().map(|p| title(p)).collect::<Vec<_>>().join(" ")
}

/// "SCShop_BurritoBar_Food_RestStop" -> "Burrito Bar Food Rest Stop"
pub fn shop_name(raw: &str) -> String {
    let s = raw.trim();
    let s = ["SCShop_", "Shop_", "SC_Shop_"]
        .iter()
        .find_map(|p| s.strip_prefix(p))
        .unwrap_or(s);
    tidy(s)
}

/// "rrs_specialist_heavy_core_05_01_01" -> "RRS Specialist Heavy Core"
pub fn gear_name(class: &str) -> String {
    let parts: Vec<String> = class
        .split('_')
        .filter(|p| !p.is_empty() && !p.chars().all(|c| c.is_ascii_digit()))
        .enumerate()
        .map(|(i, p)| {
            // Short maker codes at the start (rrs, qrt, r6p, behr) in capitals.
            if i == 0 && p.len() <= 4 && p.chars().any(|c| c.is_ascii_alphabetic()) {
                p.to_ascii_uppercase()
            } else {
                title(p)
            }
        })
        .collect();
    if parts.is_empty() { class.to_string() } else { parts.join(" ") }
}

/// Which equipment slot an attachment port (or worn container) is.
/// None for body parts and other things that aren't gear.
pub fn gear_slot(port: &str, class: &str) -> Option<&'static str> {
    let p = port.to_ascii_lowercase();
    let c = class.to_ascii_lowercase();
    let cosmetic = ["head_itemport", "teeth", "scalp", "beard", "stubble", "eyebrow", "eyedetail", "eyelashes",
        "eyes_itemport", "lens_itemport", "radar", "hair_itemport", "mobiglas"];
    if cosmetic.iter().any(|x| p.contains(x)) {
        return None;
    }
    // Internal body parts that aren't gear.
    let internal = ["nomagicpocket", "head_", "pu_protos", "default_lensdisplay", "inventory_localattach"];
    if internal.iter().any(|x| c.starts_with(x) || c.contains("nomagicpocket")) || c == "null" || c == "default" {
        return None;
    }
    Some(if p.starts_with("magazine_attach") {
        "Magazines"
    } else if p.contains("helmet") || c.contains("_helmet") {
        "Helmet"
    } else if p.contains("hat_itemport") {
        "Headwear"
    } else if p.contains("torso") || p.contains("core") || c.contains("_core") {
        "Core"
    } else if p.contains("arms") || c.contains("_arms") {
        "Arms"
    } else if p.contains("legs") || c.contains("_legs") {
        "Legs"
    } else if p.contains("backpack") || c.contains("backpack") {
        "Backpack"
    } else if p.contains("body_itemport") || p.contains("undersuit") || c.contains("undersuit") {
        "Undersuit"
    } else if p.contains("eye_accessories") {
        "Eyewear"
    } else if p.contains("wep") || p.contains("weapon") || p.contains("sidearm") {
        "Weapon"
    } else if p.contains("gadget") || p.contains("utility") || p.contains("medpen") || p.contains("multitool") {
        "Utility"
    } else {
        return None;
    })
}

/// "DRAK_Cutlass_Black_2001462963" -> "Drake Cutlass Black"
pub fn ship_name(raw: &str) -> String {
    let makers = [
        ("AEGS", "Aegis"), ("ANVL", "Anvil"), ("AOPO", "Aopoa"), ("ARGO", "Argo"), ("BANU", "Banu"),
        ("CNOU", "C.O."), ("CRUS", "Crusader"), ("DRAK", "Drake"), ("ESPR", "Esperia"), ("GAMA", "Gatac"),
        ("GRIN", "Greycat"), ("KRIG", "Kruger"), ("MISC", "MISC"), ("MRAI", "Mirai"), ("ORIG", "Origin"),
        ("RSI", "RSI"), ("TMBL", "Tumbril"), ("VNCL", "Vanduul"), ("XIAN", "Aopoa"), ("XNAA", "Aopoa"),
    ];
    let mut parts: Vec<&str> = raw.split(['_', ' ']).filter(|p| !p.is_empty()).collect();
    while parts.len() > 1 && parts.last().map(|p| p.len() >= 4 && p.chars().all(|c| c.is_ascii_digit())).unwrap_or(false) {
        parts.pop();
    }
    if let Some(first) = parts.first().copied() {
        if let Some((_, m)) = makers.iter().find(|(k, _)| k.eq_ignore_ascii_case(first)) {
            parts[0] = m;
        }
    }
    parts.join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn places() {
        let p = resolve("RR_MIC_LEO");
        assert_eq!(p.hierarchy(), vec!["Stanton", "microTech", "Port Tressler"]);
        assert_eq!(resolve("RR_HUR_L2").name, "HUR-L2 Faithful Dream Station");
        assert_eq!(resolve("Stanton4_NewBabbage").hierarchy(), vec!["Stanton", "microTech", "New Babbage"]);
        assert_eq!(resolve("Stanton2b_ShubinSMCa6").hierarchy(), vec!["Stanton", "Crusader › Daymar", "Shubin SMCa6"]);
        assert_eq!(resolve("Pyro_RuinStation").system, "Pyro");
        assert_eq!(ship_name("DRAK_Cutlass_Black_2001462963"), "Drake Cutlass Black");
        assert_eq!(ship_name("Anvil Arrow"), "Anvil Arrow");
        assert_eq!(ship_name("MISC_Prospector 123456"), "MISC Prospector");
        assert_eq!(ship_name("GLSN_Shiv_9851234567"), "GLSN Shiv");
        assert_eq!(gear_name("rrs_specialist_heavy_core_05_01_01"), "RRS Specialist Heavy Core");
        assert_eq!(gear_name("qrt_mask_01_01_04"), "QRT Mask");
        assert_eq!(gear_name("behr_rifle_ballistic_03_mag"), "BEHR Rifle Ballistic Mag");
        assert_eq!(gear_slot("Hat_ItemPort", "qrt_mask_01_01_04"), Some("Headwear"));
        assert_eq!(gear_slot("magazine_attach_3", "behr_rifle_ballistic_03_mag"), Some("Magazines"));
        assert_eq!(gear_slot("Teeth_ItemPort", "Head_Teeth"), None);
        assert_eq!(gear_slot("mobiglas_attach", "MobiGlas"), None);
        assert_eq!(gear_slot("Body_ItemPort", "body_nomagicpocket"), None);
        assert_eq!(resolve("Nyx_Levski").hierarchy(), vec!["Nyx", "Delamar", "Levski"]);
        assert_eq!(gear_slot("", "rrs_combat_heavy_backpack_05_01_01"), Some("Backpack"));
    }
}
