//! Your Star Citizen keybindings, read from the game's own files (read-only):
//!
//! * `user/client/0/Profiles/default/actionmaps.xml`: what you've changed.
//!   The game only writes rebinds here, not the defaults.
//! * `user/client/0/controls/mappings/*.xml`: layouts exported from
//!   Options › Keybindings (same format).
//!
//! Input codes look like `kb1_lalt+n`, `mo1_mouse2`, `js2_button7`, `js1_rotz`,
//! `js1_hat1_up` or `gp1_shoulderl`; `kb1_ ` (a space) means "unbound".

use anyhow::{Context, Result};
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Device {
    /// "keyboard", "mouse", "joystick" or "gamepad"
    pub kind: String,
    /// 1, 2, … as the game numbers them (js1, js2).
    pub instance: u32,
    /// The name Windows gives the device, e.g. "VKB-Sim Gladiator EVO R".
    pub product: String,
    /// Shorter, friendlier name with a side when it has one.
    pub name: String,
    /// "left" / "right" when the name says so.
    pub side: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Bind {
    /// The game's group, e.g. "spaceship_movement".
    pub map: String,
    /// Readable group, e.g. "Flight › Movement".
    pub group: String,
    /// "Flight", "On foot", "EVA", "Vehicles", "Mining & salvage", "Turrets", "Interface" or "Other"
    pub mode: String,
    /// The game's action id, e.g. "v_toggle_landing_gear".
    pub action: String,
    /// Readable action, e.g. "Toggle landing gear".
    pub label: String,
    /// The raw input code.
    pub input: String,
    pub device: String,
    pub instance: u32,
    /// Keys/buttons in order, e.g. ["Left Alt", "N"] or ["Button 7"].
    pub keys: Vec<String>,
    /// True when you cleared the bind on purpose.
    pub unbound: bool,
    /// "Tap", "Hold", "Double-tap" … when the file says.
    pub how: Option<String>,
    /// Where it is in the game: Options › Keybindings › Advanced Controls
    /// Customization › this section (e.g. "Flight - Quantum Travel").
    pub menu: String,
    /// True when a source confirms the section; false for our best guess.
    pub menu_sure: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Layout {
    pub path: String,
    /// "Your keybindings" for actionmaps.xml, else the exported layout's name.
    pub name: String,
    pub modified: Option<String>,
    pub devices: Vec<Device>,
    pub binds: Vec<Bind>,
}

/// Default keyboard & mouse keys and the names of every action, as the game's
/// own Options › Keybindings screen shows them. A few rows come from the Star
/// Citizen Wiki's controls guide (CC BY-SA 4.0, credited in the app) or from
/// published lists; those say so in `from`. The game keeps its own defaults in
/// its packed files, which Bastion doesn't open.
pub fn defaults() -> serde_json::Value {
    serde_json::from_str(include_str!("../data/keybind_defaults.json")).unwrap_or_default()
}

#[derive(serde::Deserialize)]
struct Known {
    mode: String,
    group: String,
    label: String,
    menu: String,
    action: Option<String>,
}

/// The game's name and section for an action. Some actions are listed in more
/// than one section (the map, say), so the one in `menu` wins.
fn known(menu: &str, action: &str) -> Option<&'static Known> {
    static ALL: std::sync::OnceLock<Vec<Known>> = std::sync::OnceLock::new();
    let all = ALL.get_or_init(|| serde_json::from_value(defaults()["binds"].take()).unwrap_or_default());
    let mut same = all.iter().filter(|k| k.action.as_deref() == Some(action));
    let first = same.next()?;
    if first.menu == menu {
        return Some(first);
    }
    let mut more = same.peekable();
    if more.peek().is_none() {
        return Some(first);
    }
    more.find(|k| k.menu == menu)
}

/// Every keybinding file for an install folder (e.g. …\StarCitizen\LIVE).
pub fn files(install: &Path) -> Vec<PathBuf> {
    let base = install.join("user").join("client").join("0");
    let mut out = Vec::new();
    let main = base.join("Profiles").join("default").join("actionmaps.xml");
    if main.is_file() {
        out.push(main);
    }
    if let Ok(rd) = std::fs::read_dir(base.join("controls").join("mappings")) {
        let mut v: Vec<PathBuf> = rd.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("xml"))).collect();
        v.sort();
        out.extend(v);
    }
    out
}

pub fn read(path: &Path) -> Result<Layout> {
    let text = std::fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
    let mut l = parse(&text)?;
    l.path = path.display().to_string();
    let file = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    if file.eq_ignore_ascii_case("actionmaps") {
        l.name = "Your keybindings".into();
    } else if l.name.is_empty() {
        l.name = file.trim_start_matches("layout_").replace('_', " ");
    }
    l.modified = std::fs::metadata(path).and_then(|m| m.modified()).ok().map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339());
    Ok(l)
}

pub fn parse(text: &str) -> Result<Layout> {
    // The game sometimes leaves a byte-order mark.
    let doc = roxmltree::Document::parse(text.trim_start_matches('\u{feff}')).context("not a keybindings file")?;
    let mut name = String::new();
    let mut devices: Vec<Device> = Vec::new();
    let mut binds = Vec::new();
    for n in doc.descendants().filter(|n| n.is_element()) {
        match n.tag_name().name() {
            "ActionProfiles" | "ActionMaps" if name.is_empty() => {
                if let Some(p) = n.attribute("profileName") {
                    if p != "default" {
                        name = p.to_string();
                    }
                }
            }
            "CustomisationUIHeader" => {
                if let Some(l) = n.attribute("label") {
                    name = l.to_string();
                }
            }
            "options" => {
                let (Some(kind), Some(inst)) = (n.attribute("type"), n.attribute("instance").and_then(|i| i.parse().ok())) else { continue };
                let product = n.attribute("Product").map(clean_product).unwrap_or_default();
                if product.is_empty() || devices.iter().any(|d| d.kind == kind && d.instance == inst) {
                    continue;
                }
                let (nice, side) = friendly(&product);
                devices.push(Device { kind: kind.to_string(), instance: inst, product, name: nice, side });
            }
            "rebind" => {
                let Some(input) = n.attribute("input") else { continue };
                let Some(action) = n.parent_element().filter(|p| p.tag_name().name() == "action") else { continue };
                let Some(map) = action.parent_element().and_then(|m| m.attribute("name")) else { continue };
                let act = action.attribute("name").unwrap_or_default();
                let (device, instance, keys, unbound) = decode(input);
                let how = how(n.attribute("activationMode"), n.attribute("multiTap"));
                let (mode, group) = group(map);
                let (menu, menu_sure) = menu_section(map);
                let mut b = Bind {
                    map: map.to_string(), group, mode: mode.to_string(), action: act.to_string(), label: label(act),
                    input: input.to_string(), device, instance, keys, unbound, how, menu: menu.to_string(), menu_sure,
                };
                // Call it what the game calls it, so it lines up with the default.
                if let Some(k) = known(&b.menu, act) {
                    b.label = k.label.clone();
                    b.mode = k.mode.clone();
                    b.group = k.group.clone();
                    b.menu = k.menu.clone();
                    b.menu_sure = true;
                }
                binds.push(b);
            }
            _ => {}
        }
    }
    Ok(Layout { path: String::new(), name, modified: None, devices, binds })
}

/// " VKB-Sim Gladiator EVO R    {0200231D-0000-0000-0000-504944564944}" -> "VKB-Sim Gladiator EVO R"
fn clean_product(p: &str) -> String {
    p.split('{').next().unwrap_or("").split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Shorter names for common sticks, and which hand it's for.
fn friendly(product: &str) -> (String, Option<String>) {
    let low = product.to_ascii_lowercase();
    let words: Vec<&str> = low.split(|c: char| !c.is_ascii_alphanumeric()).collect();
    let side = if low.contains("left") || words.contains(&"l") || low.starts_with("left") || low.contains("lh ") {
        Some("left".to_string())
    } else if low.contains("right") || words.contains(&"r") || low.contains("rh ") {
        Some("right".to_string())
    } else {
        None
    };
    let name = product.replace("VKB-Sim", "VKB").replace("VPC ", "Virpil ").replace("  ", " ");
    (name.trim().to_string(), side)
}

fn decode(input: &str) -> (String, u32, Vec<String>, bool) {
    let (prefix, rest) = input.split_once('_').unwrap_or((input, ""));
    let digits: String = prefix.chars().filter(|c| c.is_ascii_digit()).collect();
    let instance = digits.parse().unwrap_or(1);
    let device = match prefix.trim_end_matches(|c: char| c.is_ascii_digit()) {
        "kb" => "keyboard",
        "mo" => "mouse",
        "js" => "joystick",
        "gp" => "gamepad",
        _ => "other",
    }
    .to_string();
    let rest = rest.trim();
    if rest.is_empty() {
        return (device, instance, vec![], true);
    }
    let keys = rest.split('+').map(|k| key_name(&device, k.trim())).collect();
    (device, instance, keys, false)
}

fn key_name(device: &str, k: &str) -> String {
    let named = match k {
        "lalt" => "Left Alt", "ralt" => "Right Alt", "lctrl" => "Left Ctrl", "rctrl" => "Right Ctrl",
        "lshift" => "Left Shift", "rshift" => "Right Shift", "space" => "Space", "tab" => "Tab", "enter" => "Enter",
        "escape" => "Esc", "backspace" => "Backspace", "capslock" => "Caps Lock", "insert" => "Insert", "delete" => "Delete",
        "home" => "Home", "end" => "End", "comma" => ",", "period" => ".", "lbracket" => "[", "rbracket" => "]", "semicolon" => ";", "apostrophe" => "'",
        "slash" => "/", "backslash" => "\\", "minus" => "-", "equals" => "=", "tilde" | "grave" => "`", "pgup" => "Page Up", "pgdn" => "Page Down",
        "up" => "↑", "down" => "↓", "left" => "←", "right" => "→",
        "mouse1" => "Left click", "mouse2" => "Right click", "mouse3" => "Middle click", "mouse4" => "Mouse 4", "mouse5" => "Mouse 5",
        "mwheel" => "Wheel up/down", "mwheel_up" => "Wheel up", "mwheel_down" => "Wheel down", "maxis_x" => "Mouse left/right", "maxis_y" => "Mouse up/down",
        "x" if device == "joystick" || device == "gamepad" => "X axis",
        "y" if device == "joystick" || device == "gamepad" => "Y axis",
        "z" if device == "joystick" => "Z axis",
        "rotx" => "X rotation", "roty" => "Y rotation", "rotz" => "Twist",
        "shoulderl" => "LB", "shoulderr" => "RB", "triggerl_btn" => "LT", "triggerr_btn" => "RT",
        "thumbl" => "Left stick click", "thumbr" => "Right stick click", "thumblx" => "Left stick ←→", "thumbly" => "Left stick ↑↓",
        "thumbrx" => "Right stick ←→", "thumbry" => "Right stick ↑↓", "back" => "View", "start" => "Menu",
        "dpad_up" => "D-pad ↑", "dpad_down" => "D-pad ↓", "dpad_left" => "D-pad ←", "dpad_right" => "D-pad →",
        _ => "",
    };
    if !named.is_empty() {
        return named.to_string();
    }
    if let Some(n) = k.strip_prefix("button") {
        return format!("Button {n}");
    }
    if let Some(n) = k.strip_prefix("slider") {
        return format!("Slider {n}");
    }
    if let Some(h) = k.strip_prefix("hat") {
        // "1_up" -> "Hat 1 ↑"
        let (n, dir) = h.split_once('_').unwrap_or((h, ""));
        let arrow = match dir { "up" => "↑", "down" => "↓", "left" => "←", "right" => "→", d => d };
        return format!("Hat {n} {arrow}").trim().to_string();
    }
    if let Some(f) = k.strip_prefix('f').filter(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit())) {
        return format!("F{f}");
    }
    if let Some(n) = k.strip_prefix("np_") {
        return format!("Numpad {}", n.replace("add", "+").replace("subtract", "−").replace("multiply", "×").replace("divide", "/").replace("period", "."));
    }
    if k.chars().count() == 1 {
        return k.to_ascii_uppercase();
    }
    k.replace('_', " ")
}

fn how(mode: Option<&str>, taps: Option<&str>) -> Option<String> {
    if let Some(t) = taps.and_then(|t| t.parse::<u32>().ok()).filter(|&t| t > 1) {
        return Some(if t == 2 { "Double-tap".into() } else { format!("{t}× tap") });
    }
    let m = mode?.to_ascii_lowercase();
    Some(if m.contains("double") {
        "Double-tap"
    } else if m.contains("hold") || m.contains("delayed") {
        "Hold"
    } else if m.contains("tap") || m == "press" || m.contains("press") {
        "Tap"
    } else {
        return None;
    }
    .into())
}

/// The game's map name -> (mode, readable group).
fn group(map: &str) -> (&'static str, String) {
    let m = map.to_ascii_lowercase();
    let part = |p: &str| {
        let s = m.trim_start_matches(p).trim_start_matches('_');
        let s = if s.is_empty() { "general".to_string() } else { s.replace('_', " ") };
        let mut c = s.chars();
        c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
    };
    let (mode, sub) = if m.starts_with("spaceship") {
        let sub = part("spaceship");
        if ["Mining", "Salvage"].iter().any(|x| sub.starts_with(x)) {
            ("Mining & salvage", sub)
        } else if sub.starts_with("Turret") {
            ("Turrets", sub)
        } else {
            ("Flight", sub)
        }
    } else if m.starts_with("turret") {
        ("Turrets", part("turret"))
    } else if m.starts_with("mining") || m.starts_with("salvage") {
        ("Mining & salvage", part(""))
    } else if m.starts_with("vehicle") || m.starts_with("ground_vehicle") {
        ("Vehicles", part(if m.starts_with("vehicle") { "vehicle" } else { "ground_vehicle" }))
    } else if m.starts_with("player") || m == "prone" || m.starts_with("incapacitated") {
        ("On foot", part("player"))
    } else if m.contains("eva") || m.contains("zero_gravity") {
        ("EVA", part(""))
    } else if m.starts_with("ui") || m.contains("mobiglas") || m.contains("starmap") || m.contains("camera") || m == "default" {
        ("Interface", part(""))
    } else {
        ("Other", part(""))
    };
    (mode, format!("{mode} › {sub}"))
}

/// The section of the game's keybindings screen an action map is listed under,
/// with `true` when we're sure. The section names are the game's own.
fn menu_section(map: &str) -> (&'static str, bool) {
    let m = map.to_ascii_lowercase();
    let starts = |p: &str| m.starts_with(p);
    match () {
        _ if starts("seat_general") => ("Vehicles - Seats and Operator Modes", true),
        _ if starts("spaceship_general") => ("Vehicles - Cockpit", true),
        _ if starts("vehicle_mfd") => ("Vehicles - Multi Function Displays (MFDs)", true),
        _ if starts("vehicle_mobiglas") => ("Vehicle - Mobiglas", true),
        _ if starts("spaceship_view") => ("Vehicles - View", true),
        _ if starts("spaceship_movement") => ("Flight - Movement", true),
        _ if starts("spaceship_quantum") => ("Flight - Quantum Travel", true),
        _ if starts("spaceship_docking") => ("Flight - Docking", true),
        _ if starts("spaceship_targeting_advanced") => ("Vehicles - Target Cycling", true),
        _ if starts("spaceship_targeting") => ("Vehicles - Targeting", true),
        _ if starts("spaceship_target_hailing") => ("Flight - Target Hailing", true),
        _ if starts("spaceship_radar") => ("Flight - Radar", true),
        _ if starts("spaceship_scanning") => ("Vehicles - Scanning", true),
        _ if starts("spaceship_mining") => ("Vehicles - Mining", true),
        _ if starts("spaceship_salvage") => ("Vehicles - Salvage", true),
        _ if starts("turret_advanced") => ("Turret Advanced", true),
        _ if starts("turret") => ("Turret Movement", true),
        _ if starts("spaceship_weapons") => ("Vehicles - Weapons", true),
        _ if starts("spaceship_missiles") => ("Vehicles - Missiles", true),
        _ if starts("spaceship_defensive") => ("Vehicles - Shields and Countermeasures", true),
        _ if starts("spaceship_power") => ("Flight - Power", true),
        _ if starts("spaceship_hud") => ("Flight - HUD", true),
        _ if starts("lights") => ("Lights", true),
        _ if starts("stopwatch") => ("Stop Watch", true),
        _ if starts("player_emotes") => ("Social - Emotes", true),
        _ if starts("player_input_optical") => ("VOIP, FOIP and Head Tracking", true),
        _ if starts("player_choice") || m.contains("interaction") => ("Quick Keys, Interactions, and Inner Thought", true),
        _ if starts("player") || m == "prone" || starts("incapacitated") || starts("tractor_beam") => ("On Foot - All", true),
        _ if m.contains("traversal") => ("E.V.A. - Zero-G Traversal", true),
        _ if m.contains("eva") || m.contains("zero_gravity") => ("E.V.A - All", true),
        _ if starts("vehicle_driver") || starts("ground_vehicle_movement") => ("Ground Vehicle - Movement", true),
        _ if starts("vehicle") || starts("ground_vehicle") => ("Ground Vehicle - General", true),
        _ if starts("spectator") => ("Electronic Access - Spectator", true),
        _ if m.contains("camera") || starts("view_director") => ("Camera - Advanced Camera Controls", true),
        _ if starts("ui_notification") => ("Social - Invites", true),
        _ if m == "default" || starts("social") => ("Social - General", true),
        _ => ("", false),
    }
}

/// Stick and throttle axes the game only lists for those devices, so they
/// aren't in the keyboard defaults.
const AXES: &[(&str, &str)] = &[
    ("v_strafe_lateral", "Strafe left / right (abs.)"), ("v_strafe_longitudinal", "Throttle - Forward / Back"),
    ("v_ifcs_speed_limiter_abs", "Speed Limiter (abs)"), ("v_ifcs_speed_limiter_rel", "Speed Limiter (rel)"),
    ("v_accel_range_abs", "Acceleration Limiter (abs)"), ("v_accel_range_rel", "Acceleration Limiter (rel)"),
    ("v_view_yaw", "Look left / right"), ("v_view_pitch", "Look up / down"), ("v_move", "Drive Forward / Backward"),
    ("turret_yaw", "Yaw"), ("turret_pitch", "Pitch"), ("turret_limiter_abs", "Turret - Speed Limiter (abs)"),
    ("v_mining_throttle", "Mining Laser Power (abs)"), ("eva_view_yaw", "View Left/Right"), ("eva_view_pitch", "View Up/Down"), ("eva_roll", "Roll Left/Right"),
];

/// "v_toggle_landing_gear" -> "Toggle landing gear"
fn label(action: &str) -> String {
    if let Some((_, l)) = AXES.iter().find(|(a, _)| *a == action) {
        return l.to_string();
    }
    let s = action.trim_start_matches("v_").trim_start_matches("pc_").trim_start_matches("ui_").replace('_', " ");
    let mut c = s.chars();
    c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ACTIONMAPS: &str = "\u{feff}<ActionMaps>
 <ActionProfiles version=\"1\" optionsVersion=\"2\" rebindVersion=\"2\" profileName=\"default\">
  <deviceoptions name=\" VKB-Sim Gladiator EVO R    {0200231D-0000-0000-0000-504944564944}\"><option input=\"x\" deadzone=\"0.015\"/></deviceoptions>
  <options type=\"keyboard\" instance=\"1\" Product=\"Keyboard  {6F1D2B61-D5A0-11CF-BFC7-444553540000}\"/>
  <options type=\"joystick\" instance=\"1\" Product=\" VKB-Sim Gladiator EVO R    {0200231D-0000-0000-0000-504944564944}\"/>
  <options type=\"joystick\" instance=\"2\" Product=\" VKB-Sim Gladiator EVO L    {0201231D-0000-0000-0000-504944564944}\"/>
  <modifiers/>
  <actionmap name=\"spaceship_movement\">
   <action name=\"v_toggle_landing_system\"><rebind input=\"kb1_lalt+n\"/></action>
   <action name=\"v_strafe_up\"><rebind input=\"js2_button3\"/></action>
   <action name=\"v_yaw\"><rebind input=\"js1_rotz\"/></action>
  </actionmap>
  <actionmap name=\"spaceship_quantum\">
   <action name=\"v_toggle_qdrive_engagement\"><rebind input=\"js1_hat1_up\" activationMode=\"delayed_press\"/></action>
  </actionmap>
  <actionmap name=\"player\">
   <action name=\"toggle_flashlight\"><rebind input=\"kb1_ \"/></action>
   <action name=\"v_emergency_exit\"><rebind input=\"kb1_y\" multiTap=\"2\"/></action>
  </actionmap>
  <actionmap name=\"spaceship_mining\">
   <action name=\"v_toggle_mining_mode\"><rebind input=\"mo1_mouse4\"/></action>
  </actionmap>
 </ActionProfiles>
</ActionMaps>";

    #[test]
    fn reads_rebinds_and_devices() {
        let l = parse(ACTIONMAPS).unwrap();
        assert_eq!(l.devices.len(), 3);
        let r = l.devices.iter().find(|d| d.kind == "joystick" && d.instance == 1).unwrap();
        assert_eq!((r.name.as_str(), r.side.as_deref()), ("VKB Gladiator EVO R", Some("right")));
        let left = l.devices.iter().find(|d| d.instance == 2).unwrap();
        assert_eq!(left.side.as_deref(), Some("left"));

        let gear = l.binds.iter().find(|b| b.action == "v_toggle_landing_system").unwrap();
        assert_eq!(gear.keys, vec!["Left Alt", "N"]);
        assert_eq!((gear.label.as_str(), gear.mode.as_str(), gear.group.as_str()), ("Landing System (Toggle)", "Flight", "Flight › Movement"));

        let up = l.binds.iter().find(|b| b.action == "v_strafe_up").unwrap();
        assert_eq!((up.device.as_str(), up.instance, up.keys[0].as_str()), ("joystick", 2, "Button 3"));
        assert_eq!(l.binds.iter().find(|b| b.action == "v_yaw").unwrap().keys, vec!["Twist"]);

        assert_eq!((gear.menu.as_str(), gear.menu_sure), ("Flight - Movement", true));
        let qt = l.binds.iter().find(|b| b.map == "spaceship_quantum").unwrap();
        assert_eq!(qt.menu, "Flight - Quantum Travel");
        assert_eq!((qt.keys[0].as_str(), qt.how.as_deref()), ("Hat 1 ↑", Some("Hold")));

        let med = l.binds.iter().find(|b| b.action == "toggle_flashlight").unwrap();
        assert!(med.unbound && med.keys.is_empty());
        assert_eq!(med.label, "Flashlight (Toggle)");
        assert_eq!(med.menu, "On Foot - All");
        assert_eq!(med.mode, "On foot");
        assert_eq!(l.binds.iter().find(|b| b.action == "v_emergency_exit").unwrap().how.as_deref(), Some("Double-tap"));
        let mine = l.binds.iter().find(|b| b.map == "spaceship_mining").unwrap();
        assert_eq!((mine.mode.as_str(), mine.keys[0].as_str()), ("Mining & salvage", "Mouse 4"));
    }

    #[test]
    fn finds_files_and_names_exported_layouts() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().join("user/client/0");
        std::fs::create_dir_all(base.join("Profiles/default")).unwrap();
        std::fs::create_dir_all(base.join("controls/mappings")).unwrap();
        std::fs::write(base.join("Profiles/default/actionmaps.xml"), ACTIONMAPS).unwrap();
        std::fs::write(base.join("controls/mappings/layout_HOSAS_exported.xml"),
            "<ActionMaps version=\"1\" optionsVersion=\"2\" rebindVersion=\"2\" profileName=\"HOSAS\">\
             <CustomisationUIHeader label=\"HOSAS\" description=\"\" image=\"\"><devices><keyboard instance=\"1\"/></devices></CustomisationUIHeader>\
             <actionmap name=\"spaceship_movement\"><action name=\"v_roll\"><rebind input=\"js2_x\"/></action></actionmap></ActionMaps>").unwrap();
        std::fs::write(base.join("controls/mappings/notes.txt"), "x").unwrap();
        let f = files(dir.path());
        assert_eq!(f.len(), 2);
        let main = read(&f[0]).unwrap();
        assert_eq!(main.name, "Your keybindings");
        assert!(main.modified.is_some());
        let exported = read(&f[1]).unwrap();
        assert_eq!(exported.name, "HOSAS");
        assert_eq!(exported.binds[0].keys, vec!["X axis"]);
        assert!(parse("not xml").is_err());
        let d = defaults();
        assert!(d["binds"].as_array().unwrap().len() > 100);
        assert!(d["binds"].as_array().unwrap().iter().all(|b| b["menu"].as_str().is_some_and(|m| !m.is_empty())));
        assert!(d["binds"].as_array().unwrap().len() > 690);
        assert!(d["binds"].as_array().unwrap().iter().any(|b| b["label"] == "Request Landing" && b["keys"] == serde_json::json!(["Left Alt", "N"])));
    }

    #[test]
    fn names_actions_the_way_the_game_does() {
        // The same action in two sections keeps each section's own row.
        assert_eq!(known("Flight - Movement", "v_yaw_left").unwrap().label, "Yaw left");
        assert_eq!(known("Ground Vehicle - Movement", "v_yaw_left").unwrap().label, "Turn Left");
        assert!(known("Lights", "v_yaw_left").is_none());
        // In one section only: found whatever map it came from.
        assert_eq!(known("", "v_horn").unwrap().menu, "Ground Vehicle - General");
        assert!(known("", "not_an_action").is_none());
        // Every section a default names is one the action maps can point to.
        let old = parse("<ActionMaps><actionmap name=\"spaceship_weird\"><action name=\"v_new_thing\"><rebind input=\"kb1_comma\"/></action></actionmap></ActionMaps>").unwrap();
        assert_eq!((old.binds[0].label.as_str(), old.binds[0].keys[0].as_str(), old.binds[0].menu_sure), ("New thing", ",", false));
    }
}
