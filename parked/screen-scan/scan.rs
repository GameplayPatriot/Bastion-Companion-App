//! Screen scan: reads text (mission/objective info) from a zone of the screen.
//!
//! The capture and text recognition run in a small PowerShell helper
//! (`scan-helper.ps1`) that uses what ships with Windows: System.Drawing and
//! Windows.Media.Ocr. It's started once and kept running; requests and
//! replies are single JSON lines. If anything goes wrong it's restarted on
//! the next request, and errors are shown in the app instead of crashing it.

use base64::Engine as _;
use pi_core::applog;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

const SCRIPT: &str = include_str!("../scan-helper.ps1");
const TIMEOUT: Duration = Duration::from_secs(30);

struct Helper {
    _child: Child,
    stdin: ChildStdin,
    out: Lines<BufReader<ChildStdout>>,
}

pub struct Scanner {
    helper: tokio::sync::Mutex<Option<Helper>>,
    script: PathBuf,
    work: PathBuf,
}

impl Scanner {
    pub fn new(data_dir: &std::path::Path) -> Self {
        let work = data_dir.join("scan");
        let _ = std::fs::create_dir_all(&work);
        let script = data_dir.join("scan-helper.ps1");
        // Written out on every start so it always matches this app version.
        let _ = std::fs::write(&script, SCRIPT);
        Self { helper: tokio::sync::Mutex::new(None), script, work }
    }

    fn command(&self) -> Command {
        // PI_SCAN_HELPER lets tests swap in a stand-in helper.
        let mut cmd = match std::env::var("PI_SCAN_HELPER") {
            Ok(custom) if !custom.trim().is_empty() => {
                let mut parts = custom.split_whitespace();
                let mut c = Command::new(parts.next().unwrap_or_default());
                c.args(parts);
                c
            }
            _ => {
                let mut c = Command::new("powershell.exe");
                c.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"]).arg(&self.script);
                c
            }
        };
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        cmd
    }

    async fn start(&self) -> Result<Helper, String> {
        let mut child = self.command().spawn().map_err(|e| format!("Couldn't start the screen scan helper: {e}"))?;
        let stdin = child.stdin.take().ok_or("no stdin")?;
        let stdout = child.stdout.take().ok_or("no stdout")?;
        let mut out = BufReader::new(stdout).lines();
        let first = tokio::time::timeout(TIMEOUT, out.next_line())
            .await
            .map_err(|_| "The screen scan helper didn't start in time.".to_string())?
            .map_err(|e| e.to_string())?
            .ok_or("The screen scan helper stopped right away.")?;
        let hello: Value = serde_json::from_str(&first).map_err(|_| format!("Unexpected reply from the scan helper: {first}"))?;
        if hello["ocr"] == false {
            let why = hello["ocrError"].as_str().unwrap_or("Text recognition isn't available.");
            applog::warn(&format!("Screen scan: {why}"));
        }
        applog::info("Screen scan helper started");
        Ok(Helper { _child: child, stdin, out })
    }

    /// Send one request and wait for its reply. Restarts the helper next time
    /// if anything about the exchange fails.
    pub async fn request(&self, req: Value) -> Result<Value, String> {
        let mut guard = self.helper.lock().await;
        if guard.is_none() {
            *guard = Some(self.start().await?);
        }
        let h = guard.as_mut().unwrap();
        let exchange = async {
            let mut line = req.to_string();
            line.push('\n');
            h.stdin.write_all(line.as_bytes()).await.map_err(|e| e.to_string())?;
            h.stdin.flush().await.map_err(|e| e.to_string())?;
            let reply = tokio::time::timeout(TIMEOUT, h.out.next_line())
                .await
                .map_err(|_| "The screen scan took too long.".to_string())?
                .map_err(|e| e.to_string())?
                .ok_or("The screen scan helper stopped.")?;
            serde_json::from_str::<Value>(&reply).map_err(|_| format!("Unexpected reply from the scan helper: {reply}"))
        };
        match exchange.await {
            Ok(v) if v["ok"] == true => Ok(v),
            Ok(v) => Err(v["error"].as_str().unwrap_or("The screen scan failed.").to_string()),
            Err(e) => {
                *guard = None; // drop (and kill) it; a fresh one starts next time
                Err(e)
            }
        }
    }

    /// Screenshot of the whole desktop for picking the zone.
    pub async fn capture_screen(&self) -> Result<Value, String> {
        let out = self.work.join("screen.jpg");
        let _ = std::fs::remove_file(&out);
        let v = self.request(json!({"cmd": "screen", "out": out, "max": 2400})).await?;
        let bytes = std::fs::read(&out).map_err(|e| format!("Couldn't read the screenshot: {e}"))?;
        Ok(json!({
            "image": format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)),
            "x": v["x"], "y": v["y"], "w": v["w"], "h": v["h"], "scale": v["scale"],
        }))
    }

    /// Read the text in a zone. With `preview`, also return the captured image.
    pub async fn scan(&self, x: i32, y: i32, w: i32, h: i32, preview: bool) -> Result<(Vec<String>, Option<String>), String> {
        let out = self.work.join("region.png");
        let v = self.request(json!({"cmd": "region", "x": x, "y": y, "w": w, "h": h, "out": out, "upscale": 2})).await?;
        let lines = clean_lines(&v["lines"]);
        let img = if preview {
            std::fs::read(&out)
                .ok()
                .map(|b| format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(b)))
        } else {
            None
        };
        Ok((lines, img))
    }
}

/// OCR lines come back as an array (or a single string from PowerShell).
pub fn clean_lines(v: &Value) -> Vec<String> {
    let raw: Vec<String> = match v {
        Value::Array(a) => a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect(),
        Value::String(s) => vec![s.clone()],
        _ => vec![],
    };
    raw.into_iter()
        .map(|l| l.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|l| l.chars().filter(|c| c.is_alphanumeric()).count() >= 2)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cleans() {
        assert_eq!(clean_lines(&json!(["  Deliver   cargo  ", "", "•", "2/3 Objectives"])), vec!["Deliver cargo", "2/3 Objectives"]);
        assert_eq!(clean_lines(&json!("One line")), vec!["One line"]);
    }
}
