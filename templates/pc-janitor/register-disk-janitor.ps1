# register-disk-janitor.ps1 - install disk-janitor.ps1 as a daily scheduled task.
# English comments only. Copies the script to an ASCII path (%USERPROFILE%\claude-ops) because
# scheduled tasks + Japanese paths are a known breakage on this PC.
param(
  [string]$At = '04:30',
  [string]$TaskName = 'ClaudeDiskJanitor'
)
$dest = Join-Path $env:USERPROFILE 'claude-ops'
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'disk-janitor.ps1') -Destination (Join-Path $dest 'disk-janitor.ps1') -Force

$pwsh = (Get-Command pwsh -ErrorAction SilentlyContinue).Source
if (-not $pwsh) { $pwsh = (Get-Command powershell).Source }
# Never run pwsh/powershell directly from a task: even with -WindowStyle Hidden the console flashes
# (2026-12-14: ClaudeRunawayGuard popped a window every 15 minutes). hidden-task.ps1 wraps it in wscript.
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'hidden-task.ps1') -Destination (Join-Path $dest 'hidden-task.ps1') -Force
. (Join-Path $dest 'hidden-task.ps1')
$action = New-HiddenTaskAction -Name $TaskName -Command "`"$pwsh`" -NoProfile -ExecutionPolicy Bypass -File `"$dest\disk-janitor.ps1`" -Apply"
$trigger = New-ScheduledTaskTrigger -Daily -At $At
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -DontStopOnIdleEnd -ExecutionTimeLimit (New-TimeSpan -Hours 2)
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Description 'Remove clean+pushed AI worktrees/clones, old temp, warn when C is low' -Force | Out-Null

# runaway-guard every 15 minutes (2026-12-01: a hung one-shot AI CLI ate 40GB and grew pagefile.sys by 25GB)
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'runaway-guard.ps1') -Destination (Join-Path $dest 'runaway-guard.ps1') -Force
# heavy-priority: runaway-guard lowers running llama-server/ffmpeg; -Install makes Windows start them Below Normal
# (HKLM, so it only takes effect when this script runs as admin; otherwise the 15-minute layer still works).
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'heavy-priority.ps1') -Destination (Join-Path $dest 'heavy-priority.ps1') -Force
& (Join-Path $dest 'heavy-priority.ps1') -Install
# ollama-memory-guard: runaway-guard unloads a local LLM that spills out of the GPU while memory is short (2026-12-29)
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'ollama-memory-guard.ps1') -Destination (Join-Path $dest 'ollama-memory-guard.ps1') -Force
$rgAction = New-HiddenTaskAction -Name 'ClaudeRunawayGuard' -Command "`"$pwsh`" -NoProfile -ExecutionPolicy Bypass -File `"$dest\runaway-guard.ps1`""
$rgTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 15)
$rgSettings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
Register-ScheduledTask -TaskName 'ClaudeRunawayGuard' -Action $rgAction -Trigger $rgTrigger -Settings $rgSettings -Description 'Stop hung non-interactive AI CLI runs; warn on high memory / commit' -Force | Out-Null

# Rewrap any other task of this user that would still open a console (runaway-guard repeats this every 15 minutes).
& (Join-Path $dest 'hidden-task.ps1') -Fix -Quiet

Get-ScheduledTask -TaskName $TaskName, 'ClaudeRunawayGuard' | Select-Object TaskName, State
