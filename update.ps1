# Bastion - updater and installer builder.
#
#   update.bat            -> newest zip in Downloads: copy code, build, install, relaunch
#   update.bat <zip>      -> same, with a specific zip (the app passes this)
#   build-installer.bat   -> just build the installer from the current code
#
# One app for everyone, "Bastion". Admin mode is a switch inside the app,
# offered only when the game says the org admin is logged in. The installer
# from build-installer.bat is the one to share.
#
# Build output goes to a log file; this window shows progress only.
# Your app data (settings, transactions, kills, fleet) is never touched.

param(
    [string]$Zip = "",
    [switch]$Auto,
    [switch]$BuildOnly,
    # No longer used: there's one app now (kept so old shortcuts still run).
    [switch]$Public,
    # Set by the app: run with no console and write progress to this JSON file,
    # which the app's updater window reads. The app stays open while building.
    [string]$Status = ""
)

$ErrorActionPreference = "Stop"
if ($Public) { $Public = $false; $BuildOnly = $true; Write-Host "  There's one Bastion now: building its installer." -ForegroundColor DarkGray }
$project   = $PSScriptRoot
$appName   = "Bastion"
# "bastion-companion.exe" since 0.3.10: Discord took "bastion.exe" for the
# game of the same name and showed people as playing it.
$exeName   = "bastion-companion"
$prevExeName = "bastion"
# Bastion Admin (0.2.19-0.2.22): Bastion removes it the first time it starts.
$adminExeName = "bastion-admin"
# Names from before the app was renamed to Bastion (still running / installed on older setups).
$oldAppName = "Patriot Industries Companion"
$oldExeName = "pi-companion"
$zipNames  = @("bastion*.zip", "patriot-industries-companion*.zip")
$dataDir   = Join-Path $env:APPDATA "com.patriotindustries.bastion"
$logDir    = Join-Path $dataDir "logs"
$stamp     = Get-Date -Format "yyyy-MM-dd_HH-mm-ss"
$log       = Join-Path $logDir "update_$stamp.log"
$logOut    = Join-Path $logDir "update_$stamp.out.log"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$Headless = [bool]$Status
$script:report = @{
    state = "running"; step = 0; pct = 0; phase = ""; version = ""; error = ""; freed = ""
    steps = @("Found the update", "Unpacked the new files", "Checking the build tool", "Building the app", "Installing", "Opening the new version")
    log = $log; started = (Get-Date).ToString("o")
}
function Report([hashtable]$changes) {
    if (-not $Headless) { return }
    foreach ($k in $changes.Keys) { $script:report[$k] = $changes[$k] }
    try {
        $json = $script:report | ConvertTo-Json -Depth 4 -Compress
        $tmpStatus = "$Status.tmp"
        [System.IO.File]::WriteAllText($tmpStatus, $json)
        Move-Item -LiteralPath $tmpStatus -Destination $Status -Force
    } catch {}
}
Report @{}
$env:CARGO_TERM_COLOR = "never"
$env:CARGO_TERM_PROGRESS_WHEN = "never"

# --------------------------------------------------------------------------
# Looks
# --------------------------------------------------------------------------
try {
    $raw = $Host.UI.RawUI
    $raw.WindowTitle = "$appName - " + $(if ($BuildOnly) { "Build installer" } else { "Update" })
    $raw.BackgroundColor = "Black"
    $raw.ForegroundColor = "Gray"
} catch {}
try { Clear-Host } catch {}

$width = 64
try { $width = [Math]::Max(50, [Math]::Min(78, $Host.UI.RawUI.WindowSize.Width - 4)) } catch {}
$rule = "  " + ("=" * $width)

function Banner {
    Write-Host ""
    Write-Host $rule -ForegroundColor Blue
    Write-Host "   " -NoNewline
    Write-Host "*" -ForegroundColor Red -NoNewline
    Write-Host "  PATRIOT INDUSTRIES" -ForegroundColor White -NoNewline
    Write-Host "   |   " -ForegroundColor DarkGray -NoNewline
    Write-Host $(if ($BuildOnly) { "Installer Builder" } else { "Bastion Updater" }) -ForegroundColor Red
    Write-Host $rule -ForegroundColor Blue
    Write-Host ""
}

$script:stepNo = 0
$script:steps = 6
$script:stepStart = Get-Date

function Step([string]$text) {
    $script:stepNo++
    $script:stepStart = Get-Date
    Write-Host ("  [{0}/{1}]  " -f $script:stepNo, $script:steps) -ForegroundColor Cyan -NoNewline
    $dots = [Math]::Max(3, $width - 12 - $text.Length)
    Write-Host ($text + " " + ("." * $dots) + " ") -NoNewline
}

function Elapsed([datetime]$since) {
    $t = (Get-Date) - $since
    if ($t.TotalMinutes -ge 1) { "{0}m {1:00}s" -f [int][Math]::Floor($t.TotalMinutes), $t.Seconds } else { "{0}s" -f [int]$t.TotalSeconds }
}

function Ok([string]$extra = "") {
    Write-Host "OK" -ForegroundColor Green -NoNewline
    $note = Elapsed $script:stepStart
    if ($extra) { $note = "$extra, $note" }
    Write-Host ("  ($note)") -ForegroundColor DarkGray
}

function Skip([string]$why) {
    Write-Host "SKIP" -ForegroundColor DarkYellow -NoNewline
    Write-Host "  ($why)" -ForegroundColor DarkGray
}

function Read-Shared([string]$path) {
    if (-not (Test-Path $path)) { return "" }
    try {
        $fs = [System.IO.File]::Open($path, "Open", "Read", "ReadWrite")
        $sr = New-Object System.IO.StreamReader($fs)
        $text = $sr.ReadToEnd()
        $sr.Close(); $fs.Close()
        return $text
    } catch { return "" }
}

function Fail([string]$message) {
    Report @{ state = "failed"; error = $message }
    if ($Headless) { exit 1 }
    Write-Host ""
    Write-Host ""
    Write-Host $rule -ForegroundColor DarkRed
    Write-Host "   Update stopped" -ForegroundColor Red
    Write-Host $rule -ForegroundColor DarkRed
    Write-Host ""
    foreach ($line in ($message -split "`n")) { Write-Host "   $line" -ForegroundColor White }
    $text = (Read-Shared $log) + (Read-Shared $logOut)
    if ($text.Trim()) {
        $lines = $text -split "`r?`n" | Where-Object { $_.Trim() } | Select-Object -Last 18
        Write-Host ""
        Write-Host "   Last lines of the build log:" -ForegroundColor DarkGray
        foreach ($l in $lines) { Write-Host "     $l" -ForegroundColor Gray }
    }
    Write-Host ""
    Write-Host "   Full log: $log" -ForegroundColor DarkGray
    Write-Host "   Send that last part over and it can be fixed." -ForegroundColor DarkGray
    Write-Host ""
    Write-Host "   Press any key to close." -ForegroundColor DarkGray
    try { [void][System.Console]::ReadKey($true) } catch { Read-Host | Out-Null }
    exit 1
}

# Run a cargo command with output going to the log, drawing a progress bar
# from the "Compiling ..." lines. $total = rough number of crates expected.
function Run-Cargo([string[]]$cargoArgs, [string]$workDir, [int]$total, [string]$label) {
    $cargo = (Get-Command cargo -ErrorAction SilentlyContinue).Source
    if (-not $cargo) { $cargo = Join-Path $env:USERPROFILE ".cargo\bin\cargo.exe" }
    if (-not (Test-Path $cargo)) { Fail "Rust (cargo) isn't installed.`nInstall it from https://rustup.rs and run this again." }

    $p = Start-Process -FilePath $cargo -ArgumentList $cargoArgs -WorkingDirectory $workDir `
        -NoNewWindow -PassThru -RedirectStandardError $log -RedirectStandardOutput $logOut
    $null = $p.Handle   # makes ExitCode available later
    $spin = @("|", "/", "-", "\")
    $i = 0
    $barW = [Math]::Max(10, $width - 55)
    $start = Get-Date
    Write-Host ""
    while (-not $p.HasExited) {
        Start-Sleep -Milliseconds 250
        $text = Read-Shared $log
        $done = ([regex]::Matches($text, "(?m)^\s*Compiling ")).Count
        $phase = "starting"
        $m = [regex]::Matches($text, "(?m)^\s*(Compiling|Bundling|Downloading|Finished|Running|Building|Info)\s+(\S+)")
        if ($m.Count -gt 0) {
            $last = $m[$m.Count - 1]
            $phase = ($last.Groups[1].Value.ToLower() + " " + $last.Groups[2].Value)
            if ($last.Groups[1].Value -eq "Bundling") { $phase = "packaging installer" }
            if ($last.Groups[1].Value -eq "Finished") { $phase = "finishing up" }
        }
        $pct = [Math]::Min(99, [int](100 * $done / [Math]::Max(1, $total)))
        if ($phase -eq "packaging installer" -or $phase -eq "finishing up") { $pct = 99 }
        $fill = [int]($barW * $pct / 100)
        $bar = ("#" * $fill) + ("-" * ($barW - $fill))
        $t = (Get-Date) - $start
        $clock = "{0:00}:{1:00}" -f [int][Math]::Floor($t.TotalMinutes), $t.Seconds
        if ($phase.Length -gt 26) { $phase = $phase.Substring(0, 26) }
        $line = "         {0} [{1}] {2,3}%  {3}  {4}" -f $spin[$i % 4], $bar, $pct, $clock, $phase
        Write-Host ("`r" + $line.PadRight($width + 2)) -NoNewline -ForegroundColor DarkCyan
        if ($i % 4 -eq 0) { Report @{ pct = $pct; phase = $phase } }
        $i++
    }
    $p.WaitForExit()
    $script:compiled = ([regex]::Matches((Read-Shared $log), "(?m)^\s*Compiling ")).Count
    $bar = "#" * $barW
    if ($p.ExitCode -eq 0) {
        $t = (Get-Date) - $start
        $clock = "{0:00}:{1:00}" -f [int][Math]::Floor($t.TotalMinutes), $t.Seconds
        Write-Host ("`r" + ("           [{0}] 100%  {1}  done" -f $bar, $clock).PadRight($width + 2)) -ForegroundColor Green
        return
    }
    Write-Host ""
    Fail "$label failed (exit code $($p.ExitCode))."
}

# --------------------------------------------------------------------------
# Steps
# --------------------------------------------------------------------------
Banner
$overall = Get-Date
if ($BuildOnly) { $script:steps = 2 }
# install-public.bat builds the code in this folder (no zip) and installs it.
$fromZip = -not $BuildOnly

try {
    if ($fromZip) {
      if (-not $Headless) {
        # 1. Wait for the app to close (from the app, it stays open until install)
        Step "Waiting for the app to close"
        $waited = 0
        while (Get-Process -Name $exeName, $prevExeName, $adminExeName, $oldExeName -ErrorAction SilentlyContinue) {
            if ($waited -eq 20) {
                Write-Host ""
                Write-Host "         The app is still open. Close it to continue..." -ForegroundColor Yellow -NoNewline
            }
            Start-Sleep -Milliseconds 500
            $waited++
        }
        Ok
      }

        # 2. Find the new version
        Report @{ step = 0 }
        Step "Finding the new version"
        if (-not $Zip) {
            $downloads = Join-Path $env:USERPROFILE "Downloads"
            try {
                $shell = New-Object -ComObject Shell.Application
                $d = $shell.NameSpace("shell:Downloads").Self.Path
                if ($d) { $downloads = $d }
            } catch {}
            $found = Get-ChildItem -Path $downloads -Filter "*.zip" -File -ErrorAction SilentlyContinue |
                Where-Object { $n = $_.Name; ($zipNames | Where-Object { $n -like $_ }).Count -gt 0 } |
                Sort-Object LastWriteTime -Descending | Select-Object -First 1
            if (-not $found) { Fail "No bastion zip in $downloads.`nDownload the new version there first." }
            $Zip = $found.FullName
        }
        if (-not (Test-Path -LiteralPath $Zip)) { Fail "Can't find $Zip" }
        $tmp = Join-Path $env:TEMP "bastion-update"
        if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
        Expand-Archive -LiteralPath $Zip -DestinationPath $tmp -Force
        $cargoToml = Get-ChildItem -Path $tmp -Recurse -Filter "Cargo.toml" -Depth 2 |
            Where-Object { Test-Path (Join-Path $_.DirectoryName "src-tauri") } | Select-Object -First 1
        if (-not $cargoToml) { Fail "That zip doesn't look like the Bastion project:`n$Zip" }
        $srcDir = $cargoToml.DirectoryName
        $newVersion = (Get-Content (Join-Path $srcDir "src-tauri\tauri.conf.json") -Raw | ConvertFrom-Json).version
        Ok "v$newVersion"
        Report @{ step = 1; version = $newVersion }

        # 3. Copy the code in
        Step "Copying the new code"
        robocopy $srcDir $project /E /XD target .git dist /NFL /NDL /NJH /NJS /NP | Out-Null
        if ($LASTEXITCODE -ge 8) { Fail "Copying the new files failed (robocopy code $LASTEXITCODE)." }
        Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
        # Left over from when there were two editions.
        foreach ($f in @("build-public.bat", "install-public.bat", "src-tauri\tauri.public.conf.json")) {
            Remove-Item (Join-Path $project $f) -Force -ErrorAction SilentlyContinue
        }
        Ok
    }

    # Remember where the project lives, so the app can find update.bat.
    New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
    [System.IO.File]::WriteAllText((Join-Path $dataDir "project_path.txt"), $project)

    # 4. Build tool (one time)
    Report @{ step = 2 }
    Step "Checking the build tool"
    $tauriCli = Join-Path $env:USERPROFILE ".cargo\bin\cargo-tauri.exe"
    if (Test-Path $tauriCli) {
        Ok "already installed"
    } else {
        Write-Host "first time, ~10-15 min" -ForegroundColor Yellow -NoNewline
        Run-Cargo @("install", "tauri-cli", "--version", "^2", "--locked") $project 620 "Installing the build tool"
        Write-Host ""
    }

    # 5. Build
    Report @{ step = 3; pct = 0; phase = "starting" }
    Step "Building version $(if ($newVersion) { $newVersion } else { (Get-Content (Join-Path $project 'src-tauri\tauri.conf.json') -Raw | ConvertFrom-Json).version })"
    # Progress estimate: crates compiled by the last full build, else ~70% of Cargo.lock.
    $countFile = Join-Path $dataDir "build_crates.txt"
    $total = 0
    if (Test-Path $countFile) { [int]::TryParse((Get-Content $countFile -Raw).Trim(), [ref]$total) | Out-Null }
    if ($total -lt 50) {
        $lockCount = ([regex]::Matches((Get-Content (Join-Path $project "Cargo.lock") -Raw), "\[\[package\]\]")).Count
        $total = [int]($lockCount * 0.7)
    }
    $buildArgs = @("tauri", "build")
    Run-Cargo $buildArgs (Join-Path $project "src-tauri") $total "The build"
    if ($script:compiled -ge 50) { [System.IO.File]::WriteAllText($countFile, "$($script:compiled)") }
    $dist = Join-Path $project "dist"
    New-Item -ItemType Directory -Force -Path $dist | Out-Null
    Get-ChildItem $dist -Filter *.exe -ErrorAction SilentlyContinue | Remove-Item -Force
    $installer = Get-ChildItem (Join-Path $project "target\release\bundle\nsis") -Filter *.exe |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $installer) { Fail "The build finished but no installer was made." }
    $outName = $installer.Name
    $installerPath = Join-Path $dist $outName
    Copy-Item $installer.FullName $installerPath -Force
    Write-Host ""

    if ($BuildOnly) {
        Write-Host ""
        Write-Host $rule -ForegroundColor DarkGreen
        Write-Host "   Installer ready" -ForegroundColor Green -NoNewline
        Write-Host ("  (" + (Elapsed $overall) + ")") -ForegroundColor DarkGray
        Write-Host "   $outName" -ForegroundColor White
        Write-Host "   This is the one to share. Admin mode only shows for you." -ForegroundColor DarkGray
        Write-Host $rule -ForegroundColor DarkGreen
        Start-Process explorer.exe "/select,`"$installerPath`""
        Write-Host ""
        Write-Host "   Press any key to close." -ForegroundColor DarkGray
        try { [void][System.Console]::ReadKey($true) } catch { Read-Host | Out-Null }
        exit 0
    }

    # 6. Install and relaunch
    if ($Headless) {
        # Tell the app to close itself, then wait for it (up to 10 minutes).
        Report @{ step = 4; state = "installing"; pct = 100 }
        $waited = 0
        while (Get-Process -Name $exeName, $prevExeName, $adminExeName, $oldExeName -ErrorAction SilentlyContinue) {
            if ($waited -ge 1200) { Fail "Bastion didn't close, so the update couldn't be installed.`nClose it and run update.bat from the project folder." }
            Start-Sleep -Milliseconds 500
            $waited++
        }
    }
    Step "Installing"
    Start-Process -FilePath $installerPath -ArgumentList "/S" -Wait
    # Refresh Windows' icon cache so taskbar and shortcuts show the current logo.
    try { Start-Process -FilePath "ie4uinit.exe" -ArgumentList "-show" -WindowStyle Hidden -Wait -ErrorAction Stop } catch {}
    $candidates = @(
        (Join-Path $env:LOCALAPPDATA "$appName\$exeName.exe"),
        (Join-Path $env:LOCALAPPDATA "Programs\$appName\$exeName.exe"),
        (Join-Path $env:ProgramFiles "$appName\$exeName.exe")
    )
    $installed = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
    Ok

    # One time, after the rename: remove the old "Patriot Industries Companion"
    # install (shortcuts and program files). Your data is kept: it's backed up
    # first and put back if the old uninstaller removed it.
    $oldDir = Join-Path $env:LOCALAPPDATA $oldAppName
    $oldUninstaller = Join-Path $oldDir "uninstall.exe"
    if ($installed -and (Test-Path $oldUninstaller)) {
        $backup = Join-Path $env:TEMP "bastion-data-backup"
        try {
            if (Test-Path $backup) { Remove-Item $backup -Recurse -Force -ErrorAction SilentlyContinue }
            if (Test-Path $dataDir) { robocopy $dataDir $backup /E /XD logs /NFL /NDL /NJH /NJS /NP | Out-Null }
            # _?= runs the uninstaller in place so we can wait for it.
            Start-Process -FilePath $oldUninstaller -ArgumentList "/S", "_?=$oldDir" -Wait
            if ((Test-Path $backup) -and -not (Test-Path (Join-Path $dataDir "settings.json"))) {
                robocopy $backup $dataDir /E /NFL /NDL /NJH /NJS /NP | Out-Null
            }
            Remove-Item $oldDir -Recurse -Force -ErrorAction SilentlyContinue
            Remove-Item $backup -Recurse -Force -ErrorAction SilentlyContinue
            # Start with Windows: point the old entry at Bastion.
            $runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
            if (Get-ItemProperty -Path $runKey -Name $oldAppName -ErrorAction SilentlyContinue) {
                Remove-ItemProperty -Path $runKey -Name $oldAppName -ErrorAction SilentlyContinue
                Set-ItemProperty -Path $runKey -Name $appName -Value "`"$installed`" --minimized"
            }
        } catch {}
    }

    # Tidy up: test builds (run.bat) and older update zips aren't needed any more.
    [double]$freed = 0
    $debugDir = Join-Path $project "target\debug"
    if (Test-Path $debugDir) {
        try {
            $sum = (Get-ChildItem $debugDir -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
            if ($sum) { $freed += $sum }
        } catch {}
        Remove-Item $debugDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    if ($Zip -and (Test-Path -LiteralPath $Zip)) {
        $keep = (Resolve-Path -LiteralPath $Zip).Path
        Get-ChildItem -Path (Split-Path -Parent $keep) -Filter "*.zip" -File -ErrorAction SilentlyContinue |
            Where-Object { $n = $_.Name; ($zipNames | Where-Object { $n -like $_ }).Count -gt 0 } |
            Where-Object { $_.FullName -ne $keep } |
            ForEach-Object {
                $freed += $_.Length
                Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue
            }
    }
    $freedText = if ($freed -ge 1GB) { "{0:N1} GB" -f ($freed / 1GB) } elseif ($freed -ge 1MB) { "{0:N0} MB" -f ($freed / 1MB) } else { "" }

    Write-Host ""
    Write-Host $rule -ForegroundColor DarkGreen
    Write-Host "   All done!" -ForegroundColor Green -NoNewline
    if (-not $newVersion) { $newVersion = (Get-Content (Join-Path $project "src-tauri\tauri.conf.json") -Raw | ConvertFrom-Json).version }
    Write-Host ("  $appName $newVersion is installed  (" + (Elapsed $overall) + ")") -ForegroundColor White
    if ($freedText) { Write-Host "   Cleaned up $freedText of old test builds and update zips." -ForegroundColor DarkGray }
    Write-Host $rule -ForegroundColor DarkGreen
    Write-Host ""
    Report @{ state = "done"; step = 5; freed = $freedText }
    if ($installed -and $Headless) {
        Start-Process -FilePath $installed -ArgumentList "--updated"
        exit 0
    }
    if ($installed) {
        Start-Process -FilePath $installed
        for ($s = 5; $s -ge 1; $s--) {
            $msg = "`r   Starting the app. This window closes in $s..."
            Write-Host $msg.PadRight($width) -NoNewline -ForegroundColor DarkGray
            Start-Sleep -Seconds 1
        }
        exit 0
    } else {
        Write-Host "   Start the app from the Start menu." -ForegroundColor White
        Write-Host ""
        Write-Host "   Press any key to close." -ForegroundColor DarkGray
        try { [void][System.Console]::ReadKey($true) } catch { Read-Host | Out-Null }
        exit 0
    }
} catch {
    Fail ("Something went wrong:`n" + $_.Exception.Message)
}
