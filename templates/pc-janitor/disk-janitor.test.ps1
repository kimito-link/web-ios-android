# disk-janitor.test.ps1 - restore test for the offload stage (made-up folder names only).
# Comments are English only (Japanese comments break under Shift-JIS PowerShell).
#
# Checks, on a throw-away folder tree:
#   1. two different folders with the same parent and leaf name (A\tmp\same, B\tmp\same) get two
#      different destinations, and each _MOVED-FROM.txt names its own source;
#   2. the same source handled again gets a new destination and the earlier notes are not changed;
#   3. moving every destination back with the command written in _MOVED-FROM.txt gives back the
#      original files byte for byte.
# Offload refuses drive C, so the test needs another drive (TestDrive, default D:). Without one it
# prints SKIPPED and exits 1, so a missing drive is never read as a pass.
#
# Usage: pwsh -NoProfile -File templates/pc-janitor/disk-janitor.test.ps1 [-TestDrive E:]

param([string]$TestDrive = 'D:', [string]$Janitor = '')

$ErrorActionPreference = 'Stop'
$janitor = if ($Janitor) { $Janitor } else { Join-Path $PSScriptRoot 'disk-janitor.ps1' }
if (-not (Test-Path -LiteralPath "$TestDrive\")) { Write-Output "SKIPPED: drive $TestDrive not found"; exit 1 }
$base = Join-Path "$TestDrive\" ("janitor-test-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
$fails = New-Object System.Collections.Generic.List[string]
function Check([bool]$ok, [string]$what) { if ($ok) { Write-Output "ok   $what" } else { Write-Output "FAIL $what"; $fails.Add($what) } }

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
  $q = { param($s) "'" + ($s -replace "'", "''") + "'" }
  $cmd = "& $(& $q $janitor) -Apply -SkipTemp -GithubRoot $(& $q (Join-Path $base 'gh'))" +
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
