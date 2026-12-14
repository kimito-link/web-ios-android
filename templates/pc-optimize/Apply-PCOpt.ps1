# Apply-PCOpt.ps1 - apply only the chosen optimizations, record every change for Verify / Rollback.
# English comments only (PowerShell 5.1 + Shift-JIS safety).
#
# Usage (normal user part, no UAC):
#   powershell -NoProfile -ExecutionPolicy Bypass -File Apply-PCOpt.ps1 -BackupDir <dir from Diagnose-PCOpt.ps1>
# Admin part (one UAC prompt; only does what the user part could not):
#   powershell -NoProfile -ExecutionPolicy Bypass -File Apply-PCOpt.ps1 -BackupDir <dir> -Admin
#
# Safety rules kept on purpose:
# - Never touches Defender, firewall, Windows Update, security features, BIOS, power plan, network adapters.
# - Never deletes personal data, cookies, logins, extensions. Disables (never deletes) startup entries and tasks.
# - Browser auto-updaters are NOT disabled (outdated browsers are a security risk).
# - Refuses to run without before.json in BackupDir (backup must exist first).

param(
  [Parameter(Mandatory = $true)][string]$BackupDir,
  [switch]$Admin,
  [switch]$SkipRefresh,
  # Chrome machine-learning model (Gemini Nano, ~4 GB). 1 = allowed but not downloaded (Chrome deletes it).
  [switch]$SkipChromeAiModel,
  [switch]$SkipChromeHwAccel,
  # HKCU Run entry names to disable via StartupApproved (same switch as Task Manager).
  [string[]]$StartupToDisable = @('LGHUB', 'Opera Browser Assistant'),
  # Scheduled tasks (full path) to disable. Adobe logon launchers and an HP promo popup.
  [string[]]$TasksToDisable = @('\Adobe Creative Cloud', '\Launch Adobe CCXProcess',
    '\Hewlett-Packard\HP Support Assistant\HP Support Assistant Update Notice'),
  # Running background processes to stop now (they will not come back at next logon because of the above).
  [string[]]$ProcessesToStop = @('Adobe Desktop Service', 'CoreSync', 'Creative Cloud Helper', 'AdobeIPCBroker',
    'CCXProcess', 'lghub_agent', 'lghub_system_tray', 'browser_assistant')
)

$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'PCOpt-Common.ps1')

if (-not (Test-Path (Join-Path $BackupDir 'before.json'))) { throw "before.json not found in $BackupDir. Run Diagnose-PCOpt.ps1 -Label before first." }
$isAdmin = Test-PCOptAdmin
if ($Admin -and -not $isAdmin) { throw '-Admin was given but this window is not elevated.' }

$state = [System.Collections.ArrayList]@(Read-PCOptState $BackupDir)
function Add-Item($h) { [void]$state.Add([pscustomobject]$h); Write-Host ("[{0}] {1} {2} -> {3} {4}" -f $(if ($h.ok) { 'OK' } else { 'NG' }), $h.id, $h.before, $h.after, $h.note) }
function Has-Item($id) { @($state | Where-Object { $_.id -eq $id -and $_.ok }).Count -gt 0 }
# Some apps silently undo a setting (seen 2026-12-08: the LGHUB startup flag and one Chrome policy vanished
# within 20 s of the first run). Re-running Apply rewrites such values but keeps the original "before".
function Pop-Item($id) { $old = @($state | Where-Object { $_.id -eq $id })[0]; $script:state = [System.Collections.ArrayList]@($state | Where-Object { $_.id -ne $id }); $old }

if (-not $Admin) {
  # 1. Refresh rate: raise a high-refresh panel on a real GPU to its top rate (rule: Test-PCOptRefreshRaisable).
  if (-not $SkipRefresh) {
    foreach ($d in Get-PCOptDisplays) {
      $id = "refresh:$($d.Device)"
      if (Has-Item $id) { continue }
      $why = Test-PCOptRefreshRaisable $d
      if ($why) { Write-Host ("[SKIP] {0} {1} Hz: {2}" -f $id, $d.Current, $why); continue }
      $t = [PcOptDispSet]::SetFreq($d.Device, $d.Max, $true)
      if ($t -ne 0) { Add-Item @{ id = $id; kind = 'refresh'; target = $d.Device; before = $d.Current; after = $d.Max; ok = $false; note = "driver test refused ($t)" }; continue }
      $r = [PcOptDispSet]::SetFreq($d.Device, $d.Max, $false)
      Start-Sleep -Milliseconds 800
      $now = [PcOptDispSet]::Current($d.Device)
      Add-Item @{ id = $id; kind = 'refresh'; target = $d.Device; before = $d.Current; after = $d.Max; ok = ($r -ge 0 -and $now -eq $d.Max); note = "result=$r now=$now" }
    }
  }

  # 2-3. Chrome policies (per user). Take effect on the next full Chrome restart.
  $pol = 'HKCU:\Software\Policies\Google\Chrome'
  $pols = @()
  if (-not $SkipChromeAiModel) { $pols += , @('GenAILocalFoundationalModelSettings', 1) }
  if (-not $SkipChromeHwAccel) { $pols += , @('HardwareAccelerationModeEnabled', 1) }
  foreach ($p in $pols) {
    $id = "reg:$pol\$($p[0])"
    if ((Has-Item $id) -and (Get-PCOptRegValue $pol $p[0]) -eq $p[1]) { continue }
    $old = Pop-Item $id
    $before = if ($old) { $old.before } else { Get-PCOptRegValue $pol $p[0] }
    New-Item -Path $pol -Force | Out-Null
    New-ItemProperty -Path $pol -Name $p[0] -Value $p[1] -PropertyType DWord -Force | Out-Null
    Add-Item @{ id = $id; kind = 'regdword'; target = $pol; name = $p[0]; before = $before; after = $p[1]; ok = ((Get-PCOptRegValue $pol $p[0]) -eq $p[1]); note = 'needs Chrome restart' }
  }

  # 4. Startup entries (HKCU Run) -> disabled flag, exactly like Task Manager. Entry itself is kept.
  #    If a later run finds the flag gone (the app erased it at start, seen 2026-12-14 with Webex / Edge /
  #    Acrobat / Chrome), the Run value is moved to ClaudePCOpt\RunDisabled-<date> instead (kind = runmove).
  $runKey = $script:PCOptRunKey
  foreach ($n in $StartupToDisable) {
    $id = "startup:$n"
    $prev = @($state | Where-Object { $_.id -eq $id })[0]
    $live = Get-PCOptRegValue $script:PCOptStartupKey $n
    $inRun = $null -ne (Get-PCOptRawValue $runKey $n)

    if ($prev -and $prev.ok -and $prev.kind -eq 'runmove') {
      if (-not $inRun) { continue }
      # The app wrote a fresh Run value after the move: move it again (backup gets the newer command).
      # ok stays true so Verify keeps checking it (and reports FAIL if the move did not take).
      $ok = Move-PCOptRunValue $n $prev.backupKey
      $prev.note = 'Run value came back, moved again'
      Write-Host ("[{0}] {1} Run value came back -> moved again to {2}" -f $(if ($ok) { 'OK' } else { 'NG' }), $id, $prev.backupKey)
      continue
    }
    if ($prev -and $prev.ok -and $live -and $live[0] -eq 3) { continue }

    if (-not $inRun) {
      # Run value already moved by hand (before this was scripted): adopt it so Verify / Rollback know it.
      $bk = Find-PCOptRunBackup $n
      if ($bk) {
        [void](Pop-Item $id)
        Add-Item @{ id = $id; kind = 'runmove'; target = $runKey; name = $n; backupKey = $bk.key; before = $(if ($prev) { $prev.before } else { $null }); after = 'moved'; ok = $true; note = 'adopted existing move' }
        continue
      }
      Write-Host "[--] $id not present, skipped"; continue
    }

    $old = Pop-Item $id
    $before = if ($old) { if ($old.before) { [Convert]::FromBase64String($old.before) } else { $null } } else { $live }
    $bytes = [byte[]](@(3, 0, 0, 0) + [BitConverter]::GetBytes([DateTime]::Now.ToFileTime()))
    New-Item -Path $script:PCOptStartupKey -Force | Out-Null
    New-ItemProperty -Path $script:PCOptStartupKey -Name $n -Value $bytes -PropertyType Binary -Force | Out-Null
    $after = Get-PCOptRegValue $script:PCOptStartupKey $n
    $beforeB64 = if ($before) { [Convert]::ToBase64String($before) } else { $null }

    if ($old -and $old.ok) {
      # Flag 3 was written by an earlier run and is gone now: the app erases it. Move the Run value out.
      # Flag 3 is kept as well (Chrome rewrote its Run value once but left flag 3 alone).
      $bkKey = Get-PCOptMoveKey
      $ok = Move-PCOptRunValue $n $bkKey
      Add-Item @{ id = $id; kind = 'runmove'; target = $runKey; name = $n; backupKey = $bkKey; before = $beforeB64; after = 'moved'; ok = $ok; note = 'flag 3 was erased by the app' }
      continue
    }
    Add-Item @{ id = $id; kind = 'startup'; target = $script:PCOptStartupKey; name = $n; before = $beforeB64; after = 3; ok = ($after -and $after[0] -eq 3); note = '' }
  }
}

# 5. Scheduled tasks -> Disabled. Tasks that need admin are recorded as needsAdmin and retried by -Admin.
foreach ($t in $TasksToDisable) {
  $id = "task:$t"; if (Has-Item $id) { continue }
  $en = Get-PCOptTaskEnabled $t
  if ($null -eq $en) { Write-Host "[--] $id not present, skipped"; continue }
  if (-not $en) { Write-Host "[--] $id already disabled, skipped"; continue }
  try {
    Set-PCOptTaskEnabled $t $false
    $state = [System.Collections.ArrayList]@($state | Where-Object { $_.id -ne $id })
    Add-Item @{ id = $id; kind = 'task'; target = $t; before = $true; after = $false; ok = ((Get-PCOptTaskEnabled $t) -eq $false); note = '' }
  } catch {
    if (@($state | Where-Object { $_.id -eq $id }).Count -eq 0) {
      Add-Item @{ id = $id; kind = 'task'; target = $t; before = $true; after = $false; ok = $false; needsAdmin = $true; note = 'access denied: run with -Admin' } }
  }
}

if (-not $Admin) {
  # 6. Stop the background processes now (not recorded for rollback: they start again when the app is opened).
  foreach ($n in $ProcessesToStop) {
    $ps = @(Get-Process -Name $n -ErrorAction SilentlyContinue)
    if ($ps.Count -eq 0) { continue }
    $ps | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 500
    $left = @(Get-Process -Name $n -ErrorAction SilentlyContinue).Count
    Write-Host ("[{0}] stop {1} ({2} -> {3} running)" -f $(if ($left -eq 0) { 'OK' } else { 'NG' }), $n, $ps.Count, $left)
  }
}

if ($Admin) {
  # Admin-only diagnosis: which device the leaking WUDFHost serves (read only, nothing restarted).
  $out = Join-Path $BackupDir 'wudfhost.txt'
  Get-CimInstance Win32_Process -Filter "Name='WUDFHost.exe'" | Sort-Object HandleCount -Descending | ForEach-Object {
    $p = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
    "pid={0} handles={1} privMB={2:N0} start={3}`n  cmd={4}" -f $_.ProcessId, $_.HandleCount, ($p.PrivateMemorySize64 / 1MB), $p.StartTime, $_.CommandLine
  } | Set-Content -Path $out -Encoding UTF8
  Write-Host "[OK] WUDFHost details written to $out"
}

Save-PCOptState $BackupDir $state
$pending = @($state | Where-Object { $_.needsAdmin -and -not $_.ok })
Write-Host ("done. recorded={0} pendingAdmin={1}" -f $state.Count, $pending.Count)
