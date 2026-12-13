# Patriot Industries Companion - screen scan helper.
#
# Started once by the app and kept running. Reads one JSON request per line on
# stdin and writes one JSON reply per line on stdout. Uses only what ships with
# Windows: System.Drawing for screen capture, Windows.Media.Ocr for reading text.
# It only looks at the screen; it never touches the game.
#
# Requests:
#   {"cmd":"ping"}
#   {"cmd":"screen","out":"C:\\...\\screen.jpg","max":2400}
#       -> {"ok":true,"x":..,"y":..,"w":..,"h":..,"scale":..}   (whole desktop, downscaled)
#   {"cmd":"region","x":..,"y":..,"w":..,"h":..,"out":"C:\\...\\region.png","upscale":2}
#       -> {"ok":true,"lines":["..",".."]}

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding = [System.Text.Encoding]::UTF8

function Reply($obj) {
    [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 5))
    [Console]::Out.Flush()
}

# Real pixel coordinates on scaled (125%/150%) displays.
try {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class PiDpi {
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
"@
    if (-not [PiDpi]::SetProcessDpiAwarenessContext([IntPtr](-4))) { [void][PiDpi]::SetProcessDPIAware() }
} catch {}

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

# --- Windows OCR through WinRT ------------------------------------------------
$script:ocr = $null
$script:ocrError = $null
try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
    $script:asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]
    $script:ocr = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if ($null -eq $script:ocr) { $script:ocrError = "Windows text recognition isn't available for your language. Add the English language pack in Windows settings." }
} catch {
    $script:ocrError = "Windows text recognition couldn't start: " + $_.Exception.Message
}

function Await($winRtTask, $resultType) {
    $asTask = $script:asTaskGeneric.MakeGenericMethod($resultType)
    $netTask = $asTask.Invoke($null, @($winRtTask))
    [void]$netTask.Wait(-1)
    $netTask.Result
}

function Read-Text([string]$path) {
    if ($null -eq $script:ocr) { throw $script:ocrError }
    $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
    $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    try {
        $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        $result = Await ($script:ocr.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
        return @($result.Lines | ForEach-Object { $_.Text })
    } finally {
        $stream.Dispose()
    }
}

# --- Screen capture ------------------------------------------------------------
function Capture([int]$x, [int]$y, [int]$w, [int]$h) {
    $bmp = New-Object System.Drawing.Bitmap $w, $h
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try { $g.CopyFromScreen($x, $y, 0, 0, $bmp.Size) } finally { $g.Dispose() }
    return $bmp
}

function Resize($bmp, [double]$factor) {
    $w = [Math]::Max(1, [int]($bmp.Width * $factor))
    $h = [Math]::Max(1, [int]($bmp.Height * $factor))
    $out = New-Object System.Drawing.Bitmap $w, $h
    $g = [System.Drawing.Graphics]::FromImage($out)
    try {
        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g.DrawImage($bmp, 0, 0, $w, $h)
    } finally { $g.Dispose() }
    return $out
}

# --- Request loop --------------------------------------------------------------
Reply @{ ok = $true; ready = $true; ocr = ($null -ne $script:ocr); ocrError = $script:ocrError }

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ($line.Trim() -eq "") { continue }
    try {
        $req = $line | ConvertFrom-Json
        switch ($req.cmd) {
            "ping" { Reply @{ ok = $true } }
            "screen" {
                $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
                $full = Capture $vs.X $vs.Y $vs.Width $vs.Height
                try {
                    $max = if ($req.max) { [double]$req.max } else { 2400 }
                    $scale = [Math]::Min(1.0, $max / $vs.Width)
                    $small = Resize $full $scale
                    try { $small.Save($req.out, [System.Drawing.Imaging.ImageFormat]::Jpeg) } finally { $small.Dispose() }
                } finally { $full.Dispose() }
                Reply @{ ok = $true; x = $vs.X; y = $vs.Y; w = $vs.Width; h = $vs.Height; scale = $scale }
            }
            "region" {
                $w = [int]$req.w; $h = [int]$req.h
                if ($w -lt 4 -or $h -lt 4) { throw "The scan zone is too small." }
                $bmp = Capture ([int]$req.x) ([int]$req.y) $w $h
                try {
                    # Small HUD text reads far better enlarged.
                    $up = if ($req.upscale) { [double]$req.upscale } else { 2 }
                    $big = Resize $bmp $up
                    try { $big.Save($req.out, [System.Drawing.Imaging.ImageFormat]::Png) } finally { $big.Dispose() }
                } finally { $bmp.Dispose() }
                $lines = @(Read-Text $req.out)
                Reply @{ ok = $true; lines = $lines }
            }
            default { throw ("Unknown command: " + $req.cmd) }
        }
    } catch {
        Reply @{ ok = $false; error = $_.Exception.Message }
    }
}
