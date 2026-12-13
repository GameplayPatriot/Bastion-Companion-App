//! "Export diagnostics": one zip with everything needed to troubleshoot.

use anyhow::{Context, Result};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;

pub struct Inputs<'a> {
    pub data_dir: &'a Path,
    pub game_log: PathBuf,
    pub app_version: String,
    pub game_version: String,
    pub settings_json: serde_json::Value,
    pub summary: serde_json::Value,
}

/// Last `max_lines` lines of a (possibly huge) text file, reading only its end.
pub fn tail_lines(path: &Path, max_lines: usize) -> Result<String> {
    let mut f = std::fs::File::open(path)?;
    let len = f.metadata()?.len();
    let want = (max_lines as u64 * 400).min(len); // ~400 bytes a line is plenty
    f.seek(SeekFrom::Start(len - want))?;
    let mut buf = Vec::with_capacity(want as usize);
    f.take(want).read_to_end(&mut buf)?;
    let text = String::from_utf8_lossy(&buf);
    let lines: Vec<&str> = text.lines().collect();
    let start = lines.len().saturating_sub(max_lines);
    Ok(lines[start..].join("\n"))
}

fn newest(dir: &Path, prefix: &str, n: usize) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = std::fs::read_dir(dir)
        .map(|r| r.flatten().map(|e| e.path()).collect())
        .unwrap_or_default();
    v.retain(|p| p.is_file() && p.file_name().map(|f| f.to_string_lossy().starts_with(prefix)).unwrap_or(false));
    v.sort_by_key(|p| std::fs::metadata(p).and_then(|m| m.modified()).ok());
    v.into_iter().rev().take(n).collect()
}

/// Build the zip at `out` and return its path.
pub fn export(inputs: &Inputs, out: &Path) -> Result<PathBuf> {
    if let Some(parent) = out.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let file = std::fs::File::create(out).with_context(|| format!("Can't create {}", out.display()))?;
    let mut zip = zip::ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

    let mut add = |name: &str, bytes: &[u8]| -> Result<()> {
        zip.start_file(name, opts)?;
        zip.write_all(bytes)?;
        Ok(())
    };

    let info = format!(
        "Bastion diagnostics\n\
         Created: {}\n\
         App version: {}\n\
         Game version: {}\n\
         OS: {} {}\n",
        chrono::Local::now().format("%Y-%m-%d %H:%M:%S %z"),
        inputs.app_version,
        if inputs.game_version.is_empty() { "unknown" } else { &inputs.game_version },
        std::env::consts::OS,
        std::env::consts::ARCH,
    );
    add("info.txt", info.as_bytes())?;
    add("settings.json", serde_json::to_string_pretty(&inputs.settings_json)?.as_bytes())?;
    add("summary.json", serde_json::to_string_pretty(&inputs.summary)?.as_bytes())?;

    let logs = inputs.data_dir.join("logs");
    for p in newest(&logs, "app-", 3) {
        add(&format!("app-log/{}", p.file_name().unwrap().to_string_lossy()), &std::fs::read(&p)?)?;
    }
    for p in newest(&logs, "update_", 6) {
        add(&format!("update-logs/{}", p.file_name().unwrap().to_string_lossy()), &std::fs::read(&p)?)?;
    }
    let crash = inputs.data_dir.join("crash.log");
    if crash.exists() {
        add("crash.log", &std::fs::read(&crash)?)?;
    }
    match tail_lines(&inputs.game_log, 2000) {
        Ok(t) => add("Game.log (last 2000 lines).txt", t.as_bytes())?,
        Err(e) => add("Game.log (missing).txt", format!("Couldn't read {}: {e}", inputs.game_log.display()).as_bytes())?,
    }
    zip.finish()?;
    Ok(out.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exports_zip_with_tail_and_redacted_settings() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("logs")).unwrap();
        std::fs::write(dir.path().join("logs/app-2026-12-11.log"), "hello").unwrap();
        let game_log = dir.path().join("Game.log");
        let lines: Vec<String> = (0..5000).map(|i| format!("<t> line {i}")).collect();
        std::fs::write(&game_log, lines.join("\n")).unwrap();
        let out = dir.path().join("out/diag.zip");
        export(
            &Inputs {
                data_dir: dir.path(),
                game_log,
                app_version: "0.1.15".into(),
                game_version: "4.10.201".into(),
                settings_json: serde_json::json!({"uex_token": "(removed)"}),
                summary: serde_json::json!({}),
            },
            &out,
        )
        .unwrap();
        let mut z = zip::ZipArchive::new(std::fs::File::open(&out).unwrap()).unwrap();
        let mut tail = String::new();
        z.by_name("Game.log (last 2000 lines).txt").unwrap().read_to_string(&mut tail).unwrap();
        assert_eq!(tail.lines().count(), 2000);
        assert!(tail.ends_with("line 4999"));
        assert!(z.by_name("app-log/app-2026-12-11.log").is_ok());
        let mut st = String::new();
        z.by_name("settings.json").unwrap().read_to_string(&mut st).unwrap();
        assert!(st.contains("(removed)"));
    }
}
