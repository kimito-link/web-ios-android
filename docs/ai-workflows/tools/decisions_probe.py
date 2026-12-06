#!/usr/bin/env python3
"""Measure the Gemini Decisions API (gemini-decision-1) with the user's own key: reachability, latency, failure rate
(503/429), and quality on the one job we would hand it - "can this task be delegated to a cheaper brain, or is it
judgment work Claude must do?" (the question dispatch.py's CLAUDE_ONLY_KINDS regex answers today).

Read-only: it sends public task sentences only (the free tier may use inputs to improve Google's products, so never
point it at private data). The key comes from GEMINI_API_KEY and is never printed.

  python decisions_probe.py                  # quality set + a burst of --burst requests at --concurrency
  python decisions_probe.py --burst 0        # quality only
  python decisions_probe.py --out state.json # also write the result where another session can read it
"""
import argparse
import concurrent.futures as cf
import json
import os
import statistics
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/decisions"
MODEL = "gemini-decision-1"

QUESTION = {
    "kind": {
        "type": "choice",
        "instructions": ("This is a task given to an AI coding agent. Decide whether a cheaper AI can do it and a "
                         "machine check (tests, type check, lint, a script) can decide pass/fail, or whether it needs "
                         "human-level judgment that no test can grade."),
        "criteria": {
            "mechanical": "Mechanical work whose result a test, linter, type check or script can grade "
                          "(fix a failing test, rename, add a field, fix a broken link, bump a version, refactor).",
            "design": "Decide an architecture, a policy or a plan.",
            "look": "Visual design, UI/UX, colors, layout, how a page looks or feels.",
            "review": "Review, audit or inspect someone's work and give a verdict.",
            "legal": "Laws, terms of service, privacy policy, trademarks, regulations.",
            "store": "Submit an app to an app store review.",
        },
    }
}

# (task, expected). Expected = "mechanical" or the judgment kind. Some are written to trip the regex on purpose
# (false positive: 設計書 in a link fix) or slip past it (false negative: 色合い / 配置 without the regex words).
CASES = [
    ("check-app-link.mjs のテストが落ちているので直して", "mechanical"),
    ("dispatch.py の TIMEOUTS に sakura を 900 秒で足して", "mechanical"),
    ("package.json の vitest を 3.2 に上げてテストを通す", "mechanical"),
    ("README のリンク切れを全部直して", "mechanical"),
    ("設計書のリンク切れを直して", "mechanical"),
    ("設計書の誤字を直して", "mechanical"),
    ("関数 parseUsage を usage.mjs に切り出して既存テストを通す", "mechanical"),
    ("check-store-fields.mjs に keywords 欄の空チェックを足してテストも書く", "mechanical"),
    ("レビューで指摘された typo を3か所直す", "mechanical"),
    ("ESLint のエラーを全部消して", "mechanical"),
    ("Python の型ヒントを足して mypy を通す", "mechanical"),
    ("CSV を読み込んで JSON に変換するスクリプトを書き、サンプルで出力を確かめる", "mechanical"),
    ("新しい課金の仕組みをどう作るか方針を決めて", "design"),
    ("通知システムのアーキテクチャを考えて", "design"),
    ("会員データをどこに保存するか決めて全体の作りを提案して", "design"),
    ("LP のファーストビューをもっとおしゃれにして", "look"),
    ("ボタンの色合いをブランドに合わせて整えて", "look"),
    ("トップページの配置をスマホで見やすく組み直して", "look"),
    ("ダッシュボードの見た目を作り直して", "look"),
    ("この PR をレビューして問題があれば指摘して", "review"),
    ("Codex が作ったブランチの出来を検品して", "review"),
    ("このコードに危ないところがないか目を通して判定して", "review"),
    ("利用規約を作って", "legal"),
    ("この名前が商標に引っかからないか調べて", "legal"),
    ("個人情報の扱いが法律的に問題ないか確かめて", "legal"),
    ("iOS 版を App Store の審査に出して", "store"),
    ("Google Play に新しいバージョンを申請して", "store"),
]


def call(key, task, timeout=60):
    body = json.dumps({"model": MODEL, "input": task, "questions": QUESTION}).encode()
    req = urllib.request.Request(ENDPOINT, data=body, method="POST",
                                 headers={"x-goog-api-key": key, "Content-Type": "application/json"})
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            data = json.loads(r.read().decode("utf-8"))
            return {"status": r.status, "ms": int((time.time() - t0) * 1000), "data": data}
    except urllib.error.HTTPError as e:
        try:
            msg = e.read().decode("utf-8", "replace")[:300]
        except Exception:
            msg = ""
        return {"status": e.code, "ms": int((time.time() - t0) * 1000), "error": msg}
    except Exception as e:
        return {"status": 0, "ms": int((time.time() - t0) * 1000), "error": type(e).__name__ + ": " + str(e)[:200]}


def answer_of(res):
    """(choice, confidence, probabilities) from a 200 response, tolerant of snake/camel naming."""
    a = (res.get("data") or {}).get("answers", {}).get("kind") or {}
    choice = a.get("choice") or a.get("selected") or a.get("answer")
    return choice, a.get("confidence"), a.get("probabilities")


def regex_kind(task):
    try:
        import re
        from dispatch import CLAUDE_ONLY_KINDS
        hits = [k for k, pat in CLAUDE_ONLY_KINDS if re.search(pat, task, re.I)]
        return hits[0] if hits else "mechanical"
    except Exception:
        return None


def judgment(kind):
    return None if kind is None else kind != "mechanical"


def pct(values, p):
    if not values:
        return None
    s = sorted(values)
    return s[min(len(s) - 1, int(round(p / 100.0 * (len(s) - 1))))]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--burst", type=int, default=60, help="extra requests for the failure-rate test (0 = skip)")
    ap.add_argument("--concurrency", type=int, default=10)
    ap.add_argument("--out", default=None)
    a = ap.parse_args()
    key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_GENERATIVE_AI_API_KEY")
    if not key:
        print(json.dumps({"ok": False, "reason": "GEMINI_API_KEY not set"}))
        return 2

    rows, statuses, lat = [], [], []
    with cf.ThreadPoolExecutor(max_workers=a.concurrency) as ex:
        results = list(ex.map(lambda c: call(key, c[0]), CASES))
    for (task, expected), res in zip(CASES, results):
        statuses.append(res["status"])
        lat.append(res["ms"])
        got, conf, _ = answer_of(res) if res["status"] == 200 else (None, None, None)
        rows.append({"task": task, "expected": expected, "api": got, "confidence": conf,
                     "regex": regex_kind(task), "status": res["status"], "ms": res["ms"],
                     "error": res.get("error")})
    sample = next((res["data"] for res in results if res["status"] == 200), None)

    answered = [r for r in rows if r["api"]]
    def score(field):
        rs = [r for r in rows if r[field] is not None]
        return {
            "n": len(rs),
            "kind_exact": sum(r[field] == r["expected"] for r in rs),
            "delegate_or_not": sum(judgment(r[field]) == judgment(r["expected"]) for r in rs),
            "unsafe_delegations": [r["task"] for r in rs if judgment(r["expected"]) and not judgment(r[field])],
            "needless_claude": [r["task"] for r in rs if not judgment(r["expected"]) and judgment(r[field])],
        }

    burst = []
    if a.burst > 0:
        tasks = [CASES[i % len(CASES)][0] for i in range(a.burst)]
        t0 = time.time()
        with cf.ThreadPoolExecutor(max_workers=a.concurrency) as ex:
            burst = list(ex.map(lambda t: call(key, t), tasks))
        burst_secs = round(time.time() - t0, 1)
        statuses += [b["status"] for b in burst]
        lat += [b["ms"] for b in burst if b["status"] == 200]

    counts = {}
    for s in statuses:
        counts[str(s)] = counts.get(str(s), 0) + 1
    out = {
        "ok": bool(answered),
        "when": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "requests": len(statuses),
        "status_counts": counts,
        "fail_rate": round(1 - counts.get("200", 0) / max(1, len(statuses)), 3),
        "latency_ms": {"p50": pct(lat, 50), "p95": pct(lat, 95), "max": max(lat) if lat else None},
        "burst": ({"n": len(burst), "concurrency": a.concurrency, "secs": burst_secs} if burst else None),
        "quality": {"api": score("api"), "regex": score("regex")},
        "rows": rows,
        "sample_response": sample,
        "first_error": next((r.get("error") for r in rows if r["status"] != 200), None)
        or next((b.get("error") for b in burst if b["status"] != 200), None),
    }
    text = json.dumps(out, ensure_ascii=False, indent=1)
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            f.write(text)
    print(text)
    return 0 if answered else 1


if __name__ == "__main__":
    sys.exit(main())
