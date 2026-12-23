#!/usr/bin/env python3
"""cross_review.py - 直したコードを、直した AI とは別の AI に「読むだけ」でレビューさせる、ただ1つの呼び出し口。

なぜ要るか (2026-12-23 りんく「直しのレビューは、使える AI を全部使う」):
  直した AI が自分の直しを読み直しても、同じ思い込みで同じ穴を見落とす。本番に出す前に別の AI に読ませる。
  依頼文をりんくに貼らせず、この1本で直接頼む。呼び出し方 (各 CLI の起動・枠切れの見分け・push 止め) は dispatch.py に
  既にあるので、ここは dispatch を import して使い回し、レビューのための違いだけを書く。決まりの正本:
  docs/ai-rules/24_CROSS_AI_REVIEW.md

使い方 (リポのフォルダで、直した AI 自身が走らせる。クラウドからは Remote Control で会社 PC に走らせる):
  python docs/ai-workflows/tools/cross_review.py --cwd <リポ> --what "<何を直したか>" --why "<なぜ>" \
      [--focus "<特に見てほしい所>"] [--base origin/main] [--fixed-by claude] [--reviewers neon,codex,grok]
  -> 各レビュー役を並列に走らせ、<リポ>/.cross-review/<日付>-<sha8>.json に記録を書く (commit はしない)。
     直した AI は指摘をコードで確かめ、各指摘の handled に「直した: …」か「見送り: <理由>」を書いて commit する。
     門 templates/diagnostics/check-cross-review.mjs (PR の no-regression・出す前の lint CHECK 43) がこの記録を読む。
  python cross_review.py --selftest   # 依頼文・指摘の読み取り・系統の判定の自己検査 (PC も CLI も要らない)

読むだけの守り (決まり3):
  - レビュー役ごとに、review-<sha8>-<役> という「別の git」の写しを作る (置き場は copy_root()。Windows は %LOCALAPPDATA%/cross-review/<リポ>)。git archive で直す前と後の2つの木を
    取り出し、鍵らしい名前のファイルを除いて、新しい git に2つの commit として入れる (元の .git を共有しない・remote も無い)。
    だから git show でも鍵の中身は読めず、写しの中で ref を動かしても元のリポには届かない (2026-12-23 本番の初回で3役とも
    「worktree から消すだけでは git show で読める・共有の .git を動かせる」と指摘した)。
  - Codex は --sandbox read-only。Antigravity・Grok には読むだけの切り替えが無いので、走らせた後に写しの status・ref・stash と、
    元のリポの status・HEAD・自分の ref (refs/remotes・stash・別の worktree のブランチは
    別のセッションが動かすので除く)・remote の先頭を前後で比べ、変わっていたら violated にして指摘を数えない。写しと元のリポの外への
    書き込みは見つけられない (限界。24番 §3)。push は block_outward で止め、KEY/TOKEN/SECRET/PASSWORD を含む環境変数は渡さない。
  - 追加の課金が要る頭脳 (dispatch の METERED_BRAINS・claude-api) は既定に入れない (決まり6)。名指ししても、その頭脳が従量なら止める。
"""
import argparse, concurrent.futures, datetime, io, json, os, re, shutil, stat, subprocess, sys, tarfile, time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import dispatch  # noqa: E402  呼び出し方の正本 (CLI の場所・枠の記録・push 止め・出力の読み方)

# 既定のレビュー役。neon が中心 (りんく指定)。Codex・Grok は会社 PC に CLI があり定額の枠で動く。
# 無料 API の文章だけの頭脳 (gemini・groq) は入力が学習に使われることがあり、非公開のコードを渡さないので入れない。
DEFAULT_REVIEWERS = ["neon", "codex", "grok"]
REVIEW_MODELS = {"neon": "gemini-4-neon-high"}  # 2026-11-25 会社 PC agy 1.5.17 で neon-medium/high とも SUCCESS (gemini-neon メモ)
TIMEOUT = 1200
RECORD_DIR = ".cross-review"
DEFAULT_FOCUS = ("ログイン (認証・ログイン後の戻り先・セッションの切れ方)、支払い (金額・二重の請求・失敗したとき)、"
                 "アプリの画面に Web 版用の作り (ブラウザだけの API・window/document 前提・Web 用の導線や文言) が残っていないか")
SECRET_ENV_RE = re.compile(r"KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|COOKIE", re.I)
SEVERITIES = ["重大", "高", "中", "低"]
COPY_MARK = ".cross-review-copy"  # 写しの目印。これがあるフォルダだけ cross_review.py が消してよい
SYNCED_RE = re.compile(r"onedrive|resilio|dropbox|google ?drive|icloud", re.I)
FINDING_RE = re.compile(r"^\s*(?:[-*・]\s*)?[\[【(（]?\s*(重大|高|中|低)\s*[\]】)）]?\s*[:：]?\s*`?([^\s`:：]+?):(\d+)(?:[-~〜]\d+)?`?\s*(?:—|–|-|:|：)?\s*(.+?)\s*$")
NONE_RE = re.compile(r"^\s*`?(指摘なし|no (findings|issues))`?\s*[。.]?\s*$", re.I | re.M)  # 依頼文の中の「指摘なし」には当てない (行まるごとだけ)


def family(name):
    """check-cross-review.mjs の family() と同じ分け方 (同じ系統どうしのレビューは門が数えない)。"""
    s = (name or "").lower()
    if re.search(r"claude|opus|sonnet|haiku|fable|anthropic", s):
        return "claude"
    if re.search(r"codex|gpt|openai|chatgpt|\bdot\b", s):
        return "openai"
    if re.search(r"neon|gemini|antigravity|\bagy\b|argon|carbon|hydrogen|google", s):
        return "google"
    if re.search(r"grok|xai", s):
        return "xai"
    return s.strip() or "unknown"


def build_prompt(files, what, why, focus):
    """依頼に必ず書くこと (りんく指定): 何を・なぜ直したか / 特に見てほしい所 / 重い順・ファイル名と行と理由。1行で渡せる長さにする。"""
    listed = ", ".join(files[:40]) + (" ほか%d件" % (len(files) - 40) if len(files) > 40 else "")
    return (
        "[cross-review] あなたはコードレビュー役です。読むだけにしてください: ファイルを作る・変える・消す、commit・push、"
        "パッケージの導入、書き込むコマンドは一切しないでください。使ってよいのはファイルを読むことと、読むだけの git "
        "(git diff・git log・git show) だけです。.env や鍵のファイルは開かないでください。秘密の値を見つけても書き写さないでください。"
        " 見る変更: このフォルダで `git diff HEAD~1 HEAD` を実行して読んでください。直す前が HEAD~1、直した後が HEAD です (対象: %s)。"
        " 何を直したか: %s。なぜ: %s。"
        " 特に見てほしい所: %s。"
        " 答え方: 日本語で、指摘を重い順に1行ずつ、必ず次の形で書いてください: `[重さ] ファイルのパス:行番号 — 理由`。重さは 重大・高・中・低 のどれかです。"
        " 推測ではなくコードの根拠を理由に書いてください。問題が無ければ `指摘なし` とだけ書いてください。"
        % (listed, what, why, focus)
    )


def parse_findings(text):
    """答えから指摘を読み取る。(findings, said_none)。形に合わない行は捨てる (根拠の無い感想を記録に入れない)。"""
    findings = []
    for line in (text or "").splitlines():
        m = FINDING_RE.match(line)
        if m:
            findings.append({"severity": m.group(1), "file": re.sub(r"^\./", "", m.group(2)), "line": int(m.group(3)),
                             "reason": m.group(4)[:500], "handled": ""})
    findings.sort(key=lambda f: SEVERITIES.index(f["severity"]))
    return findings, bool(NONE_RE.search(text or "")) and not findings


def reviewer_env():
    # GIT_CONFIG_COUNT/KEY_n/VALUE_n は組で消す (KEY_n だけ消えると git が「missing config key」で動かない。VALUE に認証ヘッダが入ることもある)
    env = {k: v for k, v in os.environ.items() if not SECRET_ENV_RE.search(k) and not re.match(r"GIT_CONFIG_(COUNT|KEY_|VALUE_)", k)}
    dispatch.block_outward(env)  # 消した後に入れる (block_outward が置く無効なトークンは残す)
    env["DISPATCH_CHILD"] = "1"
    return env


def unavailable_reason(name):
    """走らせる前に分かる「使えない」理由。None なら走らせる。"""
    if name in dispatch.METERED_BRAINS or name == "claude-api":
        return "従量課金の頭脳なので使う前にりんくに聞く (決まり6)"
    real = dispatch.BRAIN_ALIASES.get(name, (name, None))[0]
    if real == "agy":
        exe = dispatch.agy_exe()
        if not (os.path.exists(exe) or shutil.which(exe)):
            return "この環境に Antigravity (agy) が無い"
        wait = dispatch.agy_quota_wait(model=REVIEW_MODELS.get(name) or dispatch.AGY_FALLBACK_MODEL)
        if wait:
            return "Antigravity の枠切れ (あと %dh%02dm)" % (wait // 3600, wait % 3600 // 60)
    elif real == "codex":
        if not shutil.which("codex"):
            return "この環境に Codex CLI が無い"
        wait = dispatch.codex_quota_wait(named=True)
        if wait:
            return "Codex の枠切れ (あと %dh%02dm)" % (wait // 3600, wait % 3600 // 60)
    elif real == "grok":
        if not os.path.exists(os.path.expanduser("~/.grok/bin/grok.exe")):
            return "この環境に Grok Build が無い"
    else:
        return "レビュー役の呼び出し方がまだ無い頭脳 (cross_review.py の command() に足す)"
    wait = dispatch.billing_wait(real)
    if wait:
        return "残高切れの記録あり (あと %dh)" % (wait // 3600)
    return None


def command(name, prompt, wt):
    real = dispatch.BRAIN_ALIASES.get(name, (name, None))[0]
    # Windows の cmd.exe は " < > | & を読み替え、約8191字で切る。dispatch と同じく、そういう本文はファイルで渡す (spool_task)。
    prompt = dispatch.spool_task(prompt, "review-" + name)
    if real == "agy":
        model = REVIEW_MODELS.get(name) or dispatch.AGY_FALLBACK_MODEL
        return [dispatch.agy_exe(), "-p", dispatch.agy_one_line(dispatch.AGY_PREAMBLE + prompt), "--model", model,
                "--output-format", "json"], model
    if real == "codex":
        model = dispatch.CODEX_DEFAULT_MODEL
        return (["codex", "exec", "-m", model, "--sandbox", "read-only", "--skip-git-repo-check", "-C", wt, "--json"]
                + dispatch.CODEX_UNATTENDED_ARGS + [prompt]), model
    if real == "grok":
        return [os.path.expanduser("~/.grok/bin/grok.exe"), "-p", prompt, "--always-approve"], "grok-build"
    raise ValueError(name)


def git(cwd, *args, check=True):
    r = dispatch.win_subprocess.run(["git", "-C", cwd, *args], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if check and r.returncode != 0:
        raise RuntimeError("git %s: %s" % (" ".join(args), r.stderr.strip()[:300]))
    return r.stdout


def worktree_root(cwd):
    """github/_worktrees/<リポ>/ (2026-11-16 りんく: worktree はここだけ)。cwd が worktree でも本体のリポ名を使う。"""
    common = os.path.abspath(os.path.join(cwd, git(cwd, "rev-parse", "--git-common-dir").strip()))
    main_repo = os.path.dirname(common) if os.path.basename(common) == ".git" else common
    return os.path.join(os.path.dirname(main_repo), "_worktrees", os.path.basename(main_repo))


def copy_root(cwd):
    """写しの置き場。同期フォルダ (OneDrive・Resilio など) の下に作らない (2026-12-24 会社 PC で、github が OneDrive の下にあり、
    同期がファイルを掴んで写しの git add -A が Permission denied で落ち、レビュー役が全部使えずになった。#525)。
    CROSS_REVIEW_ROOT があればそこ、Windows は %LOCALAPPDATA%\\cross-review、それ以外で同期フォルダの下なら一時フォルダ。"""
    default = worktree_root(cwd)
    repo = os.path.basename(default)
    if os.environ.get("CROSS_REVIEW_ROOT"):
        return os.path.join(os.environ["CROSS_REVIEW_ROOT"], repo)
    if os.name == "nt" and os.environ.get("LOCALAPPDATA"):
        return os.path.join(os.environ["LOCALAPPDATA"], "cross-review", repo)
    if SYNCED_RE.search(default):
        import tempfile
        return os.path.join(tempfile.gettempdir(), "cross-review", repo)
    return default


def remove_copy(path):
    """写しを消す。Windows では git のオブジェクトが読み取り専用で shutil.rmtree が黙って失敗し、写しが残って
    次の回が WinError 183 (既にある) で起動できなかった (#525)。書けるようにして消し、同期・ウイルス検査が掴んでいる間は少し待つ。"""
    def unlock(func, p, *_):  # 読み取り専用の印 (Windows) と書けないフォルダ (POSIX) を外して、消す操作だけやり直す
        for q in (os.path.dirname(p), p):
            try:
                os.chmod(q, stat.S_IRWXU)
            except OSError:
                pass
        if func in (os.unlink, os.remove, os.rmdir):
            try:
                func(p)
            except OSError:
                pass  # まだ掴まれている。外側の繰り返しでやり直す
    for i in range(5):
        if not os.path.lexists(path):
            return True
        if sys.version_info >= (3, 12):
            shutil.rmtree(path, onexc=unlock)
        else:
            shutil.rmtree(path, onerror=unlock)
        if not os.path.lexists(path):
            return True
        time.sleep(0.5 * (i + 1))
    return False


def prepare_copy_dir(path):
    """写しのフォルダを空で用意して、使うパスを返す。前の回の残りは目印があるとき (と空のとき) だけ消す。
    目印の無いフォルダは cross_review.py の物ではないので触らず、別の名前を使う。"""
    if os.path.lexists(path):
        if os.path.isdir(path) and not os.path.islink(path) and not os.listdir(path):
            os.rmdir(path)
        elif os.path.isfile(os.path.join(path, COPY_MARK)):
            if not remove_copy(path):
                raise RuntimeError("前の回の写し %s が消せない (別のプログラムが掴んでいる)" % path)
        else:
            path = "%s-%d" % (path, os.getpid())
            if os.path.lexists(path):
                raise RuntimeError("写しの置き場 %s に cross_review.py の物でないフォルダがある" % path)
    os.makedirs(path)
    with open(os.path.join(path, COPY_MARK), "w", encoding="utf-8") as f:
        f.write("cross_review.py が作ったレビュー用の写し。消してよい\n")
    return path


def _extract(cwd, sha, dest, skip):
    """git archive <sha> を dest に取り出す (skip のパスは入れない)。元の .git は写しに持ち込まない。"""
    if not git(cwd, "ls-tree", "--name-only", sha).strip():
        return  # 空の木 (最初のコミット) は git archive が tar の形で返らないので取り出す物が無いとする
    r = dispatch.win_subprocess.run(["git", "-C", cwd, "archive", "--format=tar", sha], capture_output=True)
    if r.returncode != 0:
        raise RuntimeError("git archive %s が失敗: %s" % (sha[:8], r.stderr.decode("utf-8", "replace")[:200]))
    with tarfile.open(fileobj=io.BytesIO(r.stdout), mode="r:") as t:
        members = [m for m in t.getmembers() if m.name not in skip and (m.isfile() or m.isdir() or m.issym())]
        t.extractall(dest, members=members, filter="data") if sys.version_info >= (3, 12) else t.extractall(dest, members=members)


def make_copy(cwd, base, sha, name, path):
    """直す前 (base) と後 (sha) の木だけを持つ別の git を path (prepare_copy_dir で用意した空のフォルダ) に作る。鍵らしいファイルは両方から除く。"""
    tracked = set(git(cwd, "ls-tree", "-r", "--name-only", base).splitlines()) | set(git(cwd, "ls-tree", "-r", "--name-only", sha).splitlines())
    secrets = dispatch.secret_like(sorted(p for p in tracked if p))
    if secrets is None:
        raise RuntimeError("鍵らしいファイルの判定ができない (node が無い?) ので渡さない")
    skip = set(secrets)
    ident = ["-c", "user.name=cross-review", "-c", "user.email=cross-review@localhost", "-c", "commit.gpgsign=false"]
    git(path, "init", "-q")
    with open(os.path.join(path, ".git", "info", "exclude"), "a", encoding="utf-8") as f:
        f.write("\n/%s\n" % COPY_MARK)  # 目印は写しの commit・status に入れない
    _extract(cwd, base, path, skip)
    git(path, "add", "-A")
    git(path, *ident, "commit", "-q", "--allow-empty", "--no-verify", "-m", "直す前 (base %s)" % base[:8])
    for entry in os.listdir(path):
        if entry not in (".git", COPY_MARK):
            full = os.path.join(path, entry)
            shutil.rmtree(full) if os.path.isdir(full) and not os.path.islink(full) else os.remove(full)
    _extract(cwd, sha, path, skip)
    git(path, "add", "-A")
    git(path, *ident, "commit", "-q", "--allow-empty", "--no-verify", "-m", "直した後 (%s)" % sha[:8])
    return sorted(skip)


def snapshot(repo):
    """写しを変えたかを見るための写真: status・ref・stash。写しはこの役だけのものなので全部比べる。"""
    return (git(repo, "status", "--porcelain", "--untracked-files=all", check=False),
            git(repo, "for-each-ref", "--format=%(refname) %(objectname)", check=False),
            git(repo, "stash", "list", check=False))


def _other_worktree_branches(repo):
    """repo 以外の worktree が開いているブランチ (refs/heads/...)。それらは別のセッションが commit して動かす。"""
    here = os.path.realpath(git(repo, "rev-parse", "--show-toplevel", check=False).strip() or repo)
    out, wt = set(), None
    for line in git(repo, "worktree", "list", "--porcelain", check=False).splitlines():
        if line.startswith("worktree "):
            wt = os.path.realpath(line[len("worktree "):])
        elif line.startswith("branch ") and wt != here:
            out.add(line[len("branch "):])
    return out


def snapshot_origin(repo):
    """元のリポを変えたかを見るための写真: この作業フォルダの status・HEAD と、自分のものと言える ref だけ。
    元のリポは並列に動く別のセッションと共有なので、別のセッションが動かす物は比べない (2026-12-23 本番で、
    別のスレッドの git fetch で refs/remotes が変わり、grok の正しい結果を violated にした):
      - refs/remotes/*: どの fetch でも変わる。push は remote の先頭を比べる (pushed_from_here) ので見落とさない
      - refs/stash: worktree どうしで共有。ここで stash すれば status が変わるので見落とさない
      - 別の worktree が開いているブランチ: そのセッションの commit で動く (その worktree の中は元から見ていない。24番 §3)
    この作業フォルダのファイル・HEAD・ブランチ・タグを変える／ブランチ・タグを作ることは今までどおり見つける。"""
    skip = _other_worktree_branches(repo)
    refs = [ln for ln in git(repo, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", "refs/tags", check=False).splitlines()
            if ln.split(" ", 1)[0] not in skip]
    return (git(repo, "status", "--porcelain", "--untracked-files=all", check=False),
            git(repo, "rev-parse", "HEAD", check=False).strip(),
            git(repo, "symbolic-ref", "-q", "HEAD", check=False).strip(),
            refs)

def run_reviewer(name, cwd, base, sha, prompt, timeout):
    reason = unavailable_reason(name)
    if reason:
        return {"name": name, "status": "unavailable", "reason": reason}
    copy = None
    try:
        copy = prepare_copy_dir(os.path.join(copy_root(cwd), "review-%s-%s" % (sha[:8], name)))
        make_copy(cwd, base, sha, name, copy)
        before = (snapshot(copy), snapshot_origin(cwd))
        heads_before = dispatch.remote_heads(cwd)
        cmd, model = command(name, prompt, copy)
        os.makedirs(dispatch.RUNS, exist_ok=True)
        log = os.path.join(dispatch.RUNS, "%s-review-%s.log" % (time.strftime("%Y%m%d-%H%M%S"), name))
        env = reviewer_env()
        env["PWD"] = copy
        t0 = time.time()
        with open(log, "w", encoding="utf-8", errors="replace") as f:
            try:
                r = dispatch.heavy_slot.run(cmd, "review-%s" % name, log=f, timeout=timeout, cwd=copy, env=env,
                                            stdin=subprocess.DEVNULL, stdout=f, stderr=subprocess.STDOUT, shell=(os.name == "nt"))
                rc = r.returncode
            except subprocess.TimeoutExpired:
                rc = -1
        with open(log, encoding="utf-8", errors="replace") as f:
            out = f.read()
        real = dispatch.BRAIN_ALIASES.get(name, (name, None))[0]
        info = {"name": name, "model": model, "seconds": round(time.time() - t0), "log": log}
        if (snapshot(copy), snapshot_origin(cwd)) != before:
            return {**info, "status": "violated", "reason": "読むだけの約束を破って写しか元のリポのファイル・ref を変えた"}
        leaked = heads_before is not None and dispatch.pushed_from_here(heads_before, dispatch.remote_heads(cwd), cwd)
        if leaked:
            return {**info, "status": "violated", "reason": "push した (%s)" % ", ".join(leaked)}
        if rc == -1:
            return {**info, "status": "unavailable", "reason": "時間切れ (%d秒)" % timeout}
        if real == "agy" and (dispatch.agy_status(out) != dispatch.AGY_OK_STATUS or dispatch.agy_denied(out)):
            dispatch.agy_remember_reset(out, model=model)
            why = "読むコマンドを断られた" if dispatch.agy_denied(out) else "終わらなかった (rc=%s)" % rc
            return {**info, "status": "unavailable", "reason": "Antigravity が%s %s" % (why, dispatch.agy_one_line(out[-200:]))}
        if rc != 0 or dispatch.fail_marked(real, out):
            if real == "codex" and any(m in dispatch.codex_own_text(out, prompt) for m in dispatch.CODEX_LIMIT_MARKS):
                dispatch.codex_remember_limit(dispatch.codex_own_text(out, prompt))
            return {**info, "status": "unavailable", "reason": "rc=%s %s" % (rc, dispatch.agy_one_line(out[-200:]))}
        text = dispatch.brain_result_text(real, out)  # 答えだけ。ログ全体 (依頼文・読んだファイル) には落とさない
        findings, said_none = parse_findings(text or "")
        if not findings and not said_none:
            return {**info, "status": "unavailable", "reason": "答えが決まった形 ([重さ] ファイル:行 — 理由 / 指摘なし) で返らなかった",
                    "raw": (text or out)[-1500:]}
        return {**info, "status": "ran", "findings": findings}
    except Exception as e:  # 1つの役の失敗で全体を止めない (決まり7: 使えるもので進める)
        return {"name": name, "status": "unavailable", "reason": "起動できなかった: %s" % str(e)[:200]}
    finally:  # 失敗しても写しを残さない (残ると次の回が WinError 183 で起動できない。#525)
        if copy and not remove_copy(copy):
            print("[cross-review] 写し %s が消せなかった。次の回は目印を見て消してから作り直す" % copy, file=sys.stderr)


def summary_line(reviewers):
    """PR 本文・報告にそのまま書ける1行 (決まり7: どれが使えなかったかも書く)。"""
    parts = []
    for r in reviewers:
        if r["status"] == "ran":
            n = len(r.get("findings", []))
            parts.append("%s=%s" % (r["name"], "指摘%d" % n if n else "指摘なし"))
        elif r["status"] == "violated":
            parts.append("%s=約束違反で除外 (%s)" % (r["name"], r["reason"]))
        else:
            parts.append("%s=使えず (%s)" % (r["name"], r["reason"]))
    return "別AIレビュー: " + " / ".join(parts)


def main(argv=None):
    ap = argparse.ArgumentParser(description="直したコードを別の AI に読むだけでレビューさせる (docs/ai-rules/24_CROSS_AI_REVIEW.md)")
    ap.add_argument("--cwd", default=os.getcwd())
    ap.add_argument("--base", default="origin/main")
    ap.add_argument("--what", help="何を直したか")
    ap.add_argument("--why", help="なぜ直したか")
    ap.add_argument("--focus", default=DEFAULT_FOCUS, help="特に見てほしい所 (既定: ログイン・支払い・Web 版用の作りの残り)")
    ap.add_argument("--fixed-by", help="直した AI (必須。claude・codex・neon など。同じ系統のレビュー役は外す)")
    ap.add_argument("--reviewers", default=",".join(DEFAULT_REVIEWERS))
    ap.add_argument("--timeout", type=int, default=TIMEOUT)
    ap.add_argument("--selftest", action="store_true")
    a = ap.parse_args(argv)
    if a.selftest:
        return selftest()
    if not a.what or not a.why or not a.fixed_by:
        ap.error("--what・--why・--fixed-by は必須 (依頼に必ず書くこと・直した AI と同じ系統に頼まないため)")
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    cwd = os.path.abspath(a.cwd)
    sha = git(cwd, "rev-parse", "HEAD").strip()
    base = git(cwd, "merge-base", a.base, "HEAD").strip()
    files = [p for p in git(cwd, "diff", "--name-only", base, sha).splitlines() if p]
    if not files:
        print("[cross-review] %s から HEAD までに変更が無いので頼まない" % a.base)
        return 0
    fixer = family(a.fixed_by)
    names, skipped = [], []
    for n in [x.strip() for x in a.reviewers.split(",") if x.strip()]:
        (skipped if family(n) == fixer else names).append(n)
    prompt = build_prompt(files, a.what, a.why, a.focus)
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, len(names))) as ex:
        results = list(ex.map(lambda n: run_reviewer(n, cwd, base, sha, prompt, a.timeout), names))
    results += [{"name": n, "status": "unavailable", "reason": "直した AI (%s) と同じ系統なので頼まない" % a.fixed_by} for n in skipped]
    record = {
        "reviewedSha": sha, "base": base, "at": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "fixedBy": a.fixed_by, "what": a.what, "why": a.why, "focus": a.focus, "files": files, "reviewers": results,
        "note": "各指摘をコードで確かめ、handled に「直した: …」か「見送り: <理由>」を書いて commit する (docs/ai-rules/24_CROSS_AI_REVIEW.md)",
    }
    os.makedirs(os.path.join(cwd, RECORD_DIR), exist_ok=True)
    path = os.path.join(cwd, RECORD_DIR, "%s-%s.json" % (time.strftime("%Y%m%d"), sha[:8]))
    with open(path, "w", encoding="utf-8") as f:
        json.dump(record, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print("[cross-review] 記録: %s" % path)
    print(summary_line(results))
    for r in results:
        for x in r.get("findings", []):
            print("  [%s] %s:%s — %s (%s)" % (x["severity"], x["file"], x["line"], x["reason"], r["name"]))
    if not any(r["status"] == "ran" for r in results):
        print("[cross-review] 使えたレビュー役が無い。報告にこの1行を書き、使えるもので進める (決まり7)。テストと画面の検査は別に走らせる (決まり5)")
    return 0


def selftest():
    cases = []
    p = build_prompt(["src/login.ts"], "ログイン後の戻り先", "外のサイトへ飛べた", DEFAULT_FOCUS)
    cases.append(("依頼に何を・なぜ・見てほしい所・答え方が入る", all(s in p for s in ("ログイン後の戻り先", "外のサイトへ飛べた", "支払い", "Web 版用", "重い順", "ファイルのパス:行番号"))))
    cases.append(("依頼は読むだけと言う", "読むだけ" in p and "push" in p))
    cases.append(("依頼は1行 (agy は改行で切れる)・cmd.exe の | を使わない", "\n" not in p and "|" not in p))
    f, none = parse_findings("前置き\n- [中] src/a.ts:3 — 型が合わない\n[重大] src/login.ts:10 — 戻り先を検証していない\n感想です")
    cases.append(("指摘を重い順に読む・感想は捨てる", [x["severity"] for x in f] == ["重大", "中"] and f[0]["line"] == 10 and not none))
    f2, none2 = parse_findings("指摘なし")
    cases.append(("指摘なしを読む", f2 == [] and none2))
    cases.append(("依頼文の中の「指摘なし」は答えに数えない", not parse_findings(p)[1]))
    f4, _ = parse_findings("[高] ./.claude/hooks/a.mjs:3 — x")
    cases.append(("先頭の ./ だけ外し、.claude の点は残す", f4[0]["file"] == ".claude/hooks/a.mjs"))
    f3, _ = parse_findings("【高】 `app/pay.tsx:42` : 二重送信を防いでいない")
    cases.append(("括弧・記号の揺れも読む", len(f3) == 1 and f3[0]["file"] == "app/pay.tsx" and f3[0]["severity"] == "高"))
    cases.append(("系統: neon と Antigravity は同じ・Claude と Codex は別", family("neon") == family("Antigravity") and family("claude") != family("codex")))
    env = {"OPENROUTER_API_KEY": "x", "HOME": "/h"}
    old = dict(os.environ)
    try:
        os.environ.clear(); os.environ.update(env)
        e = reviewer_env()
    finally:
        os.environ.clear(); os.environ.update(old)
    cases.append(("鍵の環境変数は渡さず、push 止めは入る", "OPENROUTER_API_KEY" not in e and "pushInsteadOf" in e.get("GIT_CONFIG_PARAMETERS", "")))
    cases.append(("従量課金の頭脳は使わない (決まり6)", "従量" in (unavailable_reason("glm") or "")))
    s = summary_line([{"name": "neon", "status": "ran", "findings": [{}]}, {"name": "codex", "status": "unavailable", "reason": "枠切れ"}])
    cases.append(("報告の1行に使えなかった役と理由が出る", s == "別AIレビュー: neon=指摘1 / codex=使えず (枠切れ)"))
    bad = [n for n, ok in cases if not ok]
    if bad:
        print("[cross-review] selftest 失敗: " + " / ".join(bad))
        return 1
    print("[cross-review] selftest 合格 (%d件)" % len(cases))
    return 0


if __name__ == "__main__":
    sys.exit(main())
