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
    pub handle: String,
    pub uex_token: String,
    pub telemetry_enabled: bool,
    pub gamelog_enabled: bool,
    pub org_name: String,
    /// Game version typed in by the player, shown in the status bar (e.g. "4.10.3 LIVE").
    pub game_version: String,
    /// Folder with the source code and update.bat (for updating from a zip).
    pub project_path: String,
    /// What the window's X does: "quit", "minimize" or "tray".
    pub close_action: String,
    /// Global hotkey that shows/hides the pop-out, e.g. "Alt+Shift+P".
    pub mini_hotkey: String,
    /// Keep the pop-out above other windows (including the game in Borderless mode).
    pub mini_on_top: bool,
    /// Keep the pop-out from taking focus away from the game.
    pub mini_no_focus: bool,
    /// The look: default, terminal, teal, industrial or mfd.
    pub theme: String,
    /// The start-up screen: shield, boot, checklist, preflight or off.
    pub splash: String,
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
}

/// The start-up screens; anything else falls back to the first.
pub const SPLASHES: [&str; 5] = ["shield", "boot", "checklist", "preflight", "off"];

/// The themes Bastion has; anything else falls back to the default.
pub const THEMES: [&str; 5] = ["default", "terminal", "teal", "industrial", "mfd"];

impl Default for Settings {
    fn default() -> Self {
        Self {
            sc_path: DEFAULT_LIVE_PATH.into(),
            game_log_path: String::new(),
            grpc_addr: DEFAULT_GRPC_ADDR.into(),
            schema_path: String::new(),
            handle: String::new(),
            uex_token: String::new(),
            telemetry_enabled: true,
            gamelog_enabled: true,
            org_name: "Patriot Industries".into(),
            game_version: String::new(),
            project_path: String::new(),
            close_action: "quit".into(),
            mini_hotkey: "Alt+Shift+P".into(),
            mini_on_top: true,
            mini_no_focus: true,
            theme: "default".into(),
            splash: "shield".into(),
            welcome_done: false,
            channel_mode: "auto".into(),
            admin_mode: true,
            admin_ask: true,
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
