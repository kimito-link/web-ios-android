# runaway-guard.ps1 - stop headless AI CLI runs that hang and eat memory; warn on anything else.
# English comments only (Japanese comments break under Shift-JIS PowerShell).
#
# Incident 2026-12-01: a one-shot `gemini -p "...review PR #636..."` started by an AI session on
# 11/29 never finished. gemini-cli sets --max-old-space-size to half of RAM (40GB here), so it
# grew to 40GB private memory, commit charge hit 115/117GB, and Windows grew C:\pagefile.sys
# from 11.5GB to 37GB. Drive C went to 7GB free although disk-janitor had freed 26GB that morning.
# The existing leak alert only looked at claude.exe, so nothing fired.
#
# Policy (narrow on purpose, so the wrong process is never stopped):
#   STOP  : a process whose command line is a NON-INTERACTIVE AI CLI one-shot
#           (gemini ... -p, codex exec, claude -p / --print, qwen ... -p)
#           that is older than MaxAgeHours, OR uses more than StopPrivateGB private memory.
#           A one-shot has no human attached; when it runs this long it is hung, and its
#           output (if any) is already lost. The whole process tree under it is stopped.
#   WARN  : any other process above WarnPrivateGB, or system commit charge above WarnCommitPct.
#           Popup + log only (judging those needs a person or a session).
# Log: %USERPROFILE%\claude-ops\runaway-guard.log

param(
  [double]$MaxAgeHours = 3,
  [double]$StopPrivateGB = 12,
  [double]$WarnPrivateGB = 12,
  [int]$WarnCommitPct = 85,
  [switch]$DryRun,
  [switch]$NoPopup,
  [string]$LogPath = ''
)
$ErrorActionPreference = 'Continue'
if (-not $LogPath) { $LogPath = Join-Path $env:USERPROFILE 'claude-ops\runaway-guard.log' }
New-Item -ItemType Directory -Force -Path (Split-Path $LogPath) | Out-Null
$now = Get-Date
function Write-Log([string]$m) { Add-Content -LiteralPath $LogPath -Value ("[{0}] {1}" -f $now.ToString('s'), $m) -Encoding utf8; $m }

$oneShot = @(
  'gemini(\.js|-cli|\.cmd)?["'']?\s.*\s(-p|--prompt)\s',
  'codex(\.exe|\.js|\.cmd)?["'']?\s+exec\b',
  'claude(\.exe|\.cmd)?["'']?\s.*\s(-p|--print)\s',
  'qwen(\.js|\.cmd)?["'']?\s.*\s(-p|--prompt)\s'
)
$all = Get-CimInstance Win32_Process
$byParent = $all | Group-Object ParentProcessId -AsHashTable -AsString

function Get-Tree([uint32]$procId) {
  $ids = @($procId)
  $kids = $byParent["$procId"]
  foreach ($k in @($kids)) { if ($k) { $ids += Get-Tree $k.ProcessId } }
  $ids
}

$stopped = @()
$warned = @()
foreach ($p in $all) {
  $cmd = [string]$p.CommandLine
  if (-not $cmd) { continue }
  $isOneShot = $false
  foreach ($re in $oneShot) { if ($cmd -match $re) { $isOneShot = $true; break } }
  $privGB = [math]::Round(($p.PrivatePageCount) / 1GB, 1)
  $ageH = if ($p.CreationDate) { [math]::Round(($now - $p.CreationDate).TotalHours, 1) } else { 0 }
  if ($isOneShot -and ($ageH -ge $MaxAgeHours -or $privGB -ge $StopPrivateGB)) {
    # skip a wrapper whose parent is also a matching one-shot: the top of the chain is stopped with its tree
    $parent = $all | Where-Object ProcessId -eq $p.ParentProcessId
    $parentIsOneShot = $false
    if ($parent) { foreach ($re in $oneShot) { if ([string]$parent.CommandLine -match $re) { $parentIsOneShot = $true; break } } }
    if ($parentIsOneShot) { continue }
    $tree = Get-Tree $p.ProcessId
    $short = $cmd.Substring(0, [math]::Min(160, $cmd.Length))
    Write-Log ("STOP pid={0} age={1}h priv={2}GB tree={3} cmd={4}" -f $p.ProcessId, $ageH, $privGB, ($tree -join ','), $short) | Out-Null
    if (-not $DryRun) { foreach ($id in ($tree | Sort-Object -Descending)) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue } }
    $stopped += "$($p.Name) pid=$($p.ProcessId) ${ageH}h ${privGB}GB"
  } elseif ($privGB -ge $WarnPrivateGB) {
    $warned += "$($p.Name) pid=$($p.ProcessId) ${privGB}GB"
  }
}

$os = Get-CimInstance Win32_OperatingSystem
$commitPct = [math]::Round(100 * ($os.TotalVirtualMemorySize - $os.FreeVirtualMemory) / $os.TotalVirtualMemorySize, 0)
if ($commitPct -ge $WarnCommitPct) { $warned += "memory commit ${commitPct}% (Windows grows pagefile.sys on drive C)" }

foreach ($w in $warned) { Write-Log "WARN $w" | Out-Null }
"stopped: $($stopped.Count)  warned: $($warned.Count)  commit: ${commitPct}%  dryRun=$([bool]$DryRun)"
$stopped; $warned

if (-not $NoPopup -and ($stopped.Count -or $warned.Count)) {
  $msg = @()
  if ($stopped.Count) { $msg += "Stopped hung AI CLI run(s): " + ($stopped -join '; ') }
  if ($warned.Count) { $msg += "High memory: " + ($warned -join '; ') }
  try { (New-Object -ComObject WScript.Shell).Popup(($msg -join "`n") + "`nLog: $LogPath", 20, 'runaway-guard', 0x30) | Out-Null } catch {}
}
