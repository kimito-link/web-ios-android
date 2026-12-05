# heavy-priority.ps1 - make CPU-heavy background engines (local LLM runners, ffmpeg) run BELOW the
# Claude sessions and apps the person is typing into, however they were started.
# English comments only (Japanese comments break under Shift-JIS PowerShell).
#
# Incident 2026-12-05 20:40: the PC sat at 99-100% CPU. 106 of every ~240 CPU-seconds went to Ollama's
# llama-server (qwen4:35b-a3b, 36GB, does not fit the 12GB GPU so 75% ran on CPU) at ABOVE NORMAL
# priority. heavy_slot.py (PR #383) only lowers processes it starts itself; llama-server is started by
# the Ollama service, and a second ffmpeg (WinGet build, started outside heavy_slot) ran at Normal.
# So the priority is fixed by executable name, at the OS level, not by each caller.
#
# Two layers:
#   -Install : Image File Execution Options\<exe>\PerfOptions\CpuPriorityClass = 5 (Below Normal).
#              Windows applies it at process creation for every start of that exe. Needs admin (HKLM);
#              without admin it prints NEED-ADMIN and exits 2 (the second layer still works).
#   default  : lower any RUNNING process of the listed names that is above Below Normal (covers
#              processes started before -Install, or a PC where -Install could not run).
#              runaway-guard.ps1 calls this every 15 minutes.
#   -Check   : print each exe's IFEO value and running priorities; exit 1 if any is not Below Normal.
# Below Normal does not slow these jobs on an idle PC; it only lets interactive work go first.
# Undo: -Uninstall removes the CpuPriorityClass values this script wrote.

param(
  [switch]$Install,
  [switch]$Uninstall,
  [switch]$Check,
  [switch]$DryRun,
  [switch]$SelfTest,
  [string]$LogPath = ''
)
$ErrorActionPreference = 'Continue'

# Names only (no path): the same rule must hold for every install of the engine.
# Not listed on purpose: chrome.exe / node.exe / python.exe (the person's own browser and the Claude
# sessions share those names; heavy_slot.py lowers the ones it starts).
$HeavyExes = @('llama-server.exe', 'ollama_llama_server.exe', 'ffmpeg.exe')
# Engines whose exe name is too generic for IFEO (VOICEVOX's engine is "run.exe"), matched by install path
# instead. Only the 15-minute layer lowers these (no admin needed). 2026-12-05: VOICEVOX run.exe used ~11
# cores for video narration while the PC sat at 99%.
# Engine only, not the VOICEVOX editor window (VOICEVOX.exe under Programs\VOICEVOX barely uses CPU).
$HeavyPathPatterns = @('(?i)\\vvpp-engines\\', '(?i)\\voicevox_engine\\', '(?i)\\VOICEVOX\\vv-engine\\')
$IfeoRoot = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options'
$BelowNormal = 5   # IFEO CpuPriorityClass: 1 Idle, 2 Normal, 3 High, 5 BelowNormal, 6 AboveNormal

# Priority classes above Below Normal, as .NET names them. Idle and BelowNormal are left alone.
function Test-TooHigh([string]$cls) { $cls -in @('Normal', 'AboveNormal', 'High', 'RealTime') }

if ($SelfTest) {
  $fail = 0
  foreach ($c in @(@('Normal', $true), @('AboveNormal', $true), @('High', $true), @('RealTime', $true), @('BelowNormal', $false), @('Idle', $false), @('', $false))) {
    if ((Test-TooHigh $c[0]) -ne $c[1]) { $fail++; "FAIL $($c[0])" }
  }
  foreach ($n in $HeavyExes) { if ($n -notmatch '^[\w.-]+\.exe$' -or $n -match '^(chrome|node|python|claude)\.exe$') { $fail++; "FAIL name $n" } }
  foreach ($c in @(@('C:\Users\a\AppData\Local\Programs\VOICEVOX\vv-engine\run.exe', $true), @('C:\Users\a\AppData\Roaming\voicevox\vvpp-engines\VOICEVOX_Engine+x\run.exe', $true), @('C:\Users\a\AppData\Local\Programs\VOICEVOX\VOICEVOX.exe', $false), @('C:\Program Files\Google\Chrome\Application\chrome.exe', $false), @('C:\tools\run.exe', $false))) {
    $hit = $false; foreach ($pat in $HeavyPathPatterns) { if ($c[0] -match $pat) { $hit = $true } }
    if ($hit -ne $c[1]) { $fail++; "FAIL path $($c[0])" }
  }
  "selftest: $(if ($fail) { 'FAIL' } else { 'ok' })"
  exit ([int]($fail -gt 0))
}

if (-not $LogPath) { $LogPath = Join-Path $env:USERPROFILE 'claude-ops\heavy-priority.log' }
New-Item -ItemType Directory -Force -Path (Split-Path $LogPath) | Out-Null
function Write-Log([string]$m) { Add-Content -LiteralPath $LogPath -Value ("[{0}] {1}" -f (Get-Date).ToString('s'), $m) -Encoding utf8; $m }

function Get-Running {
  foreach ($n in $HeavyExes) {
    Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($n)) -ErrorAction SilentlyContinue
  }
  foreach ($p in Get-Process -ErrorAction SilentlyContinue) {
    $path = try { [string]$p.Path } catch { '' }
    if (-not $path) { continue }
    foreach ($pat in $HeavyPathPatterns) { if ($path -match $pat) { $p; break } }
  }
}

if ($Install -or $Uninstall) {
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (-not $isAdmin) { 'NEED-ADMIN: IFEO lives under HKLM. Running processes are still lowered by the default mode.'; exit 2 }
  foreach ($n in $HeavyExes) {
    $k = Join-Path (Join-Path $IfeoRoot $n) 'PerfOptions'
    if ($Uninstall) {
      if (Test-Path $k) { Remove-ItemProperty -Path $k -Name CpuPriorityClass -ErrorAction SilentlyContinue; Write-Log "IFEO removed $n" }
      continue
    }
    New-Item -Path $k -Force | Out-Null
    New-ItemProperty -Path $k -Name CpuPriorityClass -PropertyType DWord -Value $BelowNormal -Force | Out-Null
    Write-Log "IFEO set $n CpuPriorityClass=$BelowNormal"
  }
  exit 0
}

if ($Check) {
  $bad = 0
  foreach ($n in $HeavyExes) {
    $v = (Get-ItemProperty -Path (Join-Path (Join-Path $IfeoRoot $n) 'PerfOptions') -Name CpuPriorityClass -ErrorAction SilentlyContinue).CpuPriorityClass
    $ok = $v -eq $BelowNormal
    if (-not $ok) { $bad++ }
    "{0} IFEO {1} CpuPriorityClass={2}" -f $(if ($ok) { 'ok  ' } else { 'MISS' }), $n, $(if ($null -eq $v) { '-' } else { $v })
  }
  foreach ($p in Get-Running) {
    $cls = try { [string]$p.PriorityClass } catch { '?' }
    if (Test-TooHigh $cls) { $bad++ }
    "{0} running {1} pid={2} {3}" -f $(if (Test-TooHigh $cls) { 'HIGH' } else { 'ok  ' }), $p.ProcessName, $p.Id, $cls
  }
  exit ([int]($bad -gt 0))
}

# default: lower running ones that are too high
$n = 0
foreach ($p in Get-Running) {
  $cls = try { [string]$p.PriorityClass } catch { '' }   # access denied -> '' -> skipped
  if (-not (Test-TooHigh $cls)) { continue }
  if ($DryRun) { Write-Log "WOULD-LOWER $($p.ProcessName) pid=$($p.Id) $cls" | Out-Null; $n++; continue }
  try {
    $p.PriorityClass = [Diagnostics.ProcessPriorityClass]::BelowNormal
    Write-Log "LOWER $($p.ProcessName) pid=$($p.Id) $cls->BelowNormal" | Out-Null; $n++
  } catch { Write-Log "FAIL-LOWER $($p.ProcessName) pid=$($p.Id) $cls $($_.Exception.Message)" | Out-Null }
}
"lowered: $n dryRun=$([bool]$DryRun)"
