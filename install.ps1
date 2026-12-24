<#
.SYNOPSIS
  Maison's installer, from the hub's app kit: a plan by default, -Apply to do it. Safe to run again.

.DESCRIPTION
  Each step says what it does, whether it is already done, and how to do it. The kit's steps prepare the data
  bucket Claude reads and writes (kit.json "bucket", out of git); add the app's own steps to $steps.

  The deploy profile (SPEC §5.1) is kept in data\profile.json, which the server, the launcher and the hub's launch read:
  local (no file: one user on 127.0.0.1) or network (the same server reached from the phone through Tailscale serve
  over HTTPS, passkey accounts at that address). -Profile changes it; without -Profile the current one is kept.

.PARAMETER Apply
  Run the steps that are not done. Without it, only the plan is printed.

.PARAMETER DeployProfile
  (alias -Profile) local or network. network needs Tailscale on this PC, signed in, with HTTPS certificates enabled in the tailnet
  (the owner's gestures: the plan says which is missing); it then serves https://<this PC's ts.net name>:<Port>.

.PARAMETER Port
  The local server's port and the port Tailscale serves it on (default 8810).

.PARAMETER Origin
  network only: the public HTTPS address an entry proxy forwards to this PC over the tailnet, e.g.
  https://maison.example.sslip.io (a self-hosted Headscale tailnet, which gives no HTTPS certificates to
  Tailscale serve). Then Tailscale serves plain HTTP on the tailnet only, and the proxy holds the certificate. Without
  it, Tailscale's own HTTPS (https://<ts.net name>:<Port>) is used; a later run keeps the origin saved.

.EXAMPLE
  .\install.ps1
  .\install.ps1 -Apply
  .\install.ps1 -Profile network            # the plan for the phone's access through Tailscale
  .\install.ps1 -Profile network -Apply
  .\install.ps1 -Profile local -Apply       # back to the PC alone: the profile file removed, the serve turned off
#>
# -Profile binds to $DeployProfile: $PROFILE is PowerShell's own automatic variable.
param([switch]$Apply, [Alias('Profile')][ValidateSet('local', 'network')][string]$DeployProfile, [int]$Port = 8810, [string]$Origin)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$kit = Get-Content -LiteralPath (Join-Path $root 'kit.json') -Raw | ConvertFrom-Json
$bucket = Join-Path $root $kit.bucket
$profileFile = Join-Path $root 'data\profile.json'
$saved = if (Test-Path -LiteralPath $profileFile) { Get-Content -LiteralPath $profileFile -Raw | ConvertFrom-Json } else { $null }
$current = if ($saved) { $saved.profile } else { 'local' }
$target = if ($DeployProfile) { $DeployProfile } else { $current }
# The entry mode: an HTTPS origin given (or saved) that is not Tailscale's own ts.net name.
if (-not $Origin -and $saved -and $saved.entry) { $Origin = $saved.origin }
if ($Origin) {
    $Origin = $Origin.TrimEnd('/')
    if ($Origin -notmatch '^https://[^/]+$') { throw "maison: -Origin must be an https origin such as https://maison.example.sslip.io, not $Origin" }
}
$entry = [bool]$Origin

function Get-Tailscale {
    $cmd = Get-Command tailscale -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $exe = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
    if (Test-Path -LiteralPath $exe) { return $exe }
    return $null
}
function Get-TailscaleStatus {
    $ts = Get-Tailscale
    if (-not $ts) { return $null }
    try { (& $ts status --json 2>$null | Out-String) | ConvertFrom-Json } catch { $null }
}
function Get-TailnetName {
    $s = Get-TailscaleStatus
    if ($s -and $s.Self -and $s.Self.DNSName) { return $s.Self.DNSName.TrimEnd('.') }
    return $null
}
function Get-NetworkOrigin { if ($entry) { return $Origin }; $n = Get-TailnetName; if ($n) { "https://${n}:$Port" } else { $null } }
function Get-TailnetIp { $s = Get-TailscaleStatus; if ($s -and $s.Self -and $s.Self.TailscaleIPs) { @($s.Self.TailscaleIPs | Where-Object { $_ -match '^\d+\.' })[0] } else { $null } }
# Whether Tailscale serves $Port to the local server, over HTTPS (ts.net certificate) or plain HTTP (entry mode).
function Test-Served([bool]$Https) {
    $ts = Get-Tailscale; $n = Get-TailnetName
    if (-not $ts -or -not $n) { return $false }
    try { $cfg = (& $ts serve status --json 2>$null | Out-String) | ConvertFrom-Json } catch { return $false }
    $tcp = if ($cfg -and $cfg.TCP) { $cfg.TCP."$Port" } else { $null }
    $web = if ($cfg -and $cfg.Web) { $cfg.Web."${n}:$Port" } else { $null }
    $mode = if ($Https) { [bool]($tcp -and $tcp.HTTPS) } else { [bool]($tcp -and $tcp.HTTP) }
    return [bool]($mode -and $web -and $web.Handlers.'/'.Proxy -eq "http://127.0.0.1:$Port")
}
# Entry mode: the Host the entry proxy sends, since Tailscale serve answers only its own name (a 404 for any other).
function Get-ViaHost { if (-not $entry) { return $null }; $n = Get-TailnetName; if ($n) { "${n}:$Port" } else { $null } }
function Test-Entry { try { (Invoke-RestMethod -Uri "$Origin/api/health" -TimeoutSec 5).ok -eq $true } catch { $false } }

$steps = @(
    @{ name = 'bucket'; what = "the data bucket $($kit.bucket): inbox, outbox, done"
       done = { @('inbox', 'outbox', 'done') | ForEach-Object { Test-Path -LiteralPath (Join-Path $bucket $_) } | Where-Object { -not $_ } | Measure-Object | ForEach-Object { $_.Count -eq 0 } }
       run = { foreach ($d in 'inbox', 'outbox', 'done') { New-Item -ItemType Directory -Force -Path (Join-Path $bucket $d) | Out-Null } } },
    @{ name = 'gitignore'; what = 'data/ kept out of git (personal data, the bucket)'
       done = { (Test-Path -LiteralPath (Join-Path $root '.gitignore')) -and (Select-String -LiteralPath (Join-Path $root '.gitignore') -Pattern '^data/\s*$' -Quiet) }
       run = { Add-Content -LiteralPath (Join-Path $root '.gitignore') -Value "`n# the hub kit's data bucket and personal data stay out of git`ndata/" } }
    # The app's own steps go here (dependencies, a build, a shortcut), each with name, what, done and run.
    @{ name = 'node'; what = 'Node.js 24 or later, on the PATH'
       done = { $v = (Get-Command node -ErrorAction SilentlyContinue); if (-not $v) { $false } else { [int]((& node --version).TrimStart('v').Split('.')[0]) -ge 24 } }
       run = { throw 'install Node.js 24 or later (https://nodejs.org), then run this again' } },
    @{ name = 'deps'; what = 'the dependencies at pnpm-lock.yaml (pnpm install --frozen-lockfile, the shared store of hub-apps ADR-002); again after a pull that changed the lockfile'
       done = { $stamp = Join-Path $root 'node_modules\.maison-lock.sha256'
                (Test-Path -LiteralPath $stamp) -and ((Get-Content -LiteralPath $stamp -Raw).Trim() -eq (Get-FileHash -LiteralPath (Join-Path $root 'pnpm-lock.yaml') -Algorithm SHA256).Hash) }
       run = { Push-Location $root
               try {
                   & pnpm install --frozen-lockfile; if ($LASTEXITCODE) { throw "pnpm install failed ($LASTEXITCODE)" }
                   Set-Content -LiteralPath (Join-Path $root 'node_modules\.maison-lock.sha256') -Value (Get-FileHash -LiteralPath (Join-Path $root 'pnpm-lock.yaml') -Algorithm SHA256).Hash -Encoding ascii
               } finally { Pop-Location } } },
    @{ name = 'shortcut'; what = "the desktop shortcut 'Maison' (tools\launch.ps1: the local server if needed, then an app window)"
       done = { $lnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Maison.lnk'
                (Test-Path -LiteralPath $lnk) -and ((New-Object -ComObject WScript.Shell).CreateShortcut($lnk).Arguments -like "*$(Join-Path $root 'tools\launch.ps1')*") }
       run = { $sc = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'Maison.lnk'))
               $sc.TargetPath = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
               $sc.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$(Join-Path $root 'tools\launch.ps1')`""
               $sc.WorkingDirectory = $root
               $sc.IconLocation = "$(Join-Path $root 'web\icons\maison.ico'),0"
               $sc.Description = 'Maison : le plan, la lumière, l’entretien et le guide du logement'
               $sc.WindowStyle = 7
               $sc.Save() } }
)

if ($target -eq 'network') {
    $steps += @(
        @{ name = 'tailscale'; what = 'Tailscale installed on this PC (and on the phone, in the same tailnet)'
           done = { [bool](Get-Tailscale) }
           run = { throw 'install Tailscale (https://tailscale.com/download) on this PC and on the phone, then run this again' } },
        @{ name = 'tailnet'; what = 'this PC signed in to the tailnet'
           done = { $s = Get-TailscaleStatus; [bool]($s -and $s.BackendState -eq 'Running') }
           run = { throw "sign this PC in to the tailnet the phone uses (the tray icon; a self-hosted Headscale: & '$(Get-Tailscale)' up --login-server https://<its address>, then approve the node there), then run this again" } }
    )
    if ($entry) {
        # The entry mode: plain HTTP on the tailnet only; an entry proxy elsewhere holds the HTTPS certificate.
        $steps += @(
            @{ name = 'serve'; what = "Tailscale serves http://<this PC's tailnet address>:$Port (the tailnet only) to the local server"
               done = { Test-Served $false }
               run = { & (Get-Tailscale) serve --bg --yes --http=$Port "http://127.0.0.1:$Port"; if ($LASTEXITCODE) { throw "tailscale serve failed ($LASTEXITCODE)" } } }
        )
    } else {
        $steps += @(
            @{ name = 'https-cert'; what = 'HTTPS certificates enabled in the tailnet (MagicDNS on)'
               done = { $s = Get-TailscaleStatus; [bool]($s -and $s.CertDomains -and @($s.CertDomains).Count -gt 0) }
               run = { throw 'enable MagicDNS and HTTPS Certificates in the Tailscale admin console (https://login.tailscale.com/admin/dns), then run this again; a self-hosted Headscale gives none: use -Origin with an entry proxy instead' } },
            @{ name = 'serve'; what = "Tailscale serves https://<this PC>:$Port to the local server http://127.0.0.1:$Port"
               done = { Test-Served $true }
               run = { & (Get-Tailscale) serve --bg --yes --https=$Port "http://127.0.0.1:$Port"; if ($LASTEXITCODE) { throw "tailscale serve failed ($LASTEXITCODE)" } } }
        )
    }
    $steps += @(
        @{ name = 'profile'; what = 'data\profile.json: the network profile at that address (passkey accounts, labels linking to it)'
           done = { $o = Get-NetworkOrigin; if (-not $o -or -not (Test-Path -LiteralPath $profileFile)) { $false } else { $p = Get-Content -LiteralPath $profileFile -Raw | ConvertFrom-Json; $p.profile -eq 'network' -and $p.origin -eq $o -and [bool]$p.entry -eq $entry -and [string]$p.via -eq [string](Get-ViaHost) } }
           run = { $o = Get-NetworkOrigin; if (-not $o) { throw 'no tailnet name yet' }
                   New-Item -ItemType Directory -Force -Path (Split-Path $profileFile) | Out-Null
                   $p = @{ profile = 'network'; origin = $o; entry = $entry }
                   if ($entry) { $p.via = Get-ViaHost }
                   # Without a byte-order mark: Windows PowerShell's -Encoding utf8 writes one, which JSON.parse refuses.
                   [IO.File]::WriteAllText($profileFile, ($p | ConvertTo-Json), (New-Object System.Text.UTF8Encoding $false)) } },
        @{ name = 'restart'; what = 'no Maison server left running in another profile (the next opening starts it in this one)'
           done = { try { (Invoke-RestMethod -Uri "http://127.0.0.1:$Port/auth/me" -TimeoutSec 2).mode -ne 'local' } catch { $true } }
           run = { & (Join-Path $root 'tools\launch.ps1') -Port $Port -Stop
                   try { if ((Invoke-RestMethod -Uri "http://127.0.0.1:$Port/auth/me" -TimeoutSec 2).mode -eq 'local') { throw 'a Maison server the launcher did not start still answers in the local profile: stop it (the hub: .\hub.ps1 status maison), then run this again' } } catch [System.Net.WebException] { } } }
    )
    if ($entry) {
        $steps += @(
            @{ name = 'entry'; what = "the entry proxy answers $Origin with this PC's Maison (open the app once so the server runs)"
               done = { Test-Entry }
               run = { $ip = Get-TailnetIp
                       $via = Get-ViaHost
                       throw "route $Origin at the entry proxy (its HTTPS certificate) to http://$(if ($ip) { $ip } else { '<this PC tailnet address>' }):$Port over the tailnet, sending the Host header $(if ($via) { $via } else { '<this PC tailnet name>:' + $Port }) (Tailscale serve answers no other name); open Maison once (the desktop shortcut) and run this again" } }
        )
    }
} elseif ($current -eq 'network') {
    $steps += @(
        @{ name = 'profile'; what = 'back to the local profile: data\profile.json removed'
           done = { -not (Test-Path -LiteralPath $profileFile) }
           run = { Remove-Item -LiteralPath $profileFile } },
        @{ name = 'serve'; what = "Tailscale no longer serves port $Port"
           done = { -not (Test-Served $true) -and -not (Test-Served $false) }
           run = { $mode = if (Test-Served $true) { "--https=$Port" } else { "--http=$Port" }
                   & (Get-Tailscale) serve $mode off; if ($LASTEXITCODE) { throw "tailscale serve off failed ($LASTEXITCODE)" } } },
        @{ name = 'restart'; what = 'no Maison server left running in the network profile'
           done = { try { (Invoke-RestMethod -Uri "http://127.0.0.1:$Port/auth/me" -TimeoutSec 2).mode -eq 'local' } catch { $true } }
           run = { & (Join-Path $root 'tools\launch.ps1') -Port $Port -Stop } }
    )
}
Write-Output "profile: $current$(if ($target -ne $current) { " -> $target" })"

$todo = 0
foreach ($s in $steps) {
    $isDone = [bool](& $s.done)
    Write-Output ("[{0}] {1,-10} {2}" -f $(if ($isDone) { 'done' } else { 'todo' }), $s.name, $s.what)
    if (-not $isDone) {
        $todo++
        if ($Apply) { & $s.run; Write-Output "       -> done" }
    }
}
$originHint = if ($entry -and -not ($saved -and $saved.origin -eq $Origin)) { " -Origin $Origin" } else { '' }
if (-not $Apply -and $todo -gt 0) { Write-Output "$todo step(s) to do: run .\install.ps1$(if ($target -ne $current) { " -Profile $target" })$originHint -Apply" }
