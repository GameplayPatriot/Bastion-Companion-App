//! "Update from a zip in Downloads": find a newer project zip, find the
//! project folder on disk, and launch update.bat to rebuild and reinstall.

use anyhow::{anyhow, bail, Result};
use serde::Serialize;
use std::io::Read;
use std::path::{Path, PathBuf};

/// Update zips: "bastion….zip" (and the old name, from before the rename).
pub const ZIP_PREFIXES: [&str; 2] = ["bastion", "patriot-industries-companion"];
/// Written by build-installer.bat into the app data folder.
pub const PROJECT_PATH_FILE: &str = "project_path.txt";

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct UpdateCheck {
    pub current: String,
    /// Newest version found in Downloads, if any.
    pub available: Option<String>,
    pub zip: Option<String>,
    pub project_dir: Option<String>,
    /// Plain-language explanation when updating isn't possible.
    pub problem: Option<String>,
}

/// "0.1.10" > "0.1.9", and betas the way the updater counts them:
/// "0.3.11-beta.1" > "0.3.10", "0.3.11" > "0.3.11-beta.2" > "0.3.11-beta.1".
pub fn version_gt(a: &str, b: &str) -> bool {
    let split = |v: &str| -> (Vec<u64>, Option<String>) {
        let v = v.trim().trim_start_matches('v');
        let (core, pre) = match v.split_once('-') {
            Some((c, p)) => (c, Some(p.to_string())),
            None => (v, None),
        };
        (core.split('.').map(|p| p.parse().unwrap_or(0)).collect(), pre)
    };
    let ((a, ap), (b, bp)) = (split(a), split(b));
    for i in 0..a.len().max(b.len()) {
        let (x, y) = (a.get(i).copied().unwrap_or(0), b.get(i).copied().unwrap_or(0));
        if x != y {
            return x > y;
        }
    }
    match (ap, bp) {
        (None, Some(_)) => true,
        (Some(_), None) | (None, None) => false,
        (Some(x), Some(y)) => {
            // Compare "beta.2" with "beta.10" part by part, numbers as numbers.
            let (xs, ys): (Vec<&str>, Vec<&str>) = (x.split('.').collect(), y.split('.').collect());
            for i in 0..xs.len().max(ys.len()) {
                match (xs.get(i), ys.get(i)) {
                    (Some(p), Some(q)) if p == q => continue,
                    (Some(p), Some(q)) => {
                        return match (p.parse::<u64>(), q.parse::<u64>()) {
                            (Ok(m), Ok(n)) => m > n,
                            _ => p > q,
                        }
                    }
                    (Some(_), None) => return true,
                    _ => return false,
                }
            }
            false
        }
    }
}

#[cfg(test)]
mod version_tests {
    use super::version_gt;
    #[test]
    fn betas_count_right() {
        assert!(version_gt("0.3.11-beta.1", "0.3.10"));
        assert!(!version_gt("0.3.10", "0.3.11-beta.1"), "no going back from a beta");
        assert!(version_gt("0.3.11", "0.3.11-beta.1"));
        assert!(version_gt("0.3.11-beta.10", "0.3.11-beta.2"));
        assert!(!version_gt("0.3.11-beta.1", "0.3.11"));
        assert!(version_gt("0.1.10", "0.1.9"));
        assert!(!version_gt("0.3.10", "0.3.10"));
    }
}

/// Read the app version from src-tauri/tauri.conf.json inside a project zip.
pub fn zip_version(zip_path: &Path) -> Result<String> {
    let file = std::fs::File::open(zip_path)?;
    let mut archive = zip::ZipArchive::new(file)?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        if entry.name().replace('\\', "/").ends_with("src-tauri/tauri.conf.json") {
            let mut text = String::new();
            entry.read_to_string(&mut text)?;
            let v: serde_json::Value = serde_json::from_str(&text)?;
            return v["version"].as_str().map(str::to_string).ok_or_else(|| anyhow!("no version in zip"));
        }
    }
    bail!("not a Bastion project zip")
}

/// Newest-versioned project zip in a folder.
pub fn newest_zip(dir: &Path) -> Option<(String, PathBuf)> {
    let mut best: Option<(String, PathBuf)> = None;
    for entry in std::fs::read_dir(dir).ok()?.flatten() {
        let name = entry.file_name().to_string_lossy().to_lowercase();
        if !(ZIP_PREFIXES.iter().any(|p| name.starts_with(p)) && name.ends_with(".zip")) {
            continue;
        }
        if let Ok(v) = zip_version(&entry.path()) {
            // Same version twice (a fixed build of the same number): the newer file wins.
            let newer_file = |bp: &PathBuf| modified(&entry.path()) > modified(bp);
            if best.as_ref().map(|(bv, bp)| version_gt(&v, bv) || (v == *bv && newer_file(bp))).unwrap_or(true) {
                best = Some((v, entry.path()));
            }
        }
    }
    best
}

fn is_project_dir(p: &Path) -> bool {
    p.join("Cargo.toml").is_file() && p.join("update.bat").is_file() && p.join("src-tauri").is_dir()
}

/// Where the source project lives: the setting, then the path written by
/// build-installer.bat, then (for test runs) a parent of the running exe.
pub fn find_project_dir(setting: &str, data_dir: &Path) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if !setting.trim().is_empty() {
        candidates.push(PathBuf::from(setting.trim()));
    }
    if let Ok(s) = std::fs::read_to_string(data_dir.join(PROJECT_PATH_FILE)) {
        candidates.push(PathBuf::from(s.trim().trim_end_matches(['\\', '/'])));
    }
    if let Ok(exe) = std::env::current_exe() {
        candidates.extend(exe.ancestors().skip(1).take(5).map(Path::to_path_buf));
    }
    candidates.into_iter().find(|p| is_project_dir(p))
}

pub fn downloads_dir() -> Option<PathBuf> {
    dirs::download_dir().or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
}

fn modified(p: &Path) -> Option<std::time::SystemTime> {
    std::fs::metadata(p).and_then(|m| m.modified()).ok()
}

pub fn check(current: &str, setting: &str, data_dir: &Path) -> UpdateCheck {
    let project = find_project_dir(setting, data_dir);
    let found = downloads_dir().and_then(|d| newest_zip(&d));
    // A newer version, or a test build of this same version saved after this
    // copy of Bastion was built.
    let built = std::env::current_exe().ok().and_then(|e| modified(&e));
    let newer = found.filter(|(v, p)| version_gt(v, current) || (v.as_str() == current && built.is_some() && modified(p) > built));
    let problem = if newer.is_some() && project.is_none() {
        Some("Can't find the project folder. Set it under Settings → Updates (the folder with update.bat in it).".into())
    } else {
        None
    };
    UpdateCheck {
        current: current.into(),
        available: newer.as_ref().map(|(v, _)| v.clone()),
        zip: newer.map(|(_, p)| p.to_string_lossy().into_owned()),
        project_dir: project.map(|p| p.to_string_lossy().into_owned()),
        problem,
    }
}

/// Run update.ps1 with no window, writing progress to `status` (JSON) for
/// the app's updater window. The app stays open while it builds; the script
/// asks it to close (state "installing") just before installing.
pub fn launch_background(project_dir: &Path, zip: &Path, status: &Path) -> Result<()> {
    let ps1 = project_dir.join("update.ps1");
    if !ps1.is_file() {
        bail!("update.ps1 not found in {}", project_dir.display());
    }
    let _ = std::fs::remove_file(status);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        std::process::Command::new("powershell")
            .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File"])
            .arg(&ps1)
            .arg("-Zip")
            .arg(zip)
            .arg("-Status")
            .arg(status)
            .current_dir(project_dir)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP)
            .spawn()?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = zip;
        bail!("Updating from the app only works on Windows")
    }
}

/// The updater's progress file (Null if there is none).
pub fn read_status(status: &Path) -> serde_json::Value {
    std::fs::read(status)
        .ok()
        .and_then(|b| {
            let b = b.strip_prefix(b"\xEF\xBB\xBF".as_slice()).map(|x| x.to_vec()).unwrap_or(b);
            serde_json::from_slice(&b).ok()
        })
        .unwrap_or(serde_json::Value::Null)
}

/// The last `n` non-empty lines of the build log(s) named in a status.
pub fn log_tail(status: &serde_json::Value, n: usize) -> Vec<String> {
    let Some(log) = status.get("log").and_then(|l| l.as_str()) else { return vec![] };
    let mut text = String::new();
    for p in [log.to_string(), log.replace(".log", ".out.log")] {
        if let Ok(b) = std::fs::read(&p) {
            text.push_str(&String::from_utf8_lossy(&b));
            text.push('\n');
        }
    }
    let lines: Vec<String> = text.lines().map(str::trim_end).filter(|l| !l.trim().is_empty()).map(String::from).collect();
    lines[lines.len().saturating_sub(n)..].to_vec()
}

/// Open update.bat in its own console window. The caller should then exit,
/// so the build can replace the app.
pub fn launch(project_dir: &Path, zip: &Path) -> Result<()> {
    let bat = project_dir.join("update.bat");
    if !bat.is_file() {
        bail!("update.bat not found in {}", project_dir.display());
    }
    #[cfg(windows)]
    {
        std::process::Command::new("cmd")
            .arg("/c")
            .arg("start")
            .arg("Bastion - Update")
            .arg("/d")
            .arg(project_dir)
            .arg(&bat)
            .arg(zip)
            .arg("auto")
            .spawn()?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = zip;
        bail!("Updating from the app only works on Windows")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn status_file() {
        let dir = tempfile::tempdir().unwrap();
        let st = dir.path().join("update_status.json");
        assert!(read_status(&st).is_null());
        let log = dir.path().join("update_x.log");
        std::fs::write(&log, "   Compiling a\n\n   Compiling b\n").unwrap();
        // PowerShell may write a byte-order mark first.
        let json = format!("\u{feff}{{\"state\":\"running\",\"step\":3,\"pct\":40,\"log\":{:?}}}", log.display().to_string());
        std::fs::write(&st, json).unwrap();
        let v = read_status(&st);
        assert_eq!(v["step"], 3);
        assert_eq!(log_tail(&v, 1), vec!["   Compiling b".to_string()]);
    }

    #[test]
    fn versions() {
        assert!(version_gt("0.1.10", "0.1.9"));
        assert!(version_gt("0.2.0", "0.1.99"));
        assert!(!version_gt("0.1.2", "0.1.2"));
        assert!(version_gt("v1.0", "0.9.9"));
    }

    fn make_zip(path: &Path, version: &str) {
        let f = std::fs::File::create(path).unwrap();
        let mut z = zip::ZipWriter::new(f);
        let opts = zip::write::SimpleFileOptions::default();
        z.start_file("patriot-industries-companion/src-tauri/tauri.conf.json", opts).unwrap();
        write!(z, r#"{{"version": "{version}"}}"#).unwrap();
        z.finish().unwrap();
    }

    #[test]
    fn finds_newest_zip_and_project() {
        let d = tempfile::tempdir().unwrap();
        make_zip(&d.path().join("patriot-industries-companion.zip"), "0.1.2");
        make_zip(&d.path().join("patriot-industries-companion (1).zip"), "0.1.3");
        make_zip(&d.path().join("bastion.zip"), "0.1.1");
        std::fs::write(d.path().join("patriot-industries-companion (2).zip"), b"not a zip").unwrap();
        std::fs::write(d.path().join("other.zip"), b"x").unwrap();
        let (v, p) = newest_zip(d.path()).unwrap();
        assert_eq!(v, "0.1.3");
        assert!(p.ends_with("patriot-industries-companion (1).zip"));

        let proj = d.path().join("proj");
        std::fs::create_dir_all(proj.join("src-tauri")).unwrap();
        std::fs::write(proj.join("Cargo.toml"), "").unwrap();
        std::fs::write(proj.join("update.bat"), "").unwrap();
        let data = d.path().join("data");
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(data.join(PROJECT_PATH_FILE), format!("{}\\\r\n", proj.display())).unwrap();
        // Trailing backslash/newline from the batch file are handled.
        let found = find_project_dir("", &data);
        assert_eq!(found.as_deref(), Some(proj.as_path()));
        assert_eq!(find_project_dir(proj.to_str().unwrap(), Path::new("/nonexistent")).as_deref(), Some(proj.as_path()));
    }
}
