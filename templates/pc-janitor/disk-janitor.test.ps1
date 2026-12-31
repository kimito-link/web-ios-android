# disk-janitor.test.ps1 - restore test for the offload stage (made-up folder names only).
# Comments are English only (Japanese comments break under Shift-JIS PowerShell).
#
# Checks, on a throw-away folder tree:
#   1. two different folders with the same parent and leaf name (A\tmp\same, B\tmp\same) get two
#      different destinations, and each _MOVED-FROM.txt names its own source;
#   2. the same source handled again gets a new destination and the earlier notes are not changed;
#   3. moving every destination back with the command written in _MOVED-FROM.txt gives back the
#      original files byte for byte.
#   4. (2026-12-24, #522) browser profiles inside a LIVE session folder: an idle one is removed, a recently
#      written one and one whose path a running process names are kept, other files are untouched,
#      and disk-status.json says low with the free space.
# Part 4 runs first and needs no other drive. Offload refuses drive C, so parts 1-3 need another drive
# (TestDrive, default D:). Without one it prints SKIPPED and exits 1, so a missing drive is never read as a pass.
#
# Usage: pwsh -NoProfile -File templates/pc-janitor/disk-janitor.test.ps1 [-TestDrive E:]

param([string]$TestDrive = 'D:', [string]$Janitor = '')

$ErrorActionPreference = 'Stop'
$janitor = if ($Janitor) { $Janitor } else { Join-Path $PSScriptRoot 'disk-janitor.ps1' }
$fails = New-Object System.Collections.Generic.List[string]
function Check([bool]$ok, [string]$what) { if ($ok) { Write-Output "ok   $what" } else { Write-Output "FAIL $what"; $fails.Add($what) } }
$q = { param($s) "'" + ($s -replace "'", "''") + "'" }

# 4) browser profiles in a live session (no other drive needed)
$pbase = Join-Path ([IO.Path]::GetTempPath()) ("janitor-prof-test-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
$holder = $null
try {
  $sess = Join-Path $pbase 'claude\proj\sess1'
  $scratch = Join-Path $sess 'scratchpad'
  function New-Profile([string]$p, [int]$hoursOld) {
    New-Item -ItemType Directory -Force -Path (Join-Path $p 'Default\Cache') | Out-Null
    Set-Content -LiteralPath (Join-Path $p 'Local State') -Value '{}' -Encoding utf8
    Set-Content -LiteralPath (Join-Path $p 'Default\Cache\data_0') -Value ('x' * 4096) -Encoding utf8
    $t = (Get-Date).AddHours(-$hoursOld)
    Get-ChildItem -LiteralPath $p -Recurse -Force | ForEach-Object { $_.LastWriteTime = $t }
    (Get-Item -LiteralPath $p).LastWriteTime = $t
  }
  $idle = Join-Path $scratch 'prof-idle'; New-Profile $idle 5
  $recent = Join-Path $scratch 'prof-recent'; New-Profile $recent 0
  $inUse = Join-Path $scratch 'prof-inuse'; New-Profile $inUse 5
  $deep = Join-Path $scratch 'run1\chrome-profile'; New-Profile $deep 5
  $plain = Join-Path $scratch 'notes'; New-Item -ItemType Directory -Force -Path $plain | Out-Null
  Set-Content -LiteralPath (Join-Path $plain 'work.txt') -Value 'keep me' -Encoding utf8
  (Get-Item -LiteralPath $plain).LastWriteTime = (Get-Date).AddHours(-5)
  # profiles that test tools leave directly in %TEMP% (2026-12-31)
  $tmpIdle = Join-Path $pbase 'temp\shape-abc'; New-Profile $tmpIdle 5
  $tmpRecent = Join-Path $pbase 'temp\shape-new'; New-Profile $tmpRecent 0
  # a running process that names the profile, as a browser started with --user-data-dir=<path> does
  $sp = @{ FilePath = (Get-Process -Id $PID).Path; ArgumentList = @('-NoProfile', '-Command', "Start-Sleep -Seconds 120 # --user-data-dir=$inUse"); PassThru = $true }
  if ($IsWindows) { $sp.WindowStyle = 'Hidden' }
  $holder = Start-Process @sp
  Start-Sleep -Seconds 2
  $ops = Join-Path $pbase 'ops'
  $cmd = "& $(& $q $janitor) -Apply -SkipTemp -GithubRoot $(& $q (Join-Path $pbase 'gh')) -TmpRoots $(& $q (Join-Path $pbase 'none'))" +
    " -SessionTempRoot $(& $q (Join-Path $pbase 'claude')) -BrowserTempRoot $(& $q (Join-Path $pbase 'temp')) -ProfileSweepBelowGB 1000000 -ProfileIdleHours 3 -LowSpaceGB 1000000" +
    " -ReportPath $(& $q (Join-Path $ops 'report.json')) -RescueRoot $(& $q (Join-Path $ops 'rescued')) -OffloadRoot ''"
  & pwsh -NoProfile -ExecutionPolicy Bypass -Command $cmd | Out-Null
  Check (-not (Test-Path -LiteralPath $idle)) 'idle profile in a live session was removed'
  Check (-not (Test-Path -LiteralPath $deep)) 'idle profile two levels down was removed'
  Check (Test-Path -LiteralPath $recent) 'recently written profile was kept'
  Check (Test-Path -LiteralPath $inUse) 'profile named by a running process was kept'
  Check ((Get-Content -LiteralPath (Join-Path $plain 'work.txt') -Raw).Trim() -eq 'keep me') 'non-profile folder untouched'
  $rep = Get-Content -LiteralPath (Join-Path $ops 'report.json') -Raw | ConvertFrom-Json
  Check (-not (Test-Path -LiteralPath $tmpIdle)) 'idle profile directly in TEMP was removed'
  Check (Test-Path -LiteralPath $tmpRecent) 'recent profile directly in TEMP was kept'
  Check ($rep.profilesRemovedCount -eq 3) "report counts 3 removed profiles (got $($rep.profilesRemovedCount))"
  Check (@($rep.profilesKept | Where-Object { $_.path -eq $inUse -and $_.reason -like 'in use*' }).Count -eq 1) 'report says why the in-use profile was kept'
  $st = Get-Content -LiteralPath (Join-Path $ops 'disk-status.json') -Raw | ConvertFrom-Json
  Check ($st.low -eq $true) 'disk-status.json says low'
  Check ($null -ne $st.freeGB -and $null -ne $st.at) 'disk-status.json has free space and time'
} finally {
  if ($holder -and -not $holder.HasExited) { Stop-Process -Id $holder.Id -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $pbase) { Remove-Item -LiteralPath $pbase -Recurse -Force -ErrorAction SilentlyContinue }
}

if (-not (Test-Path -LiteralPath "$TestDrive\")) {
  if ($fails.Count) { Write-Output "FAILED: $($fails.Count)"; exit 1 }
  Write-Output "SKIPPED: drive $TestDrive not found (offload parts 1-3 not run)"; exit 1
}
$base = Join-Path "$TestDrive\" ("janitor-test-" + [guid]::NewGuid().ToString('N').Substring(0, 8))

function New-OldTree([string]$p, [string]$tag) {
  New-Item -ItemType Directory -Force -Path (Join-Path $p 'sub') | Out-Null
  Set-Content -LiteralPath (Join-Path $p 'a.txt') -Value "alpha $tag" -Encoding utf8
  Set-Content -LiteralPath (Join-Path $p 'sub\b.bin') -Value ("beta $tag " * 100) -Encoding utf8
  $old = (Get-Date).AddDays(-5)
  Get-ChildItem -LiteralPath $p -Recurse -Force | ForEach-Object { $_.LastWriteTime = $old }
  (Get-Item -LiteralPath $p).LastWriteTime = $old
}
function Get-Hashes([string]$p) {
  $h = @{}
  Get-ChildItem -LiteralPath $p -Recurse -File -Force | Where-Object Name -ne '_MOVED-FROM.txt' |
    ForEach-Object { $h[$_.FullName.Substring($p.Length)] = (Get-FileHash -LiteralPath $_.FullName).Hash }
  $h
}
function Same-Hashes($x, $y) {
  if ($x.Count -ne $y.Count) { return $false }
  foreach ($k in $x.Keys) { if ($x[$k] -ne $y[$k]) { return $false } }
  $true
}
function Invoke-Janitor {
  # -Command (not -File): -File cannot pass a string array to -TmpRoots
  $cmd = "& $(& $q $janitor) -Apply -SkipTemp -GithubRoot $(& $q (Join-Path $base 'gh'))" +
    " -SessionTempRoot $(& $q (Join-Path $base 'no-sessions')) -BrowserTempRoot $(& $q (Join-Path $base 'no-temp'))" +
    " -TmpRoots $(& $q (Join-Path $base 'A\tmp')),$(& $q (Join-Path $base 'B\tmp'))" +
    " -OffloadRoot $(& $q (Join-Path $base 'off')) -OffloadAfterDays 1 -OffloadKeepFreeGB 0" +
    " -ReportPath $(& $q (Join-Path $base 'ops\report.json')) -RescueRoot $(& $q (Join-Path $base 'ops\rescued'))"
  & pwsh -NoProfile -ExecutionPolicy Bypass -Command $cmd | Out-Null
}
function Get-Notes {
  @(Get-ChildItem -LiteralPath (Join-Path $base 'off') -Directory | ForEach-Object {
    $m = Join-Path $_.FullName '_MOVED-FROM.txt'
    [pscustomobject]@{ dir = $_.FullName; from = ((Get-Content -LiteralPath $m -TotalCount 1) -replace '^from=', ''); hash = (Get-FileHash -LiteralPath $m).Hash }
  })
}

try {
  New-Item -ItemType Directory -Force -Path (Join-Path $base 'gh') | Out-Null
  $srcA = Join-Path $base 'A\tmp\same'; $srcB = Join-Path $base 'B\tmp\same'
  New-OldTree $srcA 'A'; New-OldTree $srcB 'B'
  $origA = Get-Hashes $srcA; $origB = Get-Hashes $srcB

  # 1) same parent + leaf name, different folders
  Invoke-Janitor
  $n1 = Get-Notes
  Check ($n1.Count -eq 2) "two folders named tmp\same -> two destinations (got $($n1.Count))"
  Check (@($n1.from | Sort-Object -Unique).Count -eq 2) 'each note names its own source'
  Check (($n1.from -contains $srcA) -and ($n1.from -contains $srcB)) 'notes point at A and B'
  Check (-not (Test-Path -LiteralPath $srcA) -and -not (Test-Path -LiteralPath $srcB)) 'sources were moved away'
  foreach ($n in $n1) {
    $want = if ($n.from -eq $srcA) { $origA } else { $origB }
    Check (Same-Hashes $want (Get-Hashes $n.dir)) "destination holds the files of $($n.from)"
  }

  # 2) the same source path again (within the same minute)
  New-OldTree $srcA 'A2'; $origA2 = Get-Hashes $srcA
  Invoke-Janitor
  $n2 = Get-Notes
  Check ($n2.Count -eq 3) "same source again -> a third destination (got $($n2.Count))"
  foreach ($n in $n1) {
    $now2 = $n2 | Where-Object dir -eq $n.dir
    Check ($now2 -and $now2.hash -eq $n.hash) "earlier note unchanged: $(Split-Path $n.dir -Leaf)"
  }

  # 3) move back with the command in the note
  $restoreRoot = Join-Path $base 'restored'
  $i = 0
  foreach ($n in $n2) {
    $i++
    $back = Join-Path $restoreRoot "r$i"
    $cmd = (Get-Content -LiteralPath (Join-Path $n.dir '_MOVED-FROM.txt') | Where-Object { $_ -like 'move back:*' })
    Check ([bool]$cmd) "note $i has a move-back line"
    robocopy "$($n.dir)" "$back" /E /MOVE /NFL /NDL /NJH /NJS /NP | Out-Null
    Remove-Item -LiteralPath (Join-Path $back '_MOVED-FROM.txt') -Force
    $got = Get-Hashes $back
    $want = if ($n.from -eq $srcB) { $origB } elseif ($n1.dir -contains $n.dir) { $origA } else { $origA2 }
    Check (Same-Hashes $want $got) "restored copy $i equals the original byte for byte"
    Check (-not (Test-Path -LiteralPath $n.dir)) "destination $i emptied by the move back"
  }
} finally {
  if (Test-Path -LiteralPath $base) { cmd /c rmdir /s /q "$base" 2>$null }
}

if ($fails.Count) { Write-Output "FAILED: $($fails.Count)"; exit 1 }
Write-Output 'PASSED'
exit 0
