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
  - レビュー役ごとに、レビューする commit から使い捨ての git worktree を github/_worktrees/<リポ>/ に作り、そこで走らせる。
    git の管理下のファイルしか無いので .env などは入らない。鍵らしい名前の管理下ファイルは走らせる前に消す (使い捨ての写しだけ)。
  - Codex は --sandbox read-only。Antigravity・Grok には読むだけの切り替えが無いので、走らせた後に worktree の変化と HEAD を見て、
    変えていたら violated にして指摘を数えない。どの役も push は block_outward で止め、KEY/TOKEN/SECRET/PASSWORD を含む環境変数は渡さない。
  - 追加の課金が要る頭脳 (dispatch の METERED_BRAINS・claude-api) は既定に入れない (決まり6)。名指ししても、その頭脳が従量なら止める。
"""
import argparse, concurrent.futures, datetime, json, os, re, shutil, subprocess, sys, time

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
FINDING_RE = re.compile(r"^\s*(?:[-*・]\s*)?[\[【(（]?\s*(重大|高|中|低)\s*[\]】)）]?\s*[:：]?\s*`?([^\s`:：]+?):(\d+)(?:[-~〜]\d+)?`?\s*(?:—|–|-|:|：)?\s*(.+?)\s*$")
NONE_RE = re.compile(r"指摘なし|no (findings|issues)", re.I)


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


def build_prompt(base, files, what, why, focus):
    """依頼に必ず書くこと (りんく指定): 何を・なぜ直したか / 特に見てほしい所 / 重い順・ファイル名と行と理由。1行で渡せる長さにする。"""
    listed = ", ".join(files[:40]) + (" ほか%d件" % (len(files) - 40) if len(files) > 40 else "")
    return (
        "[cross-review] あなたはコードレビュー役です。読むだけにしてください: ファイルを作る・変える・消す、commit・push、"
        "パッケージの導入、書き込むコマンドは一切しないでください。使ってよいのはファイルを読むことと、読むだけの git "
        "(git diff・git log・git show) だけです。.env や鍵のファイルは開かないでください。秘密の値を見つけても書き写さないでください。"
        " 見る変更: このフォルダで `git diff %s HEAD` と `git log --oneline %s..HEAD` を実行して読んでください (対象: %s)。"
        " 何を直したか: %s。なぜ: %s。"
        " 特に見てほしい所: %s。"
        " 答え方: 日本語で、指摘を重い順に1行ずつ、必ず次の形で書いてください: `[重大|高|中|低] ファイルのパス:行番号 — 理由`。"
        " 推測ではなくコードの根拠を理由に書いてください。問題が無ければ `指摘なし` とだけ書いてください。"
        % (base, base, listed, what, why, focus)
    )


def parse_findings(text):
    """答えから指摘を読み取る。(findings, said_none)。形に合わない行は捨てる (根拠の無い感想を記録に入れない)。"""
    findings = []
    for line in (text or "").splitlines():
        m = FINDING_RE.match(line)
        if m:
            findings.append({"severity": m.group(1), "file": m.group(2).lstrip("./"), "line": int(m.group(3)),
                             "reason": m.group(4)[:500], "handled": ""})
    findings.sort(key=lambda f: SEVERITIES.index(f["severity"]))
    return findings, bool(NONE_RE.search(text or "")) and not findings


def reviewer_env():
    env = {k: v for k, v in os.environ.items() if not SECRET_ENV_RE.search(k)}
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
    r = subprocess.run(["git", "-C", cwd, *args], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if check and r.returncode != 0:
        raise RuntimeError("git %s: %s" % (" ".join(args), r.stderr.strip()[:300]))
    return r.stdout


def worktree_root(cwd):
    """github/_worktrees/<リポ>/ (2026-11-16 りんく: worktree はここだけ)。cwd が worktree でも本体のリポ名を使う。"""
    common = os.path.abspath(os.path.join(cwd, git(cwd, "rev-parse", "--git-common-dir").strip()))
    main_repo = os.path.dirname(common) if os.path.basename(common) == ".git" else common
    return os.path.join(os.path.dirname(main_repo), "_worktrees", os.path.basename(main_repo))


def make_worktree(cwd, sha, name):
    path = os.path.join(worktree_root(cwd), "review-%s-%s" % (sha[:8], name))
    if os.path.exists(path):
        git(cwd, "worktree", "remove", "--force", path, check=False)
    git(cwd, "worktree", "add", "--detach", path, sha)
    tracked = [p for p in git(path, "ls-files").splitlines() if p]
    secrets = dispatch.secret_like(tracked)
    if secrets is None:
        raise RuntimeError("鍵らしいファイルの判定ができない (node が無い?) ので渡さない")
    for p in secrets:  # 使い捨ての写しから消すだけ (元のリポには触らない)
        try:
            os.remove(os.path.join(path, p))
        except OSError:
            pass
    return path, git(path, "status", "--porcelain")


def run_reviewer(name, cwd, sha, prompt, timeout):
    reason = unavailable_reason(name)
    if reason:
        return {"name": name, "status": "unavailable", "reason": reason}
    wt = None
    try:
        wt, before = make_worktree(cwd, sha, name)
        cmd, model = command(name, prompt, wt)
        os.makedirs(dispatch.RUNS, exist_ok=True)
        log = os.path.join(dispatch.RUNS, "%s-review-%s.log" % (time.strftime("%Y%m%d-%H%M%S"), name))
        env = reviewer_env()
        env["PWD"] = wt
        t0 = time.time()
        with open(log, "w", encoding="utf-8", errors="replace") as f:
            try:
                r = dispatch.heavy_slot.run(cmd, "review-%s" % name, log=f, timeout=timeout, cwd=wt, env=env,
                                            stdin=subprocess.DEVNULL, stdout=f, stderr=subprocess.STDOUT, shell=(os.name == "nt"))
                rc = r.returncode
            except subprocess.TimeoutExpired:
                rc = -1
        with open(log, encoding="utf-8", errors="replace") as f:
            out = f.read()
        real = dispatch.BRAIN_ALIASES.get(name, (name, None))[0]
        info = {"name": name, "model": model, "seconds": round(time.time() - t0), "log": log}
        changed = git(wt, "status", "--porcelain") != before or git(wt, "rev-parse", "HEAD").strip() != sha
        if changed:
            return {**info, "status": "violated", "reason": "読むだけの約束を破ってファイルか commit を変えた (写しは捨てた)"}
        if rc == -1:
            return {**info, "status": "unavailable", "reason": "時間切れ (%d秒)" % timeout}
        if real == "agy" and (dispatch.agy_status(out) != dispatch.AGY_OK_STATUS):
            dispatch.agy_remember_reset(out, model=model)
            return {**info, "status": "unavailable", "reason": "Antigravity が終わらなかった (rc=%s) %s" % (rc, dispatch.agy_one_line(out[-200:]))}
        if rc != 0 or dispatch.fail_marked(real, out):
            if real == "codex" and any(m in out for m in dispatch.CODEX_LIMIT_MARKS):
                dispatch.codex_remember_limit(out)
            return {**info, "status": "unavailable", "reason": "rc=%s %s" % (rc, dispatch.agy_one_line(out[-200:]))}
        text = dispatch.brain_result_text(real, out) or out
        findings, said_none = parse_findings(text)
        if not findings and not said_none:
            return {**info, "status": "unavailable", "reason": "答えが決まった形 ([重さ] ファイル:行 — 理由 / 指摘なし) で返らなかった",
                    "raw": text[-1500:]}
        return {**info, "status": "ran", "findings": findings}
    except Exception as e:  # 1つの役の失敗で全体を止めない (決まり7: 使えるもので進める)
        return {"name": name, "status": "unavailable", "reason": "起動できなかった: %s" % str(e)[:200]}
    finally:
        if wt:
            git(cwd, "worktree", "remove", "--force", wt, check=False)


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
    ap.add_argument("--fixed-by", default="claude", help="直した AI (同じ系統のレビュー役は外す)")
    ap.add_argument("--reviewers", default=",".join(DEFAULT_REVIEWERS))
    ap.add_argument("--timeout", type=int, default=TIMEOUT)
    ap.add_argument("--selftest", action="store_true")
    a = ap.parse_args(argv)
    if a.selftest:
        return selftest()
    if not a.what or not a.why:
        ap.error("--what と --why は必須 (依頼に必ず書くこと)")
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
    prompt = build_prompt(base, files, a.what, a.why, a.focus)
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, len(names))) as ex:
        results = list(ex.map(lambda n: run_reviewer(n, cwd, sha, prompt, a.timeout), names))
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
    p = build_prompt("abc123", ["src/login.ts"], "ログイン後の戻り先", "外のサイトへ飛べた", DEFAULT_FOCUS)
    cases.append(("依頼に何を・なぜ・見てほしい所・答え方が入る", all(s in p for s in ("ログイン後の戻り先", "外のサイトへ飛べた", "支払い", "Web 版用", "重い順", "ファイルのパス:行番号"))))
    cases.append(("依頼は読むだけと言う", "読むだけ" in p and "push" in p))
    cases.append(("依頼は1行 (agy は改行で切れる)", "\n" not in p))
    f, none = parse_findings("前置き\n- [中] src/a.ts:3 — 型が合わない\n[重大] src/login.ts:10 — 戻り先を検証していない\n感想です")
    cases.append(("指摘を重い順に読む・感想は捨てる", [x["severity"] for x in f] == ["重大", "中"] and f[0]["line"] == 10 and not none))
    f2, none2 = parse_findings("指摘なし")
    cases.append(("指摘なしを読む", f2 == [] and none2))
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
