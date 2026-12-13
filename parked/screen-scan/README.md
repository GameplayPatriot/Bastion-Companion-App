# Parked: screen scan (mission info)

Removed from the app in 0.1.18 because text recognition on the HUD wasn't
reliable enough. Kept here in case it's useful later.

- `scan-helper.ps1`: PowerShell helper (System.Drawing capture + Windows.Media.Ocr),
  JSON-lines protocol on stdin/stdout.
- `scan.rs`: the Tauri side (persistent helper process, timeouts/restart).

It was wired up with: settings `scan_enabled/scan_interval/scan_x/y/w/h`,
an engine `set_scan` → `CoreEvent::Scan`, a scan loop in `lib.rs` setup,
commands `scan_capture_screen` / `scan_test`, a zone picker in the UI, and
`SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` on the app's windows so
the scan could see through them.

Better source when it lands on LIVE: telemetry `actor.state.trackedContract`
(title, giver, objectives done/total, current objective, end time).
