use serde::{Deserialize, Serialize};
use std::path::PathBuf;

pub const DEFAULT_LIVE_PATH: &str = r"C:\Program Files\Roberts Space Industries\StarCitizen\LIVE";
pub const DEFAULT_GRPC_ADDR: &str = "http://127.0.0.1:2942";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// The game channel folder (LIVE, PTU, …). Game.log and Bin64 live under it.
    pub sc_path: String,
    /// Optional override for the Game.log location.
    pub game_log_path: String,
    pub grpc_addr: String,
    /// Optional override for the telemetry schema (.protoset). Empty = the one
    /// extracted from the game into the app's data folder.
    pub schema_path: String,
    /// Your in-game handle. Empty = learn it from telemetry / Game.log.
    /// With alt accounts, this is your main account.
    pub handle: String,
    /// Your other RSI accounts (alts). Each keeps its own history.
    #[serde(default)]
    pub alt_handles: Vec<String>,
    /// The RSI account Bastion is showing: "" = your main account (`handle`).
    /// Only ever changed by you.
    #[serde(default)]
    pub account: String,
    pub uex_token: String,
    pub telemetry_enabled: bool,
    /// The game's telemetry passphrase for each channel ("LIVE", "PTU", …),
    /// from Options › Comms, FOIP, VR & Head Tracking. Sent only to the game
    /// on this PC, as "authorization: Bearer <passphrase>". Never in reports.
    pub telemetry_passphrases: std::collections::BTreeMap<String, String>,
    pub gamelog_enabled: bool,
    pub org_name: String,
    /// Game version typed in by the player, shown in the status bar (e.g. "4.10.3 LIVE").
    pub game_version: String,
    /// Folder with the source code and update.bat (for updating from a zip).
    pub project_path: String,
    /// What the window's X does: "quit", "minimize" or "tray".
    pub close_action: String,
    /// Show the Support Bastion (Ko-fi) button in the title bar and sidebar.
    /// Settings › About always has the link.
    pub support_button: bool,
    /// The look: one of THEMES (default, terminal, teal, industrial, mfd,
    /// holo, watchtower, violet, crimson (shown as Ratjack), spartan, bombsquad, deepspace, synthwave).
    pub theme: String,
    /// The app icon (taskbar, tray, windows, shortcuts) takes the theme's colours.
    pub icon_follows_theme: bool,
    /// The start-up screen: shield, boot, checklist, preflight or off.
    pub splash: String,
    /// How you get between pages: "bottom" (bottom tabs with pop-ups, the
    /// default), "classic" (icon rail and page list), "sidebar" (folding
    /// sidebar), "menu" (one big menu) or "wheel" (quick wheel).
    pub nav_style: String,
    /// Bottom tabs: the pop-up shows pages as a grid instead of a list.
    pub nav_grid: bool,
    /// Interface zoom (Settings › Appearance › Size): everything bigger or
    /// smaller, 0.7–1.6 (1 = 100%). Not the in-game overlay, which has its own.
    pub ui_zoom: f64,
    /// Text size on top of the zoom, 0.8–1.6 (1 = 100%).
    pub text_scale: f64,
    /// Wikelo rewards you're working towards, by contract name (Database › Wikelo).
    pub wikelo_goals: Vec<String>,
    /// Wikelo heads-ups you want: "pickup" (you pick up an item a goal needs),
    /// "ready" (a goal has everything) and "land" (you reach a Wikelo Emporium).
    pub wikelo_alerts: Vec<String>,
    /// The first-start welcome (theme and start-up screen) has been seen.
    pub welcome_done: bool,
    /// Which install to follow: "auto" (the one being played) or a channel
    /// such as "LIVE" or "PTU".
    pub channel_mode: String,
    /// Admin mode on or off. Only matters when the game says the org admin is
    /// logged in (see Engine::admin_allowed); everyone else always gets the
    /// public view. Off shows the admin what everyone else sees.
    pub admin_mode: bool,
    /// Ask "Admin or Public view?" on the start-up screen (the admin only).
    pub admin_ask: bool,
    /// Updates from GitHub releases: download new versions by themselves.
    pub update_auto_download: bool,
    /// Install a downloaded update when Bastion closes (never mid-game).
    pub update_install_on_close: bool,
    /// "stable" or "beta" (beta also gets every stable release).
    pub update_channel: String,
    /// The in-game overlay (Bastion's own see-through window over the game).
    pub overlay: Overlay,
    /// AFK warning (Settings › AFK warning): off until turned on.
    pub afk: Afk,
    /// Helmet reminder (Settings › AFK & reminders).
    pub helmet: HelmetReminder,
    /// Sounds (Settings › Sounds): short chimes Bastion plays itself.
    pub sounds: Sounds,
    /// Share refinery orders you log (Industrial › Refinery timers) anonymously,
    /// so everyone's calculator gets better. Off unless turned on.
    pub refinery_share: bool,
    /// The touch screen window (a full-screen dashboard on a second display).
    pub touch: Touch,
    /// The ring dock: a slim always-on-top bar of ring icons over the game.
    pub dock: Dock,
    /// RS scanning: read the signature number while you scan, and say what it is.
    pub rs_scan: RsScan,
    /// Anonymous check-ins: a random install ID, the version, update channel
    /// and Windows version, so the developer can count active installs.
    pub checkins: bool,
    /// The one-time note about check-ins has been seen.
    pub checkin_note_seen: bool,
    /// Streamer mode: hides what viewers shouldn't see.
    pub streamer: Streamer,
}

/// The start-up screens; anything else falls back to the first.
pub const SPLASHES: [&str; 5] = ["shield", "boot", "checklist", "preflight", "off"];

/// The themes Bastion has; anything else falls back to the default.
pub const THEMES: [&str; 14] = ["default", "terminal", "teal", "industrial", "mfd", "holo", "watchtower", "violet", "crimson", "spartan", "bombsquad", "deepspace", "synthwave", "gp"];
/// Themes only the org admin can pick (and only the admin's copy shows):
/// "gp", the GP logo's blue and yellow.
pub const ADMIN_THEMES: [&str; 1] = ["gp"];

/// The navigation styles; anything else falls back to the default (bottom tabs).
pub const WIKELO_ALERTS: [&str; 3] = ["pickup", "ready", "land"];
pub const NAV_STYLES: [&str; 5] = ["bottom", "classic", "sidebar", "menu", "wheel"];

impl Default for Settings {
    fn default() -> Self {
        Self {
            sc_path: DEFAULT_LIVE_PATH.into(),
            game_log_path: String::new(),
            grpc_addr: DEFAULT_GRPC_ADDR.into(),
            schema_path: String::new(),
            handle: String::new(),
            alt_handles: vec![],
            account: String::new(),
            uex_token: String::new(),
            telemetry_enabled: true,
            telemetry_passphrases: Default::default(),
            gamelog_enabled: true,
            org_name: "Patriot Industries".into(),
            game_version: String::new(),
            project_path: String::new(),
            close_action: "quit".into(),
            support_button: true,
            theme: "default".into(),
            icon_follows_theme: true,
            splash: "shield".into(),
            nav_style: "bottom".into(),
            nav_grid: false,
            ui_zoom: 1.0,
            text_scale: 1.0,
            wikelo_goals: Vec::new(),
            wikelo_alerts: vec!["ready".into()],
            welcome_done: false,
            channel_mode: "auto".into(),
            admin_mode: true,
            admin_ask: true,
            update_auto_download: true,
            update_install_on_close: true,
            update_channel: "stable".into(),
            overlay: Overlay::default(),
            afk: Afk::default(),
            helmet: HelmetReminder::default(),
            sounds: Sounds::default(),
            refinery_share: false,
            touch: Touch::default(),
            dock: Dock::default(),
            rs_scan: RsScan::default(),
            checkins: true,
            checkin_note_seen: false,
            streamer: Streamer::default(),
        }
    }
}

impl Settings {
    pub fn game_log(&self) -> PathBuf {
        if self.game_log_path.trim().is_empty() {
            PathBuf::from(self.sc_path.trim()).join("Game.log")
        } else {
            PathBuf::from(self.game_log_path.trim())
        }
    }

    pub fn game_exe(&self) -> PathBuf {
        PathBuf::from(self.sc_path.trim()).join("Bin64").join("StarCitizen.exe")
    }
}

/// One scan window: where the signature readout is, in screen pixels of the
/// display it was picked on (left, top, width, height from its top-left).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct ScanRegion {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}

/// RS scanning (Settings › Mining › RS scanning). The scan window is set once
/// per screen size; Bastion only looks there while your seat is in Scanning
/// and the ship is in NAV or SCM.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct RsScan {
    /// Read the scan window at all. Off: only typed-in signatures.
    pub read_screen: bool,
    /// Scan windows by display, keyed "<display id>@<width>x<height>".
    pub regions: std::collections::BTreeMap<String, ScanRegion>,
    /// 0.0 = exact match only; 0.01 = within 1%.
    pub tolerance: f64,
    /// Where results show.
    pub to_overlay: bool,
    pub to_dock: bool,
    pub to_touch: bool,
    pub to_app: bool,
    /// How long the result stays up in the overlay and dock, in seconds (0 = until the next scan).
    pub hold_s: u32,
}

impl Default for RsScan {
    fn default() -> Self {
        Self { read_screen: false, regions: Default::default(), tolerance: 0.0, to_overlay: true, to_dock: true, to_touch: false, to_app: true, hold_s: 10 }
    }
}

impl RsScan {
    pub fn tidy(&mut self) {
        self.tolerance = if self.tolerance > 0.0 { 0.01 } else { 0.0 };
        self.hold_s = self.hold_s.min(600);
        self.regions.retain(|k, r| k.len() <= 300 && r.w >= 8 && r.h >= 8 && r.w <= 2000 && r.h <= 600);
        while self.regions.len() > 16 {
            let k = self.regions.keys().next().cloned().unwrap();
            self.regions.remove(&k);
        }
    }
}

/// The ring dock: a slim bar of ring icons that sits on the edge of a display,
/// over the game (Borderless Windowed). Each ring is a small gauge (quantum,
/// contract, refinery, fuel); clicking one opens that section beside the bar.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Dock {
    /// Open it when Bastion starts.
    pub open_at_start: bool,
    /// Global hotkey that shows/hides it.
    pub hotkey: String,
    /// Which edge of the display: "right", "left", "top" or "bottom".
    pub edge: String,
    /// Where along that edge: "start" (top or left), "center" or "end".
    pub align: String,
    /// Which display: the name Windows gives it; empty for the main display.
    pub monitor: String,
    /// See-through bar: no background behind the rings.
    pub see_through: bool,
    /// How solid the bar and sections are, 30 to 100.
    pub opacity: u8,
    /// The small numbers under the rings.
    pub hints: bool,
    /// Keep rings that have nothing to show (dimmed) instead of hiding them.
    pub keep_empty: bool,
    /// Quantum and alerts open by themselves when they matter.
    pub auto_open: bool,
    /// Keep it above other windows.
    pub on_top: bool,
    /// The media ring (what's playing, with play/pause, next and previous):
    /// "music" (Spotify and the YouTube Music apps), "any" (any player that
    /// tells Windows it's playing, browsers included) or "off".
    pub media: String,
    /// The Timers ring (your countdowns, quick starts).
    pub timers: bool,
    /// The Calculator ring.
    pub calc: bool,
    /// The Counters ring (your own counters, + and −).
    pub counters: bool,
    /// The Friends ring (who's in game or has Bastion open; needs Social Tools).
    pub friends: bool,
}

impl Dock {
    /// Keep values in range.
    pub fn tidy(&mut self) {
        if !["right", "left", "top", "bottom"].contains(&self.edge.as_str()) { self.edge = "right".into(); }
        if !["start", "center", "end"].contains(&self.align.as_str()) { self.align = "center".into(); }
        self.opacity = self.opacity.clamp(30, 100);
        if !["music", "any", "off"].contains(&self.media.as_str()) { self.media = "music".into(); }
    }
}

impl Default for Dock {
    fn default() -> Self {
        Self {
            open_at_start: false,
            hotkey: "Alt+Shift+P".into(),
            edge: "right".into(),
            align: "center".into(),
            monitor: String::new(),
            see_through: false,
            opacity: 90,
            hints: true,
            keep_empty: false,
            auto_open: true,
            on_top: true,
            media: "music".into(),
            timers: true,
            calc: true,
            counters: true,
            friends: true,
        }
    }
}

/// The touch screen window: a full-screen dashboard on a display of the
/// player's choosing (a touch strip, tablet or touch monitor). Its layout
/// (panels, pages, look) is kept by the window itself.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Touch {
    /// Which display: the name Windows gives it (e.g. \\.\DISPLAY2).
    pub monitor: String,
    /// Its size in pixels ("2560x720"), to find it again if the name changes.
    pub monitor_size: String,
    /// Open it when Bastion starts (if that display is connected).
    pub auto_open: bool,
    /// Hide it when Star Citizen closes.
    pub close_with_game: bool,
    /// Global hotkey that shows/hides it.
    pub hotkey: String,
}

impl Default for Touch {
    fn default() -> Self {
        Self { monitor: String::new(), monitor_size: String::new(), auto_open: false, close_with_game: false, hotkey: "Alt+Shift+T".into() }
    }
}

/// Streamer mode. Keys, passphrases and sign-in details are always hidden
/// while it's on; everything below can be shown if the streamer wants.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Streamer {
    /// Global hotkey that turns it on and off.
    pub hotkey: String,
    /// Turn on while OBS Studio, Streamlabs or XSplit is running.
    pub auto_obs: bool,
    /// Keep hiding for 30 seconds after it turns off by itself.
    pub grace: bool,
    /// Start Bastion with it on.
    pub start_on: bool,
    /// How hidden things look: "tag", "blur" or "omit".
    pub look: String,
    /// A red dot on the overlay while it's on (game capture doesn't record the overlay).
    pub dot: bool,
    pub location: bool,
    pub quantum: bool,
    pub ship: bool,
    pub money: bool,
    pub handle: bool,
    pub names: bool,
    pub places: bool,
    pub toasts: bool,
    pub rs: bool,
}

impl Default for Streamer {
    fn default() -> Self {
        Self {
            hotkey: "Alt+Shift+S".into(),
            auto_obs: true,
            grace: true,
            start_on: false,
            look: "tag".into(),
            dot: true,
            location: true,
            quantum: true,
            ship: true,
            money: true,
            handle: true,
            names: true,
            places: true,
            toasts: true,
            rs: false,
        }
    }
}

/// AFK warning: with Star Citizen in front and no key or mouse input for a
/// while, warn before the game's AFK kick. Bastion only learns which program
/// is in front and the seconds since the last input (never which key), and
/// never presses anything itself.
/// Remind you to put your helmet on (from Game.log: the game logs when a
/// helmet goes onto your head or onto the hook at your hip).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct HelmetReminder {
    pub on: bool,
    /// When you leave a station or city (its armistice zone).
    pub leave_armistice: bool,
    /// When your ship is delivered to the pad or hangar.
    pub ship_out: bool,
    /// Also when it's on your hip (off: only when you have none on you).
    pub hip: bool,
}

impl Default for HelmetReminder {
    fn default() -> Self {
        HelmetReminder { on: true, leave_armistice: true, ship_out: true, hip: true }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Afk {
    pub on: bool,
    /// Minutes without input before the first warning, and the last one.
    pub warn_min: u32,
    pub last_min: u32,
    /// Also warn (as a Windows notification) when the game is behind another program.
    pub alt_tabbed: bool,
    /// Joystick or HOTAS: changes in your ship's speed count as activity,
    /// since Windows may not count stick input.
    pub stick: bool,
    /// Count time in the game's menus as AFK (off: no warning while a menu is open).
    pub menus: bool,
}

impl Default for Afk {
    fn default() -> Self {
        Afk { on: false, warn_min: 10, last_min: 15, alt_tabbed: true, stick: false, menus: true }
    }
}

impl Afk {
    /// Times kept sensible: 2–60 minutes, the last warning after the first.
    pub fn fixed(mut self) -> Self {
        self.warn_min = self.warn_min.clamp(2, 59);
        self.last_min = self.last_min.clamp(self.warn_min + 1, 60);
        self
    }
}

/// Sounds: short chimes made by Bastion itself (no game audio is used).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Sounds {
    pub on: bool,
    /// 0 to 100 (%)
    pub volume: u32,
    /// "holo", "term" or "soft"
    pub style: String,
    /// Which moments make a sound.
    pub idle: bool,
    pub goal: bool,
    pub pickup: bool,
    pub friend: bool,
    pub blueprint: bool,
    /// Helmet reminder.
    pub helmet: bool,
    /// Interface sounds (tabs, buttons, switches, menus, search): off until turned on.
    pub ui: bool,
}

impl Default for Sounds {
    fn default() -> Self {
        Sounds { on: true, volume: 60, style: "holo".into(), idle: true, goal: true, pickup: true, friend: true, blueprint: true, helmet: true, ui: false }
    }
}

impl Sounds {
    pub fn fixed(mut self) -> Self {
        self.volume = self.volume.min(100);
        if !["holo", "term", "soft"].contains(&self.style.as_str()) { self.style = "holo".into(); }
        self
    }
}

/// The in-game overlay: a see-through, click-through window on top of the
/// game. It only shows what Bastion already knows; it never touches the game.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Overlay {
    pub on: bool,
    /// The default pop-up style: "card", "compact" or "banner".
    pub style: String,
    /// Where cards and pills show: "top-left", "top-right", "bottom-left", "bottom-right".
    pub corner: String,
    /// Where banners show: "top" or "bottom" (centre).
    pub banner_at: String,
    pub seconds: u32,
    /// "small", "medium" or "large"
    pub size: String,
    /// 40 to 100 (%)
    pub opacity: u32,
    pub hotkey: String,
    pub session_bar: bool,
    /// Where the session bar sits: "auto" (a bottom corner away from the
    /// pop-ups), a corner, or "top-center" / "bottom-center".
    pub bar_at: String,
    /// Hide it when Star Citizen isn't the window in front.
    pub game_front_only: bool,
    /// A clock (the PC's own time) on the session bar.
    pub clock: bool,
    /// "auto" (follows Windows), "12" or "24".
    pub clock_format: String,
    /// "first" or "last" on the bar.
    pub clock_pos: String,
    /// Also show the time in UTC.
    pub clock_utc: bool,
    /// Keep the bar up for the clock alone (menus, loading screens).
    pub clock_keep: bool,
    /// aUEC pop-ups only for amounts at least this big.
    pub money_min: i64,
    /// Each kind of pop-up: "default" (the style above), "card", "compact", "banner" or "off".
    pub events: std::collections::BTreeMap<String, String>,
    /// Newer telemetry: a countdown at the top during quantum jumps.
    pub quantum_countdown: bool,
    /// How the quantum countdown shows: "top" (bar at the top), "card",
    /// "compact", "banner" or "off". It stays up for the whole jump.
    #[serde(default = "quantum_top")]
    pub quantum_style: String,
    /// Newer telemetry (debug info): a small FPS / ping / server strip.
    pub perf_strip: bool,
    /// Newer telemetry: hold pop-ups while a game menu is open, show them after.
    pub wait_in_menus: bool,
    /// Settings upgrades already done (1: the old Ctrl+Shift+O default, which
    /// other apps' overlays also use, moved to Alt+Shift+O).
    #[serde(default)]
    pub upgraded: u32,
}

pub const OVERLAY_EVENTS: [(&str, &str); 28] = [
    // Contracts (Game.log, and the newer telemetry)
    ("contract_new", "card"),
    ("objective", "card"),
    // Newer telemetry
    ("crimestat", "card"),
    ("shield_face", "compact"),
    ("hull_low", "banner"),
    ("master_mode", "off"),
    ("gear_down", "off"),
    // Social Tools
    ("reminder", "card"),
    ("event_moved", "banner"),
    ("trade_msg", "compact"),
    ("friend_req", "compact"),
    ("join_req", "card"),
    ("friend_online", "off"),
    ("party_req", "card"),
    ("party_yes", "card"),
    ("blueprint", "default"),
    ("wanted", "banner"),
    ("set_done", "banner"),
    ("money", "compact"),
    ("refinery", "default"),
    ("timer", "banner"),
    ("kills", "off"),
    ("armistice", "off"),
    ("quantum", "off"),
    ("hourly", "off"),
    ("update", "card"),
    ("helmet", "banner"),
    // RS scanning (the scan window, or a signature typed in)
    ("rs_scan", "card"),
];

impl Default for Overlay {
    fn default() -> Self {
        Self {
            on: false,
            style: "card".into(),
            corner: "top-right".into(),
            banner_at: "top".into(),
            seconds: 6,
            size: "medium".into(),
            opacity: 90,
            hotkey: "Alt+Shift+O".into(),
            session_bar: true,
            bar_at: "auto".into(),
            game_front_only: true,
            clock: false,
            clock_format: "auto".into(),
            clock_pos: "first".into(),
            clock_utc: false,
            clock_keep: true,
            money_min: 1000,
            events: OVERLAY_EVENTS.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
            quantum_countdown: true,
            quantum_style: "top".into(),
            perf_strip: false,
            wait_in_menus: true,
            upgraded: 1,
        }
    }
}

fn quantum_top() -> String {
    "top".into()
}

impl Overlay {
    /// Fill in kinds of pop-up added after the settings were saved, and keep values in range.
    pub fn tidy(&mut self) {
        if self.upgraded < 1 {
            if self.hotkey.trim().eq_ignore_ascii_case("Ctrl+Shift+O") {
                self.hotkey = "Alt+Shift+O".into();
            }
            self.upgraded = 1;
        }
        for (k, v) in OVERLAY_EVENTS {
            self.events.entry(k.to_string()).or_insert_with(|| v.to_string());
        }
        self.events.retain(|k, _| OVERLAY_EVENTS.iter().any(|(x, _)| x == k));
        self.seconds = self.seconds.clamp(2, 30);
        self.opacity = self.opacity.clamp(40, 100);
        self.money_min = self.money_min.max(0);
        if !["card", "compact", "banner"].contains(&self.style.as_str()) { self.style = "card".into(); }
        // The old on/off switch: off carries over.
        if !self.quantum_countdown && self.quantum_style == "top" {
            self.quantum_style = "off".into();
            self.quantum_countdown = true;
        }
        if !["top", "card", "compact", "banner", "off"].contains(&self.quantum_style.as_str()) { self.quantum_style = "top".into(); }
        if !["top-left", "top-right", "bottom-left", "bottom-right"].contains(&self.corner.as_str()) { self.corner = "top-right".into(); }
        if !["top", "bottom"].contains(&self.banner_at.as_str()) { self.banner_at = "top".into(); }
        if !["small", "medium", "large"].contains(&self.size.as_str()) { self.size = "medium".into(); }
        if !["auto", "top-left", "top-right", "bottom-left", "bottom-right", "top-center", "bottom-center"].contains(&self.bar_at.as_str()) { self.bar_at = "auto".into(); }
    }
}

#[cfg(test)]
mod overlay_tests {
    use super::*;
    #[test]
    fn old_settings_get_overlay_defaults_and_bad_values_are_fixed() {
        let s: Settings = serde_json::from_str("{}").unwrap();
        assert!(!s.overlay.on);
        assert_eq!(s.overlay.events["wanted"], "banner");
        assert_eq!(s.overlay.bar_at, "auto");
        let mut o: Overlay = serde_json::from_str(r#"{"bar_at": "sideways", "seconds": 99, "corner": "middle", "events": {"blueprint": "card", "gone": "x"}}"#).unwrap();
        o.tidy();
        assert_eq!(o.seconds, 30);
        assert_eq!(o.corner, "top-right");
        assert_eq!(o.bar_at, "auto");
        assert_eq!(o.events["blueprint"], "card");
        assert!(!o.events.contains_key("gone"));
        assert_eq!(o.events.len(), OVERLAY_EVENTS.len());
        // The old "quantum countdown off" switch carries over to the new choice.
        let mut q: Overlay = serde_json::from_str(r#"{"quantum_countdown": false}"#).unwrap();
        q.tidy();
        assert_eq!(q.quantum_style, "off");
        let mut q: Overlay = serde_json::from_str(r#"{"quantum_style": "sideways"}"#).unwrap();
        q.tidy();
        assert_eq!(q.quantum_style, "top");
    }

    #[test]
    fn old_default_hotkey_moves_once() {
        let mut o: Overlay = serde_json::from_str(r#"{"hotkey": "Ctrl+Shift+O"}"#).unwrap();
        o.tidy();
        assert_eq!(o.hotkey, "Alt+Shift+O");
        // Chosen again on purpose later: kept.
        o.hotkey = "Ctrl+Shift+O".into();
        o.tidy();
        assert_eq!(o.hotkey, "Ctrl+Shift+O");
    }

    #[test]
    fn navigation_defaults_to_bottom_tabs() {
        // New installs, and settings saved before navigation styles existed.
        assert_eq!(Settings::default().nav_style, "bottom");
        let old: Settings = serde_json::from_str(r#"{"theme":"terminal"}"#).unwrap();
        assert_eq!(old.nav_style, "bottom");
        assert!(!old.nav_grid);
        assert!(old.wikelo_goals.is_empty() && old.wikelo_alerts == ["ready"]);
        assert_eq!(old.afk, Afk::default());
        assert_eq!(old.sounds, Sounds::default());
        assert!(!old.refinery_share);
        assert!(!old.afk.on);
        let bad = Afk { warn_min: 90, last_min: 1, ..Afk::default() }.fixed();
        assert_eq!((bad.warn_min, bad.last_min), (59, 60));
        assert!(NAV_STYLES.contains(&"classic") && NAV_STYLES.contains(&"wheel"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dock_settings_stay_in_range() {
        let mut d = Dock { edge: "middle".into(), align: "nowhere".into(), opacity: 5, ..Dock::default() };
        d.tidy();
        assert_eq!((d.edge.as_str(), d.align.as_str(), d.opacity), ("right", "center", 30));
        // Settings saved before the dock existed get its defaults.
        let s: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(s.dock, Dock::default());
        assert_eq!(s.dock.hotkey, "Alt+Shift+P");
    }
}
