"""probe-free-models.py — 今タダで使えるモデルを毎回ネットから拾い、小さなコーディング問題で実際に試して順位を残す。

なぜ要るか（2026-12-10 りんく「まだ無料でつかえる性能のいいものあるはず」）:
  無料のモデルは OpenCode Zen・OpenRouter の :free に次々出ては消える（12/10 時点で Zen 11本・OpenRouter 15本）。
  dispatch に名前を1つずつ書き足す形だと、新しい無料モデルに気づかず、消えたモデルを呼び続ける。
  そこで「一覧はネットから・良し悪しは実地の小テストで」決め、結果を FREE_RANK_FILE に書く。
  dispatch の --brain free はこのファイルの上位から順に使う（無ければ dispatch.FREE_FALLBACK_POOL）。

使い方（会社PC。鍵 OPENCODE_API_KEY・OPENROUTER_API_KEY は opencode が読む）:
  python docs/ai-workflows/tools/probe-free-models.py            # 全部試して書く（1本最大120秒）
  python docs/ai-workflows/tools/probe-free-models.py --list     # 一覧だけ（試さない）

課金しない: Zen は id が -free で終わるもの、OpenRouter は :free で終わるものだけを試す。
"""
import argparse, json, os, re, subprocess, sys, tempfile, time, urllib.request

FREE_RANK_FILE = os.path.join(os.path.expanduser("~"), ".ai-runs", "free-models.json")
ZEN_URL = "https://opencode.ai/zen/v1/models"
OPENROUTER_URL = "https://openrouter.ai/api/v1/models"
SKIP = re.compile(r"lyria|omni|nano|1\.7b|toolcall|^openrouter/openrouter/free$", re.I)  # 音楽・画像向け・小さすぎる・ルーター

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
    return [m for m in out if not SKIP.search(m)]


def extract_code(text):
    blocks = re.findall(r"```(?:python|py)?\s*\n(.*?)```", text, re.S)
    return max(blocks, key=len) if blocks else ""


def probe(model, timeout=120):
    t0 = time.time()
    with tempfile.TemporaryDirectory() as d:
        try:
            p = subprocess.run(["opencode", "run", "-m", model, TASK], cwd=d, capture_output=True, text=True,
                               encoding="utf-8", errors="replace", timeout=timeout, shell=(os.name == "nt"))
            out = (p.stdout or "") + (p.stderr or "")
        except subprocess.TimeoutExpired:
            return {"model": model, "ok": False, "secs": timeout, "why": "timeout"}
        code = extract_code(out)
        if not code:
            return {"model": model, "ok": False, "secs": round(time.time() - t0), "why": (out.strip().splitlines() or ["no output"])[-1][:160]}
        f = os.path.join(d, "t.py")
        with open(f, "w", encoding="utf-8") as fh:
            fh.write(code + "\n" + TESTS)
        r = subprocess.run([sys.executable, "-I", f], capture_output=True, text=True, timeout=20)
        ok = "PASS" in r.stdout
        return {"model": model, "ok": ok, "secs": round(time.time() - t0), "why": "" if ok else (r.stderr.strip().splitlines() or ["wrong"])[-1][:160]}


def rank(results):
    """通ったものを速い順に。通らなかったものは後ろ（dispatch は ok だけ使う）。"""
    return sorted(results, key=lambda x: (not x["ok"], x["secs"]))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--timeout", type=int, default=120)
    a = ap.parse_args()
    models = free_models()
    if a.list:
        print("\n".join(models))
        return 0
    results = []
    for m in models:
        r = probe(m, a.timeout)
        print(f"[probe] {'OK ' if r['ok'] else 'NG '} {r['secs']:>4}s {m} {r['why']}", flush=True)
        results.append(r)
    os.makedirs(os.path.dirname(FREE_RANK_FILE), exist_ok=True)
    data = {"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "models": rank(results)}
    with open(FREE_RANK_FILE, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=1)
    good = [r["model"] for r in data["models"] if r["ok"]]
    print(f"[probe] 通った {len(good)}/{len(results)} → {FREE_RANK_FILE}")
    return 0 if good else 1


if __name__ == "__main__":
    sys.exit(main())
