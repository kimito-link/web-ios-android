"""
job-runner.py - execute job files written by an always-on bot that cannot run commands itself (Grok Bot).

Why: Grok Bot (desktop app) can read/write files on this PC but its local shell fails with "Can't find Bash"
(2026-09-16, unresolved). Grok Build CLI does work here. So the bot writes a job file, and this runner
(Task Scheduler, every 10 minutes) executes it through dispatch.py and writes the result next to it.

Job file: <root>/_jobs/inbox/<name>.md   (UTF-8 Markdown; the whole file is the task text)
  Optional first lines (key: value) before a blank line:
    cwd: C:\path\to\work\folder        (default: <root>)
    brain: auto|free|grok|qwen|oc|cf|local|...  (default: auto when verify: is given, else free; see default_job_brain)
    timeout: 3600                      (seconds, default 3600)
    expect: commit|no-commit           (default: commit when the task text says "commit" / "コミット", else no-commit)
    isolate: yes|no                    (default: yes when cwd is a git repo)
    base: origin/main                  (what the isolated worktree starts from; default origin/main)
    verify: npm test                   (pass/fail command run after the brain; required for brain: auto, 2026-11-26)
Result: <root>/_jobs/done/<name>.md   + <name>.result.md   when the job really did its work
        <root>/_jobs/failed/<name>.md + <name>.result.md   otherwise (the "- status:" line says why)
Running marker: <root>/_jobs/running/<name>.md while it executes (so a second runner instance skips it).
Pause marker:   <root>/_jobs/paused.md is written when every brain failed (quota/billing). While it exists the
                runner does nothing, so one outage does not drain the whole inbox into failed/. Delete it to resume.
                Its resume_at: line is the earliest "back in XhYm" / "resets in XhYm" in the dispatch output
                (2026-12-29 #587); only when no such time can be read does it fall back to --pause-hours (6h).

"Did its work" (2026-10-18): the old runner moved every job to done/ whatever happened. 15 jobs (10-24, 2026-10-17)
landed in done/ with no commit at all (opencode auto-rejected paths outside cwd and still exited 0; Grok/Qwen were
out of credit). A job is done only when dispatch exits 0 AND, for a job that expects a commit, a NEW branch appeared.
A branch that already existed and moved means the brain touched someone else's work -> failed.

Isolation (2026-10-18): job 10 ran in the repo's main checkout, which was sitting on another task's branch. The brain
(mistral) committed there, pushed it into that task's open PR, commented and created a label. Now, when cwd is a git
repo, the runner makes a fresh worktree <repo>-wt-job-<name> from origin/main and runs the brain THERE (the brain
never sees the main checkout). dispatch.py blocks git push / gh / deploys for the brain by default.
The worktree is removed afterwards if the brain left nothing in it; otherwise it stays and the result names it.

Usage: python job-runner.py --root "C:\...\ouenmovie"
"""
import argparse, datetime, json, os, re, shutil, socket, subprocess, sys, time, urllib.parse, uuid
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import win_subprocess  # child processes without a black console window (Issue #482)  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
DISPATCH = os.path.join(HERE, "dispatch.py")
ALL_FAILED = "ALL BRAINS FAILED"
VALID_BRAINS = {
    "auto", "codex", "neon", "agy", "grok", "gemini", "groq", "qwen", "oc", "cf",
    "muse", "free", "nvidia", "mistral", "hydrogen", "sakura", "glm", "local", "ollama",
}
LABEL_COLORS = {"queued": "fbca04", "pr": "0e8a16", "failed": "d93f0b"}


def parse_issue_meta(body):
    meta, kept = {}, []
    for ln in (body or "").splitlines():
        m = re.match(r"^(verify|brain|base|timeout):\s*(.*)$", ln.strip(), re.I)
        if m:
            k, v = m.group(1).lower(), m.group(2).strip()
            # Markdown のコード（`…`）で書いた値は囲いを外す。外さないと cmd が「'`python' は認識されていません」で
            # どの頭脳の直しも不合格にしていた（2026-12-29 #587）
            q = re.fullmatch(r"(`+)\s*(.*?)\s*\1", v)
            if q:
                v = q.group(2)
            if v:
                meta[k] = v
            continue
        kept.append(ln)
    cleaned, i = [], 0
    while i < len(kept):
        if kept[i].strip().startswith("```"):
            j = i + 1
            while j < len(kept) and not kept[j].strip().startswith("```"):
                j += 1
            if j < len(kept):
                if any(x.strip() for x in kept[i + 1:j]):
                    cleaned.extend(kept[i:j + 1])
                i = j + 1
                continue
        cleaned.append(kept[i])
        i += 1
    return meta, "\n".join(cleaned).strip()


def repo_of(issue):
    parts = (issue.get("repository_url") or "").rstrip("/").split("/")
    return "/".join(parts[-2:]) if len(parts) >= 2 else ""


def job_name(repo_full, number):
    safe = re.sub(r"[^A-Za-z0-9._-]", "-", "%s-%s" % (repo_full, number))
    return "gh-%s.md" % safe


# Issues carry a verify: line, so they go to auto: free models first, then the flat fees (2026-12-15, AUTO_CHAIN note
# in dispatch.py). Before, every Issue went to neon and the free models stayed idle.
ISSUE_DEFAULT_BRAIN = "auto"


def issue_to_job(issue, repo_dir, default_brain=ISSUE_DEFAULT_BRAIN):
    meta, rest = parse_issue_meta(issue.get("body") or "")
    if not meta.get("verify"):
        return None, "no verify: line in issue body (add 'verify: <pass/fail command>')"
    brain = meta.get("brain") or default_brain
    if not re.fullmatch(r"[a-z]+", brain) or brain not in VALID_BRAINS:
        return None, "invalid brain: %r (allowed: %s)" % (brain, ", ".join(sorted(VALID_BRAINS)))
    repo = repo_of(issue)
    num = issue["number"]
    title = (issue.get("title") or "").strip()
    base = meta.get("base") or "origin/HEAD"
    header = [
        "cwd: %s" % repo_dir,
        "brain: %s" % brain,
        "verify: %s" % meta["verify"],
        "base: %s" % base,
    ]
    if meta.get("timeout"):
        header.append("timeout: %s" % meta["timeout"])
    header += [
        "expect: commit",
        "issue: %s#%s" % (repo, num),
        "publish: draft-pr",
    ]
    body_parts = ["# %s" % title]
    if rest:
        body_parts.append(rest)
    body_parts.append("(GitHub Issue %s#%s)" % (repo, num))
    body_parts.append("作業ブランチ: `git checkout -b agy/issue-%s` で作り、そこに commit して止まる。push しない。" % num)
    text = "\n".join(header) + "\n\n" + "\n\n".join(body_parts) + "\n"
    return job_name(repo, num), text


def worktree_path(top, stem):
    top = os.path.normpath(top)
    parent, name = os.path.split(top)
    return os.path.join(parent, "_worktrees", name, "job-%s" % stem)


def base_branch_name(ref):
    ref = (ref or "").strip()
    for prefix in ("refs/remotes/origin/", "refs/heads/", "origin/"):
        if ref.startswith(prefix):
            return ref[len(prefix):]
    return ref or "main"


def branch_to_publish(new_branches, expected=None):
    """Issue 仕事は名前が決まっている（agy/issue-<n>）ので、その名前が新しくできたかだけを見る。
    2026-12-02 PC 実走: 11分の実行中に別のセッションが同じリポで claude/... を作り、「新しいブランチがちょうど1本」が崩れて
    合格した #270 が失敗扱いになった。本体リポは複数のセッションで共有なので、ほかのブランチが増えるのは普通のこと。"""
    if expected:
        return expected if expected in new_branches else None
    if len(new_branches) == 1 and new_branches[0].startswith("agy/"):
        return new_branches[0]
    return None


def own_refs(heads, prefix="refs/heads/agy/"):
    """Issue 仕事の合否で見るブランチを agy/ に絞る（ほかのセッションの claude/・feat/ が動いても失敗にしない）。"""
    return None if heads is None else {r: sha for r, sha in heads.items() if r.startswith(prefix)}


def expected_branch(meta):
    num = (meta.get("issue") or "").partition("#")[2]
    return "agy/issue-%s" % num if num else None


def done_brain(out):
    """The brain dispatch reports as DONE ("[dispatch] DONE brain=grok model=..."), or ''."""
    m = re.search(r"\[dispatch\] DONE brain=(\S+)(?: model=(\S+))?", out or "")
    return ("%s/%s" % (m.group(1), m.group(2)) if m.group(2) and m.group(2) != "None" else m.group(1)) if m else ""


CROSS_REVIEW = os.path.join(HERE, "cross_review.py")


def cross_review(workdir, branch, base, did_brain, summary, issue, run=None):
    """Have a different AI read the draft before it is pushed (docs/ai-rules/24_CROSS_AI_REVIEW.md).
    2026-12-23 #513: every draft from the bots was red on check-cross-review (no .cross-review/*.json). This PC has the
    reviewer CLIs, so run cross_review.py here, commit its record on the branch, and return the one-line summary.
    The findings' "handled" stays empty on purpose: Claude checks each finding in the code before merging (rule 4).
    Returns (line, error)."""
    run = run or win_subprocess.run
    rc, head = git(workdir, "rev-parse", "--abbrev-ref", "HEAD")
    if rc != 0 or head.strip() != branch:
        return "", "workdir is on %s, not %s: review skipped" % (head.strip(), branch)
    fixed_by = (did_brain or "auto").split("/")[0]
    try:
        r = run([sys.executable, CROSS_REVIEW, "--cwd", workdir, "--base", "origin/%s" % base, "--fixed-by", fixed_by,
                 "--what", summary, "--why", "Issue %s の自動実装（job-runner）" % issue],
                capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=1800)
    except (OSError, subprocess.TimeoutExpired) as e:
        return "", "cross_review.py did not finish: %s" % e
    out = (r.stdout or "") + (r.stderr or "")
    line = next((l.strip() for l in out.splitlines() if l.strip().startswith("別AIレビュー:")), "")
    if r.returncode != 0 or not line:
        return "", "cross_review.py failed (rc=%s): %s" % (r.returncode, out.strip()[-300:])
    git(workdir, "add", ".cross-review")
    rc_c, c_out = git(workdir, "commit", "-m", "chore: 別AIレビューの記録（cross_review.py・job-runner）")
    if rc_c != 0:
        return "", "could not commit the review record: %s" % c_out.strip()[-300:]
    return line, None


def pr_request(meta, branch, base, summary, did_brain="", host="", files=None, review_line=""):
    repo, _, num = (meta.get("issue") or "").partition("#")
    # 2026-12-16 #468: the body said "Antigravity" whoever did the work, and had no 実地: line, so every draft from this
    # path was red on check-real-verification until Claude rewrote it. The runner did run the verify command on a real
    # PC after the brain finished: say that, with the files it changed. Claude still inspects the diff before merging.
    files = list(files or [])
    body_lines = [
        "担当AI: %s（job-runner の %s）" % (did_brain or meta.get("brain") or "auto", "dispatch" if did_brain else "auto"),
        "目的: %s" % summary,
        "状態: 確認待ち（合否のコマンドは通過）",
        "次にすること: Claude が差分を検品してマージ",
        "",
        "Closes #%s" % num,
        "合否のコマンド: `%s`" % (meta.get("verify") or ""),
        "job-runner.py が自動で作った下書きです。",
    ]
    if meta.get("verify") and files:
        body_lines.append("")
        body_lines.append("実地: %s の PC で job-runner が頭脳の作業後に `%s` を走らせた → 終了コード0で通過（変えたファイル: %s）"
                          % (host or socket.gethostname(), meta["verify"], "・".join(files[:6]) + (" ほか" if len(files) > 6 else "")))
    if review_line:
        body_lines.append(review_line + "（指摘は Claude がコードで確かめ、.cross-review の handled に「直した／見送り」を書いてからマージ）")
    return {
        "repo": repo,
        "title": "[%s] %s" % ((did_brain or "job-runner").split("/")[0], summary),
        "head": branch,
        "base": base,
        "body": "\n".join(body_lines),
        "draft": True,
    }


def pause_expired(mtime, now, hours):
    return (now - mtime) > hours * 3600


# ---- Pause resume time (2026-12-29 #587) ----
# dispatch prints a brain's return as "back in 4h21m" (Codex) / "resets in 96h00m" (agy). The old runner
# ignored those and always waited a fixed 6h from paused.md's mtime, so a brain back in 1h still idled the
# queue for 6h. Take the earliest readable wait; only fall back to the fixed hours when none can be read.
# 2026-12-29 PR 594 のレビュー（neon）で直した3点:
#  - 読むのは dispatch 自身の行（"[dispatch] …"）だけ。頭脳の出力の "fallback in 5m" などを拾わない。
#  - 単位は h / m のあとに英字が続かないものだけ（"50ms"・"3 months" を分と読まない）。"retry in"（grok の残高切れ）も読む。
#  - 上限は --pause-hours。読めた時刻がそれより先でも、そこで一度起きて試す（agy の "resets in 96h00m" だけ読めて、
#    使える頭脳があるのに何日も止まる・hook の写しの更新まで止まるのを防ぐ）。早く起きても全滅ならまた止まるだけで、お金はかからない。
BACK_IN_RE = re.compile(r"\b(?:back|resets?|retry)\s+in\s+(?:(\d+)\s*h(?![a-z]))?\s*(?:(\d+)\s*m(?![a-z]))?", re.I)


def earliest_back_in_seconds(text):
    """Smallest "back in/resets in/retry in XhYm" wait on the [dispatch] lines, in seconds; None when nothing readable."""
    waits = []
    for line in (text or "").splitlines():
        if not line.lstrip().startswith("[dispatch]"):
            continue
        for m in BACK_IN_RE.finditer(line):
            if m.group(1) is None and m.group(2) is None:
                continue
            waits.append(int(m.group(1) or 0) * 3600 + int(m.group(2) or 0) * 60)
    return min(waits) if waits else None


def pause_resume_at(text, now, fallback_hours=6):
    """When to resume after every brain failed: now + earliest readable wait, never later than now + fallback_hours."""
    cap = fallback_hours * 3600
    wait = earliest_back_in_seconds(text)
    return now + (min(wait, cap) if wait is not None else cap)


def paused_file_resume_at(text, mtime, fallback_hours=6):
    """Resume epoch stored in paused.md (`resume_at: <epoch>`), never later than mtime + fallback_hours
    (a broken huge value would otherwise stop the runner for good and overflow time.localtime on Windows)."""
    cap = mtime + fallback_hours * 3600
    m = re.search(r"^resume_at:\s*(\d+(?:\.\d+)?)\s*$", text or "", re.M)
    if m:
        try:
            return min(float(m.group(1)), cap)
        except ValueError:
            pass
    return cap


# ---- Stale "running" markers (2026-12-16) ----
# line-bot's runner did nothing from 11/16 to 12/16: running/ held a folder "_probe" (3 source files, synced in by Resilio
# on 11/16) and the old check "running/ is not empty -> another job is running" skipped every 10 minutes (4,623 times),
# leaving 17 jobs in inbox. Only a <name>.md the runner itself moved there counts, and only while it can still be alive:
# subprocess.run is killed at timeout+120s, so a marker older than timeout+RUNNING_GRACE has no live job behind it.
RUNNING_GRACE = 900


def running_state(entries, now):
    """entries: [(name, mtime, text)]. -> (active_names, stale_names, ignored_names). Pure."""
    active, stale, ignored = [], [], []
    for name, mtime, text in entries:
        if not name.endswith(".md"):
            ignored.append(name)
            continue
        meta, _ = parse_job(text or "")
        try:
            limit = int(meta.get("timeout") or 3600) + 120 + RUNNING_GRACE
        except ValueError:
            limit = 3600 + 120 + RUNNING_GRACE
        (stale if now - mtime > limit else active).append(name)
    return active, stale, ignored


# ---- A reboot must not strand a job (2026-12-29) ----
# 会社PCが重くなり再起動した（12/29 20:30 JST、web-health-check-app #439 の作業中）。running/ の印は残り、
# 次の回からは「another job is running」で timeout+15分（約75分）止まり、そのあと failed/ に移るだけで
# Issue は agy-queued のまま誰も取り直さなかった。印に PC の起動時刻を書き、起動時刻が変わっていたら
# その場で inbox/ に戻す（この PC が札で勝った仕事なので、そのままやり直す）。やり直しは1回だけ。
BOOT_KEY = "runner-boot"
REQUEUED_KEY = "reboot-requeued"
BOOT_TOLERANCE_SEC = 120


def boot_time():
    """この PC が起動した時刻（epoch 秒）。分からなければ None。"""
    try:
        if os.name == "nt":
            import ctypes
            ticks = ctypes.windll.kernel32.GetTickCount64
            ticks.restype = ctypes.c_ulonglong
            return int(time.time() - ticks() / 1000.0)
        with open("/proc/uptime", encoding="ascii") as f:
            return int(time.time() - float(f.read().split()[0]))
    except Exception:
        return None


def mark_boot(text, boot):
    """running/ の印の先頭に起動時刻を書く（既にあれば書き換える）。"""
    if boot is None:
        return text
    meta, _ = parse_job(text)
    head, sep, rest = text.partition("\n\n")
    if meta:
        lines = [ln for ln in head.splitlines() if not ln.lower().startswith(BOOT_KEY + ":")]
        return "%s: %d\n%s%s%s" % (BOOT_KEY, boot, "\n".join(lines), sep, rest)
    return "%s: %d\n\n%s" % (BOOT_KEY, boot, text)


def started_before_reboot(text, boot):
    """印の起動時刻が今の起動時刻と違う（＝実行していた PC はもう再起動した）か。"""
    if boot is None:
        return False
    meta, _ = parse_job(text or "")
    try:
        return abs(int(meta.get(BOOT_KEY, "")) - boot) > BOOT_TOLERANCE_SEC
    except ValueError:
        return False


def requeue_text(text):
    """inbox/ に戻すときの本文: 起動時刻を外し、やり直し済みの印を付ける。"""
    head, sep, rest = text.partition("\n\n")
    lines = [ln for ln in head.splitlines() if not ln.lower().startswith(BOOT_KEY + ":")]
    lines.append("%s: 1" % REQUEUED_KEY)
    return "\n".join(lines) + "\n\n" + rest


def scan_running(running, failed, now=None, boot=None, inbox=None):
    """Move stale markers to failed/ with a result note; return the names of jobs really running.
    boot と inbox を渡すと、再起動の前から残っていた印を inbox/ に戻す（1回だけ。2回目は failed/）。"""
    now = time.time() if now is None else now
    if inbox is not None:
        for n in sorted(os.listdir(running)):
            p = os.path.join(running, n)
            if not (n.endswith(".md") and os.path.isfile(p)):
                continue
            try:
                text = open(p, encoding="utf-8", errors="replace").read()
            except OSError:
                continue
            if not started_before_reboot(text, boot):
                continue
            meta, _ = parse_job(text)
            if meta.get(REQUEUED_KEY):
                shutil.move(p, os.path.join(failed, n))
                open(os.path.join(failed, n[:-3] + ".result.md"), "w", encoding="utf-8").write(
                    "# result: %s\n\n- status: failed (the PC rebooted during this job twice; moved on %s)\n"
                    % (n, time.strftime("%Y-%m-%d %H:%M")))
                print("job cut by a reboot again; moved to failed/: %s" % n)
                continue
            with open(os.path.join(inbox, n), "w", encoding="utf-8", newline="\n") as f:
                f.write(requeue_text(text))
            os.remove(p)
            print("job cut by a reboot; put back in inbox/ to run again: %s" % n)
    entries = []
    for n in os.listdir(running):
        p = os.path.join(running, n)
        text = ""
        if n.endswith(".md") and os.path.isfile(p):
            try:
                text = open(p, encoding="utf-8", errors="replace").read()
            except OSError:
                pass
        try:
            entries.append((n, os.path.getmtime(p), text))
        except OSError:
            continue
    active, stale, ignored = running_state(entries, now)
    for n in stale:
        shutil.move(os.path.join(running, n), os.path.join(failed, n))
        open(os.path.join(failed, n[:-3] + ".result.md"), "w", encoding="utf-8").write(
            "# result: %s\n\n- status: failed (stale running marker: no job can still be alive after its timeout; "
            "moved by the next runner on %s)\n" % (n, time.strftime("%Y-%m-%d %H:%M")))
        print("stale running marker moved to failed/: %s" % n)
    if ignored:
        print("ignoring non-job entries in running/: %s" % ", ".join(sorted(ignored)))
    return active


# ---- Keep the free-model ranking fresh (2026-12-15) ----
# dispatch --brain free (first in auto) reads ~/.ai-runs/free-models.json, written by probe-free-models.py. The probe was
# never put on a schedule: on 12/15 the file was from a single run on 12/14, and past 7 days dispatch falls back to a fixed
# list while free models come and go every week. The job runners already run every 10 minutes on the PC, so an idle runner
# starts the probe (detached, no window) when the ranking is older than a day. A lock file keeps it to one probe at a time.
FREE_RANK_FILE = os.path.join(os.path.expanduser("~"), ".ai-runs", "free-models.json")
FREE_RANK_REFRESH_SEC = 24 * 3600
FREE_PROBE_LOCK_SEC = 3 * 3600  # a probe of ~30 models takes 15-60 min; an older lock is a crashed probe
PROBE = os.path.join(HERE, "probe-free-models.py")


def free_rank_age(path=None, now=None):
    """Seconds since the ranking was measured (its "at"), or None when there is none / it cannot be read."""
    try:
        with open(path or FREE_RANK_FILE, encoding="utf-8") as fh:
            at = datetime.datetime.fromisoformat(json.load(fh)["at"].replace("Z", "+00:00"))
        return (now or datetime.datetime.now(datetime.timezone.utc)) - at
    except Exception:
        return None


def free_rank_needs_refresh(path=None, lock=None, now=None):
    now = now or datetime.datetime.now(datetime.timezone.utc)
    age = free_rank_age(path, now)
    if age is not None and age.total_seconds() < FREE_RANK_REFRESH_SEC:
        return False
    lock = lock or (path or FREE_RANK_FILE) + ".lock"
    try:
        if now.timestamp() - os.path.getmtime(lock) < FREE_PROBE_LOCK_SEC:
            return False  # a probe is running
    except OSError:
        pass
    return True


def start_free_probe(path=None, popen=None):
    """Start probe-free-models.py in the background when the ranking is stale. Returns True when started."""
    path = path or FREE_RANK_FILE
    if not os.path.exists(PROBE) or not free_rank_needs_refresh(path):
        return False
    os.makedirs(os.path.dirname(path), exist_ok=True)
    lock = path + ".lock"
    with open(lock, "w", encoding="utf-8") as fh:
        fh.write(time.strftime("%Y-%m-%d %H:%M:%S"))
    log = open(path[:-5] + "-probe.log", "w", encoding="utf-8")
    flags = 0x00000008 | 0x08000000 if os.name == "nt" else 0  # DETACHED_PROCESS | CREATE_NO_WINDOW: no black window
    # the probe removes nothing; the lock simply ages out (FREE_PROBE_LOCK_SEC) or the fresh file makes it irrelevant
    (popen or subprocess.Popen)([sys.executable, PROBE], stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                creationflags=flags, close_fds=True)
    return True


# ---- See a spent balance come back (2026-12-16) ----
# りんく 12/16「grokbotみると１％しかつかわれてないですよ」: Grok Build's quota had come back after the 402s of 12/09, but nothing
# tried grok again, so auto and the status page kept treating it as spent. An idle runner starts `dispatch.py --probe-spent`
# (detached) when a brain-cooldown-*.json is due for a try; dispatch runs one tiny job per due brain and clears the record
# on a pass. Same shape as the free-model probe: one at a time (lock), no new scheduled task.
DISPATCH = os.path.join(HERE, "dispatch.py")
SPENT_PROBE_LOCK_SEC = 3600


def spent_probe_due(dispatch_mod=None, now=None):
    if dispatch_mod is None:
        sys.path.insert(0, HERE)
        import dispatch as dispatch_mod  # noqa: E402
    now = now or time.time()
    return [b for b, rec in dispatch_mod.billing_records().items() if dispatch_mod.billing_probe_due(rec, now)]


def start_spent_probe(popen=None, due=None, lock=None, now=None):
    """Start dispatch.py --probe-spent in the background when a spent brain is due for a try. Returns the brains."""
    now = now or time.time()
    try:
        due = spent_probe_due() if due is None else due
    except Exception:
        return []
    if not due or not os.path.exists(DISPATCH):
        return []
    lock = lock or os.path.join(os.path.dirname(FREE_RANK_FILE), "spent-probe.lock")
    try:
        if now - os.path.getmtime(lock) < SPENT_PROBE_LOCK_SEC:
            return []
    except OSError:
        pass
    os.makedirs(os.path.dirname(lock), exist_ok=True)
    with open(lock, "w", encoding="utf-8") as fh:
        fh.write(time.strftime("%Y-%m-%d %H:%M:%S"))
    log = open(lock[:-5] + ".log", "w", encoding="utf-8")
    flags = 0x00000008 | 0x08000000 if os.name == "nt" else 0  # DETACHED_PROCESS | CREATE_NO_WINDOW
    (popen or subprocess.Popen)([sys.executable, DISPATCH, "--probe-spent"], stdout=log, stderr=subprocess.STDOUT,
                                stdin=subprocess.DEVNULL, creationflags=flags, close_fds=True)
    return due


# ---- Keep this runner's own checkout alive (2026-12-15) ----
# PC 12/15: the agy-issue-runner task (every 30 min) cd's into github\_worktrees\web-ios-android\agy-runner, and that
# folder was gone, so every run since 12/03 ended before writing a log (result 1) and no Issue was picked up for 12 days.
# templates/pc-janitor/disk-janitor.ps1 removes worktrees under _worktrees that look idle; a runner's checkout is idle
# whenever there is no work. The runner now marks its checkout with KEEP_MARKER, which the janitor never removes.
KEEP_MARKER = ".keep-worktree"


def mark_checkout_kept(here=None):
    top = os.path.abspath(os.path.join(here or HERE, "..", "..", ".."))
    path = os.path.join(top, KEEP_MARKER)
    try:
        if not os.path.exists(path):
            with open(path, "w", encoding="utf-8") as fh:
                fh.write("used by job-runner.py (scheduled task); disk-janitor keeps this folder\n")
        return True
    except OSError:
        return False


# ---- Keep the hooks mirror on origin/main (2026-12-24, #452) ----
# The relay reads hooks from a detached worktree when web-ios-android-relay.json says {"mirror": true}.
# That worktree (github/_worktrees/web-ios-android/main-latest) is created by install.mjs --main-mirror.
# The relay itself refreshes it once a day, in the background, so a hook is not made to wait. An idle
# runner already wakes every 10 minutes, so the same "no jobs" moment also brings the mirror onto
# origin/main once an hour. A missing file, mirror:false, or a root that is not a checkout does nothing
# (fail-open: the relay then falls back to its older search order).
HOOKS_MIRROR_REFRESH_SEC = 3600
HOOKS_MIRROR_STAMP = "web-ios-android-relay.job-fetched"


def default_relay_json_path():
    base = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(os.path.expanduser("~"), ".claude")
    return os.path.join(base, "hooks", "web-ios-android-relay.json")


def hooks_mirror_record(path):
    """Absolute root from relay.json when it is a mirror, else None (missing, broken, or not a mirror)."""
    try:
        with open(path, encoding="utf-8-sig") as fh:
            side = json.load(fh)
    except (OSError, ValueError, TypeError):
        return None
    if not isinstance(side, dict) or side.get("mirror") is not True:
        return None
    root = side.get("root")
    if not isinstance(root, str) or not root.strip():
        return None
    return root


def hooks_mirror_stamp(path):
    return os.path.join(os.path.dirname(os.path.abspath(path)), HOOKS_MIRROR_STAMP)


def hooks_mirror_due(path, now=None):
    """True when relay.json names a mirror checkout that has not been refreshed within the last hour."""
    root = hooks_mirror_record(path)
    if not root:
        return False
    gitmeta = os.path.join(root, ".git")
    if not (os.path.isdir(gitmeta) or os.path.isfile(gitmeta)):
        return False
    now = time.time() if now is None else now
    try:
        if now - os.path.getmtime(hooks_mirror_stamp(path)) < HOOKS_MIRROR_REFRESH_SEC:
            return False
    except OSError:
        pass
    return True


def refresh_hooks_mirror(path=None, now=None, git_run=None):
    """If relay.json is a mirror and the last refresh is older than an hour, run
    `git -C <root> fetch origin main` and `git -C <root> checkout --detach origin/main`.
    Returns True only when both commands succeeded. A missing or broken root does nothing."""
    path = path or default_relay_json_path()
    if not hooks_mirror_due(path, now=now):
        return False
    root = hooks_mirror_record(path)
    run = git_run or (lambda cwd, *args: git(cwd, *args, timeout=180)[0] == 0)
    try:
        fetch_ok = bool(run(root, "fetch", "origin", "main"))
        checkout_ok = bool(run(root, "checkout", "--detach", "origin/main"))
    except Exception:
        return False
    if not (fetch_ok and checkout_ok):
        return False
    stamp = hooks_mirror_stamp(path)
    try:
        parent = os.path.dirname(stamp)
        if parent:
            os.makedirs(parent, exist_ok=True)
        with open(stamp, "w", encoding="utf-8") as fh:
            fh.write(time.strftime("%Y-%m-%d %H:%M:%S") + "\n")
        if now is not None:
            os.utime(stamp, (now, now))
    except OSError:
        pass
    return True


def default_job_brain(meta):
    """Brain for a job file that names none. 2026-12-15 PC logs: the old default "grok" sent 72 runs (12/01-12/15) to a
    Grok Build balance that answered 402, while 21 free models were passing the probe. A job with verify: goes to auto
    (free first, then the flat fees; auto needs verify), one without goes to free (no money and no rinku share spent)."""
    return "auto" if meta.get("verify") else "free"


def parse_job(text):
    meta, body = {}, text
    head, _, rest = text.partition("\n\n")
    if all(":" in ln for ln in head.strip().splitlines()) and head.strip():
        for ln in head.strip().splitlines():
            k, _, v = ln.partition(":")
            meta[k.strip().lower()] = v.strip()
        body = rest
    return meta, body.strip()


def expects_commit(meta, task):
    exp = (meta.get("expect") or "").lower()
    if exp in ("commit", "no-commit"):
        return exp == "commit"
    # ジョブ10は「コミットは feat/... にだけする」と日本語だけで書いていて、英語の commit しか見ない判定をすり抜けた。
    return re.search(r"commit|コミット", task, re.I) is not None


def git(cwd, *args, timeout=120):
    try:
        r = win_subprocess.run(["git", "-C", cwd, *args], capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=timeout)
    except (OSError, subprocess.TimeoutExpired) as e:
        return 1, str(e)
    return r.returncode, (r.stdout or "") + (r.stderr or "")


def branch_heads(cwd):
    """{refname: sha} of local branches of the repo at cwd, or None when cwd is not a git repo."""
    rc, out = git(cwd, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", timeout=60)
    if rc != 0:
        return None
    return dict(ln.split(" ", 1) for ln in out.splitlines() if " " in ln)


def branch_changes(before, after):
    """(new_branches, moved_existing_branches) as short names."""
    if before is None or after is None:
        return [], []
    short = lambda r: r.replace("refs/heads/", "")
    new = sorted(short(r) for r in after if r not in before)
    moved = sorted(short(r) for r, sha in after.items() if r in before and before[r] != sha)
    return new, moved


def drop_unmoved_new(before, after, base_sha):
    """runner が先に作った枝が、頭脳の作業後も base のまま（commit 無し）なら「新しい枝」に数えない。"""
    if not after or not base_sha or before is None:
        return after
    return {r: sha for r, sha in after.items() if r in before or sha != base_sha}


def classify(rc, out, needs_commit, before, after):
    """Returns (ok, reason). Pure so it can be tested without running a brain."""
    if ALL_FAILED in out:
        return False, "all brains failed (quota / billing / auth) - see dispatch output"
    new, moved = branch_changes(before, after)
    if moved:
        return False, "touched branches that existed before the job: " + ", ".join(moved)
    if rc == 3:
        return False, "dispatch kept this job for Claude (no machine can judge it, or no 'verify:' line) - see dispatch output"
    if rc != 0:
        return False, "dispatch exit %s" % rc
    if needs_commit:
        if before is None or after is None:
            return False, "job expects a commit but cwd is not a git repo (set 'expect: no-commit' if that is intended)"
        if not new:
            return False, "job expects a commit but no new branch was created"
        return True, "commit on " + ", ".join(new)
    return True, "dispatch exit 0 (no commit expected)"


def make_worktree(cwd, name, base, branch=None):
    """Fresh worktree <parent>/_worktrees/<repo>/job-<stem> from base. Returns (path, error).
    branch: Issue 仕事の決まった名前（agy/issue-<n>）。2026-12-24 ノートPC: #452・#482 は無料の頭脳が verify を通したのに
    `git checkout -b` を打たず detached のまま終わり、dispatch が「work branch でないので commit しない」で捨てた。
    頭脳に枝を作らせる前提をやめ、runner が先にその名前で worktree を作る（既にあれば従来どおり detached）。"""
    rc, top = git(cwd, "rev-parse", "--show-toplevel")
    if rc != 0:
        return None, "not a git repo"
    top = os.path.normpath(top.strip().splitlines()[-1])
    stem = re.sub(r"[^A-Za-z0-9._-]", "-", name[:-3])
    path = worktree_path(top, stem)
    if os.path.exists(path):
        return None, "worktree folder already exists: %s (remove it or rename the job)" % path
    os.makedirs(os.path.dirname(path), exist_ok=True)
    git(cwd, "fetch", "-q", "origin", timeout=300)
    if branch and git(cwd, "rev-parse", "-q", "--verify", "refs/heads/" + branch)[0] != 0:
        rc, out = git(cwd, "worktree", "add", "-b", branch, path, base, timeout=300)
    else:
        rc, out = git(cwd, "worktree", "add", "--detach", path, base, timeout=300)
    if rc != 0:
        return None, "git worktree add failed: %s" % out.strip()[-300:]
    copy_context_docs(top, path)
    return path, None


def before_is_repo(cwd):
    return git(cwd, "rev-parse", "--git-dir")[0] == 0


def retire_stale_attempt(cwd, name, branch, stamp=None):
    """前回の挑戦で残った agy/issue-<n> の枝と job- worktree を、消さずに脇へ退ける。Returns 退けたものの説明（無ければ []）。
    なぜ: 2026-12-24 #474。1回目が失敗して作業途中の worktree と枝が残り（中身があるので drop_worktree_if_empty が残す）、
    2回目は「既にある枝を動かした」で失敗した。退け先は agy-old/（own_refs が見る agy/ の外）なので次の判定に混ざらない。
    origin に同じ枝がある（PR に出した）ときは触らない。"""
    stamp = stamp or time.strftime("%Y%m%d-%H%M%S")
    done = []
    rc, top = git(cwd, "rev-parse", "--show-toplevel")
    if rc != 0:
        return done
    top = os.path.normpath(top.strip().splitlines()[-1])
    path = worktree_path(top, re.sub(r"[^A-Za-z0-9._-]", "-", name[:-3]))
    if os.path.exists(path):
        old = "%s-old-%s" % (path, stamp)
        if git(cwd, "worktree", "move", path, old)[0] == 0 or (not os.path.exists(os.path.join(path, ".git")) and not os.rename(path, old)):
            done.append("worktree -> %s" % old)
    if branch and git(cwd, "rev-parse", "-q", "--verify", "refs/heads/" + branch)[0] == 0 \
            and git(cwd, "rev-parse", "-q", "--verify", "refs/remotes/origin/" + branch)[0] != 0:
        new = "agy-old/%s-%s" % (branch.split("/", 1)[-1], stamp)
        if git(cwd, "branch", "-m", branch, new)[0] == 0:
            done.append("branch %s -> %s" % (branch, new))
    return done


def brains_to_try(brain, allowed, verified=False):
    """この PC で順に試す頭脳。free が全滅したら、許されていれば codex（verify: のある仕事だけ）、次に local
    （Ollama。DISPATCH_OLLAMA_URL で会社PCの GPU を借りる）。
    2026-12-25 ノートPC: 無料モデルだけで落ちた仕事を会社PCに回すと、そちらは grok から順に試して1時間止まった（#474）。
    会社PCの GPU（qwen4:35b-a3b）は Tailscale 越しにノートPCから届き、たいてい空いている。
    2026-12-29 ノートPC: Codex（ChatGPT の定額、週1%しか使っていなかった）がこの PC で動くのに、auto は free に
    読み替えられて Codex まで届かなかった。AUTO_CHAIN と同じく free の次に codex。合否を機械が決められる仕事だけ。"""
    allowed = allowed or ()
    seq = [brain]
    if brain == "free":
        if verified and "codex" in allowed:
            seq.append("codex")
        if "local" in allowed:
            seq.append("local")
    return seq


def fallback_flags(brain, attempt):
    """後詰めで回す頭脳に dispatch へ足す引数。codex は機械の後詰めなので、りんくの手作業用の残り
    （auto のしきい値より上）には手を付けない（--keep-rinku-share）。1番目に名指しされた codex はそのまま。"""
    return ["--keep-rinku-share"] if attempt and brain == "codex" else []


CONTEXT_DIR = ".job-context"


def copy_context_docs(main_checkout, worktree):
    """本体チェックアウトの _docs/ を、作業場所の .job-context/_docs/ に読むだけの写しとして置く。
    なぜ: 2026-10-18、ジョブ10〜24が「必読」とする設計書が origin/main に無く（別作業の PR と本体の未コミット変更にだけ
    あった）、origin/main から作った作業場所では読めなかった。写しは git の除外設定に入れ、コミットに混ざらないようにする。"""
    src = os.path.join(main_checkout, "_docs")
    if not os.path.isdir(src):
        return
    shutil.copytree(src, os.path.join(worktree, CONTEXT_DIR, "_docs"), dirs_exist_ok=True)
    rc, common = git(worktree, "rev-parse", "--git-common-dir")
    if rc != 0:
        return
    common = common.strip().splitlines()[-1]
    if not os.path.isabs(common):
        common = os.path.join(worktree, common)
    exclude = os.path.join(common, "info", "exclude")
    os.makedirs(os.path.dirname(exclude), exist_ok=True)
    lines = open(exclude, encoding="utf-8").read().splitlines() if os.path.exists(exclude) else []
    if "/%s/" % CONTEXT_DIR not in lines:
        open(exclude, "a", encoding="utf-8").write("\n/%s/\n" % CONTEXT_DIR)


def drop_worktree_if_empty(cwd, path, base_sha):
    """Remove the job worktree when the brain left no commit and no file change in it."""
    rc, status = git(path, "status", "--porcelain")
    rc2, head = git(path, "rev-parse", "HEAD")
    if rc == 0 and rc2 == 0 and not status.strip() and head.strip() == base_sha:
        branch = git(path, "symbolic-ref", "-q", "--short", "HEAD")[1].strip()
        shutil.rmtree(os.path.join(path, CONTEXT_DIR), ignore_errors=True)
        git(cwd, "worktree", "remove", path)
        if branch.startswith("agy/"):  # runner が作った空の枝も消す（次の挑戦で同じ名前を作れるように）
            git(cwd, "branch", "-D", branch)
        return True
    return False


def gh_api(*args, timeout=60):
    try:
        r = win_subprocess.run(["gh", "api", *args], capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=timeout)
    except (OSError, subprocess.TimeoutExpired) as e:
        return 1, "", str(e)
    return r.returncode, r.stdout or "", r.stderr or ""


def gh_comment(repo, num, body):
    return gh_api("-X", "POST", "repos/%s/issues/%s/comments" % (repo, num), "-f", "body=%s" % body)


def gh_ensure_label(repo, label):
    suffix = label.rsplit("-", 1)[-1]
    color = LABEL_COLORS.get(suffix, "ededed")
    gh_api("-X", "POST", "repos/%s/labels" % repo, "-f", "name=%s" % label, "-f", "color=%s" % color)


def gh_swap_label(repo, num, remove_label, add_label):
    if add_label:
        gh_ensure_label(repo, add_label)
        gh_api("-X", "POST", "repos/%s/issues/%s/labels" % (repo, num), "-f", "labels[]=%s" % add_label)
    if remove_label:
        enc = urllib.parse.quote(remove_label, safe="")
        gh_api("-X", "DELETE", "repos/%s/issues/%s/labels/%s" % (repo, num, enc))


TRUSTED_ASSOCIATIONS = ("OWNER", "MEMBER", "COLLABORATOR")


def trusted_issue(issue):
    """verify: 行はこの PC でコマンドとして走る。公開リポでは誰でも Issue を立てられ、作者は後から本文を書き換えられる。
    ラベルを付けられるのはメンバーだけでも、作者が外の人なら付いた後に verify: を差し替えられる。だから作者がメンバーの Issue だけ拾う。"""
    return (issue.get("author_association") or "").upper() in TRUSTED_ASSOCIATIONS


def find_repo_dir(github_root, repo_name):
    candidates = [repo_name, repo_name.replace("-", "")]
    if repo_name.startswith("kimito-link-"):
        stripped = repo_name[len("kimito-link-"):]
        candidates.extend([stripped, stripped.replace("-", "")])
    for cand in candidates:
        if not cand:
            continue
        p = os.path.join(github_root, cand)
        if os.path.isdir(p):
            return p
    return None


# 2台（会社PC・レッツノート）で同じ Issue を取り合わないための札（2026-12-10 りんく「レッツノートの環境資源も有効活用」）。
# ラベルの付け替えは早い者勝ちにならない（2台が同時に読むと両方が取る）。そこで Issue にコメントで札を出し、
# 直近 CLAIM_WINDOW_SEC 秒のうち一番早い札の PC だけが取る（GitHub がコメントに付ける順番と時刻は1つに決まる）。
# 窓を切るのは、失敗して付け直された Issue の古い札が永遠に勝たないようにするため。
CLAIM_PREFIX = "job-runner claim:"
CLAIM_WINDOW_SEC = 600


def claim_winner(comments, now, window=CLAIM_WINDOW_SEC):
    """札のコメント一覧（API の形）から、窓の中で一番早い札の id 文字列を返す。無ければ None。"""
    best = None
    for c in comments or []:
        body = (c.get("body") or "").strip()
        if not body.startswith(CLAIM_PREFIX):
            continue
        try:
            at = datetime.datetime.fromisoformat((c.get("created_at") or "").replace("Z", "+00:00")).timestamp()
        except ValueError:
            continue
        if now - at > window:
            continue
        m = re.search(r"id=(\S+)", body)
        key = (at, int(c.get("id") or 0))
        if m and (best is None or key < best[0]):
            best = (key, m.group(1))
    return best[1] if best else None


def claim_issue(repo, num, host, now=None):
    """札を出して読み直し、自分が一番早ければ True。負けたら自分の札は消す（Issue を散らかさない）。"""
    me = uuid.uuid4().hex[:12]
    rc, out, _ = gh_comment(repo, num, "%s host=%s id=%s" % (CLAIM_PREFIX, host, me))
    if rc != 0:
        return False
    try:
        mine = json.loads(out).get("id")
    except ValueError:
        mine = None
    rc, out, _ = gh_api("-X", "GET", "repos/%s/issues/%s/comments" % (repo, num), "-f", "per_page=100")
    try:
        comments = json.loads(out) if rc == 0 else []
    except ValueError:
        comments = []
    won = claim_winner(comments, now or time.time()) == me
    if not won and mine:
        gh_api("-X", "DELETE", "repos/%s/issues/comments/%s" % (repo, mine))
    return won


def runnable_here(brain, allowed):
    """この PC で回せる頭脳か。allowed が空なら全部（会社PC）。レッツノートは鍵の要らない頭脳だけを渡す。"""
    # auto starts with the keyless free models, so a PC that runs "free" can take auto work too
    return not allowed or brain in allowed or (brain == "auto" and "free" in allowed)


# ---- A PC that runs only some brains hands a failed Issue back (2026-12-16) ----
# #464: the notebook (--brains free,muse, polls every 10 min) claimed the Issue before the office PC (every 30 min, all
# brains), ran auto there (grok/codex/... are not set up on it) and marked it agy-failed: one restricted PC turned the
# whole Issue path into "free only, then failed". A restricted PC now runs the brains it has, and when they fail it puts
# the label back and remembers it tried, so the PC with every brain takes it next.
def run_brain_here(brain, allowed):
    """The brain this PC actually runs for a job. auto on a PC limited to free(,muse) runs free."""
    if allowed and brain == "auto" and "auto" not in allowed and "free" in allowed:
        return "free"
    return brain


def tried_key(repo_full, num):
    return re.sub(r"[^A-Za-z0-9._-]", "-", "%s-%s" % (repo_full, num))


def dispatch_summary(out, limit=15):
    """The [dispatch] lines (which brain, why it was skipped or failed) for the Issue comment."""
    lines = [ln.strip() for ln in (out or "").splitlines() if ln.strip().startswith("[dispatch]")]
    return "\n".join(lines[-limit:])


# ---- 枠を集めるリポ（2026-12-29 りんく「リソースを全部健康診断にまわしたい」「ノートPCのリソースも」） ----
# 両PCの job-runner が Issue を取る順番だけを変える。ほかのリポの Issue は消さず・ラベルも変えず、集める先の
# 仕事が無いときにいつもどおり取る。急ぎのラベル（公開中のサイトが止まっている等）はどのリポでも一番先。
# 戻すときは job-focus.json の focus_repos を空にするだけ（コードは触らない）。
FOCUS_FILE = os.path.join(HERE, "job-focus.json")


def load_focus(path=None):
    """{"focus_repos": [...], "urgent_labels": [...]} を読む。無い・壊れているときは空（今までどおりの順）。"""
    try:
        with open(path or FOCUS_FILE, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return {"focus_repos": [], "urgent_labels": []}
    return {
        "focus_repos": [r.lower() for r in data.get("focus_repos") or [] if isinstance(r, str)],
        "urgent_labels": [l.lower() for l in data.get("urgent_labels") or [] if isinstance(l, str)],
    }


def order_issues(items, focus):
    """急ぎのラベル → 集める先のリポ → そのほか、の順に並べる（同じ段の中は検索の順のまま）。"""
    repos = focus.get("focus_repos") or []
    urgent = set(focus.get("urgent_labels") or [])

    def rank(issue):
        labels = {(l.get("name") or "").lower() for l in issue.get("labels") or [] if isinstance(l, dict)}
        if labels & urgent:
            return 0
        return 1 if repo_of(issue).lower() in repos else 2

    return sorted(items, key=rank)


def intake_issues(label, github_root, inbox, host=None, allowed=None, limit=1, tried_dir=None):
    """Issue を取り込む。2台で分けるため、1回に取るのは limit 件（既定1）で、札を出して勝ったものだけ。
    この PC に無いリポ・この PC で回せない頭脳の Issue は、失敗にせず残す（もう1台が取る）。"""
    host = host or socket.gethostname()
    rc, out, err = gh_api(
        "-X", "GET", "search/issues",
        "-f", "q=org:kimito-link label:%s is:issue is:open" % label,
        "-f", "per_page=100",
    )
    if rc != 0:
        print("issue intake failed: %s" % (err or out).strip()[-300:])
        return 0
    try:
        items = json.loads(out).get("items") or []
    except ValueError as e:
        print("issue intake json error: %s" % e)
        return 0
    items = order_issues(items, load_focus())
    queued = 0
    for issue in items:
        repo_full = repo_of(issue)
        repo_name = repo_full.split("/", 1)[-1]
        num = issue.get("number")
        if not repo_full or num is None:
            continue
        if not trusted_issue(issue):
            # verify: 行はこの PC でそのまま実行される。本文を書き換えられるのが本人・メンバーだけの Issue に限る。
            print("skip %s#%s: author_association=%s" % (repo_full, num, issue.get("author_association")))
            continue
        if queued >= limit:
            break
        if allowed and tried_dir and os.path.exists(os.path.join(tried_dir, tried_key(repo_full, num))):
            print("leave %s#%s for the other PC: the brains here already failed on it" % (repo_full, num))
            continue
        repo_dir = find_repo_dir(github_root, repo_name)
        if not repo_dir:
            print("leave %s#%s for the other PC: no local folder under %s" % (repo_full, num, github_root))
            continue
        name, text = issue_to_job(issue, repo_dir)
        if name is None:
            gh_comment(repo_full, num, "job-runner: cannot queue this issue: %s" % text)
            gh_swap_label(repo_full, num, label, "%s-failed" % label)
            continue
        brain = (re.search(r"^brain: (\S+)$", text, re.M) or [None, ""])[1]
        if not runnable_here(brain, allowed):
            print("leave %s#%s for the other PC: brain %s is not run on %s" % (repo_full, num, brain, host))
            continue
        if not claim_issue(repo_full, num, host):
            print("skip %s#%s: the other PC claimed it first" % (repo_full, num))
            continue
        with open(os.path.join(inbox, name), "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        gh_swap_label(repo_full, num, label, "%s-queued" % label)
        queued += 1
    return queued


def publish_draft_pr(meta, cwd, workdir, new_branches, summary, did_brain="", host=""):
    branch = branch_to_publish(new_branches, expected_branch(meta))
    if not branch:
        return None, "no single agy/* branch to publish (new: %s)" % (", ".join(new_branches) or "none")
    rc_sym, sym = git(cwd, "symbolic-ref", "refs/remotes/origin/HEAD")
    base = base_branch_name(sym) if rc_sym == 0 else base_branch_name(meta.get("base") or "origin/main")
    rc_f, names = git(workdir or cwd, "diff", "--name-only", "origin/%s...%s" % (base, branch))
    files = [n.strip() for n in names.splitlines() if n.strip()] if rc_f == 0 else []
    # review before the one push (24 §5: push once, after local checks and the review)
    review_line, review_err = cross_review(workdir or cwd, branch, base, did_brain, summary, meta.get("issue") or "")
    if review_err:
        # 記録が無くても下書きは出す（作業を捨てない）。本文に理由を書き、マージする Claude が会社PCでやり直す
        print("[job-runner] cross-review: %s" % review_err)
        review_line = "別AIレビュー: 走らせられなかった（%s）。マージ前に会社PCで cross_review.py をやり直す" % review_err[:160]
    rc, out = git(workdir or cwd, "push", "-u", "origin", branch, timeout=180)
    if rc != 0:
        return None, "git push failed: %s" % out.strip()[-300:]
    req = pr_request(meta, branch, base, summary, did_brain=did_brain, host=host, files=files, review_line=review_line)
    rc_pr, pr_out, pr_err = gh_api(
        "-X", "POST", "repos/%s/pulls" % req["repo"],
        "-f", "title=%s" % req["title"],
        "-f", "head=%s" % req["head"],
        "-f", "base=%s" % req["base"],
        "-f", "body=%s" % req["body"],
        "-F", "draft=true",
    )
    if rc_pr != 0:
        return None, "gh api pulls failed: %s" % (pr_err or pr_out).strip()[-300:]
    try:
        url = json.loads(pr_out).get("html_url")
    except ValueError:
        url = None
    if not url:
        return None, "gh api pulls returned no html_url: %s" % pr_out.strip()[-300:]
    return url, None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", required=True)
    ap.add_argument("--issues", default=None, help="GitHub issue label to intake (e.g. agy)")
    ap.add_argument("--github-root", default=None, help="folder with cloned repos (default: parent of --root)")
    ap.add_argument("--host", default=None, help="name written on the claim comment (default: this PC's hostname)")
    ap.add_argument("--brains", default="", help="comma list of brains this PC runs; Issues for others are left for the other PC (default: all)")
    ap.add_argument("--pause-hours", type=float, default=6, help="fallback pause length when no back-in time can be read from the dispatch output (default: 6)")
    a = ap.parse_args()
    mark_checkout_kept()
    jobs = os.path.join(a.root, "_jobs")
    inbox, running, done, failed = (os.path.join(jobs, d) for d in ("inbox", "running", "done", "failed"))
    for d in (inbox, running, done, failed):
        os.makedirs(d, exist_ok=True)
    paused = os.path.join(jobs, "paused.md")
    if os.path.exists(paused):
        try:
            paused_text = open(paused, encoding="utf-8", errors="replace").read()
            paused_mtime = os.path.getmtime(paused)
        except OSError:  # removed by hand between exists() and here: nothing to wait for
            paused_text, paused_mtime = "", 0
        resume_at = paused_file_resume_at(paused_text, paused_mtime, a.pause_hours)
        if time.time() >= resume_at:
            try:
                os.remove(paused)
            except FileNotFoundError:
                pass
            print("pause expired (resume_at %s); removed %s and resuming"
                  % (time.strftime("%Y-%m-%d %H:%M", time.localtime(resume_at)), paused))
        else:
            print("paused until %s (%s exists); skip" % (time.strftime("%Y-%m-%d %H:%M", time.localtime(resume_at)), paused))
            return 0
    boot = boot_time()
    if scan_running(running, failed, boot=boot, inbox=inbox):
        print("another job is running; skip")
        return 0
    if a.issues:
        github_root = a.github_root or os.path.dirname(os.path.abspath(a.root))
        if not any(f.endswith(".md") for f in os.listdir(inbox)):  # 手元に仕事がある間は取らない（空いた PC が次を取る）
            allowed = {b.strip() for b in a.brains.split(",") if b.strip()}
            intake_issues(a.issues, github_root, inbox, host=a.host, allowed=allowed, tried_dir=os.path.join(jobs, "tried"))
    files = sorted(f for f in os.listdir(inbox) if f.endswith(".md"))
    if not files:
        if start_free_probe():
            print("free-model ranking older than a day; started probe-free-models.py in the background")
        probed = start_spent_probe()
        if probed:
            print("spent balance due for a try (%s); started dispatch.py --probe-spent in the background" % ", ".join(probed))
        if refresh_hooks_mirror():
            print("hooks mirror older than an hour; fetched origin/main and detached onto it")
        print("no jobs")
        return 0
    name = files[0]
    src = os.path.join(inbox, name); run = os.path.join(running, name)
    shutil.move(src, run)
    os.utime(run, None)  # a rename keeps the inbox file's old mtime; the stale check counts from the start of the run
    run_text = open(run, encoding="utf-8").read()
    meta, task = parse_job(run_text)
    with open(run, "w", encoding="utf-8", newline="\n") as f:  # 再起動で切れたと次の回が分かるように（上の BOOT_KEY）
        f.write(mark_boot(run_text, boot))
    orig_task = task
    cwd = meta.get("cwd") or a.root
    allowed_here = {b.strip() for b in (a.brains or "").split(",") if b.strip()}
    brain = run_brain_here(meta.get("brain") or default_job_brain(meta), allowed_here)
    timeout = int(meta.get("timeout") or 3600)
    needs_commit = expects_commit(meta, task)
    retired = retire_stale_attempt(cwd, name, expected_branch(meta)) if meta.get("issue") and before_is_repo(cwd) else []
    before = branch_heads(cwd)
    t0 = time.time()
    workdir, wt_note, base_sha = cwd, "", ""
    if before is not None and (meta.get("isolate") or "yes").lower() != "no":
        base = meta.get("base") or "origin/main"
        workdir, err = make_worktree(cwd, name, base, branch=expected_branch(meta) if meta.get("issue") else None)
        if err:
            rc, out, workdir = -2, "runner could not prepare an isolated worktree: %s" % err, None
        else:
            base_sha = git(workdir, "rev-parse", "HEAD")[1].strip()
            # 注意書きは本文の後ろに置く（先頭に置くと cf が「これが依頼の全部」と受け取り、作業せずに聞き返した。2026-10-18 実測）
            task = ("%s\n\n## 作業場所について（job-runner が付けた注意）\n"
                    "- いまのフォルダ（%s）は %s から作った、このジョブ専用の git worktree。上の作業はすべてここで行う。\n"
                    "- 「main から作る」「worktree を作る」と書いてあっても、ここで `git checkout -b <ブランチ名>` するだけでよい。\n"
                    "- ほかのフォルダ・既存のブランチには触れない。push・PR・デプロイはこの環境では通らないので試さない。\n"
                    "- 上で `_docs/...` を読めと書いてあってここに無いときは `.job-context/_docs/...` を読む（本体の最新の写し。読むだけで、書き換えない・コミットしない）。\n"
                    % (task, workdir, base))
    if workdir:
        earlier, prev = "", brain
        for i, brain in enumerate(brains_to_try(brain, allowed_here, verified=bool(meta.get("verify")))):
            if i:
                # 前の頭脳の経過は Issue のコメントに残す（全滅の印は外す: 判定は最後の頭脳の結果で行う）
                earlier = "".join(ln + "\n" for ln in dispatch_summary(out, limit=50).splitlines() if ALL_FAILED not in ln)
                earlier += "[dispatch] %s failed on this PC; trying %s next\n" % (prev, brain)
                # 前の頭脳の書きかけを捨て、base から同じ worktree でやり直す（.job-context は除外設定なので残る）
                git(workdir, "reset", "-q", "--hard", base_sha)
                git(workdir, "clean", "-q", "-fd")
                os.utime(run, None)
            cmd = [sys.executable, DISPATCH, "--brain", brain, "--timeout", str(timeout), "--cwd", workdir]
            cmd += fallback_flags(brain, i)
            if meta.get("verify"):
                cmd += ["--verify", meta["verify"]]
            if meta.get("issue"):
                # ラベル agy を付けた人（りんく・Claude）が「合否はコマンドで決まる」と決めて verify: 行を書いた仕事。
                # 本文に「レビュー」「検品」などの語があるだけで dispatch が Claude 行きにしないようにする（2026-12-02 PC 実走で誤判定）。
                cmd += ["--delegate-anyway", "GitHub Issue %s labeled for Antigravity with a verify: line" % meta["issue"]]
            cmd.append(task)
            env = dict(os.environ, PYTHONIOENCODING="utf-8")
            try:
                p = win_subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", env=env, timeout=timeout + 120)
                rc, out = p.returncode, (p.stdout or "") + (p.stderr or "")
            except subprocess.TimeoutExpired as e:
                rc, out = -1, "runner timeout after %ss\n%s" % (timeout + 120, e.stdout if isinstance(e.stdout, str) else "")
            out = earlier + out
            prev = brain
            if rc == 0 or rc == 3:
                break
    sec = time.time() - t0
    after = branch_heads(cwd)
    if meta.get("issue"):
        before, after = own_refs(before), own_refs(after)
    after = drop_unmoved_new(before, after, base_sha)
    ok, reason = classify(rc, out, needs_commit, before, after)
    pr_url = ""
    if meta.get("publish") == "draft-pr" and meta.get("issue"):
        repo_full, _, issue_num = meta["issue"].partition("#")
        label_prefix = a.issues or "agy"
        if ok:
            new_branches, _ = branch_changes(before, after)
            summary = orig_task.splitlines()[0].lstrip("#").strip() if orig_task.strip() else name
            # 別AIレビュー（publish の中・最大30分）の間に、次の回の runner がこの印を古いと見なさないよう時計を戻す
            try:
                os.utime(run, None)
            except OSError:
                pass
            url, pub_err = publish_draft_pr(meta, cwd, workdir, new_branches, summary, did_brain=done_brain(out), host=a.host or socket.gethostname())
            if url:
                pr_url = url
                gh_comment(repo_full, issue_num, "下書きPRを作成しました: %s" % url)
                gh_swap_label(repo_full, issue_num, "%s-queued" % label_prefix, "%s-pr" % label_prefix)
            else:
                ok = False
                reason = pub_err
                gh_comment(repo_full, issue_num, "- status: failed (%s)" % reason)
                gh_swap_label(repo_full, issue_num, "%s-queued" % label_prefix, "%s-failed" % label_prefix)
        else:
            summary = dispatch_summary(out)
            detail = "\n\n```\n%s\n```" % summary if summary else ""
            if allowed_here:
                tried = os.path.join(jobs, "tried")
                os.makedirs(tried, exist_ok=True)
                open(os.path.join(tried, tried_key(repo_full, issue_num)), "w", encoding="utf-8").write(time.strftime("%Y-%m-%d %H:%M"))
                gh_comment(repo_full, issue_num, "- status: この PC（%s・頭脳 %s）では通らなかったので、すべての頭脳がある PC に回します (%s)%s"
                           % (a.host or socket.gethostname(), ",".join(sorted(allowed_here)), reason, detail))
                gh_swap_label(repo_full, issue_num, "%s-queued" % label_prefix, label_prefix)
            else:
                gh_comment(repo_full, issue_num, "- status: failed (%s)%s" % (reason, detail))
                gh_swap_label(repo_full, issue_num, "%s-queued" % label_prefix, "%s-failed" % label_prefix)
    if workdir and workdir != cwd:
        wt_note = "removed (nothing left in it)" if drop_worktree_if_empty(cwd, workdir, base_sha) else "kept: %s" % workdir
    log_path = ""
    for ln in out.splitlines():
        if "log=" in ln:
            log_path = ln.split("log=", 1)[1].strip().rstrip(")")
    tail = ""
    if log_path and os.path.exists(log_path):
        tail = "\n".join(open(log_path, encoding="utf-8", errors="replace").read().splitlines()[-80:])
    status = "done" if ok else "failed"
    result = ["# result: %s" % name, "", "- status: %s (%s)" % (status, reason),
              "- finished: %s" % time.strftime("%Y-%m-%d %H:%M"), "- elapsed: %.0fs" % sec,
              "- brain: %s  cwd: %s" % (brain, cwd), "- worktree: %s" % (wt_note or "not isolated"),
              "- dispatch exit: %s" % rc, "- retired earlier attempt: %s" % ("; ".join(retired) or "none"), "- expects commit: %s" % needs_commit]
    if pr_url:
        result.append("- pr: %s" % pr_url)
    result += ["", "## dispatch output", "```", out.strip(), "```",
               "", "## run log (last 80 lines)", "```", tail, "```"]
    dest = done if ok else failed
    shutil.move(run, os.path.join(dest, name))
    open(os.path.join(dest, name[:-3] + ".result.md"), "w", encoding="utf-8").write("\n".join(result) + "\n")
    if ALL_FAILED in out and not (allowed_here and meta.get("issue")):
        resume_at = pause_resume_at(out, time.time(), a.pause_hours)
        open(paused, "w", encoding="utf-8").write(
            "# paused %s\n\nresume_at: %s\nresume_after: %s\n\nEvery brain failed on %s (see failed/%s.result.md).\n"
            "Fix the quota/billing/auth, move the job back to inbox/, then delete this file.\n"
            "The runner resumes at resume_after on its own (earliest brain back-in in the dispatch output;\n"
            "fixed %sh only when no back-in time could be read).\n"
            % (time.strftime("%Y-%m-%d %H:%M"), int(resume_at),
               time.strftime("%Y-%m-%d %H:%M", time.localtime(resume_at)), name, name[:-3], a.pause_hours))
    print("%s: %s exit %s %.0fs (%s)" % (status, name, rc, sec, reason))
    return 0


if __name__ == "__main__":
    sys.exit(main())
