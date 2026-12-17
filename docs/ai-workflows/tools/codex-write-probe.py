"""
codex-write-probe.py - #340 の切り分け: Codex の Windows サンドボックスが、作業フォルダの下の階層に書けるかを実測する。

  python docs/ai-workflows/tools/codex-write-probe.py                 # 既定の設定・elevated・unelevated の3通り
  python docs/ai-workflows/tools/codex-write-probe.py --modes default  # 1通りだけ
  python docs/ai-workflows/tools/codex-write-probe.py --keep          # 作った worktree を消さずに残す（ACL を後で見る）

AI が Remote Control で会社PCに走らせる道具（人に頼まない）。Windows 以外では何もせず {"skipped": ...} を出して終わる。

何をするか（モードごとに）:
  1. このリポの origin/main から、新しい空の worktree を github/_worktrees/<リポ名>/codex-write-probe-<モード>-<時刻> に作る。
  2. 3か所（直下・docs/ai-workflows/tools・.claude/hooks）と dispatch.py の icacls を記録する（前）。
  3. codex exec --json --sandbox workspace-write に「3か所へ1行のファイルを書け」とだけ頼む
     （dispatch と同じ -m・--disable plugins・node_repl 無効。モードは -c windows.sandbox=<elevated|unelevated>）。
  4. 3つのファイルができたか・Codex の file_change が failed か・icacls（後）・~/.codex/.sandbox の最新ログの末尾を記録する。
結果: %LOCALAPPDATA%/llm-proxy/runs/codex-write-probe-<時刻>.json（標準出力にも要約）。終了コードは常に 0（調べる道具なので）。

モードの意味（openai/codex codex-rs/windows-sandbox-rs と、コミュニティの報告から）:
  default    = ~/.codex/config.toml のまま（会社PCで失敗が出ている状態の再現）
  elevated   = 専用ユーザー（CodexSandboxOffline/Online、グループ CodexSandboxUsers）で動かし、読める場所に RX の ACE を足す方式
  unelevated = 自分のトークンを制限して動かす方式（elevated で書けない報告への回避として挙がっている）
"""
import argparse, json, os, shutil, subprocess, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import win_subprocess  # child processes without a black console window (Issue #482)  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
TARGETS = [("root", "codex-probe-root.txt"),
           ("tools", os.path.join("docs", "ai-workflows", "tools", "codex-probe-tools.txt")),
           ("hooks", os.path.join(".claude", "hooks", "codex-probe-hooks.txt"))]
ACL_PATHS = [".", "docs", os.path.join("docs", "ai-workflows"), os.path.join("docs", "ai-workflows", "tools"),
             os.path.join("docs", "ai-workflows", "tools", "dispatch.py"), ".claude", os.path.join(".claude", "hooks")]
MODES = {"default": [], "elevated": ["-c", "windows.sandbox=elevated"], "unelevated": ["-c", "windows.sandbox=unelevated"]}


def load_dispatch():
    import importlib.util
    spec = importlib.util.spec_from_file_location("dispatch", os.path.join(HERE, "dispatch.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def run(cmd, cwd=None, timeout=120, shell=False):
    try:
        r = win_subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=timeout, shell=shell, stdin=subprocess.DEVNULL)
        return r.returncode, (r.stdout or "") + (r.stderr or "")
    except (OSError, subprocess.TimeoutExpired) as e:
        return -1, str(e)


def icacls(wt):
    out = {}
    for rel in ACL_PATHS:
        p = os.path.join(wt, rel)
        out[rel] = run(["icacls", p])[1].strip() if os.path.exists(p) else "(missing)"
    return out


def worktree_home(repo):
    """github/_worktrees/<repo name> (CLAUDE.md: worktrees are never made directly under github/)."""
    rc, common = run(["git", "-C", repo, "rev-parse", "--path-format=absolute", "--git-common-dir"])
    main_repo = os.path.dirname(common.strip()) if rc == 0 else os.path.abspath(repo)
    return os.path.join(os.path.dirname(main_repo), "_worktrees", os.path.basename(main_repo))


def sandbox_log_tail(limit=4000):
    d = os.path.join(os.environ.get("CODEX_HOME") or os.path.join(os.path.expanduser("~"), ".codex"), ".sandbox")
    try:
        logs = sorted((os.path.join(d, n) for n in os.listdir(d) if n.endswith(".log")), key=os.path.getmtime)
    except OSError:
        return {"dir": d, "tail": "(no .sandbox folder)"}
    if not logs:
        return {"dir": d, "tail": "(no log)"}
    with open(logs[-1], encoding="utf-8", errors="replace") as f:
        return {"file": logs[-1], "tail": f.read()[-limit:]}


def probe(repo, mode, model, keep, stamp, dispatch):
    wt = os.path.join(worktree_home(repo), "codex-write-probe-%s-%s" % (mode, stamp))
    os.makedirs(os.path.dirname(wt), exist_ok=True)
    rc, msg = run(["git", "-C", repo, "worktree", "add", "--detach", wt, "origin/main"])
    res = {"mode": mode, "worktree": wt, "worktree_add": {"rc": rc, "out": msg[-500:]}}
    if rc != 0:
        return res
    res["acl_before"] = icacls(wt)
    targets = " , ".join(p.replace(os.sep, "/") for _, p in TARGETS)
    prompt = ("Write probe. Using your file-editing tool only (no shell commands), create these 3 files, each with the "
              "single line 'probe ok': %s . Do nothing else: no reading, no tests, no git, no other files." % targets)
    cmd = ["codex", "exec", "-m", model, "--sandbox", "workspace-write", "--skip-git-repo-check", "-C", wt, "--json"] \
        + MODES[mode] + dispatch.CODEX_UNATTENDED_ARGS + [prompt]
    t0 = time.time()
    rc, out = run(cmd, cwd=wt, timeout=600, shell=(os.name == "nt"))
    res["codex"] = {"rc": rc, "seconds": round(time.time() - t0), "cmd": cmd[:-1] + ["<prompt>"],
                    "own_words": dispatch.codex_own_text(out)[-2000:],
                    "write_failures": dispatch.codex_write_failures(out),
                    "final_message": dispatch.codex_final_message(out)[-1000:]}
    res["written"] = {name: os.path.exists(os.path.join(wt, rel)) for name, rel in TARGETS}
    res["acl_after"] = icacls(wt)
    res["sandbox_log"] = sandbox_log_tail()
    with open(os.path.join(dispatch.RUNS, "codex-write-probe-%s-%s.log" % (stamp, mode)), "w", encoding="utf-8") as f:
        f.write(out)
    if not keep:
        rc, msg = run(["git", "-C", repo, "worktree", "remove", "--force", wt])
        res["worktree_removed"] = {"rc": rc, "out": msg[-500:]}  # ACL may block removal: that is itself a finding
    return res


def main():
    ap = argparse.ArgumentParser(description=__doc__.strip().splitlines()[0])
    ap.add_argument("--repo", default=os.path.abspath(os.path.join(HERE, "..", "..", "..")))
    ap.add_argument("--modes", default="default,elevated,unelevated")
    ap.add_argument("--model", default=None)
    ap.add_argument("--keep", action="store_true")
    a = ap.parse_args()
    if os.name != "nt":
        print(json.dumps({"skipped": "not Windows (the #340 failure is in Codex's Windows sandbox)"}))
        return 0
    if not shutil.which("codex"):
        print(json.dumps({"skipped": "codex not on PATH"}))
        return 0
    dispatch = load_dispatch()
    stamp = time.strftime("%Y%m%d-%H%M%S")
    report = {"at": stamp, "codex_version": run(["codex", "--version"], shell=True)[1].strip(), "repo": a.repo, "results": []}
    for mode in [m.strip() for m in a.modes.split(",") if m.strip() in MODES]:
        report["results"].append(probe(a.repo, mode, a.model or dispatch.CODEX_DEFAULT_MODEL, a.keep, stamp, dispatch))
    path = os.path.join(dispatch.RUNS, "codex-write-probe-%s.json" % stamp)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    print(json.dumps({"report": path, "summary": [{"mode": r["mode"], "written": r.get("written"),
                                                   "write_failures": (r.get("codex") or {}).get("write_failures")}
                                                  for r in report["results"]]}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
