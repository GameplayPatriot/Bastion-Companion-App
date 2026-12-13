//! The app's own activity log: one file per day in `<app data>/logs/`,
//! keeping the last 7 days. Used for troubleshooting and the diagnostics export.

use once_cell::sync::OnceCell;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const KEEP_DAYS: usize = 7;

struct AppLog {
    dir: PathBuf,
    file: Mutex<Option<(String, std::fs::File)>>,
}

static LOG: OnceCell<AppLog> = OnceCell::new();

/// Start logging into `dir` (safe to call more than once; the first wins).
pub fn init(dir: &Path) {
    let _ = std::fs::create_dir_all(dir);
    if LOG.set(AppLog { dir: dir.to_path_buf(), file: Mutex::new(None) }).is_ok() {
        prune(dir);
        info(&format!("--- Bastion started (core {}) ---", env!("CARGO_PKG_VERSION")));
    }
}

pub fn dir() -> Option<PathBuf> {
    LOG.get().map(|l| l.dir.clone())
}

fn prune(dir: &Path) {
    let mut logs: Vec<PathBuf> = std::fs::read_dir(dir)
        .map(|r| r.flatten().map(|e| e.path()).collect())
        .unwrap_or_default();
    logs.retain(|p| p.file_name().map(|n| n.to_string_lossy().starts_with("app-")).unwrap_or(false));
    logs.sort();
    while logs.len() > KEEP_DAYS {
        let _ = std::fs::remove_file(logs.remove(0));
    }
}

pub fn write(level: &str, msg: &str) {
    let Some(log) = LOG.get() else { return };
    let now = chrono::Local::now();
    let day = now.format("%Y-%m-%d").to_string();
    let mut guard = log.file.lock().unwrap();
    if guard.as_ref().map(|(d, _)| d != &day).unwrap_or(true) {
        let path = log.dir.join(format!("app-{day}.log"));
        if let Ok(f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
            *guard = Some((day, f));
        }
    }
    if let Some((_, f)) = guard.as_mut() {
        let _ = writeln!(f, "{} [{level}] {msg}", now.format("%Y-%m-%d %H:%M:%S%.3f"));
    }
}

pub fn info(msg: &str) {
    write("INFO", msg)
}

pub fn warn(msg: &str) {
    write("WARN", msg)
}

pub fn error(msg: &str) {
    write("ERROR", msg)
}

#[cfg(test)]
mod tests {
    #[test]
    fn writes_and_prunes() {
        let dir = tempfile::tempdir().unwrap();
        for d in 1..=9 {
            std::fs::write(dir.path().join(format!("app-2026-01-0{d}.log")), "x").unwrap();
        }
        super::init(dir.path());
        super::warn("hello");
        let names: Vec<String> = std::fs::read_dir(dir.path()).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into()).collect();
        assert!(names.len() <= super::KEEP_DAYS + 1);
        let today = chrono::Local::now().format("app-%Y-%m-%d.log").to_string();
        let text = std::fs::read_to_string(dir.path().join(today)).unwrap();
        assert!(text.contains("[WARN] hello"));
    }
}
