# disk-janitor.ps1 - keep drive C from filling up with leftovers of AI sessions.
# Comments are English only (Japanese comments break under Shift-JIS PowerShell).
#
# What grows without limit on this PC (measured 2026-11-28, C free 98GB -> 8.6GB in 10 days):
#   - git worktrees under github\_worktrees\<repo>\<task>  (each has its own node_modules)
#   - throw-away clones / worktrees under C:\tmp
#   - %TEMP% (playwright profiles, compare outputs, installers)
# Nothing removed this way is lost: a worktree/clone is removed ONLY when
#   (1) git status is clean (no modified / untracked files),
#   (2) every commit reachable from it exists on a remote (rev-list --not --remotes == 0),
#   (3) no stash (full clones), and
#   (4) it was not touched for MinAgeHours (LowSpaceMinAgeHours when C is already low).
# Anything else is kept and listed in the report. Idle non-git folders are moved to OffloadRoot (2026-12-04).
#
# 2026-12-02 (C free 29GB -> 8.8GB in 18 hours): sessions made ~40 copies in one day, and ~100 older
# copies (33GB) could never be removed because they only LOOKED dirty:
#   - `.loop/` left by the hook outcome ledger (gitignored only in web-ios-android itself)
#   - files that are committed raw but marked `filter=lfs`, so the clean filter always reports a change
# Both are now treated as clean only when nothing can be lost (see Test-GitSafeToDrop).
# 2026-12-03: even with that, 70 copies (25.7GB) were 3-12 hours old: sessions make ~30GB per 12 hours,
# so the low-space age guard is 3 hours. Only clean + pushed copies are removed, so nothing is lost.
# When C is below LowSpaceGB the age guard drops to LowSpaceMinAgeHours, and runaway-guard (every
# 15 min) starts this task early instead of waiting for 04:30.
# 2026-12-03 (later): ~170 copies (46GB) were kept forever because they held uncommitted or unpushed
# work that nobody came back to. A copy untouched for RescueAfterDays is now rescued first: its
# unpushed commits (git bundle), its uncommitted edits (binary patch) and its untracked files
# (incl. ignored .env*) are saved under RescueRoot and verified, and only then the copy is removed.
# Restore: see templates/pc-janitor/README.md. Nothing is pushed anywhere (secrets stay local).
# 2026-12-04 (C free 21.9GB -> 2.4GB in 2 hours): C sits at ~20GB free because ~930GB of it is
# long-lived data, so one job that writes 20GB fills it. Non-git folders in the scratch roots were
# only reported, never cleaned (14.7GB on 12/3; a 14GB browser-profile run on 12/4). A non-git folder
# with no file written for OffloadAfterDays is now MOVED (not deleted) to OffloadRoot on another drive,
# with _MOVED-FROM.txt and a line in claude-ops\offloaded.log, so it can be moved back.
#
# Usage:
#   pwsh -File disk-janitor.ps1            # dry run, prints what would be removed
#   pwsh -File disk-janitor.ps1 -Apply     # remove
# Writes a JSON report to $ReportPath and appends to alerts.log when C free < AlertFreeGB.

param(
  [switch]$Apply,
  [double]$MinAgeHours = 72,
  [double]$LowSpaceGB = 30,
  [double]$LowSpaceMinAgeHours = 3,
  [int]$TempAgeDays = 2,
  [int]$AlertFreeGB = 40,
  [string]$GithubRoot = '',
  [string[]]$TmpRoots = @('C:\tmp'),
  [string]$ReportPath = '',
  [double]$RescueAfterDays = 7,
  [string]$RescueRoot = '',
  [double]$RescueMaxMB = 300,
  [string]$OffloadRoot = 'D:\claude-offload',
  [double]$OffloadAfterDays = 2,
  [double]$OffloadKeepFreeGB = 100,
  [switch]$NoPopup,
  [switch]$SkipTemp,
  [string]$SessionTempRoot = '',
  [string]$BrowserTempRoot = '',
  [double]$ProfileIdleHours = 3,
  [double]$ProfileSweepBelowGB = -1,
  [string]$StatusPath = ''
)

$ErrorActionPreference = 'Continue'
# Compress-Archive (rescue step) draws a progress bar. Under the scheduled task there is no console,
# and the progress UI can block so the call never returns (measured: default = no return even for 1KB,
# SilentlyContinue = 0.4s). Turn progress off for the whole script (templates/diagnostics/check-silent-hang-guard.mjs).
$ProgressPreference = 'SilentlyContinue'
# The janitor runs on Windows. The non-Windows branches only exist so the self-test can run in the cloud.
function Get-FreeGB {
  if ($IsLinux -or $IsMacOS) { return [math]::Round(([IO.DriveInfo]'/').AvailableFreeSpace / 1GB, 1) }
  [math]::Round((Get-PSDrive C).Free / 1GB, 1)
}
$now = Get-Date
$lowSpace = (Get-FreeGB) -lt $LowSpaceGB
$effAgeH = if ($lowSpace) { [math]::Min($MinAgeHours, $LowSpaceMinAgeHours) } else { $MinAgeHours }
if (-not $GithubRoot) { $GithubRoot = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Resilio\github' }
if (-not $ReportPath) { $ReportPath = Join-Path $env:USERPROFILE 'claude-ops\disk-janitor.last.json' }
if (-not $RescueRoot) { $RescueRoot = Join-Path $env:USERPROFILE 'claude-ops\rescued' }
if (-not $SessionTempRoot) { $SessionTempRoot = Join-Path $env:TEMP 'claude' }
if (-not $BrowserTempRoot) { $BrowserTempRoot = $env:TEMP }
if ($ProfileSweepBelowGB -lt 0) { $ProfileSweepBelowGB = $LowSpaceGB }
if (-not $StatusPath) { $StatusPath = Join-Path (Split-Path $ReportPath) 'disk-status.json' }


function Get-DirBytes([string]$p) {
  (Get-ChildItem -LiteralPath $p -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum
}

function Get-LastTouch([string]$p) {
  # newest write time among the folder itself and its direct children (cheap proxy for "in use")
  $t = (Get-Item -LiteralPath $p -Force).LastWriteTime
  Get-ChildItem -LiteralPath $p -Force -ErrorAction SilentlyContinue | ForEach-Object {
    if ($_.Name -ne 'node_modules' -and $_.LastWriteTime -gt $t) { $t = $_.LastWriteTime }
  }
  $t
}

function Remove-JunctionsFirst([string]$p) {
  # A junction (e.g. node_modules linked to the main checkout) must be unlinked, never recursed,
  # otherwise the recursive delete empties the link target (real loss seen 2026-10-05).
  Get-ChildItem -LiteralPath $p -Recurse -Force -Directory -Attributes ReparsePoint -ErrorAction SilentlyContinue |
    ForEach-Object { try { [System.IO.Directory]::Delete($_.FullName, $false) } catch { cmd /c rmdir "$($_.FullName)" 2>$null } }
}

function Remove-Tree([string]$p) {
  Remove-JunctionsFirst $p
  if ($IsLinux -or $IsMacOS) { Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction SilentlyContinue }
  else { cmd /c rmdir /s /q "$p" 2>$null }
  -not (Test-Path -LiteralPath $p)
}

function Test-Phantom([string]$line) {
  # Untracked entries that carry no work: the hook ledger `.loop/`, and a node_modules folder or
  # junction that a repo forgot to ignore (re-installable; junctions are unlinked, never followed).
  $line -eq '?? .loop/' -or $line -match '^\?\? (.*/)?node_modules/?$'
}

function Test-GitSafeToDrop([string]$p) {
  # returns $null when safe, otherwise the reason to keep it
  # `.loop/` is the hook outcome ledger (observation data of a throw-away copy), not work.
  $st = @(git -C $p status --porcelain 2>$null | Where-Object { -not (Test-Phantom $_) })
  if ($LASTEXITCODE -ne 0) { return 'git status failed' }
  if ($st.Count) {
    # Re-check with identity filters and no line-ending conversion: if the raw bytes on disk equal
    # what HEAD holds, the "change" only comes from a filter (typically a raw file marked
    # filter=lfs) and nothing can be lost. Any real edit still shows up here.
    # An unstaged deletion (' D') only means the file is missing on disk while HEAD still has it
    # (left by an interrupted delete), so it carries no content either.
    $raw = @(git -C $p -c filter.lfs.clean=cat -c filter.lfs.smudge=cat -c filter.lfs.process= -c filter.lfs.required=false -c core.autocrlf=false status --porcelain 2>$null | Where-Object { -not (Test-Phantom $_) -and -not $_.StartsWith(' D ') })
    if ($LASTEXITCODE -ne 0 -or $raw.Count) { return "uncommitted ($($st.Count) files)" }
  }
  $isWorktree = Test-Path -LiteralPath (Join-Path $p '.git') -PathType Leaf
  # worktree: only its HEAD matters (branches are shared with the main checkout)
  # full clone: every local branch must already be on a remote
  if ($isWorktree) { $n = git -C $p rev-list --count HEAD --not --remotes 2>$null }
  else { $n = git -C $p rev-list --count --branches HEAD --not --remotes 2>$null }
  if ($LASTEXITCODE -ne 0) { return 'rev-list failed' }
  if ([int]$n -gt 0) { return "unpushed commits ($n)" }
  if (-not $isWorktree) {
    $stash = git -C $p stash list 2>$null
    if ($stash) { return 'has stash' }
  }
  return $null
}

function New-SaveDir([string]$root, [string]$p) {
  # A destination folder that no other source can share (2026-12-04 review: two folders with the same
  # parent and leaf name, e.g. C:\tmp\x and _worktrees\tmp\x, or one folder handled twice in a minute,
  # got the same folder and the second run overwrote the first one's restore note). The name carries a
  # hash of the full source path, and the folder is created without -Force, so an existing one is
  # never reused: a counter is added instead. Without -Apply only the name is returned.
  $leaf = (Split-Path $p -Leaf) -replace '[^\w.-]', '_'
  $parent = (Split-Path (Split-Path $p -Parent) -Leaf) -replace '[^\w.-]', '_'
  $sha = [System.Security.Cryptography.SHA1]::Create()
  $h = -join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($p.TrimEnd('\').ToLowerInvariant()))[0..3] | ForEach-Object { $_.ToString('x2') })
  $base = Join-Path $root ("{0}--{1}--{2}--{3}" -f $parent, $leaf, $h, $now.ToString('yyyyMMdd-HHmm'))
  if (-not $Apply) { return $base }
  New-Item -ItemType Directory -Force -Path $root | Out-Null
  for ($i = 1; $i -le 50; $i++) {
    $d = if ($i -eq 1) { $base } else { "$base-$i" }
    if (Test-Path -LiteralPath $d) { continue }
    try { New-Item -ItemType Directory -Path $d -ErrorAction Stop | Out-Null; return $d } catch { continue }
  }
  throw "no free destination name under $root for $p"
}

function Save-Rescue([string]$p) {
  # Saves everything in this copy that is not on a remote, then verifies it.
  # Returns @{ ok; dir; mb; why }. On any doubt ok=$false and the copy is kept.
  $dir = ''
  $res = @{ ok = $false; dir = $dir; mb = 0; why = '' }
  $isWorktree = Test-Path -LiteralPath (Join-Path $p '.git') -PathType Leaf

  # 1) size of untracked + ignored .env* first: refuse huge ones (build outputs that are not ignored)
  $untracked = @(git -C $p ls-files -o --exclude-standard 2>$null | Where-Object { $_ -and -not $_.StartsWith('.loop/') -and $_ -notmatch '(^|/)node_modules(/|$)' })
  $envs = @(git -C $p ls-files -o -i --exclude-standard 2>$null | Where-Object { (Split-Path $_ -Leaf) -like '.env*' -and $_ -notmatch '(^|/)node_modules/' })
  $files = @($untracked + $envs | Select-Object -Unique)
  $bytes = 0
  foreach ($r in $files) { $fp = Join-Path $p $r; if (Test-Path -LiteralPath $fp -PathType Leaf) { $bytes += (Get-Item -LiteralPath $fp -Force).Length } }
  # A listed folder (a nested repo shows up as "dir/") cannot be saved file by file: keep the copy.
  $dirs = @($files | Where-Object { $_.EndsWith('/') -or (Test-Path -LiteralPath (Join-Path $p $_) -PathType Container) })
  if ($dirs.Count) { $res.why = "untracked folder (nested repo?): $($dirs[0])"; return $res }
  if ($bytes / 1MB -gt $RescueMaxMB) { $res.why = "untracked too large ($([math]::Round($bytes/1MB))MB)"; return $res }
  if (-not $Apply) { $res.ok = $true; $res.dir = New-SaveDir $RescueRoot $p; $res.mb = [math]::Round($bytes / 1MB, 1); return $res }

  try { $dir = New-SaveDir $RescueRoot $p; $res.dir = $dir } catch { $res.why = "rescue failed: $($_.Exception.Message)"; return $res }
  try {
    # 2) meta: where it came from, so it can be restored on a fresh clone
    @(
      "path=$p"
      "remote=$(git -C $p remote get-url origin 2>$null)"
      "branch=$(git -C $p rev-parse --abbrev-ref HEAD 2>$null)"
      "head=$(git -C $p rev-parse HEAD 2>$null)"
      "saved=$($now.ToString('s'))"
      '--- status'
    ) + @(git -C $p status --porcelain 2>$null) | Set-Content -LiteralPath (Join-Path $dir 'meta.txt') -Encoding utf8

    # 3) unpushed commits -> bundle (only when there are any)
    $revs = if ($isWorktree) { @('HEAD') } else { @('--branches', 'HEAD') }
    $n = [int](git -C $p rev-list --count @revs --not --remotes 2>$null)
    if ($n -gt 0) {
      $b = Join-Path $dir 'commits.bundle'
      git -C $p bundle create "$b" @revs --not --remotes 2>$null | Out-Null
      if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $b)) { throw 'bundle create failed' }
      git -C $p bundle verify "$b" 2>$null | Out-Null
      if ($LASTEXITCODE -ne 0) { throw 'bundle verify failed' }
    }

    # 4) uncommitted edits (staged + unstaged, tracked files) -> binary patch, checked by reverse-apply
    $patch = Join-Path $dir 'changes.patch'
    git -C $p diff HEAD --binary --output="$patch" 2>$null
    if ($LASTEXITCODE -ne 0) { throw 'diff failed' }
    if ((Get-Item -LiteralPath $patch).Length -gt 0) {
      git -C $p apply --check -R "$patch" 2>$null
      if ($LASTEXITCODE -ne 0) { throw 'patch check failed' }
    } else { Remove-Item -LiteralPath $patch -Force }

    # 5) untracked files (+ ignored .env*) -> zip, checked by entry count
    $stage = $null; $want = 0
    if ($files.Count) {
      $stage = Join-Path $dir 'untracked'
      foreach ($r in $files) {
        $src = Join-Path $p $r
        if (-not (Test-Path -LiteralPath $src -PathType Leaf)) { continue }
        $dst = Join-Path $stage $r
        New-Item -ItemType Directory -Force -Path (Split-Path $dst -Parent) | Out-Null
        Copy-Item -LiteralPath $src -Destination $dst -Force
      }
      # The list can name only paths that no longer exist as files (deleted meanwhile, or a nested
      # repo listed as a folder): then there is nothing to save, and Compress-Archive on an empty
      # stage would fail (seen 2026-12-03, kimito-link-reply-suggest).
      $want = if (Test-Path -LiteralPath $stage) { @(Get-ChildItem -LiteralPath $stage -Recurse -File -Force).Count } else { 0 }
    }
    if ($files.Count -and $want -gt 0) {
      $zip = Join-Path $dir 'untracked.zip'
      Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -CompressionLevel Optimal -Force
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      $z = [System.IO.Compression.ZipFile]::OpenRead($zip)
      $got = @($z.Entries | Where-Object { $_.Name }).Count
      $z.Dispose()
      if ($got -ne $want) { throw "zip has $got of $want files" }
    }
    if ($stage -and (Test-Path -LiteralPath $stage)) { cmd /c rmdir /s /q "$stage" 2>$null }
    $res.mb = [math]::Round(((Get-ChildItem -LiteralPath $dir -Recurse -File -Force | Measure-Object Length -Sum).Sum) / 1MB, 1)
    $res.ok = $true
  } catch {
    $res.why = "rescue failed: $($_.Exception.Message)"
    Rename-Item -LiteralPath $dir -NewName ((Split-Path $dir -Leaf) + '.FAILED') -ErrorAction SilentlyContinue
  }
  return $res
}

function Get-NewestWrite([string]$p) {
  # newest write time of any file inside (deep). Used only for non-git folders, where a running job
  # writes deep inside (a browser profile) and the top-level times say nothing.
  $n = (Get-Item -LiteralPath $p -Force).LastWriteTime
  Get-ChildItem -LiteralPath $p -Recurse -Force -File -ErrorAction SilentlyContinue | ForEach-Object {
    if ($_.LastWriteTime -gt $n) { $n = $_.LastWriteTime }
  }
  $n
}

function Move-Offload([string]$p, [double]$gb) {
  # Moves a whole non-git folder to OffloadRoot (another drive). Nothing is deleted: robocopy /MOVE
  # removes a source file only after it was copied. Returns @{ ok; dir; why }.
  $res = @{ ok = $false; dir = ''; why = '' }
  if (-not $OffloadRoot) { $res.why = 'offload disabled'; return $res }
  $qual = Split-Path $OffloadRoot -Qualifier
  if (-not $qual -or $qual -eq 'C:' -or -not (Test-Path -LiteralPath "$qual\")) { $res.why = "offload drive $qual missing"; return $res }
  $destFree = [math]::Round((Get-PSDrive $qual.TrimEnd(':')).Free / 1GB, 1)
  if ($destFree - $gb -lt $OffloadKeepFreeGB) { $res.why = "offload drive low ($destFree GB)"; return $res }
  if (-not $Apply) { $res.dir = New-SaveDir $OffloadRoot $p; $res.ok = $true; return $res }
  try { $dir = New-SaveDir $OffloadRoot $p; $res.dir = $dir } catch { $res.why = "offload failed: $($_.Exception.Message)"; return $res }
  # Junctions (e.g. node_modules linked elsewhere) are recorded, then unlinked, never followed.
  $links = @(Get-ChildItem -LiteralPath $p -Recurse -Force -Directory -Attributes ReparsePoint -ErrorAction SilentlyContinue |
    ForEach-Object { "$($_.FullName) -> $($_.Target)" })
  @("from=$p", "moved=$($now.ToString('s'))", "gb=$gb", 'move back: robocopy "<this folder>" "<from>" /E /MOVE  (then delete _MOVED-FROM.txt)', '--- junctions (unlinked, recreate if needed)') + $links |
    Set-Content -LiteralPath (Join-Path $dir '_MOVED-FROM.txt') -Encoding utf8
  robocopy "$p" "$dir" /E /MOVE /COPY:DAT /DCOPY:T /R:1 /W:1 /XJ /NFL /NDL /NJH /NJS /NP | Out-Null
  $rc = $LASTEXITCODE
  Remove-JunctionsFirst $p
  $left = if (Test-Path -LiteralPath $p) { @(Get-ChildItem -LiteralPath $p -Recurse -Force -File -ErrorAction SilentlyContinue).Count } else { 0 }
  # only empty folders remain when left is 0, so removing them loses nothing
  if ($left -eq 0 -and (Test-Path -LiteralPath $p)) { cmd /c rmdir /s /q "$p" 2>$null }
  New-Item -ItemType Directory -Force -Path (Split-Path $ReportPath) | Out-Null
  Add-Content -LiteralPath (Join-Path (Split-Path $ReportPath) 'offloaded.log') -Encoding utf8 -Value ("[{0}] {1} -> {2} ({3}GB, rc={4}, left={5})" -f $now.ToString('s'), $p, $dir, $gb, $rc, $left)
  if ($rc -ge 8) { $res.why = "robocopy failed (rc=$rc, $left files left)"; return $res }
  if ($left -gt 0) { $res.why = "partly moved ($left files in use?)"; return $res }
  $res.ok = $true
  return $res
}

$removed = New-Object System.Collections.Generic.List[object]
$rescued = New-Object System.Collections.Generic.List[object]
$kept = New-Object System.Collections.Generic.List[object]
$offloaded = New-Object System.Collections.Generic.List[object]
$freeBefore = Get-FreeGB

function Invoke-Candidate([string]$p, [string]$kind) {
  $ageH = ($now - (Get-LastTouch $p)).TotalHours
  $age = [math]::Round($ageH / 24, 1)
  $isGit = Test-Path -LiteralPath (Join-Path $p '.git')
  $reason = $null
  # .keep-worktree: a long-lived checkout a scheduled task runs from (job-runner.py writes it, 2026-12-15). Idle is normal
  # there: the agy-issue-runner worktree was removed while idle and the task failed silently for 12 days.
  if (Test-Path -LiteralPath (Join-Path $p '.keep-worktree')) { $reason = 'kept: .keep-worktree (used by a scheduled task)' }
  elseif ($ageH -lt $effAgeH) { $reason = "recent ($age d)" }
  elseif (-not $isGit) { $reason = 'not a git checkout' }
  else { $reason = Test-GitSafeToDrop $p }
  $gb = [double][math]::Round([double](Get-DirBytes $p) / 1GB, 2)
  if ($reason -eq 'not a git checkout') {
    $idleH = ($now - (Get-NewestWrite $p)).TotalHours
    if ($idleH -lt $OffloadAfterDays * 24) { $reason = "not a git checkout, in use ($([math]::Round($idleH / 24, 1)) d)" }
    else {
      $o = Move-Offload $p $gb
      if ($o.ok) { $offloaded.Add([pscustomobject]@{ path = $p; gb = $gb; age = $age; movedTo = $o.dir }); return }
      $reason = "not a git checkout; $($o.why)"
    }
  }
  if ($reason -match '^(uncommitted|unpushed)' -and $ageH -ge $RescueAfterDays * 24) {
    $r = Save-Rescue $p
    if ($r.ok) {
      $rescued.Add([pscustomobject]@{ path = $p; gb = $gb; age = $age; why = $reason; savedTo = $r.dir; savedMB = $r.mb })
      $reason = $null
    } else { $reason = "$reason; $($r.why)" }
  }
  if ($reason) { $kept.Add([pscustomobject]@{ path = $p; gb = $gb; age = $age; reason = $reason }); return }
  $ok = $true
  if ($Apply) {
    $isWorktree = Test-Path -LiteralPath (Join-Path $p '.git') -PathType Leaf
    if ($isWorktree) {
      $common = git -C $p rev-parse --path-format=absolute --git-common-dir 2>$null
      Remove-JunctionsFirst $p
      if ($common) { git --git-dir "$common" worktree remove --force "$p" 2>$null | Out-Null }
      if (Test-Path -LiteralPath $p) { $ok = Remove-Tree $p }
      if ($common) { git --git-dir "$common" worktree prune 2>$null | Out-Null }
    } else {
      $ok = Remove-Tree $p
    }
  }
  if ($ok) { $removed.Add([pscustomobject]@{ path = $p; gb = $gb; age = $age; kind = $kind }) }
  else { $kept.Add([pscustomobject]@{ path = $p; gb = $gb; age = $age; reason = 'delete failed (in use?)' }) }
}

# 1) worktrees under github\_worktrees\<repo>\<task>
$wtRoot = Join-Path $GithubRoot '_worktrees'
if (Test-Path -LiteralPath $wtRoot) {
  Get-ChildItem -LiteralPath $wtRoot -Directory -Force | ForEach-Object {
    Get-ChildItem -LiteralPath $_.FullName -Directory -Force | ForEach-Object { Invoke-Candidate $_.FullName 'worktree' }
  }
}

# 2) C:\tmp and other scratch roots
foreach ($r in $TmpRoots) {
  if (Test-Path -LiteralPath $r) {
    Get-ChildItem -LiteralPath $r -Directory -Force | ForEach-Object { Invoke-Candidate $_.FullName 'tmp' }
  }
}

# 3) %TEMP% entries older than TempAgeDays (temp by definition; locked files are skipped).
#    'claude' holds live session task outputs, so it is left alone.
$tempGB = 0
if (-not $SkipTemp) {
Get-ChildItem -LiteralPath $env:TEMP -Force -ErrorAction SilentlyContinue |
  Where-Object { $_.LastWriteTime -lt $now.AddDays(-$TempAgeDays) -and $_.Name -ne 'claude' } |
  ForEach-Object {
    $b = if ($_.PSIsContainer) { Get-DirBytes $_.FullName } else { $_.Length }
    $tempGB += $b / 1GB
    if ($Apply) {
      if ($_.PSIsContainer) { Remove-Tree $_.FullName | Out-Null } else { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue }
    }
  }

# 3b) %TEMP%\claude\<project>\<session>: per-session scratchpads and task outputs (7.8GB on 2026-12-02).
#     A session folder is removed only when no file inside was written for TempAgeDays (session ended).
$claudeTmp = Join-Path $env:TEMP 'claude'
if (Test-Path -LiteralPath $claudeTmp) {
  Get-ChildItem -LiteralPath $claudeTmp -Directory -Force -ErrorAction SilentlyContinue | ForEach-Object {
    Get-ChildItem -LiteralPath $_.FullName -Directory -Force -ErrorAction SilentlyContinue | ForEach-Object {
      $files = @(Get-ChildItem -LiteralPath $_.FullName -Recurse -Force -File -ErrorAction SilentlyContinue)
      $newest = ($files | Measure-Object LastWriteTime -Maximum).Maximum
      if (-not $newest) { $newest = $_.LastWriteTime }
      if ($newest -lt $now.AddDays(-$TempAgeDays)) {
        $tempGB += (($files | Measure-Object Length -Sum).Sum) / 1GB
        if ($Apply) { Remove-Tree $_.FullName | Out-Null }
      }
    }
  }
}

}

# 3c) Browser profiles inside LIVE sessions (2026-12-24: C free 18GB -> 2GB in hours; one running session's
#     scratchpad held 35GB of Playwright/Chrome profiles, ~0.3GB each). 3b waits until the whole session
#     is idle for TempAgeDays, so it never helped while the session ran. When C is below ProfileSweepBelowGB,
#     a profile folder (it holds 'Local State' or a 'Default' folder) is removed even in a live session,
#     but only when (1) no file in it was written for ProfileIdleHours and (2) no running process names
#     its path on the command line (a browser using it is started with --user-data-dir=<path>).
#     A profile is a browser's throw-away state, not work, so nothing that a session needs is lost;
#     a locked file makes the delete fail and the folder is kept.
$profilesRemoved = New-Object System.Collections.Generic.List[object]
$profilesKept = New-Object System.Collections.Generic.List[object]

function Test-BrowserProfile([string]$p) {
  (Test-Path -LiteralPath (Join-Path $p 'Local State') -PathType Leaf) -or (Test-Path -LiteralPath (Join-Path $p 'Default') -PathType Container)
}

function Find-BrowserProfiles([string]$root, [int]$depth) {
  # Stops at the first profile on each branch (a profile is never searched inside).
  if ($depth -lt 0) { return }
  Get-ChildItem -LiteralPath $root -Directory -Force -ErrorAction SilentlyContinue | Where-Object { -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) } | ForEach-Object {
    if (Test-BrowserProfile $_.FullName) { $_.FullName }
    else { Find-BrowserProfiles $_.FullName ($depth - 1) }
  }
}

function Get-ProcessCommandLines {
  # $null means "could not read the list" and then nothing is removed (fail-closed).
  try { return @(Get-CimInstance Win32_Process -ErrorAction Stop | ForEach-Object { "$($_.CommandLine)" } | Where-Object { $_ }) } catch {}
  try { return @(Get-Process -ErrorAction Stop | ForEach-Object { "$($_.CommandLine)" } | Where-Object { $_ }) } catch {}
  $null
}

# 2026-12-31: C free 0.35GB. 28 profiles (20GB) sat directly in %TEMP% (test tools' mkdtemp), younger than
# TempAgeDays, so neither 3 nor the session sweep took them. Same rules apply to them (top level only).
if ((Get-FreeGB) -lt $ProfileSweepBelowGB) {
  $cmdLines = Get-ProcessCommandLines
  $found = @()
  if (Test-Path -LiteralPath $SessionTempRoot) { $found += @(Find-BrowserProfiles $SessionTempRoot 4) }
  if (Test-Path -LiteralPath $BrowserTempRoot) { $found += @(Find-BrowserProfiles $BrowserTempRoot 0) }
  foreach ($prof in $found) {
    $gb = [double][math]::Round([double](Get-DirBytes $prof) / 1GB, 2)
    $idleH = ($now - (Get-NewestWrite $prof)).TotalHours
    $why = $null
    if ($null -eq $cmdLines -or $cmdLines.Count -eq 0) { $why = 'process list unavailable' }
    elseif ($idleH -lt $ProfileIdleHours) { $why = "recent ($([math]::Round($idleH, 1)) h)" }
    else {
      $needle = $prof.TrimEnd('\').ToLowerInvariant().Replace('/', '\')
      # forward slashes too (Node/Playwright often pass C:/Users/.../prof1)
      $user = @($cmdLines | Where-Object { $l = $_.ToLowerInvariant().Replace('/', '\'); $l.Contains($needle) })
      if ($user.Count) { $why = 'in use by a running process' }
    }
    if (-not $why -and $Apply -and -not (Remove-Tree $prof)) { $why = 'delete failed (in use?)' }
    if ($why) { $profilesKept.Add([pscustomobject]@{ path = $prof; gb = $gb; reason = $why }) }
    else { $profilesRemoved.Add([pscustomobject]@{ path = $prof; gb = $gb; idleHours = [math]::Round($idleH, 1) }) }
  }
}

# 4) package-manager caches (re-downloadable)
if ($Apply -and -not $SkipTemp) {
  if (Get-Command pnpm -ErrorAction SilentlyContinue) { pnpm store prune 2>$null | Out-Null }
  if (Get-Command npm -ErrorAction SilentlyContinue) { npm cache clean --force 2>$null | Out-Null }
}

$freeAfter = Get-FreeGB
# build plain arrays first: a pipeline inside the [pscustomobject]@{} literal throws
# "Argument types do not match" and left the report as null (seen 2026-11-28)
$keptArr = [object[]]($kept.ToArray() | Sort-Object gb -Descending)
$removedArr = [object[]]$removed.ToArray()
$rescuedArr = [object[]]$rescued.ToArray()
$offloadedArr = [object[]]$offloaded.ToArray()
$report = [pscustomobject]@{
  at = $now.ToString('s'); apply = [bool]$Apply; lowSpace = $lowSpace; minAgeHours = $effAgeH
  freeBeforeGB = $freeBefore; freeAfterGB = $freeAfter
  removedGB = [math]::Round((($removed | Measure-Object gb -Sum).Sum) + $tempGB, 1)
  removedCount = $removed.Count; tempGB = [math]::Round($tempGB, 1)
  kept = $keptArr
  removed = $removedArr
  rescuedCount = $rescued.Count; rescueRoot = $RescueRoot
  rescued = $rescuedArr
  offloadedCount = $offloaded.Count; offloadRoot = $OffloadRoot
  offloadedGB = [math]::Round((($offloaded | Measure-Object gb -Sum).Sum), 1)
  offloaded = $offloadedArr
  profilesRemovedCount = $profilesRemoved.Count
  profilesRemovedGB = [math]::Round((($profilesRemoved | Measure-Object gb -Sum).Sum), 1)
  profilesRemoved = [object[]]$profilesRemoved.ToArray()
  profilesKept = [object[]]$profilesKept.ToArray()
}
New-Item -ItemType Directory -Force -Path (Split-Path $ReportPath) | Out-Null
$report | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $ReportPath -Encoding utf8

"C free: $freeBefore GB -> $freeAfter GB  (dirs $($removed.Count) = $([math]::Round((($removed | Measure-Object gb -Sum).Sum),1)) GB, temp $([math]::Round($tempGB,1)) GB, apply=$([bool]$Apply))"
"rescued then removed: $($rescued.Count) copies -> $RescueRoot"
"browser profiles in live sessions: removed $($profilesRemoved.Count) = $([math]::Round((($profilesRemoved | Measure-Object gb -Sum).Sum),1)) GB, kept $($profilesKept.Count)"
"moved to another drive: $($offloaded.Count) folders = $([math]::Round((($offloaded | Measure-Object gb -Sum).Sum),1)) GB -> $OffloadRoot"
"kept (largest first):"
$kept | Sort-Object gb -Descending | Select-Object -First 15 | Format-Table -AutoSize | Out-String -Width 250

# No dialog (2026-12-03): a modal Popup with no timeout kept this task "Running" from 23:04 until a
# person clicked it at 03:56, so runaway-guard could not start the next cleanup, and it stopped the
# person's work. Low space is written to alerts.log, which the AI side reads (claude-health-check);
# a person is never asked to click. -NoPopup is kept only so old callers do not break.
if ($freeAfter -lt $AlertFreeGB) {
  $alerts = Join-Path (Split-Path $ReportPath) 'alerts.log'
  $top = ($kept | Group-Object { ($_.reason -replace '\(.*', '').Trim() } | ForEach-Object { "{0}={1}GB" -f $_.Name, [math]::Round((($_.Group | Measure-Object gb -Sum).Sum), 1) }) -join ', '
  Add-Content -LiteralPath $alerts -Encoding utf8 -Value ("[{0}] disk-janitor LOW C free {1}GB < {2}GB; kept: {3}" -f $now.ToString('s'), $freeAfter, $AlertFreeGB, $top)
}

# Must-see status (2026-12-24): alerts.log was read by nobody while C fell to 2GB. disk-status.json is
# rewritten on every run (also when C is fine) and the UserPromptSubmit hook inject-pc-disk-low.mjs shows it
# to every Claude session on this PC while C is below LowSpaceGB. Still no dialog (see "No dialog" above).
$keptTop = @($kept | Sort-Object gb -Descending | Select-Object -First 5 | ForEach-Object { [pscustomobject]@{ path = $_.path; gb = $_.gb; reason = $_.reason } })
$profKeptTop = @($profilesKept | Sort-Object gb -Descending | Select-Object -First 5)
$status = [pscustomobject]@{
  at = $now.ToString('o'); apply = [bool]$Apply
  freeGB = $freeAfter; lowBelowGB = $LowSpaceGB; low = ($freeAfter -lt $LowSpaceGB)
  removedGB = $report.removedGB; profilesRemovedGB = $report.profilesRemovedGB
  keptTop = [object[]]$keptTop; profilesKeptTop = [object[]]$profKeptTop
  report = $ReportPath
}
New-Item -ItemType Directory -Force -Path (Split-Path $StatusPath) | Out-Null
$status | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $StatusPath -Encoding utf8
