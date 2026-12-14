# Rollback-PCOpt.ps1 - undo every change recorded in applied.json, newest first.
# English comments only. Tasks that were disabled with admin rights need an elevated window to re-enable;
# without one they are reported as NEEDS-ADMIN and everything else is still restored.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File Rollback-PCOpt.ps1 -BackupDir <dir>
param([Parameter(Mandatory = $true)][string]$BackupDir)

. (Join-Path $PSScriptRoot 'PCOpt-Common.ps1')
$state = @(Read-PCOptState $BackupDir)
if ($state.Count -eq 0) { Write-Host "nothing to roll back in $BackupDir"; exit 0 }

$left = [System.Collections.ArrayList]@()
[array]::Reverse($state)
foreach ($s in $state) {
  if (-not $s.ok) { continue }
  try {
    switch ($s.kind) {
      'refresh' { $r = [PcOptDispSet]::SetFreq($s.target, [int]$s.before, $false); if ($r -lt 0) { throw "ChangeDisplaySettingsEx=$r" } }
      'regdword' {
        if ($null -eq $s.before) { Remove-ItemProperty -Path $s.target -Name $s.name -ErrorAction Stop }
        else { New-ItemProperty -Path $s.target -Name $s.name -Value ([int]$s.before) -PropertyType DWord -Force | Out-Null } }
      'startup' {
        if ($null -eq $s.before) { Remove-ItemProperty -Path $s.target -Name $s.name -ErrorAction Stop }
        else { New-ItemProperty -Path $s.target -Name $s.name -Value ([Convert]::FromBase64String($s.before)) -PropertyType Binary -Force | Out-Null } }
      'runmove' {
        # Run value back from the backup key, then the StartupApproved flag as it was before Apply.
        Restore-PCOptRunValue $s.name $s.backupKey
        if ($null -eq $s.before) { Remove-ItemProperty -Path $script:PCOptStartupKey -Name $s.name -ErrorAction SilentlyContinue }
        else { New-ItemProperty -Path $script:PCOptStartupKey -Name $s.name -Value ([Convert]::FromBase64String($s.before)) -PropertyType Binary -Force | Out-Null } }
      'task' { Set-PCOptTaskEnabled $s.target $true }
    }
    Write-Host ("RESTORED {0} -> {1}" -f $s.id, $s.before)
  } catch {
    $tag = if ($s.kind -eq 'task' -and -not (Test-PCOptAdmin)) { 'NEEDS-ADMIN' } else { 'FAILED' }
    Write-Host ("{0} {1}: {2}" -f $tag, $s.id, $_.Exception.Message)
    [void]$left.Add($s)
  }
}
# Keep only what could not be restored, so a second (elevated) run finishes the job.
[array]::Reverse($left)
Save-PCOptState $BackupDir $left
Write-Host ("remaining={0}" -f $left.Count)
