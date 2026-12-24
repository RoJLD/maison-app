<#
.SYNOPSIS
  Opens Maison on this PC: starts its local server if it is not answering, then opens it in an app window.

.DESCRIPTION
  What the desktop shortcut runs (install.ps1, step 'shortcut'). The server runs hidden in the background
  (one local user, data\maison.db, http://127.0.0.1:<port>/) and keeps running after the window is closed, so the
  next opening is instant; -Stop ends it. Its output goes to data\server-<port>.log, its process id to
  data\server-<port>.pid. In the network profile (data\profile.json) the server runs with passkey accounts and the
  window opens the HTTPS address Tailscale serves. Taken from Radar's tools\launch.ps1.

.PARAMETER Port
  The loopback port (default 8810, the hub's machine file may name another).

.PARAMETER Browser
  edge (default) or chrome: the app window (--app); falls back to the default browser.

.PARAMETER Stop
  Stop the server this launcher started on that port, and open nothing.

.PARAMETER NoOpen
  Start the server if needed, open no window (the tests; a host that only serves).

.EXAMPLE
  .\tools\launch.ps1
  .\tools\launch.ps1 -Port 8801
  .\tools\launch.ps1 -Stop
#>
param([int]$Port = 8810, [ValidateSet('edge', 'chrome')][string]$Browser = 'edge', [switch]$Stop, [switch]$NoOpen)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$url = "http://127.0.0.1:$Port/"
$pidFile = Join-Path $root "data\server-$Port.pid"

function Test-Maison {
    try { (Invoke-WebRequest -UseBasicParsing -Uri "${url}api/health" -TimeoutSec 2).StatusCode -eq 200 } catch { $false }
}

if ($Stop) {
    if (Test-Path -LiteralPath $pidFile) {
        $id = [int](Get-Content -LiteralPath $pidFile -Raw)
        $p = Get-Process -Id $id -ErrorAction SilentlyContinue
        if ($p -and $p.ProcessName -eq 'node') { Stop-Process -Id $id; Write-Output "maison: server $id stopped" }
        else { Write-Output 'maison: no server of this launcher is running' }
        Remove-Item -LiteralPath $pidFile -ErrorAction SilentlyContinue
    } else { Write-Output 'maison: no server of this launcher is running' }
    return
}

if (-not (Test-Maison)) {
    $node = (Get-Command node -ErrorAction SilentlyContinue).Source
    if (-not $node) { throw 'maison: Node.js is not on the PATH; run .\install.ps1 -Apply' }
    if (-not (Test-Path -LiteralPath (Join-Path $root 'node_modules\tsx'))) { throw 'maison: the dependencies are missing; run .\install.ps1 -Apply' }
    New-Item -ItemType Directory -Force -Path (Join-Path $root 'data') | Out-Null
    $log = Join-Path $root "data\server-$Port.log"
    $p = Start-Process -FilePath $node -ArgumentList @('node_modules/tsx/dist/cli.mjs', 'src/node/server.ts', '--port', "$Port") `
        -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $log -RedirectStandardError "$log.err" -PassThru
    Set-Content -LiteralPath $pidFile -Value $p.Id -Encoding ascii
    # The server takes a few seconds to compile and start: wait for its health check, 30 s at most.
    $deadline = (Get-Date).AddSeconds(30)
    while (-not (Test-Maison)) {
        if ((Get-Date) -gt $deadline -or $p.HasExited) { throw "maison: the server did not start; see $log and $log.err" }
        Start-Sleep -Milliseconds 300
    }
}

if ($NoOpen) { Write-Output "maison: serving $url"; return }
# The network profile (data\profile.json, install.ps1 -Profile network): open the HTTPS address the phone uses too,
# so the PC signs in with the same passkey account.
$profileFile = Join-Path $root 'data\profile.json'
if (Test-Path -LiteralPath $profileFile) {
    $prof = Get-Content -LiteralPath $profileFile -Raw | ConvertFrom-Json
    if ($prof.profile -eq 'network' -and $prof.origin) { $url = "$($prof.origin)/" }
}
$candidates = if ($Browser -eq 'edge') {
    @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe")
} else {
    @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe")
}
$exe = $candidates | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
if ($exe) { Start-Process -FilePath $exe -ArgumentList "--app=$url" } else { Start-Process $url }
