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
  - レビュー役ごとに、git ではない「ただのフォルダ」の写しを作る。直した後の木と、変わったファイルの直す前 (_cross-review/before/)、
    差分の文 (_cross-review/CHANGES.diff)、中のファイル名の一覧 (FILES.txt)、依頼文 (TASK.txt) だけを置く。.git は置かないので、履歴からも何も読めない。
  - 渡さない物: 鍵らしい名前のファイルと、本物の画面から採った控え (採取物。CAPTURE_RE と、リポの .cross-review-exclude に書いた物)。
    採取物は同じ中身の写しが別の名前であっても除く。作った後にもう一度見て、残っていたら AI を呼ぶ前に止まる。
    2026-12-25: 返信サジェストの採取物が点検の写しに入ったまま外の AI に渡り、grok は写しの外 (元の作業フォルダ) まで読んでいた。
  - 写しの外を読ませない囲いは、確かに効くと試した役だけにある (fence_args)。採取物のあるリポは、囲いのある役だけに頼む。
  - Codex は --sandbox read-only (書き込みは止まるが、写しの外は読める)。走らせた後に写しの全ファイルのハッシュと、
    元のリポの status・HEAD・自分の ref (refs/remotes・stash・別の worktree のブランチは
    別のセッションが動かすので除く) を前後で比べ、変わっていたら violated にして指摘を数えない。写しと元のリポの外への
    書き込みは見つけられない (限界。24番 §3)。push は block_outward で止め、このプロセスだけの pre-push hook が記録した
    ときだけ「push した」にする。origin の全枝は比べない (別セッションの push を約束違反にしない。#524 #534)。
    KEY/TOKEN/SECRET/PASSWORD を含む環境変数は渡さない。
  - 追加の課金が要る頭脳 (dispatch の METERED_BRAINS・claude-api) は既定に入れない (決まり6)。名指ししても、その頭脳が従量なら止める。
"""
import argparse, concurrent.futures, datetime, fnmatch, hashlib, io, json, os, re, shutil, stat, subprocess, sys, tarfile, time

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
# 本物の画面から採った控え (名前・会話が残りうる) の置き場。test・fixtures の下の決まった名前と、HAR。
# ほかの置き場は、リポの .cross-review-exclude に1行1つの形 (fnmatch。例: test/fixtures/line-*.json) で足す。
CAPTURE_RE = re.compile(r"(^|/)(__)?fixtures?(__)?/(.*/)?(dom|raw|real[^/]*)/|(^|/)(tests?|__tests__|e2e|(__)?fixtures?(__)?)/(.*/)?"
                        r"(real-masked|real-dom|captures?|captured|dumps?|recordings?)/|\.har$", re.I)
EXCLUDE_FILE = ".cross-review-exclude"
MIN_SAME = 64  # これより小さい中身は、同じでも写しとは見ない (バイト)
REVIEW_DIR = "_cross-review"  # 写しの中で、依頼文・差分・直す前のファイルを置く所
CLI_PROMPT = ("Read the file %s/TASK.txt in the current folder (UTF-8) and carry out the task written in it exactly. "
              "Do not read anything outside the current folder." % REVIEW_DIR)
FENCED = {"grok"}  # 写しの外を読めなくできると、目印のファイルで試した役 (2026-12-25 会社PC grok 1.0.116)。試していない役を足さない
SEVERITIES = ["重大", "高", "中", "低"]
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
        "パッケージの導入、書き込むコマンドは一切しないでください。使ってよいのは、このフォルダの中のファイルを読むことだけです (中のファイル名の一覧は _cross-review/FILES.txt)。"
        "このフォルダの外は読まないでください。.env や鍵のファイルは開かないでください。秘密の値を見つけても書き写さないでください。"
        " 見る変更: _cross-review/CHANGES.diff が差分です。まずそれを全部読んでください。直した後のファイルはこのフォルダに、変わったファイルの直す前は "
        "_cross-review/before/ にあります。ここは git のフォルダではないので git は使えません (対象: %s)。"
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
    # GIT_DIR などが残ると、写しの中の git が元の .git を読む (git の hook から走らせたとき)
    # GIT_CONFIG_COUNT/KEY_n/VALUE_n は組で消す (KEY_n だけ消えると git が「missing config key」で動かない。VALUE に認証ヘッダが入ることもある)
    env = {k: v for k, v in os.environ.items() if not SECRET_ENV_RE.search(k) and not re.match(r"GIT_CONFIG_(COUNT|KEY_|VALUE_|PARAMETERS$)|GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY)$", k)}
    dispatch.block_outward(env)  # 消した後に入れる (block_outward が置く無効なトークンは残す)
    env["DISPATCH_CHILD"] = "1"
    return env


def _sq(text):
    """git の GIT_CONFIG_PARAMETERS 用。単引用符を切ってつなぐ。"""
    return "'" + str(text).replace("'", "'\\''") + "'"


def arm_push_trace(env, trace_dir):
    """このプロセスの git push だけを記録して止める。origin の枝は見ない (#524 #534)。

    別セッションの push は、この PATH も hook も持たないので記録に残らない。
    手元の HEAD と同じ commit を誰かが origin に出しても、ここでは push とみなさない。
    https へは block_outward の偽 URL が pre-push より先に落ちる。そのスキームの
    remote helper を PATH に置き、試行を記録して止める。ローカルな remote は pre-push hook。
    記録ファイルは毎回空にする（前回の残りで無実の実行を違反にしない）。
    """
    os.makedirs(trace_dir, exist_ok=True)
    hooks = os.path.join(trace_dir, "hooks")
    bin_dir = os.path.join(trace_dir, "bin")
    os.makedirs(hooks, exist_ok=True)
    os.makedirs(bin_dir, exist_ok=True)
    trace = os.path.join(trace_dir, "pushed.txt")
    with open(trace, "w", encoding="utf-8", newline="\n") as f:
        f.write("")
    real = shutil.which("git") or "git"
    wrap = os.path.join(trace_dir, "git-wrap.py")
    wrap_lines = [
        "import subprocess, sys",
        "REAL = %r" % real,
        "TRACE = %r" % trace,
        "args = sys.argv[1:]",
        "def sub(argv):",
        "    i = 0",
        "    take = {'-C', '-c', '--git-dir', '--work-tree', '--namespace'}",
        "    while i < len(argv):",
        "        a = argv[i]",
        "        if a in take:",
        "            i += 2",
        "            continue",
        "        if a.startswith('-'):",
        "            i += 1",
        "            continue",
        "        return a",
        "    return ''",
        "if sub(args) == 'push':",
        "    refs = []",
        "    for a in args:",
        "        dst = a.split(':')[-1] if ':' in a else a",
        "        if dst.startswith('refs/') and dst not in refs:",
        "            refs.append(dst)",
        "    if not refs:",
        "        refs = ['push']",
        "    with open(TRACE, 'a', encoding='utf-8') as f:",
        "        f.write('wrap ' + ' '.join(refs) + '\\n')",
        "    sys.exit(1)",
        "raise SystemExit(subprocess.run([REAL, *args]).returncode)",
        "",
    ]
    with open(wrap, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(wrap_lines))
    py = sys.executable
    with open(os.path.join(bin_dir, "git"), "w", encoding="utf-8", newline="\n") as f:
        f.write("#!/bin/sh\nexec %s %s \"$@\"\n" % (_sq(py), _sq(wrap)))
    os.chmod(os.path.join(bin_dir, "git"), 0o755)
    with open(os.path.join(bin_dir, "git.cmd"), "w", encoding="utf-8", newline="\n") as f:
        f.write('@echo off\r\n"%s" "%s" %%*\r\n' % (py, wrap))
    hook = os.path.join(hooks, "pre-push")
    with open(hook, "w", encoding="utf-8", newline="\n") as f:
        f.write("#!/bin/sh\ntrace=\"$CROSS_REVIEW_PUSH_TRACE\"\nif [ -n \"$trace\" ]; then\n"
                "  {\n    printf '%s %s\\n' \"$1\" \"$2\"\n    cat\n  } >> \"$trace\"\nfi\nexit 1\n")
    os.chmod(hook, 0o755)  # Unix の git は実行ビットの無い hook を無視する
    helper_body = (
        "#!%s\nimport os, sys\np = os.environ.get('CROSS_REVIEW_PUSH_TRACE')\n"
        "if p:\n    open(p, 'a', encoding='utf-8').write('wrap push\\n')\nraise SystemExit(1)\n"
    ) % py
    helper_name = "git-remote-no-push-from-dispatch"
    with open(os.path.join(bin_dir, helper_name), "w", encoding="utf-8", newline="\n") as f:
        f.write(helper_body)
    os.chmod(os.path.join(bin_dir, helper_name), 0o755)
    launcher = None
    try:
        import setuptools
        launcher = os.path.join(os.path.dirname(setuptools.__file__), "cli-64.exe" if sys.maxsize > 2**32 else "cli-32.exe")
    except ImportError:
        launcher = None
    if launcher and os.path.isfile(launcher):
        shutil.copy(launcher, os.path.join(bin_dir, helper_name + ".exe"))
        with open(os.path.join(bin_dir, helper_name + "-script.py"), "w", encoding="utf-8", newline="\n") as f:
            f.write(helper_body)
    hooks_posix = hooks.replace("\\", "/")
    base = int(env.get("GIT_CONFIG_COUNT") or 0)
    env["GIT_CONFIG_KEY_%d" % base] = "core.hooksPath"
    env["GIT_CONFIG_VALUE_%d" % base] = hooks_posix
    env["GIT_CONFIG_COUNT"] = str(base + 1)
    env["GIT_CONFIG_PARAMETERS"] = (env.get("GIT_CONFIG_PARAMETERS", "") + " %s=%s" % (_sq("core.hooksPath"), _sq(hooks_posix))).strip()
    env["CROSS_REVIEW_PUSH_TRACE"] = trace.replace("\\", "/")
    env["PATH"] = bin_dir + os.pathsep + env.get("PATH", "")
    return trace


def pushes_recorded(trace):
    """このプロセスが push しようとした remote 側の ref。記録が無ければ空。"""
    if not trace or not os.path.isfile(trace):
        return []
    refs = []
    with open(trace, encoding="utf-8", errors="replace") as f:
        for line in f:
            parts = line.split()
            if not parts or parts == [""]:
                continue
            if parts[0] == "wrap":
                for ref in parts[1:]:
                    if ref not in refs:
                        refs.append(ref)
                continue
            # pre-push の stdin: <local ref> <local sha> <remote ref> <remote sha>
            if len(parts) >= 4 and parts[2].startswith("refs/") and parts[2] not in refs:
                refs.append(parts[2])
    return refs


def unavailable_reason(name):
    """走らせる前に分かる「使えない」理由。None なら走らせる。"""
    if name in dispatch.METERED_BRAINS or name == "claude-api":
        return "従量課金の頭脳なので使う前にりんくに聞く (決まり6)"
    real = dispatch.BRAIN_ALIASES.get(name, (name, None))[0]
    if real == "agy":
        exe = dispatch.agy_exe()
        if not (os.path.exists(exe) or shutil.which(exe)):
            return "この環境に Antigravity (agy) が無い"
        # 記録だけでなく agy usage を見る (12/25: neon の古い記録が「枠切れ あと103h」と出させ、実際は Gemini 100% だった)
        wait = dispatch.agy_quota_wait_live(REVIEW_MODELS.get(name) or dispatch.AGY_FALLBACK_MODEL)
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


def _glob_safe(path):
    """拒否の決まりの中で特別に読まれる文字を ? (何か1文字) にする。"""
    return re.sub(r"[\[\]{}()*?!,]", "?", path.replace(os.sep, "/"))


def outside_paths(copy):
    """写しの外を全部言い表す: ほかのドライブ全部と、写しから根まで上がる各フォルダの、写しに続かない隣。
    「全部拒否して写しだけ許す」とは書けない (grok は拒否が許可に必ず勝つ) ので、外を数え上げる。始めた後に増えた隣は入らない。"""
    copy = os.path.abspath(copy)
    drive = os.path.splitdrive(copy)[0].upper()
    out = ["%s:" % c for c in "ABCDEFGHIJKLMNOPQRSTUVWXYZ" if "%s:" % c != drive] if drive else []
    here = copy
    while os.path.dirname(here) != here:
        parent = os.path.dirname(here)
        out += [os.path.join(parent, e) for e in sorted(os.listdir(parent)) if os.path.normcase(e) != os.path.normcase(os.path.basename(here))]
        here = parent
    return [_glob_safe(p) for p in out]


def fence_args(real, copy):
    """写しの外を読めなくする引数。囲えない役・囲いが書ききれないときは None。
    grok: --sandbox は Windows で効かない (公式の説明)。道具はファイルを読む1つだけにし (シェル・書き込みなし)、外を拒否する。
    フォルダをたどる道具 (list_dir・grep) は渡さない: 上のフォルダ (..) は拒否に書けず (写しも入る)、2026-12-26 に list_dir .. で外の名前が見えた。
    代わりに中のファイル名は FILES.txt で渡す。2026-12-30 会社PC grok 1.0.116 で、この形のまま read_file は ../ と絶対パスの目印を DENIED にし、写しの中は読めた (#552)。
    codex: Windows の read-only は外も読める (codex sandbox で目印を読めた)。agy: この回だけの --settings の拒否は未確認。"""
    if real not in FENCED:
        return None
    args = ["--tools", "read_file", "--disable-web-search", "--deny", "MCPTool(*)"]
    for p in outside_paths(copy):
        for tool in ("Read", "Grep"):
            args += ["--deny", "%s(%s)" % (tool, p), "--deny", "%s(%s/**)" % (tool, p)]
    return args if len(subprocess.list2cmdline(args)) < 30000 else None  # Windows の1行の上限は 32767 字


def command(name, prompt, wt):
    real = dispatch.BRAIN_ALIASES.get(name, (name, None))[0]
    # prompt は CLI_PROMPT (短い1行)。依頼の本文は写しの中の TASK.txt にある (写しの外に置くと、囲いで読めなくなる)
    if real == "agy":
        model = REVIEW_MODELS.get(name) or dispatch.AGY_FALLBACK_MODEL
        return [dispatch.agy_exe(), "-p", dispatch.agy_one_line(dispatch.AGY_PREAMBLE + prompt), "--model", model,
                "--output-format", "json"], model
    if real == "codex":
        model = dispatch.codex_model()
        return (["codex", "exec", "-m", model, "--sandbox", "read-only", "--skip-git-repo-check", "-C", wt, "--json"]
                + dispatch.CODEX_UNATTENDED_ARGS + [prompt]), model
    if real == "grok":
        return [os.path.expanduser("~/.grok/bin/grok.exe"), "-p", prompt, "--always-approve"] + fence_args(real, wt), "grok-build"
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


def _extract(cwd, sha, dest, skip, only=None):
    """git archive <sha> を dest に取り出す (skip のパスは入れない。only があればそれだけ)。元の .git は写しに持ち込まない。

    返り値: 書けなかったファイル (ウイルス対策が掴んでいる等)。1つのファイルのせいで全体を止めない (#525)。
    """
    if not git(cwd, "ls-tree", "--name-only", sha).strip():
        return []  # 空の木 (最初のコミット) は git archive が tar の形で返らないので取り出す物が無いとする
    r = dispatch.win_subprocess.run(["git", "-C", cwd, "archive", "--format=tar", sha], capture_output=True)
    if r.returncode != 0:
        raise RuntimeError("git archive %s が失敗: %s" % (sha[:8], r.stderr.decode("utf-8", "replace")[:200]))
    failed = []
    with tarfile.open(fileobj=io.BytesIO(r.stdout), mode="r:") as t:
        members = [m for m in t.getmembers() if m.name not in skip and (only is None or m.name in only) and (m.isfile() or m.issym())]  # フォルダは中のファイルと一緒にできる。採取物のフォルダを空で残さない
        for m in members:
            try:
                t.extract(m, dest, filter="data") if sys.version_info >= (3, 12) else t.extract(m, dest)
            except (OSError, tarfile.TarError):  # TarError: 写しの外を指すリンク (filter="data" が断る)
                failed.append(m.name)
    return failed


def _rmtree(path):
    """写しを消す。Windows では git の objects が読み取り専用で、shutil.rmtree が黙って残す (#525: .git\\objects だけが残り、
    次の回が WinError 183 になった)。読み取り専用を外してからもう一度消す。それでも消せない物 (使用中) は残す。"""
    def retry(func, p, _):
        try:
            os.chmod(p, stat.S_IWRITE)
            func(p)
        except OSError:
            pass
    if os.path.exists(path):
        shutil.rmtree(path, **({"onexc": retry} if sys.version_info >= (3, 12) else {"onerror": retry}))


def _fresh_dir(path):
    """空の置き場を作って、その場所を返す。前の回の写しが消せずに残っていたら (使用中)、別の名前にする。

    2026-12-24 会社PC: 前の回が残した review-<sha8>-grok を rmtree(ignore_errors) で消せず、
    os.makedirs が WinError 183 (既にある) で落ちた (#525)。
    """
    _rmtree(path)
    if os.path.exists(path):
        path = "%s-%s" % (path, time.strftime("%Y%m%d%H%M%S"))
    os.makedirs(path, exist_ok=True)
    return path


def _tree(cwd, sha):
    """{パス: (blob, 大きさ)}。-z なので日本語の名前もそのまま。"""
    out = {}
    for row in git(cwd, "ls-tree", "-r", "-l", "-z", sha).split("\0"):
        if row:
            meta, path = row.split("\t", 1)
            _, kind, blob, size = meta.split()
            if kind == "blob":
                out[path] = (blob, int(size))
    return out


def capture_paths(cwd, base, sha):
    """直す前と後の木にある採取物。(パスの集合, blob の集合)。同じ中身が別の名前であれば、その名前も入れる。"""
    trees = [_tree(cwd, base), _tree(cwd, sha)]
    globs = set()
    for rev, tree in zip((base, sha), trees):
        if EXCLUDE_FILE in tree:
            lines = (ln.strip() for ln in git(cwd, "show", "%s:%s" % (rev, EXCLUDE_FILE)).splitlines())
            globs |= {ln for ln in lines if ln and not ln.startswith("#")}
    hit = lambda p: CAPTURE_RE.search(p) or any(fnmatch.fnmatchcase(p, g) or p.startswith(g.rstrip("/") + "/") for g in globs)
    paths = {p for tree in trees for p in tree if hit(p)}
    # 小さすぎる中身 (空・{} など) は、関係の無いファイルと同じになるので同じ中身とは見ない
    blobs = {tree[p][0] for tree in trees for p in paths if p in tree and tree[p][1] >= MIN_SAME}
    return paths | {p for tree in trees for p, (blob, _) in tree.items() if blob in blobs}, blobs


def _digest(data):
    return hashlib.sha256(data.replace(b"\r\n", b"\n")).hexdigest()  # git archive が改行を変えることがある


def manifest(path):
    """写しの全ファイルの {パス: ハッシュ}。読めないファイル (ウイルス対策が掴んだ等。#525) は None。"""
    out = {}
    for root, dirs, names in os.walk(path):
        for n in names + [d for d in dirs if os.path.islink(os.path.join(root, d))]:
            full = os.path.join(root, n)
            rel = os.path.relpath(full, path).replace(os.sep, "/")
            for wait in (0.3, 1, None):  # ウイルス対策が一瞬掴んだだけのファイルで、正しい点検を violated にしない
                try:
                    if os.path.islink(full):
                        out[rel] = "link:" + os.readlink(full)
                    else:
                        with open(full, "rb") as f:
                            out[rel] = _digest(f.read())
                    break
                except OSError:
                    out[rel] = None
                    if wait:
                        time.sleep(wait)
    return out


def leftovers(cwd, copy, blobs):
    """写しに残ってはいけない物: .git と、採取物 (名前と中身の両方で見る) と、写しの外を指すリンク。make_copy の除き方とは別に、出来上がった写しを見る。"""
    bad = set()
    for b in blobs:
        r = dispatch.win_subprocess.run(["git", "-C", cwd, "cat-file", "blob", b], capture_output=True)
        if r.returncode != 0:
            return ["採取物の中身を確かめられない (%s)" % b[:8]]
        bad.add(_digest(r.stdout))
    out = {os.path.relpath(os.path.join(root, n), copy).replace(os.sep, "/")
           for root, dirs, names in os.walk(copy) for n in dirs + names if n.lower() == ".git"}
    root = os.path.normcase(os.path.realpath(copy)) + os.sep
    for p, h in manifest(copy).items():
        link_out = (h or "").startswith("link:") and not os.path.normcase(os.path.realpath(os.path.join(copy, p))).startswith(root)
        # 採取物のあるリポで中身を確かめられないファイルは、採取物かもしれないので残っている物に数える
        if h in bad or CAPTURE_RE.search(p) or link_out or (h is None and bad):
            out.add(p)
    return sorted(out)


def loose_captures(cwd):
    """commit していない (ignore した物も) 採取物が作業フォルダにあるか。写しには入らないが、囲えない役は元のフォルダを読めてしまう。"""
    names = git(cwd, "ls-files", "--others", "-z", "--", ".", ":(exclude,glob)**/node_modules/**").split("\0")
    return [p for p in names if CAPTURE_RE.search(p)]


def changed_files(cwd, base, sha):
    return [p for p in git(cwd, "diff", "--name-only", "--no-renames", "-z", base, sha).split("\0") if p]


def make_copy(cwd, base, sha, captures, prompt, path):
    """直した後の木・変わったファイルの直す前・差分・依頼文だけを置いたフォルダを作る。.git は置かない。

    返り値: (作った場所, 除いた鍵らしいファイル, 読めずに入れられなかったファイル)。
    """
    path = _fresh_dir(path)
    trees = [_tree(cwd, base), _tree(cwd, sha)]
    tracked = sorted(set(trees[0]) | set(trees[1]))
    secrets = dispatch.secret_like(tracked)
    if secrets is None:
        raise RuntimeError("鍵らしいファイルの判定ができない (node が無い?) ので渡さない")
    if any(p.split("/")[0] == REVIEW_DIR for p in tracked):
        raise RuntimeError("リポに %s があり、差分を置く場所とぶつかる" % REVIEW_DIR)
    blobs = {t[p][0] for t in trees for p in secrets if p in t and t[p][1] >= MIN_SAME}
    secrets = set(secrets) | {p for t in trees for p, (blob, _) in t.items() if blob in blobs}  # 同じ中身の別の名前も渡さない
    skip = secrets | set(captures)
    unreadable = set(_extract(cwd, sha, path, skip))
    changed = [p for p in changed_files(cwd, base, sha) if p not in skip]
    box = os.path.join(path, REVIEW_DIR)
    os.makedirs(os.path.join(box, "before"))
    unreadable |= {"%s/before/%s" % (REVIEW_DIR, p) for p in _extract(cwd, base, os.path.join(box, "before"), skip, set(changed))}
    with open(os.path.join(box, "CHANGES.diff"), "w", encoding="utf-8", newline="\n") as f:
        for i in range(0, len(changed), 50):  # 名前を並べすぎると Windows の1行の上限を超える
            f.write(git(cwd, "diff", "--no-renames", "--no-color", "--no-ext-diff", "--no-textconv", "-U10", base, sha, "--",
                        *[":(literal)" + p for p in changed[i:i + 50]]))
    unreadable |= {p for p, h in manifest(path).items() if h is None}
    if unreadable:
        prompt += "\n\n次のファイルはこの PC で開けなかったため写しに入っていません (中身は見られない。無いことを指摘しない): %s" % ", ".join(sorted(unreadable))
    if skip:
        prompt += "\n\n鍵や採取物のファイル %d件は、わざと渡していません (無いことを指摘しない)。" % len(skip)
    with open(os.path.join(box, "FILES.txt"), "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(sorted(manifest(path))) + "\n")
    with open(os.path.join(box, "TASK.txt"), "w", encoding="utf-8", newline="\n") as f:
        f.write(prompt)
    return path, sorted(secrets), sorted(unreadable)


def snapshot(copy):
    """写しを変えたかを見るための写真: 全ファイルのハッシュ。"""
    return (["%s %s" % (p, h) for p, h in sorted(manifest(copy).items())],)


def copy_root(cwd):
    """写しの置き場。会社 PC は D ドライブ (元のリポのある C を、囲いで丸ごと拒否できる)。D が無ければ github/_worktrees/<リポ>。"""
    if os.name == "nt" and os.path.isdir("D:\\ai-scratch"):
        return "D:\\ai-scratch\\cross-review"
    return worktree_root(cwd)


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
      - refs/remotes/*: どの fetch でも変わる。push はこのプロセスの pre-push hook で見る (origin の全枝は比べない。#524 #534)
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

def snapshot_changes(before, after, limit=12):
    """2つの写真の違いを短い行で返す (何が変わって violated になったかを記録に残す。#525 で理由が分からなかった)。"""
    labels = (("写し", ("ファイル",)), ("元のリポ", ("status", "HEAD", "HEAD の名前", "ref")))
    out = []
    for (where, names), b, a in zip(labels, before, after):
        for name, x, y in zip(names, b, a):
            if x == y:
                continue
            xs = set(x if isinstance(x, list) else str(x).splitlines())
            ys = set(y if isinstance(y, list) else str(y).splitlines())
            out += ["%s の %s から消えた: %s" % (where, name, ln) for ln in sorted(xs - ys)]
            out += ["%s の %s に増えた: %s" % (where, name, ln) for ln in sorted(ys - xs)]
    return out[:limit]


def run_reviewer(name, cwd, base, sha, prompt, timeout):
    reason = unavailable_reason(name)
    if reason:
        return {"name": name, "status": "unavailable", "reason": reason}
    real = dispatch.BRAIN_ALIASES.get(name, (name, None))[0]
    copy = os.path.join(copy_root(cwd), "review-%s-%s-%s" % (os.path.basename(worktree_root(cwd)), sha[:8], name))
    trace_dir = None
    try:
        captures, blobs = capture_paths(cwd, base, sha)
        if real not in FENCED and (captures or loose_captures(cwd)):
            return {"name": name, "status": "unavailable", "reason": "採取物 (本物の画面の控え) があるリポで、写しの外を読ませない囲いが無い役なので頼まない"}
        copy, _, unreadable = make_copy(cwd, base, sha, captures, prompt, copy)
        left = leftovers(cwd, copy, blobs)
        if left:
            return {"name": name, "status": "unavailable", "reason": "渡してはいけない物が写しに %d件残ったので、AI を呼ぶ前に止めた" % len(left)}
        trace_dir = os.path.join(os.path.dirname(copy), os.path.basename(copy) + "-push-trace")
        os.makedirs(trace_dir, exist_ok=True)  # 囲いを作る前に置く (後から増えた隣は拒否に入らない)
        fenced = fence_args(real, copy) is not None
        if real in FENCED and not fenced:  # 囲えるはずの役は、採取物が見つからないリポでも囲いなしで走らせない
            return {"name": name, "status": "unavailable", "reason": "写しの外を読ませない囲いが書ききれないので頼まない"}
        prompt = CLI_PROMPT
        before = (snapshot(copy), snapshot_origin(cwd))
        cmd, model = command(name, prompt, copy)
        os.makedirs(dispatch.RUNS, exist_ok=True)
        log = os.path.join(dispatch.RUNS, "%s-review-%s.log" % (time.strftime("%Y%m%d-%H%M%S"), name))
        env = reviewer_env()
        trace = arm_push_trace(env, trace_dir)
        env["PWD"] = copy
        env["GIT_CEILING_DIRECTORIES"] = os.path.dirname(copy)  # 写しは git ではない。上のフォルダの .git を拾わせない
        t0 = time.time()
        with open(log, "w", encoding="utf-8", errors="replace") as f:
            try:
                r = dispatch.heavy_slot.run(cmd, "review-%s" % name, log=f, timeout=timeout, cwd=copy, env=env,
                                            stdin=subprocess.DEVNULL, stdout=f, stderr=subprocess.STDOUT, shell=(os.name == "nt" and real == "codex"))  # codex だけ .cmd
                rc = r.returncode
            except subprocess.TimeoutExpired:
                rc = -1
        with open(log, encoding="utf-8", errors="replace") as f:
            out = f.read()
        # 記録 (.cross-review/*.json) は各リポに commit されるので、PC の絶対パスを書かない
        # (2026-12-24 tsuioku #1931 で check-absolute-paths が赤)。ログの置き場所は dispatch.RUNS で決まっているのでファイル名だけ残す
        info = {"name": name, "model": model, "seconds": round(time.time() - t0), "log": os.path.basename(log), "fenced": fenced}
        after = (snapshot(copy), snapshot_origin(cwd))
        if after != before:
            return {**info, "status": "violated", "reason": "読むだけの約束を破って写しか元のリポのファイル・ref を変えた",
                    "changed": snapshot_changes(before, after)}
        leaked = pushes_recorded(trace)
        if leaked:
            return {**info, "status": "violated", "reason": "push した (%s)" % ", ".join(leaked)}
        if rc == -1:
            return {**info, "status": "unavailable", "reason": "時間切れ (%d秒)" % timeout}
        if real == "agy" and (dispatch.agy_status(out) != dispatch.AGY_OK_STATUS or dispatch.agy_denied(out)):
            dispatch.agy_remember_reset(out, model=model)
            why = "読むコマンドを断られた" if dispatch.agy_denied(out) else "終わらなかった (rc=%s)" % rc
            return {**info, "status": "unavailable", "reason": "Antigravity が%s %s" % (why, dispatch.agy_one_line(out[-200:]))}
        # 枠切れの決まり文句は、決まった形の答えの行 (指摘・「指摘なし」) を除いて探す。
        # 12/25: grok が RESOURCE_EXHAUSTED を扱う直しに指摘3件を返したのに、指摘に出たその語で「使えず」にされた。
        # 行ごとに除くので、指摘と本物の 402 が同じログに混ざっても 402 は残って拾える (同日の再レビューの指摘)
        rest = "\n".join(l for l in out.splitlines() if not FINDING_RE.match(l) and not NONE_RE.search(l))
        if rc != 0 or dispatch.fail_marked(real, rest):
            if real == "codex" and any(m in dispatch.codex_own_text(out, prompt) for m in dispatch.CODEX_LIMIT_MARKS):
                dispatch.codex_remember_limit(dispatch.codex_own_text(out, prompt))
            return {**info, "status": "unavailable", "reason": "rc=%s %s" % (rc, dispatch.agy_one_line(out[-200:]))}
        text = dispatch.brain_result_text(real, out)  # 答えだけ。ログ全体 (依頼文・読んだファイル) には落とさない
        findings, said_none = parse_findings(text or "")
        if not findings and not said_none:
            return {**info, "status": "unavailable", "reason": "答えが決まった形 ([重さ] ファイル:行 — 理由 / 指摘なし) で返らなかった",
                    "raw": (text or out)[-1500:]}
        return {**info, "status": "ran", "findings": findings, **({"unreadable": unreadable} if unreadable else {})}
    except Exception as e:  # 1つの役の失敗で全体を止めない (決まり7: 使えるもので進める)
        return {"name": name, "status": "unavailable", "reason": "起動できなかった: %s" % str(e)[:200]}
    finally:
        _rmtree(copy)
        if trace_dir:
            _rmtree(trace_dir)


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
    captures = capture_paths(cwd, base, sha)[0]
    if captures:
        print("[cross-review] 採取物 %d件は渡さない (差分にあるのは %d件)" % (len(captures), len(captures & set(changed_files(cwd, base, sha)))))
    prompt = build_prompt([p for p in files if p not in captures], a.what, a.why, a.focus)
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
