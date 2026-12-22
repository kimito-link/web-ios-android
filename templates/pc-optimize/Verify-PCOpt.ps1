# Verify-PCOpt.ps1 - re-read every change recorded in applied.json and print PASS / FAIL. Read only.
# English comments only. Exit code = number of FAIL lines (0 = all good).
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File Verify-PCOpt.ps1 -BackupDir <dir>
param([Parameter(Mandatory = $true)][string]$BackupDir)

. (Join-Path $PSScriptRoot 'PCOpt-Common.ps1')
$state = @(Read-PCOptState $BackupDir)
if ($state.Count -eq 0) { Write-Host "no applied.json in $BackupDir"; exit 0 }

$fail = 0
foreach ($s in $state) {
  if (-not $s.ok) { Write-Host ("SKIP {0} (was not applied: {1})" -f $s.id, $s.note); continue }
  switch ($s.kind) {
    'refresh'  { $now = [PcOptDispSet]::Current($s.target); $pass = ($now -eq [int]$s.after); $detail = "now=${now}Hz want=$($s.after)Hz" }
    'regdword' { $now = Get-PCOptRegValue $s.target $s.name; $pass = ($now -eq [int]$s.after); $detail = "now=$now want=$($s.after)" }
    'startup'  {
      # Stopped = flag 3, or no Run entry left anywhere for this name (nothing to start at login). The second case is
      # what a runmove or the app's own uninstall leaves behind; it was counted as FAIL until 2026-12-22 (#449).
      $b = Get-PCOptRegValue $s.target $s.name; $now = if ($b) { $b[0] } else { 'absent' }
      $runs = @($script:PCOptRunKey, 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run')
      $inRun = @($runs | Where-Object { $null -ne (Get-PCOptRawValue $_ $s.name) }).Count -gt 0
      $pass = ($now -eq 3) -or (-not $inRun)
      $detail = "flag=$now run={0} want=flag:3 or run:absent" -f $(if ($inRun) { 'present' } else { 'absent' }) }
    'runmove'  {
      # Stopped = Run has no value and the backup key holds it. A Run value that came back with flag 3 still in
      # place (Chrome, 2026-12-14) does not start either, so that also passes; Apply moves it again next run.
      $inRun = $null -ne (Get-PCOptRawValue $s.target $s.name)
      $inBk = $null -ne (Get-PCOptRawValue $s.backupKey $s.name)
      $b = Get-PCOptRegValue $script:PCOptStartupKey $s.name; $flag = if ($b) { $b[0] } else { 'absent' }
      $pass = $inBk -and (-not $inRun -or $flag -eq 3)
      $detail = "run={0} backup={1} flag={2} want=run:absent backup:present" -f $(if ($inRun) { 'present' } else { 'absent' }), $(if ($inBk) { 'present' } else { 'absent' }), $flag }
    'task'     { $now = Get-PCOptTaskEnabled $s.target; $pass = ($now -eq $false); $detail = "enabled=$now want=False" }
    default    { $pass = $false; $detail = "unknown kind $($s.kind)" }
  }
  if (-not $pass) { $fail++ }
  Write-Host ("{0} {1} {2}" -f $(if ($pass) { 'PASS' } else { 'FAIL' }), $s.id, $detail)
}

# Informational: background processes that were stopped should not be back after a reboot.
foreach ($n in 'Adobe Desktop Service', 'lghub_agent', 'browser_assistant') {
  $c = @(Get-Process -Name $n -ErrorAction SilentlyContinue).Count
  Write-Host ("INFO process {0} running={1}" -f $n, $c)
}
Write-Host ("result: {0} FAIL" -f $fail)
exit $fail
