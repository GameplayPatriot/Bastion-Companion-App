//! Star Citizen installs: LIVE, PTU, EPTU, TECH-PREVIEW and HOTFIX live side by
//! side in one StarCitizen folder. Bastion finds them all and follows the one
//! being played (the one whose Game.log is being written), or the one you pick.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// Known channels, in the order they're shown.
pub const CHANNELS: [&str; 5] = ["LIVE", "PTU", "EPTU", "TECH-PREVIEW", "HOTFIX"];
/// Where the RSI launcher installs the game by default.
pub const DEFAULT_ROOT: &str = r"C:\Program Files\Roberts Space Industries\StarCitizen";
/// A Game.log written to within this long counts as "being played".
pub const ACTIVE_WINDOW: Duration = Duration::from_secs(90);

#[derive(Debug, Clone, serde::Serialize, PartialEq)]
pub struct Install {
    pub channel: String,
    pub dir: PathBuf,
    /// When its Game.log was last written (seconds since 1970), if it has one.
    pub log_modified: Option<u64>,
}

impl Install {
    pub fn game_log(&self) -> PathBuf {
        self.dir.join("Game.log")
    }
}

/// The channel a folder is for, if its name is one (any case).
pub fn channel_of(dir: &Path) -> Option<String> {
    let name = dir.file_name()?.to_string_lossy().to_uppercase();
    CHANNELS.contains(&name.as_str()).then_some(name)
}

/// The StarCitizen folder holding the channels: the parent of a channel
/// folder, or the folder itself.
pub fn root_of(sc_path: &Path) -> PathBuf {
    if channel_of(sc_path).is_some() {
        sc_path.parent().map(Path::to_path_buf).unwrap_or_else(|| sc_path.to_path_buf())
    } else {
        sc_path.to_path_buf()
    }
}

fn secs(t: SystemTime) -> u64 {
    t.duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Every installed channel under the game folder's root (and the default
/// install location). A channel counts as installed when its folder has a
/// Game.log or the game's exe.
pub fn detect(sc_path: &Path) -> Vec<Install> {
    let mut roots = vec![root_of(sc_path)];
    let default = PathBuf::from(DEFAULT_ROOT);
    if !roots.contains(&default) {
        roots.push(default);
    }
    let mut found: Vec<Install> = Vec::new();
    for root in roots {
        let Ok(rd) = std::fs::read_dir(&root) else { continue };
        for e in rd.flatten() {
            let dir = e.path();
            let Some(channel) = channel_of(&dir) else { continue };
            if found.iter().any(|i| i.channel == channel) {
                continue;
            }
            let log = dir.join("Game.log");
            let exe = dir.join("Bin64").join("StarCitizen.exe");
            if !log.is_file() && !exe.is_file() {
                continue;
            }
            let log_modified = std::fs::metadata(&log).and_then(|m| m.modified()).ok().map(secs);
            found.push(Install { channel, dir, log_modified });
        }
    }
    found.sort_by_key(|i| CHANNELS.iter().position(|c| *c == i.channel).unwrap_or(99));
    found
}

/// The channel being played right now: the newest Game.log written to within
/// ACTIVE_WINDOW of `now`.
pub fn active(installs: &[Install], now: SystemTime) -> Option<String> {
    let now = secs(now);
    installs
        .iter()
        .filter_map(|i| i.log_modified.map(|m| (m, i)))
        .filter(|(m, _)| now.saturating_sub(*m) <= ACTIVE_WINDOW.as_secs())
        .max_by_key(|(m, _)| *m)
        .map(|(_, i)| i.channel.clone())
}

/// The channel played most recently (newest Game.log, however old).
pub fn latest(installs: &[Install]) -> Option<String> {
    installs.iter().filter_map(|i| i.log_modified.map(|m| (m, i))).max_by_key(|(m, _)| *m).map(|(_, i)| i.channel.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn touch(p: &Path, age_secs: u64) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, "x").unwrap();
        let t = SystemTime::now() - Duration::from_secs(age_secs);
        let f = std::fs::File::options().write(true).open(p).unwrap();
        f.set_modified(t).unwrap();
    }

    #[test]
    fn finds_installs_and_the_active_one() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().join("StarCitizen");
        touch(&root.join("LIVE").join("Game.log"), 3600);
        touch(&root.join("ptu").join("Game.log"), 10); // any case
        std::fs::create_dir_all(root.join("EPTU").join("Bin64")).unwrap();
        std::fs::write(root.join("EPTU").join("Bin64").join("StarCitizen.exe"), "").unwrap();
        std::fs::create_dir_all(root.join("TECH-PREVIEW")).unwrap(); // empty: not installed
        std::fs::create_dir_all(root.join("Launcher")).unwrap(); // not a channel

        // From the LIVE folder (the usual setting) or the root itself.
        for from in [root.join("LIVE"), root.clone()] {
            let found = detect(&from);
            let chans: Vec<_> = found.iter().map(|i| i.channel.as_str()).collect();
            assert!(chans.starts_with(&["LIVE", "PTU", "EPTU"]), "{chans:?}");
            assert!(!chans.contains(&"TECH-PREVIEW"));
            assert_eq!(active(&found, SystemTime::now()).as_deref(), Some("PTU"));
            assert_eq!(latest(&found).as_deref(), Some("PTU"));
        }
        // Nothing written recently: nothing active, but PTU was played last.
        let found = detect(&root);
        assert_eq!(active(&found, SystemTime::now() + Duration::from_secs(600)), None);
        assert_eq!(root_of(&root.join("PTU")), root);
        assert_eq!(channel_of(Path::new("C:/x/tech-preview")).as_deref(), Some("TECH-PREVIEW"));
    }
}
