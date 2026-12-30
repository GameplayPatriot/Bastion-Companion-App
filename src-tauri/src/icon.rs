//! The app icon in the theme's colours: the window and taskbar icons and the
//! tray icon change straight away; Bastion's desktop and Start menu shortcuts
//! are pointed at a matching .ico (Windows can take a while to show that).
//! Bastion.exe's own icon is built in and stays red.

use tauri::image::Image;
use tauri::{AppHandle, Manager};

fn png(theme: &str) -> &'static [u8] {
    match theme {
        "terminal" => include_bytes!("../icons/themes/terminal.png"),
        "teal" => include_bytes!("../icons/themes/teal.png"),
        "industrial" => include_bytes!("../icons/themes/industrial.png"),
        "mfd" => include_bytes!("../icons/themes/mfd.png"),
        "holo" => include_bytes!("../icons/themes/holo.png"),
        "watchtower" => include_bytes!("../icons/themes/watchtower.png"),
        "violet" => include_bytes!("../icons/themes/violet.png"),
        "crimson" => include_bytes!("../icons/themes/crimson.png"),
        "deepspace" => include_bytes!("../icons/themes/deepspace.png"),
        "synthwave" => include_bytes!("../icons/themes/synthwave.png"),
        "spartan" => include_bytes!("../icons/themes/spartan.png"),
        "bombsquad" => include_bytes!("../icons/themes/bombsquad.png"),
        _ => include_bytes!("../icons/themes/default.png"),
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
fn ico(theme: &str) -> &'static [u8] {
    match theme {
        "terminal" => include_bytes!("../icons/themes/terminal.ico"),
        "teal" => include_bytes!("../icons/themes/teal.ico"),
        "industrial" => include_bytes!("../icons/themes/industrial.ico"),
        "mfd" => include_bytes!("../icons/themes/mfd.ico"),
        "holo" => include_bytes!("../icons/themes/holo.ico"),
        "watchtower" => include_bytes!("../icons/themes/watchtower.ico"),
        "violet" => include_bytes!("../icons/themes/violet.ico"),
        "crimson" => include_bytes!("../icons/themes/crimson.ico"),
        "deepspace" => include_bytes!("../icons/themes/deepspace.ico"),
        "synthwave" => include_bytes!("../icons/themes/synthwave.ico"),
        "spartan" => include_bytes!("../icons/themes/spartan.ico"),
        "bombsquad" => include_bytes!("../icons/themes/bombsquad.ico"),
        _ => include_bytes!("../icons/themes/default.ico"),
    }
}

/// The theme whose icon should show: the chosen theme, or the red default
/// when "match theme" is off.
fn icon_theme(app: &AppHandle) -> String {
    let s = app.state::<std::sync::Arc<pi_core::Engine>>().settings();
    if s.icon_follows_theme { s.theme } else { "default".into() }
}

/// Set the icon on every open window and the tray. Call after opening a window.
pub fn apply(app: &AppHandle) {
    let theme = icon_theme(app);
    let Ok(img) = Image::from_bytes(png(&theme)) else { return };
    for (_, w) in app.webview_windows() {
        let _ = w.set_icon(img.clone());
    }
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_icon(Some(img));
    }
}

/// Window and tray now, shortcuts in the background (Windows only).
pub fn apply_everywhere(app: &AppHandle) {
    apply(app);
    let theme = icon_theme(app);
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(e) = update_shortcuts(&app, &theme) {
            pi_core::applog::info(&format!("App icon: couldn't update shortcuts: {e}"));
        }
    });
}

/// Point Bastion's desktop and Start menu shortcuts at the theme's icon. Only
/// shortcuts that open Bastion's own exe are touched; the red default goes back
/// to the exe's built-in icon.
#[cfg(windows)]
fn update_shortcuts(app: &AppHandle, theme: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let location = if theme == "default" {
        format!("{},0", exe.display())
    } else {
        let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("icons");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let file = dir.join(format!("bastion-{theme}.ico"));
        std::fs::write(&file, ico(theme)).map_err(|e| e.to_string())?;
        format!("{},0", file.display())
    };
    // PowerShell's shortcut object: find .lnk files whose target is this exe.
    let script = format!(
        r#"$exe = '{exe}'; $icon = '{icon}'
$w = New-Object -ComObject WScript.Shell
$dirs = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('StartMenu'))
foreach ($d in $dirs) {{ if (-not (Test-Path $d)) {{ continue }}
  Get-ChildItem -Path $d -Filter *.lnk -Recurse -ErrorAction SilentlyContinue | ForEach-Object {{
    $s = $w.CreateShortcut($_.FullName)
    if ($s.TargetPath -ieq $exe -and $s.IconLocation -ne $icon) {{ $s.IconLocation = $icon; $s.Save() }} }} }}"#,
        exe = exe.display().to_string().replace('\'', "''"),
        icon = location.replace('\'', "''"),
    );
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &script])
        .creation_flags(0x0800_0000) // no console window
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    pi_core::applog::info(&format!("App icon: shortcuts set to the {theme} icon"));
    Ok(())
}

#[cfg(not(windows))]
fn update_shortcuts(_app: &AppHandle, _theme: &str) -> Result<(), String> {
    Ok(())
}
