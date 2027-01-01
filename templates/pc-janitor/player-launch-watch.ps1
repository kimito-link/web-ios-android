# player-launch-watch.ps1 - record what starts a media player on this PC (who launched it, when, with what).
# English comments only (Japanese comments break under Shift-JIS PowerShell).
#
# Why: 2027-01-01 a media player kept opening by itself on the company PC. The parent process can only be
#   read while the player is still open, so nobody could tell what launched it. This watcher writes one
#   JSON line per player start: time, player, command line, parent and grandparent. Read-only: it never
#   stops or changes anything. Issue kimito-link/web-ios-android#622.
# Limits: WMI polls Win32_Process every $PollSeconds (1s; light, one query per second). A launcher that exits
#   within that second is logged as parentGone=true with only its pid. Store apps (Movies & TV, Media Player)
#   are started by svchost (DcomLaunch), so the parent says svchost and the real requester stays unknown.
#   Win32_ProcessStartTrace would be exact but needs admin, which this user task does not have.
#
# Use:
#   .\player-launch-watch.ps1 -Register     # logon task "PlayerLaunchWatch" (no window, via hidden-task.ps1) and start it now
#   .\player-launch-watch.ps1 -Unregister   # remove the task and stop the watcher
#   .\player-launch-watch.ps1 -Show         # print the last 20 records
#   .\player-launch-watch.ps1               # run the watcher in this console (what the task runs)
# Log: %USERPROFILE%\claude-ops\logs\player-launch.jsonl
param([switch]$Register, [switch]$Unregister, [switch]$Show, [int]$PollSeconds = 1)

$TaskName = 'PlayerLaunchWatch'
$LogDir = Join-Path $env:USERPROFILE 'claude-ops\logs'
$Log = Join-Path $LogDir 'player-launch.jsonl'
$Players = @('Microsoft.Media.Player.exe', 'Video.UI.exe', 'Music.UI.exe', 'wmplayer.exe', 'vlc.exe', 'mpv.exe',
  'ffplay.exe', 'mpc-hc.exe', 'mpc-hc64.exe', 'mpc-be64.exe', 'PotPlayerMini64.exe', 'GOM.exe', 'KMPlayer.exe')

if ($Show) {
  if (Test-Path $Log) { Get-Content $Log -Tail 20 } else { "no records yet: $Log" }
  return
}

if ($Unregister) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Get-CimInstance Win32_Process -Filter "Name='pwsh.exe' OR Name='powershell.exe'" |
    Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains($PSCommandPath) -and $_.CommandLine -notmatch '-(Unregister|Register|Show)\b' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  "removed $TaskName"
  return
}

if ($Register) {
  . (Join-Path $PSScriptRoot 'hidden-task.ps1')
  $pwsh = (Get-Command pwsh.exe -ErrorAction SilentlyContinue).Source
  if (-not $pwsh) { $pwsh = (Get-Command powershell.exe).Source }
  $action = New-HiddenTaskAction -Name $TaskName -Command ('"{0}" -NoProfile -ExecutionPolicy Bypass -File "{1}"' -f $pwsh, $PSCommandPath)
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
  $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
  Start-ScheduledTask -TaskName $TaskName
  "registered and started $TaskName (log: $Log)"
  return
}

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$filter = ($Players | ForEach-Object { "TargetInstance.Name='$_'" }) -join ' OR '
$query = "SELECT * FROM __InstanceCreationEvent WITHIN $PollSeconds WHERE TargetInstance ISA 'Win32_Process' AND ($filter)"
try {
  Register-CimIndicationEvent -Query $query -SourceIdentifier 'PlayerLaunch' -ErrorAction Stop | Out-Null
} catch {
  # Without the subscription the loop would wait forever and record nothing: log it and exit non-zero.
  ('{"time":"' + (Get-Date).ToString('s') + '","error":"subscribe failed: ' + ($_.Exception.Message -replace '"', "'") + '"}') | Add-Content -Path $Log -Encoding utf8
  exit 1
}

function Get-Proc([uint32]$Id) { if ($Id) { Get-CimInstance Win32_Process -Filter "ProcessId=$Id" -ErrorAction SilentlyContinue } }

while ($true) {
  $ev = Wait-Event -SourceIdentifier 'PlayerLaunch'
  try {
    $t = $ev.SourceEventArgs.NewEvent.TargetInstance
    $parent = Get-Proc $t.ParentProcessId
    $grand = if ($parent) { Get-Proc $parent.ParentProcessId } else { $null }
    $rec = [ordered]@{
      time = (Get-Date).ToString('yyyy-MM-ddTHH:mm:ss.fffzzz')
      player = $t.Name; pid = $t.ProcessId; cmd = $t.CommandLine
      parent = $parent.Name; parentPid = $t.ParentProcessId; parentCmd = $parent.CommandLine; parentGone = (-not $parent)
      grandparent = $grand.Name; grandparentCmd = $grand.CommandLine
    }
    ($rec | ConvertTo-Json -Compress) | Add-Content -Path $Log -Encoding utf8
  } catch {
    ('{"time":"' + (Get-Date).ToString('s') + '","error":' + ($_.Exception.Message | ConvertTo-Json) + '}') | Add-Content -Path $Log -Encoding utf8
  } finally {
    Remove-Event -EventIdentifier $ev.EventIdentifier -ErrorAction SilentlyContinue
  }
}
