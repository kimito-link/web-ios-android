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
  python claude_credit.py receive-key [--expires none|YYYY-MM-DD]   # クリップボードの sk-ant- を試し呼びしてユーザー環境変数へ（画面に鍵は出さない）
  python claude_credit.py probe-profile   # 鍵なし（ant auth login のプロフィール）で SDK が動くかを試し、結果を状態ファイルに残す
  python claude_credit.py confirm-profile --billed-to-credit yes|no   # 試し呼びがクレジットから引かれたか（Console の使用量で AI が確かめた結果）

鍵の発行を人の手なしにする（Issue #310、2026-12-05）:
  - API キーは Console の画面でしか作れない（Admin API は一覧・無効化のみ）。キットの決まりで鍵は AI が作らない。
  - だから①鍵を「期限なし」（無理なら1年）で作ってもらい、受け取り時に期限を状態ファイルへ記録する。status が
    期限の30日前から renewDue を出し、期限切れの鍵では run しない（年1回以下・前もって分かる形に縮める）。
  - ②Agent SDK が Anthropic プロフィール（ant auth login の OAuth・鍵なし）で besttrust 組織のクレジットに課金されると
    PC で実測できたら、鍵そのものが要らなくなる。probe-profile で試し呼び → AI が Console の使用量を読み、
    クレジットから引かれていたら confirm-profile --billed-to-credit yes。以後、鍵が無くても（期限切れでも）プロフィールで動く。
    確かめるまではプロフィールを使わない（サブスクの枠や購入残高から引かれる道を、確かめずに開けない）。

使ってよい額（帳簿の合計で判断。組織の月上限 $200・自動チャージ off は Console 側で別に効いている）:
  - ふだん: $140 まで（ワークスペース kimito-Link-Voice の月上限 $60 を本番の声のアプリに残す）
  - 次の付与日（毎月18日）の4日前から: $195 まで（残しても消えるので使い切る。声のアプリは 12/5 時点で $0.01 しか使っていない）
"""
import argparse, datetime, json, os, re, subprocess, sys, time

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


RENEW_DAYS = 30   # 鍵の期限のこの日数前から status が renewDue を出す


def state_dir():
    base = os.path.join(os.environ.get("LOCALAPPDATA", os.path.expanduser("~")), "llm-proxy")
    os.makedirs(base, exist_ok=True)
    return base


def ledger_path():
    return os.path.join(state_dir(), "claude-credit-ledger.jsonl")


def auth_state_path():
    return os.path.join(state_dir(), "claude-credit-auth.json")


def load_auth_state(path=None):
    """{"key": {"receivedAt", "expires": "none"|"YYYY-MM-DD", "fingerprint"}, "profile": {"probedAt", "ok", "verified", ...}}。鍵の中身は書かない。"""
    try:
        with open(path or auth_state_path(), encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, ValueError):
        return {}


def save_auth_state(state, path=None):
    with open(path or auth_state_path(), "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, indent=1)


def fingerprint(key):
    import hashlib
    return hashlib.sha256(key.encode()).hexdigest()[:12]


def key_days_left(state, now):
    """鍵の期限までの日数。期限なし・記録なしは None。"""
    exp = (state.get("key") or {}).get("expires")
    if not exp or exp == "none":
        return None
    try:
        d = datetime.date.fromisoformat(exp)
    except ValueError:
        return None
    return (d - now.astimezone(JST).date()).days


def choose_auth(now=None, state=None, key=None):
    """("key", 鍵) / ("profile", None) / (None, 理由)。鍵が使えれば鍵、だめなら確かめ済みのプロフィール。"""
    now = now or datetime.datetime.now(datetime.timezone.utc)
    state = load_auth_state() if state is None else state
    key = os.environ.get(KEY_ENV, "") if key is None else key
    reasons = []
    if key:
        left = key_days_left(state, now)
        rec = state.get("key") or {}
        if left is not None and left < 0 and rec.get("fingerprint") in (None, fingerprint(key)):
            reasons.append("%s expired on %s" % (KEY_ENV, rec.get("expires")))
        elif rec.get("invalid") and rec.get("fingerprint") == fingerprint(key):
            reasons.append("%s was rejected by the API (401)" % KEY_ENV)
        else:
            return "key", key
    else:
        reasons.append("%s not set" % KEY_ENV)
    if (state.get("profile") or {}).get("verified"):
        return "profile", None
    return None, "; ".join(reasons) + "（python claude_credit.py receive-key で入れる。鍵なしは probe-profile→confirm-profile で確かめてから）"


def unavailable_reason(now=None, ledger=None, state=None):
    """dispatch が claude-api を飛ばす理由（認証が無い・上限に達した）。使えるなら None。"""
    mode, val = choose_auth(now, state)
    if mode is None:
        return val
    return over_budget(now, ledger)


def cycle_bounds(now):
    """(このサイクルの始まり, 次の付与日) を JST の CYCLE_DAY 0:00 で返す。"""
    now = now.astimezone(JST)
    start = now.replace(day=CYCLE_DAY, hour=0, minute=0, second=0, microsecond=0) if now.day >= CYCLE_DAY else None
    if start is None:
        y, m = (now.year, now.month - 1) if now.month > 1 else (now.year - 1, 12)
        start = datetime.datetime(y, m, CYCLE_DAY, tzinfo=JST)
    y, m = (start.year, start.month + 1) if start.month < 12 else (start.year + 1, 1)
    return start, datetime.datetime(y, m, CYCLE_DAY, tzinfo=JST)


def budget_now(now):
    _, nxt = cycle_bounds(now)
    return LAST_DAYS_BUDGET_USD if (nxt - now.astimezone(JST)).total_seconds() <= LAST_DAYS * 86400 else BUDGET_USD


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


def record(cost, model, cwd, ok, path=None, auth="key"):
    rec = {"at": datetime.datetime.now(JST).isoformat(timespec="seconds"), "cost_usd": cost or 0,
           "model": model, "cwd": os.path.basename(os.path.abspath(cwd or ".")), "ok": bool(ok), "auth": auth}
    with open(path or ledger_path(), "a", encoding="utf-8") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")


def sdk_env(key):
    """SDK の子プロセスへ渡す環境。鍵はここでだけ ANTHROPIC_API_KEY にする（PC 全体には置かない）。
    key=None はプロフィール認証（ant auth login）: 鍵とサブスクのトークンを外し、ANTHROPIC_PROFILE だけ残す。"""
    profile = os.environ.get("ANTHROPIC_PROFILE")
    for k in DROP_ENV + (("ANTHROPIC_API_KEY",) if key is None else ()):
        os.environ.pop(k, None)
    env = {"CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1"}
    if key is None:
        if profile:
            env["ANTHROPIC_PROFILE"] = profile
    else:
        env["ANTHROPIC_API_KEY"] = key
    return env


INIT_INFO = {}   # SDK の init メッセージから取った apiKeySource 等（プロフィールの実測で、どの認証が使われたかを残す）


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
        if getattr(msg, "subtype", None) == "init" and isinstance(getattr(msg, "data", None), dict):
            INIT_INFO.clear()
            INIT_INFO.update({k: msg.data.get(k) for k in ("apiKeySource", "model") if k in msg.data})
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


def is_auth_error(text):
    t = (text or "").lower()
    return "401" in t or "invalid x-api-key" in t or "authentication_error" in t or "invalid api key" in t


def mark_key_invalid(key):
    st = load_auth_state()
    rec = st.setdefault("key", {})
    if rec.get("fingerprint") in (None, fingerprint(key)):
        rec.update({"fingerprint": fingerprint(key), "invalid": True,
                    "invalidAt": datetime.datetime.now(JST).isoformat(timespec="seconds")})
        save_auth_state(st)


def cmd_run(a):
    mode, key = choose_auth()
    if mode is None:
        print("# FAILED: " + key)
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
        if mode == "key" and is_auth_error(str(e)):
            mark_key_invalid(key)   # 次から鍵を飛ばし、status が renewDue を出す
        print("# FAILED: claude-api(%s): %s" % (mode, str(e)[:500]))
        return 1
    cost = (res.total_cost_usd if res else 0) or 0
    ok = bool(res) and not res.is_error and res.subtype == "success"
    record(cost, a.model, a.cwd, ok, auth=mode)
    print("# claude-api(" + mode + "): subtype=%s cost_usd=%.4f turns=%s" % (res.subtype if res else None, cost, res.num_turns if res else 0))
    if res and res.is_error:
        detail = (res.errors or [res.result or ""])[0]
        if mode == "key" and is_auth_error(detail):
            mark_key_invalid(key)
        print("# FAILED: %s %s" % (res.subtype, detail[:300]))
    return 0 if ok else 1


def status_dict(now, state, key):
    """status の中身。renewDue=True は「鍵の作り直しを りんくに頼む時期」（期限30日前・期限切れ・401）。
    確かめ済みのプロフィールがあれば鍵が無くても動くので renewDue は立てない。"""
    start, nxt = cycle_bounds(now)
    spent, cap = spent_this_cycle(now), budget_now(now)
    rec, prof = state.get("key") or {}, state.get("profile") or {}
    left = key_days_left(state, now)
    key_set = bool(key)
    key_bad = (not key_set) or rec.get("invalid") or (left is not None and left <= RENEW_DAYS)
    mode, _ = choose_auth(now, state, key=key or "")
    return {"auth": mode, "keySet": key_set, "keyExpires": rec.get("expires"), "keyDaysLeft": left,
            "keyInvalid": bool(rec.get("invalid")), "profileVerified": bool(prof.get("verified")),
            "renewDue": bool(key_bad and not prof.get("verified")),
            "cycleStart": start.isoformat(), "nextGrant": nxt.isoformat(), "spentUsd": spent, "budgetUsd": cap,
            "leftUsd": round(max(cap - spent, 0), 2), "ledger": ledger_path()}


def cmd_status(_a):
    now = datetime.datetime.now(datetime.timezone.utc)
    key = os.environ.get(KEY_ENV) or read_user_env(KEY_ENV) or ""   # 中身は出さない（有無と期限だけ）
    print(json.dumps(status_dict(now, load_auth_state(), key), ensure_ascii=False))
    return 0


def cmd_probe_profile(_a):
    """鍵なし（プロフィール）で Haiku を1回呼び、使われた認証（apiKeySource）と費用を状態ファイルに残す。
    課金先（besttrust 組織のクレジットか）はここでは分からないので verified は立てない。AI が Console の使用量
    （https://platform.claude.com/usage）を読んで確かめ、confirm-profile で記録する。"""
    res, err = None, None
    try:
        res = call("Reply with exactly: OK", os.getcwd(), "claude-haiku-5-5", 0.05, [], [], None, max_turns=1, tools=False)
    except Exception as e:
        err = str(e)[:300]
    ok = bool(res) and not res.is_error
    st = load_auth_state()
    st["profile"] = {"probedAt": datetime.datetime.now(JST).isoformat(timespec="seconds"), "ok": ok,
                     "apiKeySource": INIT_INFO.get("apiKeySource"), "costUsd": (res.total_cost_usd if res else 0) or 0,
                     "error": err or (None if ok else (res.subtype if res else "no result")), "verified": False}
    save_auth_state(st)
    if ok:
        record(res.total_cost_usd, "claude-haiku-5-5", ".", True, auth="profile")
    print(json.dumps(st["profile"], ensure_ascii=False))
    if ok:
        print("next: Console の使用量で、この時刻の Haiku 呼び出しが besttrust 組織・クレジットから引かれたかを確かめ、"
              "confirm-profile --billed-to-credit yes|no で記録する")
    return 0 if ok else 1


def cmd_confirm_profile(a):
    st = load_auth_state()
    prof = st.get("profile") or {}
    if a.billed_to_credit == "yes" and not prof.get("ok"):
        print("# FAILED: probe-profile が通っていない（先に probe-profile）")
        return 2
    prof.update({"verified": a.billed_to_credit == "yes",
                 "confirmedAt": datetime.datetime.now(JST).isoformat(timespec="seconds"), "note": a.note or ""})
    st["profile"] = prof
    save_auth_state(st)
    print(json.dumps(prof, ensure_ascii=False))
    return 0


# ---- 鍵の受け取り（Windows）: 人がするのは Console で「キーを作成」→コピーだけ。鍵は画面にもログにも出さない -------------

def read_clipboard():
    try:
        return subprocess.run(["powershell", "-NoProfile", "-Command", "Get-Clipboard -Raw"], capture_output=True,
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
            st = load_auth_state()
            st["key"] = {"receivedAt": datetime.datetime.now(JST).isoformat(timespec="seconds"),
                         "expires": a.expires, "fingerprint": fingerprint(cur)}
            save_auth_state(st)
            record(res.total_cost_usd, "claude-haiku-5-5", ".", True)
            print("done: key length %d saved to user env %s, expires %s, test call OK (cost $%.4f). clipboard cleared." % (
                len(cur), KEY_ENV, a.expires, res.total_cost_usd or 0))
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
    k.add_argument("--expires", type=expires_arg, default="none",
                   help="Console で選んだ期限。none（期限なし・既定）か YYYY-MM-DD。期限の30日前から status が renewDue を出す")
    sub.add_parser("probe-profile")
    c = sub.add_parser("confirm-profile")
    c.add_argument("--billed-to-credit", choices=["yes", "no"], required=True)
    c.add_argument("--note", default="")
    a = ap.parse_args(argv)
    return {"run": cmd_run, "status": cmd_status, "receive-key": cmd_receive_key,
            "probe-profile": cmd_probe_profile, "confirm-profile": cmd_confirm_profile}[a.cmd](a)


def expires_arg(v):
    if v == "none":
        return v
    datetime.date.fromisoformat(v)
    return v


if __name__ == "__main__":
    sys.exit(main())
