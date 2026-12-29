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
#   STOP  : an AUTOMATED browser (headless / Playwright / Puppeteer temp profile, see Test-AutomatedBrowser)
#           whose parent is gone and that is older than OrphanBrowserMinutes (2026-12-05).
#   WARN  : any other process above WarnPrivateGB, or system commit charge above WarnCommitPct.
#           Log + alerts.log only, no dialog (judging those needs a session, not a click).
# Log: %USERPROFILE%\claude-ops\runaway-guard.log

param(
  [double]$MaxAgeHours = 3,
  [double]$StopPrivateGB = 12,
  [double]$WarnPrivateGB = 12,
  [int]$WarnCommitPct = 85,
  [double]$JanitorFreeGB = 30,
  [double]$OrphanBrowserMinutes = 30,
  [switch]$DryRun,
  [switch]$NoPopup,
  [switch]$SelfTest,
  [string]$LogPath = ''
)
$ErrorActionPreference = 'Continue'
if (-not $LogPath) { $LogPath = Join-Path $env:USERPROFILE 'claude-ops\runaway-guard.log' }
New-Item -ItemType Directory -Force -Path (Split-Path $LogPath) | Out-Null
$now = Get-Date
function Write-Log([string]$m) { Add-Content -LiteralPath $LogPath -Value ("[{0}] {1}" -f $now.ToString('s'), $m) -Encoding utf8; $m }

# The executable name must be its own path segment, and the one-shot flag may come right after it
# ("gemini -p x") or after other flags ("gemini --skip-trust -p x"). Interactive runs have no such flag.
$oneShot = [ordered]@{
  gemini = '(?i)(^|[\\/"''\s])gemini(\.js|\.cmd|\.exe)?["'']?\s(.*\s)?(-p|--prompt)(\s|=|$)'
  qwen   = '(?i)(^|[\\/"''\s])qwen(\.js|\.cmd|\.exe)?["'']?\s(.*\s)?(-p|--prompt)(\s|=|$)'
  claude = '(?i)(^|[\\/"''\s])claude(\.js|\.cmd|\.exe)?["'']?\s(.*\s)?(-p|--print)(\s|=|$)'
  codex  = '(?i)(^|[\\/"''\s])codex(\.js|\.cmd|\.exe)?["'']?\s+exec(\s|$)'
}
function Get-OneShotTool([string]$cmd) {
  if (-not $cmd) { return $null }
  foreach ($k in $oneShot.Keys) { if ($cmd -match $oneShot[$k]) { return $k } }
  $null
}

# Automated browsers (Playwright / Puppeteer / headless) left behind when the AI session or script that
# started them is gone (2026-12-05: 43 chrome.exe, automated ones among the top CPU users at 99% CPU).
# Matched by flags only. The person's own Chrome has none of these, and the dedicated debug profile
# .chrome-devtools-live is kept on purpose.
$browserExe = '(?i)^(chrome|msedge|chromium|headless_shell|chrome-headless-shell)\.exe$'
function Test-AutomatedBrowser([string]$name, [string]$cmd) {
  if (-not $name -or $name -notmatch $browserExe) { return $false }
  if (-not $cmd) { return $false }
  if ($cmd -match '(?i)\.chrome-devtools-live') { return $false }
  if ($name -match '(?i)^(headless_shell|chrome-headless-shell)\.exe$') { return $true }
  if ($cmd -match '(?i)\s--headless(\s|=|$)') { return $true }
  if ($cmd -match '(?i)\s--remote-debugging-pipe(\s|=|$)') { return $true }
  if ($cmd -match '(?i)--user-data-dir=?"?[^"]*(\\Temp\\|/tmp/|ms-playwright|puppeteer_dev_chrome_profile|playwright_chromiumdev_profile|playwright-)') { return $true }
  $false
}

if ($SelfTest) {
  # fixed fake command lines: what must match (and as which tool) and what must not
  $cases = @(
    @('node C:\npm\node_modules\@google\gemini-cli\bundle\gemini.js --approval-mode plan -p "x"', 'gemini'),
    @('/c/Users/a/AppData/Roaming/npm/gemini -p "review"', 'gemini'),
    @('gemini --prompt=hello', 'gemini'),
    @('"C:\Program Files\claude\claude.exe" -p "x"', 'claude'),
    @('claude --print --output-format json "x"', 'claude'),
    @('qwen --prompt "x"', 'qwen'),
    @('C:\bin\codex.exe exec "fix it"', 'codex'),
    @('gemini', $null),
    @('gemini --skip-trust', $null),
    @('"C:\Program Files\Claude\claude.exe" --type=renderer --profile-directory=Default', $null),
    @('codex app-server', $null),
    @('node C:\x\my-gemini-tool.js -p 1', $null)
  )
  $fail = 0
  foreach ($c in $cases) { $got = Get-OneShotTool $c[0]; if ($got -ne $c[1]) { $fail++; "FAIL expected=$($c[1]) got=$got :: $($c[0])" } }
  $bcases = @(
    @('chrome.exe', '"C:\Program Files\Google\Chrome\Application\chrome.exe"', $false),
    @('chrome.exe', '"C:\Program Files\Google\Chrome\Application\chrome.exe" --type=renderer --user-data-dir="C:\Users\a\AppData\Local\Google\Chrome\User Data"', $false),
    @('chrome.exe', '"C:\Program Files\Google\Chrome\Application\chrome.exe" --remote-debugging-port=9222 --user-data-dir=C:\Users\a\.chrome-devtools-live --headless=new', $false),
    @('chrome.exe', 'C:\Users\a\AppData\Local\ms-playwright\chromium-1200\chrome-win\chrome.exe --disable-field-trial-config --user-data-dir=C:\Users\a\AppData\Local\Temp\playwright_chromiumdev_profile-AbC --remote-debugging-pipe', $true),
    @('chrome.exe', 'chrome.exe --user-data-dir="C:\Users\a\AppData\Local\Temp\puppeteer_dev_chrome_profile-x1"', $true),
    @('chrome.exe', 'chrome.exe --headless=new --disable-gpu about:blank', $true),
    @('msedge.exe', 'msedge.exe --headless --dump-dom https://example.com', $true),
    @('headless_shell.exe', 'headless_shell.exe --no-sandbox', $true),
    @('node.exe', 'node x.js --headless', $false),
    @('chrome.exe', 'chrome.exe --headless-mode-off', $false)
  )
  foreach ($c in $bcases) { $got = Test-AutomatedBrowser $c[0] $c[1]; if ($got -ne $c[2]) { $fail++; "FAIL browser expected=$($c[2]) got=$got :: $($c[1])" } }
  $total = $cases.Count + $bcases.Count
  "selftest: $($total - $fail)/$total ok"
  exit ([int]($fail -gt 0))
}

$all = @(Get-CimInstance Win32_Process)
$byId = @{}; foreach ($p in $all) { $byId[[uint32]$p.ProcessId] = $p }
$byParent = @{}
foreach ($p in $all) {
  $pp = [uint32]$p.ParentProcessId
  if (-not $byParent.ContainsKey($pp)) { $byParent[$pp] = New-Object System.Collections.Generic.List[object] }
  $byParent[$pp].Add($p)
}
function Get-Tree([uint32]$procId, [int]$depth = 0) {
  $ids = @($procId)
  if ($depth -lt 32 -and $byParent.ContainsKey($procId)) {
    foreach ($k in $byParent[$procId]) { if ([uint32]$k.ProcessId -ne $procId) { $ids += Get-Tree ([uint32]$k.ProcessId) ($depth + 1) } }
  }
  $ids
}
function Get-AgeH($p) { if ($p.CreationDate) { [math]::Round(($now - $p.CreationDate).TotalHours, 1) } else { 0 } }

# 1) candidates: a one-shot whose OWN age is over the limit, or whose WHOLE TREE uses too much memory
#    (a light wrapper with a heavy child is judged by the tree, so the child is never missed)
$cand = @{}
foreach ($p in $all) {
  $tool = Get-OneShotTool ([string]$p.CommandLine)
  if (-not $tool) { continue }
  $tree = Get-Tree ([uint32]$p.ProcessId)
  $treeGB = [math]::Round((($tree | ForEach-Object { $byId[[uint32]$_].PrivatePageCount } | Measure-Object -Sum).Sum) / 1GB, 1)
  $ageH = Get-AgeH $p
  if ($ageH -ge $MaxAgeHours -or $treeGB -ge $StopPrivateGB) {
    $cand[[uint32]$p.ProcessId] = [pscustomobject]@{ p = $p; tool = $tool; tree = $tree; treeGB = $treeGB; ageH = $ageH }
  }
}
# 1b) orphaned automated browsers: parent gone (or its pid reused by a newer process) and older than the limit
foreach ($p in $all) {
  if (-not (Test-AutomatedBrowser ([string]$p.Name) ([string]$p.CommandLine))) { continue }
  $par = $byId[[uint32]$p.ParentProcessId]
  $orphan = (-not $par) -or ($par.CreationDate -and $p.CreationDate -and $par.CreationDate -gt $p.CreationDate)
  if (-not $orphan) { continue }
  if (-not $p.CreationDate -or ($now - $p.CreationDate).TotalMinutes -lt $OrphanBrowserMinutes) { continue }
  if ($cand.ContainsKey([uint32]$p.ProcessId)) { continue }
  $tree = Get-Tree ([uint32]$p.ProcessId)
  $treeGB = [math]::Round((($tree | ForEach-Object { $byId[[uint32]$_].PrivatePageCount } | Measure-Object -Sum).Sum) / 1GB, 1)
  $cand[[uint32]$p.ProcessId] = [pscustomobject]@{ p = $p; tool = 'orphan-browser'; tree = $tree; treeGB = $treeGB; ageH = (Get-AgeH $p) }
}
# 2) keep only the top-most candidates: a candidate is skipped only when an ANCESTOR is itself selected
function Test-AncestorSelected([uint32]$procId) {
  $cur = $byId[$procId]; $hops = 0
  while ($cur -and $hops -lt 32) {
    $par = [uint32]$cur.ParentProcessId
    if ($par -eq [uint32]$cur.ProcessId) { break }
    if ($cand.ContainsKey($par)) { return $true }
    $cur = $byId[$par]; $hops++
  }
  $false
}

$stopped = @()
$warned = @()
$covered = @{}
foreach ($id in @($cand.Keys)) {
  if (Test-AncestorSelected $id) { continue }
  $c = $cand[$id]
  # log names and numbers only: command lines carry the prompt text, which must not land in a log
  $names = ($c.tree | ForEach-Object { $byId[[uint32]$_].Name } | Select-Object -Unique) -join ','
  $line = "pid={0} name={1} tool={2} age={3}h tree_mem={4}GB tree={5}" -f $c.p.ProcessId, $c.p.Name, $c.tool, $c.ageH, $c.treeGB, $names
  foreach ($t in $c.tree) { $covered[[uint32]$t] = $true }
  if ($DryRun) { Write-Log "WOULD-STOP $line" | Out-Null; $stopped += "$($c.tool) pid=$($c.p.ProcessId) $($c.ageH)h $($c.treeGB)GB (dry run)"; continue }
  # re-check right before stopping: same pid AND same start time (pid reuse guard)
  $fresh = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.p.ProcessId)"
  if (-not $fresh -or $fresh.CreationDate -ne $c.p.CreationDate) { Write-Log "SKIP (changed) $line" | Out-Null; continue }
  foreach ($t in ($c.tree | Sort-Object -Descending)) {
    $q = $byId[[uint32]$t]
    $live = Get-CimInstance Win32_Process -Filter "ProcessId=$t"
    if ($live -and $live.CreationDate -eq $q.CreationDate) { Stop-Process -Id $t -Force -ErrorAction SilentlyContinue }
  }
  Start-Sleep -Milliseconds 800
  $left = @($c.tree | Where-Object { $x = Get-CimInstance Win32_Process -Filter "ProcessId=$_"; $x -and $x.CreationDate -eq $byId[[uint32]$_].CreationDate })
  $res = if ($left.Count) { "PARTIAL left=$($left -join ',')" } else { 'OK' }
  Write-Log "STOP $res $line" | Out-Null
  $stopped += "$($c.tool) pid=$($c.p.ProcessId) $($c.ageH)h $($c.treeGB)GB $res"
}
foreach ($p in $all) {
  if ($covered.ContainsKey([uint32]$p.ProcessId)) { continue }
  $privGB = [math]::Round($p.PrivatePageCount / 1GB, 1)
  if ($privGB -ge $WarnPrivateGB) { $warned += "$($p.Name) pid=$($p.ProcessId) ${privGB}GB" }
}

$os = Get-CimInstance Win32_OperatingSystem
$commitPct = [math]::Round(100 * ($os.TotalVirtualMemorySize - $os.FreeVirtualMemory) / $os.TotalVirtualMemorySize, 0)
if ($commitPct -ge $WarnCommitPct) { $warned += "memory commit ${commitPct}% (Windows grows pagefile.sys on drive C)" }

# Drive C low: start the disk-janitor task now instead of waiting for 04:30 (2026-12-02: AI sessions
# made ~20GB of work copies in one day, so a once-a-day cleanup was too late). At most every 2 hours;
# the janitor itself switches to its shorter low-space age guard.
$freeGB = [math]::Round((Get-PSDrive C).Free / 1GB, 1)
if ($freeGB -lt $JanitorFreeGB) {
  $rep = Join-Path $env:USERPROFILE 'claude-ops\disk-janitor.last.json'
  $last = if (Test-Path -LiteralPath $rep) { (Get-Item -LiteralPath $rep).LastWriteTime } else { [datetime]::MinValue }
  $task = Get-ScheduledTask -TaskName 'ClaudeDiskJanitor' -ErrorAction SilentlyContinue
  if ($task -and $task.State -ne 'Running' -and ($now - $last).TotalHours -ge 2) {
    if ($DryRun) { Write-Log "WOULD-START disk-janitor (C free ${freeGB}GB)" | Out-Null }
    else { Start-ScheduledTask -TaskName 'ClaudeDiskJanitor'; Write-Log "START disk-janitor (C free ${freeGB}GB)" | Out-Null }
  }
}

# Heavy engines (Ollama's llama-server, ffmpeg) go below interactive work, whoever started them
# (2026-12-05: llama-server at Above Normal held the PC at 99% CPU). heavy-priority.ps1 sits next to this file.
$hp = Join-Path $PSScriptRoot 'heavy-priority.ps1'
if (Test-Path -LiteralPath $hp) { & $hp -DryRun:$DryRun | Out-Null }

# A local LLM that spills out of the GPU is unloaded while memory is short (2026-12-29: qwen4:35b-a3b held ~26GB of
# system memory, commit 94%, the taskbar froze; it was loaded by the second PC, out of reach of that PC's heavy_slot).
$og = Join-Path $PSScriptRoot 'ollama-memory-guard.ps1'
$llm = @()
if (Test-Path -LiteralPath $og) { $llm = @(& $og -DryRun:$DryRun -LogPath $LogPath | Where-Object { "$_" }) }

# No console windows from scheduled tasks (2026-12-14: tasks registered as "pwsh -WindowStyle Hidden" or a bare
# .cmd popped a window every 15 minutes). Any AI on this PC may register such a task again, so rewrap them here.
$ht = Join-Path $PSScriptRoot 'hidden-task.ps1'
if ((Test-Path -LiteralPath $ht) -and -not $DryRun) {
  foreach ($line in @(& $ht -Fix -Quiet)) { if ("$line" -match '^(FIXED|FAILED) ') { Write-Log "HIDE-TASK $line" | Out-Null } }
}

foreach ($w in $warned) { Write-Log "WARN $w" | Out-Null }
"stopped: $($stopped.Count)  warned: $($warned.Count)  commit: ${commitPct}%  dryRun=$([bool]$DryRun)"
$stopped; $warned; $llm

# No dialog (2026-12-03): the stop is already done automatically, and a popup only interrupts the
# person. Results go to alerts.log next to the log, which the AI side reads. -NoPopup is kept for old callers.
if ($stopped.Count -or $warned.Count -or $llm.Count) {
  $alerts = Join-Path (Split-Path $LogPath) 'alerts.log'
  $msg = @()
  if ($stopped.Count) { $msg += "stopped: " + ($stopped -join '; ') }
  if ($warned.Count) { $msg += "high memory: " + ($warned -join '; ') }
  if ($llm.Count) { $msg += "local llm: " + ($llm -join '; ') }
  Add-Content -LiteralPath $alerts -Encoding utf8 -Value ("[{0}] runaway-guard {1}" -f $now.ToString('s'), ($msg -join ' | '))
}
