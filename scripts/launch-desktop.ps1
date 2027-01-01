$ErrorActionPreference = 'Stop'

$RootDir = Split-Path -Parent $PSScriptRoot
$BackendDir = Join-Path $RootDir "backend-node"
$BackendEntry = Join-Path $BackendDir "server.js"
$DesktopDir = Join-Path $RootDir "desktop\comic-aggregator"
$DesktopExe = Join-Path $DesktopDir "comic-aggregator-win_x64.exe"
$HealthUrl = "http://127.0.0.1:8080/api/health"
$LogFile = Join-Path $BackendDir "desktop-launcher.log"

function Test-BackendReady {
    try {
        $resp = Invoke-WebRequest -Uri $HealthUrl -UseBasicParsing -TimeoutSec 1 -ErrorAction Stop
        return ($resp.StatusCode -eq 200)
    } catch {
        return $false
    }
}

# 1. Start lightweight Node.js backend if port 8080 isn't already serving
$backendProc = $null
$startedByLauncher = $false

if (-not (Test-BackendReady)) {
    if (-not (Test-Path (Join-Path $BackendDir "node_modules"))) {
        $npmInstall = Start-Process -FilePath "npm.cmd" -ArgumentList "install --omit=dev --no-audit --no-fund" -WorkingDirectory $BackendDir -WindowStyle Hidden -PassThru -Wait
    }

    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = "node.exe"
    $psi.Arguments = "`"$BackendEntry`""
    $psi.WorkingDirectory = $BackendDir
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $false
    $psi.RedirectStandardError = $false

    $backendProc = [System.Diagnostics.Process]::Start($psi)
    $startedByLauncher = $true

    # Wait up to 8 seconds for Node.js backend (usually ready in ~150ms)
    $deadline = (Get-Date).AddSeconds(8)
    while ((Get-Date) -lt $deadline) {
        if (Test-BackendReady) { break }
        if ($backendProc.HasExited) { break }
        Start-Sleep -Milliseconds 100
    }
}

# 2. Remove stale resources.neu if present so latest resources/ folder is served
$neuFile = Join-Path $DesktopDir "resources.neu"
if (Test-Path $neuFile) {
    Remove-Item -LiteralPath $neuFile -Force -ErrorAction SilentlyContinue
}

# 3. Launch NeutralinoJS Desktop App and wait until user closes the window
try {
    if (Test-Path $DesktopExe) {
        $appProc = Start-Process -FilePath $DesktopExe -WorkingDirectory $DesktopDir -PassThru
        $appProc.WaitForExit()
    }
} finally {
    # 4. Auto-kill the Node.js backend when the Desktop window closes -> 0 MB background RAM
    if ($startedByLauncher -and $backendProc -and -not $backendProc.HasExited) {
        try {
            Stop-Process -Id $backendProc.Id -Force -ErrorAction SilentlyContinue
        } catch {
            # ignore
        }
    }
}
