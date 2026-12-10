# Capture ATNAS WebUI screenshots
#
# Why this exists: atnas/UI-AUDIT.md records that no review has ever seen the
# rendered UI — every visual judgement so far came from reading source. A live
# engine is still required for authenticated pages (see the note at the end), but
# the login and startup screens render from the static build alone, so they can
# be captured and kept current whenever branding changes.
#
# Requirements: Node + npm (already needed for the WebUI), and Microsoft Edge.
# Playwright is deliberately NOT added: it would change package.json and force an
# npmDepsHash recompute, which needs nix (not available here).
#
# Usage:
#   pwsh -File atnas/scripts/capture-screenshot.ps1
#   pwsh -File atnas/scripts/capture-screenshot.ps1 -Port 4180 -OutDir images

param(
    [int]$Port = 4174,
    [string]$OutDir = "images",
    [string]$EdgePath = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    [int]$Width = 1440,
    [int]$Height = 900
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$webui = Join-Path $repo 'webui'
$outPath = Join-Path $repo $OutDir

if (-not (Test-Path $EdgePath)) { throw "Edge not found at $EdgePath; pass -EdgePath" }
if (-not (Test-Path $outPath)) { New-Item -ItemType Directory -Force -Path $outPath | Out-Null }

Push-Location $webui
try {
    Write-Host 'Building the WebUI...'
    # Note: on Windows PowerShell 5.1 a native command writing to stderr can turn
    # into a terminating error under ErrorActionPreference=Stop, and vite always
    # writes a plugin-timings note to stderr. Capture both streams and judge by
    # exit code instead.
    $ErrorActionPreference = 'Continue'
    $buildLog = & npm run build 2>&1
    $buildCode = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    if ($buildCode -ne 0) {
        $buildLog | Select-Object -Last 20 | ForEach-Object { Write-Host $_ }
        throw "build failed with exit code $buildCode"
    }

    # Serve the fresh build. Start it AFTER the build: a server started before a
    # rebuild ends up holding file handles for _app assets that no longer exist.
    # Launch node + the vite CLI directly; `npx` is a shim and does not start
    # reliably through Start-Process.
    $viteBin = Join-Path $webui 'node_modules\vite\bin\vite.js'
    if (-not (Test-Path $viteBin)) { throw "vite CLI not found at $viteBin; run npm ci in webui first" }
    $node = (Get-Command node).Source
    Write-Host "Serving on port $Port..."
    $server = Start-Process -FilePath $node -ArgumentList @($viteBin, 'preview', '--port', "$Port", '--strictPort') `
        -WorkingDirectory $webui -PassThru -WindowStyle Hidden
    try {
        $ready = $false
        foreach ($i in 1..30) {
            Start-Sleep -Milliseconds 500
            try {
                $r = Invoke-WebRequest -Uri "http://localhost:$Port/" -UseBasicParsing -TimeoutSec 3
                if ($r.StatusCode -eq 200) { $ready = $true; break }
            } catch { }
        }
        if (-not $ready) { throw "preview server did not become ready on port $Port" }

        $shot = Join-Path $outPath 'atnas-login.png'
        if (Test-Path $shot) { Remove-Item $shot -Force }
        # Edge writes harmless diagnostics to stderr (e.g. QQBrowser importer);
        # under ErrorActionPreference=Stop that would abort the script, so relax it
        # here and verify by the artefact instead.
        $ErrorActionPreference = 'Continue'
        & $EdgePath --headless=new --disable-gpu --no-sandbox --hide-scrollbars `
            "--window-size=$Width,$Height" --virtual-time-budget=12000 `
            "--screenshot=$shot" "http://localhost:$Port/" 2>&1 | Out-Null
        $ErrorActionPreference = 'Stop'

        if (-not (Test-Path $shot)) { throw 'screenshot was not produced' }
        Write-Host "Wrote $shot ($((Get-Item $shot).Length) bytes)"
    }
    finally {
        if ($server -and -not $server.HasExited) { Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue }
    }
}
finally {
    Pop-Location
}

# NOT captured here: every authenticated page (filesystems, apps, vms, ...).
# Those need a running engine to answer `auth.me` and the RPC calls; without one
# the shell renders the startup screen and then refuses to sign in. Capturing
# them requires a Linux host with the engine running (see atnas/ENVIRONMENT.md),
# at which point the same Edge invocation works against that host's WebUI.
