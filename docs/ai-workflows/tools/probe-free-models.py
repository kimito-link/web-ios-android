"""probe-free-models.py — 今タダで使えるモデルを毎回ネットから拾い、小さなコーディング問題で実際に試して順位を残す。

なぜ要るか（2026-12-10 りんく「まだ無料でつかえる性能のいいものあるはず」）:
  無料のモデルは OpenCode Zen・OpenRouter の :free に次々出ては消える（12/10 時点で Zen 11本・OpenRouter 15本）。
  dispatch に名前を1つずつ書き足す形だと、新しい無料モデルに気づかず、消えたモデルを呼び続ける。
  そこで「一覧はネットから・良し悪しは実地の小テストで」決め、結果を FREE_RANK_FILE に書く。
  dispatch の --brain free はこのファイルの上位から順に使う（無ければ dispatch.FREE_FALLBACK_POOL）。

2026-12-14: 3つ目の入口に Kilo Gateway（鍵なし・匿名・IP あたり 200回/時）を足した。値段が入出力とも 0 のものを
  kilofree/<id> として試す。鍵を渡さないので有料のモデルは断られる（課金されない）。鍵が無いクラウドでも probe できる。

2026-12-29: 4つ目の入口に AIHubMix（メールか OAuth で登録・カード不要）を足した。鍵 AIHUBMIX_API_KEY があるときだけ、
  名前が -free で終わるものを aihubmix/<id> として試す（coding 系は1モデルあたり 100〜500回/日。probe の数回は収まる）。

使い方（会社PC。鍵 OPENCODE_API_KEY・OPENROUTER_API_KEY は opencode が読む。Kilo は鍵なし）:
  python docs/ai-workflows/tools/probe-free-models.py            # 全部試して書く（1本最大120秒）
  python docs/ai-workflows/tools/probe-free-models.py --list     # 一覧だけ（試さない）
  python docs/ai-workflows/tools/probe-free-models.py --only kilofree/   # 一部だけ試す（試していないモデルの前回の結果は残す）

課金しない: Zen は id が -free で終わるもの、OpenRouter は :free で終わるものだけを試す。
"""
import argparse, importlib.util, json, os, re, subprocess, sys, tempfile, time, urllib.request
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import win_subprocess  # child processes without a black console window (Issue #482)  # noqa: E402

# Kilo の接続先の書き方は dispatch.py が正本（同じ設定で probe と本番を動かす）
_spec = importlib.util.spec_from_file_location("dispatch", os.path.join(os.path.dirname(os.path.abspath(__file__)), "dispatch.py"))
dispatch = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(dispatch)

FREE_RANK_FILE = os.path.join(os.path.expanduser("~"), ".ai-runs", "free-models.json")
ZEN_URL = "https://opencode.ai/zen/v1/models"
OPENROUTER_URL = "https://openrouter.ai/api/v1/models"
KILO_URL = dispatch.KILO_FREE_BASE_URL + "/models"
AIHUBMIX_URL = "https://aihubmix.com/api/v1/models"  # 鍵なしで読める。呼ぶのは鍵があるときだけ
SKIP = re.compile(r"lyria|omni|nano|1\.7b|toolcall|openrouter/free$", re.I)  # 音楽・画像向け・小さすぎる・ルーター

TASK = ("Write a Python function `merge_intervals(xs)` that takes a list of [start, end] integer pairs and returns the "
        "merged, sorted list of non-overlapping intervals (touching intervals like [1,2],[2,3] merge). "
        "Reply with ONLY one ```python code block, no explanation, do not create files.")
TESTS = """
assert merge_intervals([]) == []
assert merge_intervals([[1,3],[2,6],[8,10],[15,18]]) == [[1,6],[8,10],[15,18]]
assert merge_intervals([[1,4],[4,5]]) == [[1,5]]
assert merge_intervals([[5,7],[1,2]]) == [[1,2],[5,7]]
assert merge_intervals([[1,10],[2,3],[4,5]]) == [[1,10]]
print("PASS")
"""


def _get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "probe-free-models"}), timeout=20) as r:
        return json.load(r)


def free_models():
    """opencode の -m に渡せる名前の一覧（Zen の -free・OpenRouter の :free）。"""
    out = []
    try:
        out += ["opencode/" + m["id"] for m in _get(ZEN_URL).get("data", []) if m.get("id", "").endswith("-free")]
    except Exception as e:
        print(f"[probe] Zen の一覧が取れない: {e}", file=sys.stderr)
    try:
        out += ["openrouter/" + m["id"] for m in _get(OPENROUTER_URL).get("data", []) if m.get("id", "").endswith(":free")]
    except Exception as e:
        print(f"[probe] OpenRouter の一覧が取れない: {e}", file=sys.stderr)
    try:
        out += [dispatch.KILO_FREE_PREFIX + m["id"] for m in _get(KILO_URL).get("data", []) if kilo_is_zero_price(m)]
    except Exception as e:
        print(f"[probe] Kilo の一覧が取れない: {e}", file=sys.stderr)
    if os.environ.get("AIHUBMIX_API_KEY"):
        try:
            out += aihubmix_free_ids(_get(AIHUBMIX_URL))
        except Exception as e:
            print(f"[probe] AIHubMix の一覧が取れない: {e}", file=sys.stderr)
    return [m for m in out if not SKIP.search(m)]


def aihubmix_free_ids(listing):
    """AIHubMix の一覧から -free で終わる名前だけ（:free の古い行や有料の双子は入れない）。
    名前に加えて、一覧に値段が載っていれば入出力とも 0、種類が載っていれば llm のものだけ（2026-12-29 の別AIレビュー:
    名前だけだと、-free の名前のまま値段が付いた行も通る。種類 decision の span-01-lite-free などは文章を書けず試すだけ無駄）。"""
    rows = listing.get("data", listing) if isinstance(listing, dict) else listing
    out = []
    for m in rows:
        if not isinstance(m, dict):
            continue
        i = m.get("id") or m.get("model_id") or ""
        if not i.endswith("-free") or "/" in i:
            continue
        if "pricing" in m and not aihubmix_is_zero_price(m):
            continue
        if m.get("types") and "llm" not in str(m["types"]).split(","):
            continue
        out.append(dispatch.AIHUBMIX_PREFIX + i)
    return out


def aihubmix_is_zero_price(m):
    """AIHubMix の値段は input・output（Kilo の prompt・completion とは名前が違う）。読めなければ有料扱い。"""
    p = m.get("pricing") or {}
    try:
        return float(p.get("input", 1)) == 0 and float(p.get("output", 1)) == 0
    except (TypeError, ValueError):
        return False


def kilo_is_zero_price(m):
    p = m.get("pricing") or {}
    try:
        return float(p.get("prompt", 1)) == 0 and float(p.get("completion", 1)) == 0
    except (TypeError, ValueError):
        return False


def opencode_env(model):
    env = dict(os.environ)
    conf = dispatch.free_provider_config(model)
    if conf:
        env["OPENCODE_CONFIG_CONTENT"] = json.dumps(conf)
    return env


def extract_code(text):
    blocks = re.findall(r"```(?:python|py)?\s*\n(.*?)```", text, re.S)
    return max(blocks, key=len) if blocks else ""


def probe(model, timeout=120):
    t0 = time.time()
    with tempfile.TemporaryDirectory() as d:
        try:
            # stdin を閉じる: opencode run は標準入力がパイプだと読み切るまで待つ（12/14 クラウドの裏で11本とも120秒切れ）
            p = win_subprocess.run(["opencode", "run", "-m", model, TASK], cwd=d, capture_output=True, text=True,
                               stdin=subprocess.DEVNULL,
                               encoding="utf-8", errors="replace", timeout=timeout, shell=(os.name == "nt"),
                               env=opencode_env(model))
            out = (p.stdout or "") + (p.stderr or "")
        except subprocess.TimeoutExpired:
            return {"model": model, "ok": False, "secs": timeout, "why": "timeout"}
        code = extract_code(out)
        if not code:
            return {"model": model, "ok": False, "secs": round(time.time() - t0), "why": (out.strip().splitlines() or ["no output"])[-1][:160]}
        f = os.path.join(d, "t.py")
        with open(f, "w", encoding="utf-8") as fh:
            fh.write(code + "\n" + TESTS)
        r = win_subprocess.run([sys.executable, "-I", f], capture_output=True, text=True, timeout=20)
        ok = "PASS" in r.stdout
        return {"model": model, "ok": ok, "secs": round(time.time() - t0), "why": "" if ok else (r.stderr.strip().splitlines() or ["wrong"])[-1][:160]}


def rank(results):
    """通ったものを速い順に。通らなかったものは後ろ（dispatch は ok だけ使う）。"""
    return sorted(results, key=lambda x: (not x["ok"], x["secs"]))


def merge(old, new):
    """--only で一部だけ試したとき、試していないモデルの前回の結果を残す（順位ファイルを一部の結果で潰さない）。"""
    tried = {r["model"] for r in new}
    return rank([r for r in old if r.get("model") not in tried] + list(new))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--timeout", type=int, default=120)
    ap.add_argument("--only", default="", help="名前にこの文字列を含むものだけ（例 kilofree/）")
    a = ap.parse_args()
    models = [m for m in free_models() if a.only in m]
    if a.list:
        print("\n".join(models))
        return 0
    results = []
    for m in models:
        r = probe(m, a.timeout)
        print(f"[probe] {'OK ' if r['ok'] else 'NG '} {r['secs']:>4}s {m} {r['why']}", flush=True)
        results.append(r)
    os.makedirs(os.path.dirname(FREE_RANK_FILE), exist_ok=True)
    ranked = rank(results)
    if a.only:
        try:
            with open(FREE_RANK_FILE, encoding="utf-8") as fh:
                ranked = merge(json.load(fh).get("models", []), results)
        except (OSError, ValueError):
            pass
    data = {"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "models": ranked}
    with open(FREE_RANK_FILE, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=1)
    good = [r["model"] for r in data["models"] if r["ok"]]
    now_ok = sum(1 for r in results if r["ok"])
    # 今回試した分と、--only で前回の結果を残したファイル全体とは数える範囲が違うので分けて出す（12/14 PC で「21/11」と出た）
    print(f"[probe] 今回 {now_ok}/{len(results)} 通った（順位ファイル全体 {len(good)}/{len(data['models'])}） → {FREE_RANK_FILE}")
    return 0 if good else 1


if __name__ == "__main__":
    sys.exit(main())
