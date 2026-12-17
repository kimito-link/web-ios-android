#!/usr/bin/env python3
"""claude_credit.py — Ultra プランの「毎月 $200 の API クレジット」で、手を動かす仕事を Claude にやらせる（dispatch --brain claude-api の中身）。

なぜ要るか（2026-12-05 りんく「月間くれじっとを有効活用したい」）:
  - 12/5 の Console（besttrust 組織）は残高 $199.99 / $200。11/18 に付いた $200 は 12/21 09:00 JST で消える（持ち越しなし）。
    10/28 に付いた $200 もほぼ使わないまま期限切れになっていた。
  - 週の上限（Claude Code の枠）とは別の財布。週の上限に当たっても、この財布で手を動かす仕事を続けられる。
  - ★ただし公式（platform.claude.com/docs/en/about-claude/api-credits-for-subscribers 2026-12-05 確認）は
    「対象: Claude API・Agent SDK・Batch API・Playground・Managed Agents／対象外: Claude Code・アプリの追加利用」。
    Claude Code に API キーを入れて動かす（ANTHROPIC_API_KEY を PC 全体に設定する）と、クレジットではなく
    購入残高（$4.94）から引かれ、尽きたら「Credit balance too low」で止まる。だから Claude Code ではなく
    Agent SDK（このファイル）で動かす。ANTHROPIC_API_KEY を PC のユーザー環境変数に入れてはいけない
    （普段の Claude Code も API キーへ切り替わり、週の枠の代わりに購入残高を使ってしまう）。

鍵: ユーザー環境変数 ANTHROPIC_CREDIT_API_KEY（このファイルの中でだけ ANTHROPIC_API_KEY に入れ替えて SDK に渡す）。
帳簿: <LOCALAPPDATA>/llm-proxy/claude-credit-ledger.jsonl（1回ごとの費用。鍵は書かない）。

使い方:
  python claude_credit.py run --cwd <dir> [--model claude-opus-5-5] [--max-usd 5] [--allowed Read,Edit,...] [--disallowed ...] "やること"
  python claude_credit.py status          # 今のサイクルで使った額・使ってよい残り（鍵の中身は出さない）
  python claude_credit.py receive-key     # クリップボードに来た sk-ant- の鍵を試し呼びしてユーザー環境変数へ（画面に鍵は出さない）

使ってよい額（帳簿の合計で判断。組織の月上限 $200・自動チャージ off は Console 側で別に効いている）:
  - ふだん: $140 まで（ワークスペース kimito-Link-Voice の月上限 $60 を本番の声のアプリに残す）
  - 次の付与日（毎月18日）の4日前から: $195 まで（残しても消えるので使い切る。声のアプリは 12/5 時点で $0.01 しか使っていない）。
    この期間は dispatch の auto も claude-api を先頭にする（dispatch.py の auto_chain）
"""
import argparse, datetime, json, os, re, subprocess, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import win_subprocess  # child processes without a black console window (Issue #482)  # noqa: E402

KEY_ENV = "ANTHROPIC_CREDIT_API_KEY"
DEFAULT_MODEL = "claude-opus-5-5"      # $4/$20 per MTok・キャッシュ読み $0.20（2026-12-05 料金表）。消える前提のお金なので質を取る
FALLBACK_MODEL = "claude-sonnet-5-5"
DEFAULT_MAX_USD = 5.0                   # 1回の上限。超えたら SDK が error_max_budget_usd で止める
CYCLE_DAY = int(os.environ.get("CLAUDE_CREDIT_CYCLE_DAY", "18"))   # Console「付与日 2026年11月18日」
BUDGET_USD = float(os.environ.get("CLAUDE_CREDIT_BUDGET_USD", "140"))
LAST_DAYS_BUDGET_USD = float(os.environ.get("CLAUDE_CREDIT_LAST_DAYS_BUDGET_USD", "195"))
LAST_DAYS = 4
JST = datetime.timezone(datetime.timedelta(hours=9))
KEY_RE = re.compile(r"^sk-ant-[A-Za-z0-9_\-]{20,}$")
# 鍵より上位で選ばれる認証（ANTHROPIC_AUTH_TOKEN は API キーより優先）と、サブスクのトークンは子に渡さない。
DROP_ENV = ("ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_PROFILE",
            "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "CLAUDECODE")


def ledger_path():
    base = os.path.join(os.environ.get("LOCALAPPDATA", os.path.expanduser("~")), "llm-proxy")
    os.makedirs(base, exist_ok=True)
    return os.path.join(base, "claude-credit-ledger.jsonl")


def cycle_bounds(now):
    """(このサイクルの始まり, 次の付与日) を JST の CYCLE_DAY 0:00 で返す。"""
    now = now.astimezone(JST)
    start = now.replace(day=CYCLE_DAY, hour=0, minute=0, second=0, microsecond=0) if now.day >= CYCLE_DAY else None
    if start is None:
        y, m = (now.year, now.month - 1) if now.month > 1 else (now.year - 1, 12)
        start = datetime.datetime(y, m, CYCLE_DAY, tzinfo=JST)
    y, m = (start.year, start.month + 1) if start.month < 12 else (start.year + 1, 1)
    return start, datetime.datetime(y, m, CYCLE_DAY, tzinfo=JST)


def in_last_days(now):
    """次の付与日まで LAST_DAYS 日以内か（残しても消える期間）。"""
    _, nxt = cycle_bounds(now)
    return (nxt - now.astimezone(JST)).total_seconds() <= LAST_DAYS * 86400


def budget_now(now):
    return LAST_DAYS_BUDGET_USD if in_last_days(now) else BUDGET_USD


def spent_this_cycle(now, path=None):
    start, _ = cycle_bounds(now)
    total = 0.0
    try:
        with open(path or ledger_path(), encoding="utf-8") as f:
            for line in f:
                try:
                    rec = json.loads(line)
                    if datetime.datetime.fromisoformat(rec["at"]) >= start:
                        total += float(rec.get("cost_usd") or 0)
                except (ValueError, KeyError):
                    continue
    except FileNotFoundError:
        pass
    return round(total, 4)


def over_budget(now=None, path=None):
    """使ってよい額を超えていれば理由の文字列。dispatch の run_one が「飛ばす」に使う。"""
    now = now or datetime.datetime.now(datetime.timezone.utc)
    spent, cap = spent_this_cycle(now, path), budget_now(now)
    if spent >= cap:
        return "API クレジットのこのサイクルの使用 $%.2f が上限 $%.0f に達した（次の付与 %s）" % (
            spent, cap, cycle_bounds(now)[1].strftime("%m/%d"))
    return None


def record(cost, model, cwd, ok, path=None):
    rec = {"at": datetime.datetime.now(JST).isoformat(timespec="seconds"), "cost_usd": cost or 0,
           "model": model, "cwd": os.path.basename(os.path.abspath(cwd or ".")), "ok": bool(ok)}
    with open(path or ledger_path(), "a", encoding="utf-8") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")


def sdk_env(key):
    """SDK の子プロセスへ渡す環境。鍵はここでだけ ANTHROPIC_API_KEY にする（PC 全体には置かない）。"""
    for k in DROP_ENV:
        os.environ.pop(k, None)
    return {"ANTHROPIC_API_KEY": key, "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1"}


async def _run(prompt, cwd, model, max_usd, allowed, disallowed, key, max_turns=None, tools=True):
    from claude_agent_sdk import query, ClaudeAgentOptions, ResultMessage, AssistantMessage, TextBlock
    opts = ClaudeAgentOptions(
        cwd=cwd, model=model, fallback_model=FALLBACK_MODEL if model != FALLBACK_MODEL else None,
        max_budget_usd=max_usd, max_turns=max_turns, env=sdk_env(key),
        allowed_tools=allowed if tools else [], disallowed_tools=disallowed,
        permission_mode="acceptEdits" if tools else "default",
        setting_sources=["user", "project", "local"] if tools else [],
    )
    result = None
    async for msg in query(prompt=prompt, options=opts):
        if isinstance(msg, AssistantMessage):
            for b in msg.content:
                if isinstance(b, TextBlock) and b.text.strip():
                    print(b.text.strip(), flush=True)
        elif isinstance(msg, ResultMessage):
            result = msg
    return result


def call(prompt, cwd, model, max_usd, allowed, disallowed, key, **kw):
    import anyio
    return anyio.run(lambda: _run(prompt, cwd, model, max_usd, allowed, disallowed, key, **kw))


def cmd_run(a):
    key = os.environ.get(KEY_ENV, "")
    if not key:
        print("# FAILED: %s not set (python claude_credit.py receive-key で入れる)" % KEY_ENV)
        return 2
    reason = over_budget()
    if reason:
        print("# FAILED: " + reason)
        return 2
    allowed = [t for t in (a.allowed or "").split(",") if t]
    disallowed = [t for t in (a.disallowed or "").split(",") if t]
    try:
        res = call(a.task, a.cwd, a.model, a.max_usd, allowed, disallowed, key)
    except Exception as e:  # SDK の起動失敗・API の拒否。費用は分からないので 0 で記録しない
        print("# FAILED: claude-api: %s" % str(e)[:500])
        return 1
    cost = (res.total_cost_usd if res else 0) or 0
    ok = bool(res) and not res.is_error and res.subtype == "success"
    record(cost, a.model, a.cwd, ok)
    print("# claude-api: subtype=%s cost_usd=%.4f turns=%s" % (res.subtype if res else None, cost, res.num_turns if res else 0))
    if res and res.is_error:
        print("# FAILED: %s %s" % (res.subtype, (res.errors or [res.result or ""])[0][:300]))
    return 0 if ok else 1


def cmd_status(_a):
    now = datetime.datetime.now(datetime.timezone.utc)
    start, nxt = cycle_bounds(now)
    spent, cap = spent_this_cycle(now), budget_now(now)
    print(json.dumps({"keySet": bool(os.environ.get(KEY_ENV) or read_user_env(KEY_ENV)), "cycleStart": start.isoformat(),
                      "nextGrant": nxt.isoformat(), "spentUsd": spent, "budgetUsd": cap,
                      "leftUsd": round(max(cap - spent, 0), 2), "ledger": ledger_path()}, ensure_ascii=False))
    return 0


# ---- 鍵の受け取り（Windows）: 人がするのは Console で「キーを作成」→コピーだけ。鍵は画面にもログにも出さない -------------

def read_clipboard():
    try:
        return win_subprocess.run(["powershell", "-NoProfile", "-Command", "Get-Clipboard -Raw"], capture_output=True,
                              text=True, timeout=15).stdout.strip()
    except Exception:
        return ""


def clear_clipboard():
    try:
        import ctypes
        u = ctypes.windll.user32
        if u.OpenClipboard(None):
            u.EmptyClipboard()
            u.CloseClipboard()
    except Exception:
        pass


def read_user_env(name):
    if os.name != "nt":
        return None
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as k:
            return winreg.QueryValueEx(k, name)[0]
    except OSError:
        return None


def write_user_env(name, value):
    """setx と違い、値をコマンドラインに載せない（プロセス一覧に鍵が出ない）。新しく開くプログラムから見える。"""
    import ctypes, winreg
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment", 0, winreg.KEY_SET_VALUE) as k:
        winreg.SetValueEx(k, name, 0, winreg.REG_SZ, value)
    ctypes.windll.user32.SendMessageTimeoutW(0xFFFF, 0x001A, 0, "Environment", 0x0002, 5000, None)


def cmd_receive_key(a):
    if os.name != "nt":
        print("# FAILED: receive-key は会社PC（Windows）で走らせる")
        return 2
    first = read_clipboard()
    deadline = time.time() + a.wait_min * 60
    print("waiting: Console で作ったキーをコピーすると自動で進みます（最長 %d 分）" % a.wait_min, flush=True)
    while time.time() < deadline:
        cur = read_clipboard()
        if KEY_RE.match(cur) and (a.accept_existing or cur != first):
            res = None
            try:
                res = call("Reply with exactly: OK", os.getcwd(), "claude-haiku-5-5", 0.05, [], [], cur, max_turns=1, tools=False)
            except Exception as e:
                print("# FAILED: test call: %s" % str(e)[:200])
            if not res or res.is_error:
                print("# FAILED: この鍵では呼べなかった（%s）。別の鍵をコピーし直すと続きます" % (res.subtype if res else "error"), flush=True)
                first = cur
                continue
            write_user_env(KEY_ENV, cur)
            clear_clipboard()
            record(res.total_cost_usd, "claude-haiku-5-5", ".", True)
            print("done: key length %d saved to user env %s, test call OK (cost $%.4f). clipboard cleared." % (
                len(cur), KEY_ENV, res.total_cost_usd or 0))
            return 0
        time.sleep(2)
    print("# FAILED: timeout (no sk-ant- key copied)")
    return 1


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--cwd", default=os.getcwd())
    r.add_argument("--model", default=DEFAULT_MODEL)
    r.add_argument("--max-usd", type=float, default=DEFAULT_MAX_USD)
    r.add_argument("--allowed", default="Read,Write,Edit,Glob,Grep,Bash")
    r.add_argument("--disallowed", default="")
    r.add_argument("task")
    sub.add_parser("status")
    k = sub.add_parser("receive-key")
    k.add_argument("--wait-min", type=int, default=30)
    k.add_argument("--accept-existing", action="store_true", help="起動前からクリップボードにある鍵も受け取る")
    a = ap.parse_args(argv)
    return {"run": cmd_run, "status": cmd_status, "receive-key": cmd_receive_key}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
