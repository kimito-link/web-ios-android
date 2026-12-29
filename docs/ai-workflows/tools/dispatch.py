"""
dispatch.py - run one task headlessly on a free/cheap brain, with automatic fallback.

  python dispatch.py "task text"                         # --brain auto: tries brains in the order of AUTO_CHAIN below
  python dispatch.py --brain codex --cwd <dir> "task"    # OpenAI Codex CLI (ChatGPT plan quota, separate from Claude's weekly limit)
  python dispatch.py --brain grok  --cwd <dir> "task"    # Grok Build headless (--always-approve so file edits do not block)
  python dispatch.py --brain qwen  --cwd <dir> "task"    # Claude Code + Alibaba (model chain, skips exhausted quotas; via local relay)
  python dispatch.py --brain oc    --cwd <dir> "task"    # OpenCode + Alibaba qwen3.8-27b (direct)
  python dispatch.py --brain cf    --cwd <dir> "task"    # OpenCode + Cloudflare qwen3.8-27b (free daily quota)
  python dispatch.py --brain muse  --cwd <dir> "task"    # Meta Muse Ember 1.1 (free until 2026-12-16 16:59 JST; afterwards skipped unless --model)
  python dispatch.py --brain free  --cwd <dir> "task"    # free-only models: OpenCode Zen -free / OpenRouter :free / Kilo Gateway (no key), ranked by probe-free-models.py
  python dispatch.py --brain nvidia --cwd <dir> "task"   # OpenCode + NVIDIA NIM (free trial; model picked from NVIDIA's live catalog)
  python dispatch.py --brain mistral --cwd <dir> "task"  # OpenCode + Mistral Codestral (free monthly, coding-specialised)
  python dispatch.py --brain hydrogen --cwd <dir> "task" # OpenCode + Google AI Studio gemini-4-hydrogen (free pro-class helper; slow)
  python dispatch.py --brain sakura --cwd <dir> "task"   # OpenCode + さくらのAI Engine DeepSeek-V4.1-Flash-1017 (free 3,000 req/month, stops at the cap)
  python dispatch.py --brain glm   --cwd <dir> "task"    # OpenCode + OpenRouter GLM-5.3-Flash (cheap, Opus-class; after free quotas)
  python dispatch.py --brain local --cwd <dir> "task"    # Claude Code + local Ollama (free, slow)
  python dispatch.py --brain agy   --cwd <dir> "task"    # Antigravity CLI headless (Opus 5.5 etc. on the Google quota; explicit only)
  python dispatch.py --quota                              # quota records (codex limit / usage %, agy pools, claude-api); starts nothing
  python dispatch.py --brain neon  --cwd <dir> "task"    # = agy with gemini-4-neon-medium (AI Pro flat fee, Gemini pool; 2nd in auto)
  python dispatch.py --brain claude-api --cwd <dir> "task"  # Claude Agent SDK on the Ultra plan's monthly $200 API credit (3rd in auto)
  python dispatch.py --cwd <dir> --verify "npm test" "task"   # auto needs a pass/fail command ("delegate only what a machine can judge")
  python dispatch.py --cwd <dir> --out tests/x.test.mjs --context src/x.mjs --verify "npx vitest run tests/x.test.mjs" "unit tests for x"
                                                              # one file, machine-checked: FILE_CHAIN (Groq -> local Ollama -> Gemini, all free)

Why fallback exists: free quotas die without warning (Alibaba flash and max each ran out within about 1.5 days on
2026-09-15/16), and a headless brain that blocks on a permission prompt looks like a hang. A failed brain must never
stop the work; the next brain takes over and the log says which one actually did it.

Failure signatures treated as "try the next brain": non-zero exit, timeout, or output containing any of FAIL_MARKS.
Full output: %LOCALAPPDATA%\\llm-proxy\\runs\\<timestamp>-<brain>.log. Canonical copy: web-ios-android/docs/ai-workflows/tools/.
Secrets: none here. Keys come from user env vars DASHSCOPE_API_KEY / CF_WORKERS_AI_TOKEN / OPENCODE_API_KEY etc.
"""
import argparse, contextlib, datetime, json, math, os, re, subprocess, sys, tempfile, time, urllib.parse, urllib.request
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import win_subprocess  # child processes without a black console window (Issue #482)
import gh_commit  # 署名鍵が無い PC では GitHub 側で commit する（#454・2026-12-24 ノートPC）
import heavy_slot  # machine-wide slots + below-normal priority (2026-12-05: many sessions at once must not freeze the PC)

RUNS = os.path.join(os.environ.get("LOCALAPPDATA", os.path.expanduser("~")), "llm-proxy", "runs")
os.makedirs(RUNS, exist_ok=True)
HANDOFF_HOOK = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", ".claude", "hooks", "check-human-handoff.mjs"))
HANDOFF_LOG_PREFIX = "# handoff_violation: "
RELAY = "http://127.0.0.1:18081"
ALIBABA_OPENAI = "https://ws-udyvfona8qqwei1q.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1"
CLAUDE_COMMON = {"ANTHROPIC_API_KEY": "", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1"}
# Alibaba models with independent free quotas, best first. Exhausted ones are skipped by a cheap probe.
QWEN_CHAIN = ["kimi-k3", "glm-5.2", "deepseek-v4.1-flash", "qwen3.8-27b", "qwen3.8-max", "qwen3.8-flash"]
# Full picture: MULTI-BRAIN-HOWTO.md §0. Grok Bot writes jobs into <repo>/_jobs/inbox; job-runner.py (Task
# Scheduler, every 10 min) runs them through this dispatch. "The real Claude only plans/judges; hands are free brains."
# Agent brains (can read/write files, run commands): auto tries them in this order.
# muse is not in AUTO_CHAIN itself: auto_chain() puts it first only during the Muse Ember 1.1 free campaign
# (MUSE_FREE_FROM..MUSE_FREE_UNTIL) and drops it afterwards. (Spark 1.3 on Zen: "Model is unavailable" 10/28..12/9.)
# codex first (2026-11-12): ChatGPT team plan = flat fee already paid, a wallet separate from Claude's weekly limit,
# and the strongest coder in the chain. PC-measured: commit OK in 242s, 5h window 13%->15% for one small task.
# hydrogen after grok (2026-11-18): free pro-class helper, PC run committed in 250s. Ahead of qwen/oc (Alibaba quotas
# often spent) and cf (bills overage here), never ahead of codex/grok: slow (about a minute per call) and 503-prone.
# sakura after hydrogen (2026-11-18): PC run committed in 22s, function calling OK on all 3 models. Free plan stops at
# 3,000 requests/month with 429 (no billing); that pool is shared with the council seats (see the 2026-11-28 note below).
# neon after codex (2026-11-27): Antigravity's gemini-4-neon-medium on the Google AI Pro plan = flat fee already paid,
# its own "Gemini" pool (separate from Antigravity's Claude pool and from Claude Code's weekly limit). PC-measured SUCCESS
# in about 5s on agy 1.5.17 (2026-11-25). Google's Antigravity team said on X (2026-11-22..25) that caching/harness work
# stretched Neon's subscription quota by close to 75%. It is NOT unlimited: the "unlimited from 11/26" posts had no
# Google source (Gemini app limits stay compute-based, Pro = 4x Free). Ahead of grok (paid credits run out with 402).
# A PC without agy or its allow list just fails fast and the chain moves on; --verify still decides the result.
# sakura moved ahead of grok (2026-11-28): in the 30 days to 11/26 grok ran 58 times and sakura 9. sakura sat behind
# grok and hydrogen, so it only ran when both failed, while its free 3,000 requests/month expire unused every month and
# Grok Build spends credits that end with 402. Since #207 every auto run needs --verify, so a weaker free brain going
# first costs at most one failed try before the chain moves on; it cannot ship a wrong answer. Rule: among brains that
# pass the same --verify, a free quota that expires goes before a paid or finite one. sakura still stops with 429 at
# the cap (no billing), so the council's 2 reserve seats on the same pool only lose a seat, never cost money.
# claude-api after neon (2026-12-05 りんく「月間くれじっとを有効活用したい」): Agent SDK + Opus 5.5 on the Ultra plan's monthly
# $200 API credit. The credit expires each cycle with no rollover (12/5 Console: $199.99 of $200 left, expires 12/21; the
# October grant expired unused), and it is a wallet separate from Claude Code's weekly limit, so it is the reserve when the
# week runs out. Agent SDK, not Claude Code: the credit does NOT cover Claude Code (official page, checked 12/5). After
# codex/neon (flat fees already paid, renewing), ahead of sakura/grok (weaker; grok's credits end with 402).
# claude_credit.py skips itself when the key is missing or this cycle's spend reached its cap.
# agy after free (2026-12-13 りんく「アンチグラビティも復活したので全体こすぱよくまわして」): Antigravity's Claude pool
# (Opus 5.5) on the same AI Pro flat fee as neon. It resets every few days and anything unused is lost, so it goes ahead of
# the monthly API credit and the weaker brains. Behind free (costs nothing and leaves the pool for heavier jobs). When the
# pool is spent agy answers 429 "Resets in ...", dispatch records it (agy-quota-claude.json) and auto skips it in seconds.
# PC-measured 2026-12-13: --brain agy (claude-opus-5-5-medium) SUCCESS + --verify rc=0 in 28s; neon SUCCESS in 32s.
# free first (2026-12-15 りんく「何とか無料のLLM 無料のAPIをフル活用したい」「ぜったいいいのがあるはず」): the PC's probe
# (free-models.json, 12/14) passed 21 of 31 free models in 6-83s (muse, flint, nemotron-3.5-lightning, nemotron-3-ultra-550b,
# deepseek-v4.1-flash, through 3 doors: Zen, OpenRouter, Kilo). Yet in 12/01-12/15 the free brain ran 3 times while grok ran
# 72 times on a spent balance (402). Same rule as sakura/agy: among brains that pass the same --verify, the one that costs
# nothing goes first, and codex/neon/agy (flat fees with a share kept for rinku) take what free could not pass. A weak
# answer cannot ship: --verify decides, and a failed free try moves on to the next brain (at most FREE_TRIES models).
# grok first (2026-12-16 りんく「grokbotみると１％しかつかわれてないですよ」): the Grok Build balance is a SuperGrok plan quota
# that comes back on its own (402 on 12/09, a PC run passed again on 12/16 with nobody paying) and is lost when unused,
# yet grok sat 7th behind six brains and was reached almost never (Grok Bot showed 1% used). Same rule as sakura/agy: a
# quota that expires goes before one that does not, and the free models never expire. While the balance is spent (402)
# auto skips grok (brain-cooldown-grok.json) and the idle job-runner probes it (billing_probe) to see it come back.
# sakura after free (2026-12-25 りんく「さくらのAIエンジンとかまだたっぷりつかえるんじゃないの？」): PC logs 12/01-12/25 had 13
# sakura runs (about 380 of the 3,000 free requests, no 429 or 410) while it sat 7th; most runs that reached it stopped on
# OpenCode refusing github/_scratch (fixed in opencode_guard) or a false CHECKS WEAKENED (NOT_CHECK_CODE). Its monthly
# quota is lost at the month's end and never bills, so it goes with the other cost-free brain, ahead of the flat fees.
AUTO_CHAIN = ["grok", "free", "sakura", "codex", "neon", "agy", "claude-api", "hydrogen", "qwen", "oc", "cf", "nvidia", "mistral", "glm", "local"]
# Text-only brains (one answer, no tools): used with --text. gemini = Gemini API free tier, groq = Groq free tier.
TEXT_CHAIN = ["gemini", "groq", "qwen"]
# One-file jobs with a pass/fail command (--out + --verify): unit tests, type annotations, small pure functions.
# 2026-11-26 cost council: the company PC's Ollama (RTX 4070 Ti, ~10GB VRAM free) and Groq (1,000 requests/day free)
# had 0 runs in 30 days, because they were only reachable as the LAST step of AUTO_CHAIN or through --text, where nobody
# checks the answer. A one-file job that a command can judge suits a fast/weak text model: dispatch writes the file,
# runs --verify, feeds the failure back once, and moves on if it still fails. No Codex/Claude quota is spent on these.
# Order (PC run 2026-11-26, the same add() unit-test job): groq qwen3.8-27b passed in 1s, ollama qwen3.6:35b-a3b in 110s
# (RTX 4070 Ti, model load included). Both are free, so the fast one goes first; Ollama takes over when Groq's daily
# quota or rate limit stops it, and is the one to name (--brain ollama) for code that must not leave the PC.
FILE_CHAIN = ["groq", "ollama", "gemini"]
# Ollama models for one-file jobs, best first. Only installed ones are used (asked via /api/tags each run): the
# 11/26 council named qwen2.5-coder-14b, which was not on the PC, and every call failed. Never assume a model exists.
OLLAMA_CODER_CHAIN = ["qwen3-coder:30b", "qwen2.5-coder:14b", "qwen4:35b-a3b", "qwen3.6:35b-a3b", "qwen3:14b", "qwen3:8b"]
# Meta Muse Ember 1.1 free campaign (2026-12-09 りんく「これも有効活用したい」). Official: free until 2026-12-15 23:59 PST
# = 12/16 16:59 JST, 150 requests / 3M tokens per minute per team, plus a weekly cap on the free plan.
# After it: $0.07 in / $0.35 out per 1M tokens, cached input $0.002 (models.dev meta/muse-ember-1.1, 12/9).
# Rule (same as sakura/claude-api): a free quota that expires unused goes first while it lasts. So during the campaign
# auto_chain() puts muse first (second when the expiring claude-api credit is first), and muse leaves auto by itself at
# MUSE_FREE_UNTIL: nobody has to remember to take it out, and nothing is billed afterwards unless --model names a model.
MUSE_FREE_FROM = "2026-12-08T00:00:00+00:00"
MUSE_FREE_UNTIL = "2026-12-16T07:59:00+00:00"
MUSE_PAID_PRICE = "$0.07 in / $0.35 out per 1M tokens (cached $0.002)"
MUSE_PAID_MODEL = "meta/muse-ember-1.1"
# PC-measured 12/9 (opencode 1.18.35): opencode/muse-ember-1.1-free -> "OK" in 3.8s with OPENCODE_API_KEY, but only after
# `opencode models --refresh`; with the stale model list it failed with "Unexpected server error". Zen's free models
# answer only inside the opencode CLI (a direct API call gets 429 FreeUsageLimitError). The same model is free on
# OpenRouter too (OPENROUTER_API_KEY, provider Meta, cost 0, "OK" in 4.6s): the fallback when Zen's free quota stops.
MUSE_FREE_MODEL = "opencode/muse-ember-1.1-free"
MUSE_FALLBACK_MODEL = "openrouter/meta/muse-ember-1.1:free"
MUSE_STALE_LIST_MARKS = ["Unexpected server error", "ProviderModelNotFoundError", "Model not found"]

# 2026-12-10 りんく「まだ無料でつかえる性能のいいものあるはず」: --brain free = OpenCode Zen の -free・OpenRouter の :free の
# うち、probe-free-models.py が会社PCで小テストを通したものを上から使う。名前をここへ1つずつ書き足さない（出ては消えるため）。
# 順位ファイルが無い・古いときだけ FREE_FALLBACK_POOL。どちらも「無料の名前」だけなので課金しない。
FREE_RANK_FILE = os.path.join(os.path.expanduser("~"), ".ai-runs", "free-models.json")
FREE_RANK_MAX_AGE_DAYS = 7
FREE_TRIES = 3  # 1回の dispatch で試す無料モデルの数（枠切れ・混雑なら次へ）
# 2026-12-14 りんく「また無料でコーディングできるLLMなども調査してコーディング役にして」: 3つ目の入口に Kilo Gateway を足した。
# 鍵なし（匿名）で 0円のモデルを呼べ、IP あたり 200回/時（Zen・OpenRouter とは別の枠）。鍵を一切渡さないので、有料のモデルを
# 名指ししても PAID_MODEL_AUTH_REQUIRED で断られ、課金されようがない（12/14 実測）。models.dev の kilo は KILO_API_KEY 前提なので
# 使わず、sakura と同じく OPENCODE_CONFIG_CONTENT で鍵なしの接続先 kilofree を足す。12/14 クラウド実測（opencode 1.19.6）:
# kilofree/kilo-auto/free が slug.py とテストを書いて実行まで146秒、素の API で関数呼び出しも返った（中身は muse・nemotron 等へ振り分け）。
# 同じ日の調査で見送り: GitHub Models（2026-07-30 終了）・Gemini CLI の無料ログイン（6/18 終了）・Cerebras（常設の無料枠なし）・
# Copilot Free（月50回ほどで 6/1 から従量課金へ移行＝課金の恐れ）。
KILO_FREE_BASE_URL = "https://ai-gateway.kilo.ai/api/v1"
KILO_FREE_PREFIX = "kilofree/"
FREE_FALLBACK_POOL = ["opencode/deepseek-v4.1-flash-free", "kilofree/kilo-auto/free",
                      "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free", "opencode/mimo-v2.6-flash-free"]


def kilo_free_opencode_config(model_id):
    """鍵なしの Kilo Gateway を OpenCode の接続先 kilofree として足す設定。apiKey を書かない＝有料モデルは断られる。"""
    return {"$schema": "https://opencode.ai/config.json",
            "provider": {"kilofree": {"npm": "@ai-sdk/openai-compatible", "name": "Kilo Gateway (anonymous, free only)",
                                      "options": {"baseURL": KILO_FREE_BASE_URL},
                                      "models": {model_id: {"name": model_id}}}}}


# NVIDIA NIM: 2026-12-15 PC logs: all 3 nvidia runs since 12/01 got "410 Gone" because deepseek-ai/deepseek-v4.1-flash was
# retired on 2026-11-16 and the name was fixed here. Now the first of these that NVIDIA's public catalog still lists is
# used (catalog read 12/15: 33 models), so a retired model drops out by itself. Coding strength first.
NVIDIA_MODELS_URL = "https://integrate.api.nvidia.com/v1/models"
NVIDIA_PREFERRED = ["moonshotai/kimi-k3.1-pro", "z-ai/glm-5.3-flash", "nvidia/nemotron-3-ultra-550b-a55b",
                    "minimaxai/minimax-m3.1-flash", "mistralai/mistral-large-4-1t-a52b", "nvidia/nemotron-3.5-lightning-30b-a3b"]


def nvidia_pick(fetch=None):
    """First NVIDIA_PREFERRED model the live catalog lists. Catalog unreachable: the first preferred name (the run then
    fails fast and auto moves on). Catalog lists none of them: its first chat-looking model."""
    try:
        raw = (fetch or (lambda u: urllib.request.urlopen(u, timeout=10).read().decode("utf-8")))(NVIDIA_MODELS_URL)
        ids = [m.get("id", "") for m in json.loads(raw).get("data", [])]
    except Exception:
        return NVIDIA_PREFERRED[0]
    for m in NVIDIA_PREFERRED:
        if m in ids:
            return m
    chat = [i for i in ids if not re.search(r"embed|safety|guard|rerank|ocr|parse|clip|whisper|tts", i)]
    return chat[0] if chat else NVIDIA_PREFERRED[0]


def nvidia_opencode_config(model_id):
    """Tell OpenCode the model exists on its nvidia provider (models.dev may not list a new catalog entry yet)."""
    return {"$schema": "https://opencode.ai/config.json",
            "provider": {"nvidia": {"models": {model_id: {"name": model_id}}}}}


def free_pool(now=None, path=None):
    """--brain free で試す順のモデル名。probe の結果（通ったものだけ）を優先し、無ければ FREE_FALLBACK_POOL。"""
    path = path or FREE_RANK_FILE
    try:
        with open(path, encoding="utf-8") as fh:
            data = json.load(fh)
        at = datetime.datetime.fromisoformat(data["at"].replace("Z", "+00:00"))
        if (_utc(now) - at).days <= FREE_RANK_MAX_AGE_DAYS:
            good = [m["model"] for m in data.get("models", []) if m.get("ok")]
            if good:
                return good
    except Exception:
        pass
    return list(FREE_FALLBACK_POOL)


def is_free_model(model):
    # kilofree/ は鍵を渡さない接続先なので、名前に関係なく無料のモデルしか答えない
    return bool(model) and (model.endswith("-free") or model.endswith(":free") or model.startswith(KILO_FREE_PREFIX))


def opencode_refresh_models():
    """Refresh opencode's cached model list (models.dev). A model added after the cache was written fails until then."""
    try:
        win_subprocess.run(["opencode", "models", "--refresh"], capture_output=True, timeout=120)
        return True
    except (OSError, subprocess.TimeoutExpired):
        return False


def _utc(now=None):
    import datetime
    return now or datetime.datetime.now(datetime.timezone.utc)


def muse_free_open(now=None):
    import datetime
    now = _utc(now)
    return datetime.datetime.fromisoformat(MUSE_FREE_FROM) <= now < datetime.datetime.fromisoformat(MUSE_FREE_UNTIL)


def muse_default_model():
    return MUSE_FREE_MODEL


def muse_unavailable(model=None, now=None):
    """Why muse must not run now (the free campaign is over and no model was named on purpose), or None."""
    if model or muse_free_open(now):
        return None
    return "Muse Ember free campaign ended at %s; paid rate %s. Pass --model to pay on purpose" % (MUSE_FREE_UNTIL, MUSE_PAID_PRICE)


FAIL_MARKS = ["insufficient_quota", "Free quota exhausted", "data_inspection_failed", "API Error", "Unable to connect",
              "Failed to authenticate", "Unexpected server error", "Open this URL to sign in", "ECONNREFUSED", "rate limit",
              "Opening authentication page", "RESOURCE_EXHAUSTED", "quota exceeded",
              # 2026-10-18: opencode は headless で権限を自動拒否しても rc=0 で終わる（何もせず「DONE」扱いだった）。
              # Grok Build の残高切れは "API error (status 402 ..." で、上の "API Error" と大文字小文字が違い拾えなかった。
              "auto-rejecting", "rejected permission to use this specific tool call", "Payment Required",
              "usage balance exhausted",
              # 2026-12-05 claude-api: the monthly credit ran out (official wording on api-credits-for-subscribers).
              "credit balance is too low", "Credit balance too low",
              # 2026-10-21 agy 実測: headless で許可の無いコマンドを自動拒否しても status=SUCCESS・rc=0 で終わる。
              "so it was auto-denied",
              # 2026-10-28 OpenCode Zen 実測: 無料モデルの枠切れと、上流(Meta 等)が止まっているときの返事。
              "FreeUsageLimitError", "Model is unavailable",
              # 2026-11-12 Codex CLI 0.147 実測: ChatGPT ログインで使えないモデルは model_not_found(rc=1)。枠切れの返事。
              "model_not_found", "hit your usage limit",
              # 2026-11-12: the sandbox refused the real .git (Codex then faked a commit in .git-codex).
              # 2026-12-05: a changed tree with only this mark is committed by dispatch instead (commit_on_behalf).
              "index.lock': Permission denied",
              # 2026-11-17 hydrogen: Gemini API が混雑(503)のときの返事。会議の実測で10本中2〜3本出る。次の頭脳へ回す。
              "The model is overloaded", '"status": "UNAVAILABLE"',
              # 2026-11-18 sakura: 無償プランは月3,000回を超えると課金でなく 429 で止まる（公式 manual 02-howto）。次の頭脳へ。
              "Too Many Requests"]
TIMEOUTS = {"codex": 1800, "claude-api": 1800, "agy": 1800, "grok": 900, "gemini": 900, "groq": 600, "qwen": 900, "oc": 900, "cf": 600, "muse": 900, "free": 900, "nvidia": 900, "mistral": 900, "hydrogen": 1800, "sakura": 900, "glm": 900, "local": 1800, "ollama": 900}


def say(msg):
    # Windows consoles default to cp932 here; brain output can contain chars it cannot encode
    # (e.g. GLM returns "·"), which made print() raise UnicodeEncodeError and abort the run after
    # the work had already succeeded. Re-encode to the stream's codec with replacement as a fallback.
    try:
        print(msg, flush=True)
    except UnicodeEncodeError:
        enc = (getattr(sys.stdout, "encoding", None) or "utf-8")
        sys.stdout.buffer.write((msg + "\n").encode(enc, "replace"))
        sys.stdout.flush()


def ensure_relay():
    try:
        urllib.request.urlopen(RELAY + "/healthz", timeout=2).read()
        return True
    except Exception:
        pass
    win_subprocess.run(["schtasks", "/Run", "/TN", "QwenProxy"], capture_output=True)
    for _ in range(10):
        time.sleep(1)
        try:
            urllib.request.urlopen(RELAY + "/healthz", timeout=2).read()
            return True
        except Exception:
            continue
    return False


def alibaba_model_ok(model):
    """Tiny probe on the OpenAI-compatible endpoint: an exhausted quota answers 403 insufficient_quota immediately."""
    key = os.environ.get("DASHSCOPE_API_KEY", "")
    if not key:
        return False
    body = {"model": model, "messages": [{"role": "user", "content": "OK"}], "max_tokens": 1, "enable_thinking": False}
    req = urllib.request.Request(ALIBABA_OPENAI + "/chat/completions", data=json.dumps(body).encode(),
                                 headers={"content-type": "application/json", "authorization": "Bearer " + key})
    try:
        urllib.request.urlopen(req, timeout=30).read()
        return True
    except Exception:
        return False


GEMINI_CHAIN = ["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash-lite"]


def gemini_model_ok(model):
    key = os.environ.get("GEMINI_API_KEY", "")
    if not key:
        return False
    body = {"contents": [{"parts": [{"text": "OK"}]}], "generationConfig": {"maxOutputTokens": 1}}
    req = urllib.request.Request(f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={key}",
                                 data=json.dumps(body).encode(), headers={"content-type": "application/json"})
    try:
        urllib.request.urlopen(req, timeout=30).read()
        return True
    except Exception:
        return False


def pick_gemini_model(preferred=None):
    chain = ([preferred] if preferred and preferred != "default" else []) + [m for m in GEMINI_CHAIN if m != preferred]
    for m in chain:
        if gemini_model_ok(m):
            return m
    return None


def pick_alibaba_model(preferred=None):
    chain = ([preferred] if preferred else []) + [m for m in QWEN_CHAIN if m != preferred]
    for m in chain:
        if alibaba_model_ok(m):
            return m
    return None


CMD_SPECIAL = re.compile(r'["<>|&^%!]')


def spool_task(task, brain, nt=None):
    """Windows cmd.exe truncates command lines at ~8191 chars (shell=True). Long tasks go through a file:
    text brains read it directly (@path); agent brains are told to read the file first.
    2026-12-02 PC 実走: 本文の "gh-<owner>-<repo>.md" で、cmd.exe が \" を引用の終わりと読み、<owner> を入力リダイレクトにして
    agy が1秒で落ちた。cmd.exe が特別に読む文字（" < > | & ^ % !）を含む本文は、長さに関係なく Windows ではファイルで渡す。"""
    nt = (os.name == "nt") if nt is None else nt
    if len(task) <= 6000 and not (nt and CMD_SPECIAL.search(task)):
        return task
    path = os.path.join(RUNS, "task-%s-%s.txt" % (time.strftime("%Y%m%d-%H%M%S"), brain))
    with open(path, "w", encoding="utf-8") as f:
        f.write(task)
    if brain in ("gemini", "groq"):
        return "@" + path
    return "Read the file %s (UTF-8) and carry out the task written in it exactly." % path


# The rules a delegated brain broke most (2026-12-05 audit: other AIs do not read CLAUDE.md or .claude/hooks, so these
# reached them only through AGENTS.md). Said once here for brief_task() and file_prompt(); the full text is AGENTS.md.
# No cmd.exe special characters (" < > | & ^ % !) here: spool_task() would then send every task through a file on Windows.
BRIEF_RULES = ("Do not stop to ask a human: decide, do it, and report what you decided. Do not remove existing features, "
               "tests or files unless the task says so (then write `消してよい: NAME（REASON）` in the commit message). "
               "Do not weaken or skip tests and do not bypass checks; fix root causes. Scratch files and repo copies go "
               "under github/_scratch/REPO-dispatch (that folder exists; never /tmp or C:\\tmp); git worktrees go under github/_worktrees/REPO/NAME. ")
FILE_RULES = ("Keep every existing feature and test of the file unless the task says to remove it; fix the root cause, "
              "not the symptom.")

TEXT_BRAINS = ("gemini", "groq")  # one chat completion, no repo access: the brief below means nothing to them


def brief_task(brain, task, verify):
    """Every agent brain gets the same short brief in front of the task (2026-11-27 りんく「ほかのAIもちゃんとキットの
    仕組みが理解できるようにしておいてほしい」). Which instruction file a CLI reads differs (Codex/Antigravity/OpenCode:
    AGENTS.md, Claude Code CLI on qwen/local: CLAUDE.md, Grok Build: AGENTS.md per its Agents Window docs, CLI not confirmed, 2026-12-05), so the pointer is stated here once
    for all of them, and the --verify command is named so the brain knows what "done" means before it starts.
    The rules themselves stay in AGENTS.md (map generated by templates/diagnostics/check-agents-md-map.mjs)."""
    if brain in TEXT_BRAINS:
        return task
    head = ("[dispatch brief] Before you start, read AGENTS.md in the repository root (the rules and a map of this kit; "
            "if it is missing, read CLAUDE.md up to the core:end line). Commit on your work branch and stop there; if the "
            "commit is refused, leave the changes in place and finish - dispatch commits them for you after the check passes; "
            "never push, merge, deploy or delete others' work. " + BRIEF_RULES)
    if verify:
        head += "Done means this command exits 0 in the working directory, and it is run after you finish: %s . " % verify
    return head + "Task: " + task


CODEX_DEFAULT_MODEL = "gpt-5.6-sol"  # ChatGPT-login models on 2026-11-12: gpt-5.6-sol / terra / luna
CODEX_MODEL_PREFERENCE = ("gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna")


def codex_model(cache_path=None):
    """The Codex model this login can use now. The catalog changes per account and over time
    (2026-12-29 note PC: only gpt-5.6-luna was offered, so the fixed gpt-5.6-sol got model_not_found,
    which reads as "out of quota" and skipped Codex while it had quota). Codex CLI keeps the login's
    catalog in ~/.codex/models_cache.json: take the first preferred model in it, else its first gpt-5 model."""
    path = cache_path or os.path.join(os.path.expanduser("~"), ".codex", "models_cache.json")
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return CODEX_DEFAULT_MODEL
    items = data.get("models", data) if isinstance(data, dict) else data
    slugs = [m.get("slug") or m.get("id") for m in items if isinstance(m, dict)] if isinstance(items, list) else []
    slugs = [m for m in slugs if isinstance(m, str)]  # a broken catalog falls back instead of raising
    for name in CODEX_MODEL_PREFERENCE:
        if name in slugs:
            return name
    return next((m for m in slugs if m.startswith("gpt-5")), CODEX_DEFAULT_MODEL)
# Unattended runs must not reach for the screen: on 2026-11-12, when the sandbox refused a write, Codex read its
# computer-use skill and tried to drive git-gui.exe (it failed to start, so no harm). PC-measured the same day:
# "--disable plugins" removes every computer/browser/chrome/cua tool and skill (per-plugin -c did not remove cua_repl),
# and node_repl (the base the screen tools run on) is a config.toml MCP server, switched off for this run only.
CODEX_UNATTENDED_ARGS = ["--disable", "plugins", "-c", "mcp_servers.node_repl.enabled=false"]


def codex_open_acl_inheritance(cwd):
    """#340 (PC 2026-12-05, codex-write-probe): on this PC, folders created under github\\ and github\\_worktrees\\
    get a protected DACL (inheritance off, explicit ACE copies). The Codex Windows sandbox grants write only on the
    workspace root and relies on inheritance, so every subfolder failed with "Failed to write file" in all three
    modes (default / elevated / unelevated). Turning inheritance back on (explicit ACEs are kept) made root,
    docs/ai-workflows/tools and .claude/hooks writable. Windows only; any failure is ignored (Codex then reports
    its own write failure as before)."""
    if os.name != "nt":
        return False
    try:
        r = win_subprocess.run(["icacls", os.path.abspath(cwd), "/inheritance:e", "/T", "/C", "/Q"],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL, timeout=300)
        return r.returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def codex_fake_git(cwd):
    """Codex worked around a refused .git by copying it to .git-codex and committing there (PC 2026-11-12)."""
    d = os.path.abspath(cwd)
    try:
        return any(n.startswith(".git-") and os.path.isdir(os.path.join(d, n)) for n in os.listdir(d))
    except OSError:
        return False
AGY_DEFAULT_MODEL = "claude-opus-5-5-medium"  # role: heavy implementation (ANTIGRAVITY-HOWTO.md role table)
# 2026-10-21 PC 実走: allow を regex で書いても、ファイル作成をシェル（リダイレクト・Set-Content）でやったり
# `a ; b` とつないだりした1手が丸ごと自動拒否され、1ターンで何もせず終わった。Windows では分けられない行は完全一致になる
# （https://antigravity.google/docs/permissions?tab=cli）。ファイルは編集ツールで、コマンドは1つずつ出させる。
AGY_PREAMBLE = ("Headless run. Create and edit files only with your file-editing tools, never with shell commands or redirects. "
                "Run shell commands one per tool call; never chain them with ; && || or pipes. ")
AGY_OK_STATUS = "SUCCESS"
# Antigravity の枠は「Claude・GPT」と「Gemini」で別（各5時間＋週）。2026-10-21 実測で Claude 側が週の上限に達し
# RESOURCE_EXHAUSTED(429, 残り81時間)になった。そのときは Gemini 側の一番賢いモデルで1回だけやり直す。
# ★同日 gemini-3.8-flash も同じ残り時間で 429 だった＝枠が共通の可能性あり。やり直しは数秒で失敗するだけなので残す。
# 2026-11-25: Argon → Neon。Neon は Carbon 由来の中位モデル（2026-11-18 公開）で、Google の移行案内が Argon の後継に
# 指定している。会社PC の agy 1.5.17 で gemini-4-neon-{medium,high} が SUCCESS（Argon と同じ「Gemini」枠・約5秒）。
AGY_FALLBACK_MODEL = "gemini-4-neon-medium"
# Chain names that run another brain with a fixed model: (real brain, model). Logs and quota records use the real brain.
BRAIN_ALIASES = {"neon": ("agy", AGY_FALLBACK_MODEL)}
# 2026-12-25 PC (agy usage・agy models): the Claude/GPT pool was at 0% (429, 103h) while every Gemini family answered
# SUCCESS in 6-12s: neon, carbon, helium (slug has no "4-"), hydrogen. Only Neon was tried after a Claude 429, so a spent
# Neon record stopped agy although three other Gemini families were free. Try them in order; each family keeps its own
# quota record (agy_pool), so a spent one is skipped in seconds.
AGY_GEMINI_FALLBACKS = [AGY_FALLBACK_MODEL, "gemini-4-carbon-medium", "gemini-helium-medium", "gemini-4-hydrogen-medium"]


def agy_quota_hit(out):
    """agy itself answered 429. Only agy's own output counts: run_one's log starts with the "# task:" header and may end
    with the "# verify" output, and either can carry the word (cross review 12/25: a task or a failing test mentioning
    RESOURCE_EXHAUSTED re-ran every Gemini family)."""
    body = out or ""
    if body.startswith("# brain=") and "\n\n" in body:
        body = body.split("\n\n", 1)[1]
    body = body.split("\n# verify (", 1)[0]
    return "RESOURCE_EXHAUSTED" in body and agy_status(body) != AGY_OK_STATUS


def agy_pool_exhausted(out, model):
    """Claude/GPT pool hit its limit, so the Gemini pool may still have room."""
    return agy_quota_hit(out) and not (model or "").startswith("gemini-")  # headless statuses: SUCCESS ERROR CANCELED INTERRUPTED INVALID WAITING RUNNING


AGY_THINKING_LEVELS = ("minimal", "low", "medium", "high", "xhigh")  # model slug suffixes, not part of the quota family
AGY_QUOTA_FILE = os.path.join(RUNS, "agy-quota.json")  # legacy single file (before 2026-11-18); no longer read (nor agy-quota-gemini.json, before 2026-11-27)


def agy_pool(model):
    """Which Antigravity quota a model draws from. 2026-11-18 PC: Claude Sonnet answered 429 "Resets in 4h50m" while
    gemini-3.8-flash and gemini-4-argon answered SUCCESS in the same minute = the pools are separate (the 11-12 note
    of one shared pool no longer holds). A single record made the Gemini fallback skip itself.
    2026-11-27 PC: the same mistake one level down. A gemini-4-argon 429 from 11/23 ("Resets in 162h") was kept as the
    one "gemini" record, so dispatch skipped gemini-4-neon for days while agy answered Neon with SUCCESS in 15s.
    Gemini models are recorded per family (model minus its thinking level): a wrong split costs one fast 429 and a
    record, a wrong merge stops a working brain for days."""
    m = model or ""
    if not m.startswith("gemini-"):
        return "claude"
    head, _, level = m.rpartition("-")
    return head if head and level in AGY_THINKING_LEVELS else m


def agy_quota_file(model):
    return os.path.join(RUNS, "agy-quota-%s.json" % agy_pool(model))


def agy_reset_seconds(out):
    """Seconds until the Antigravity quota comes back, from its 429 text ("... Resets in 76h3m"), or None.
    2026-11-12 PC: every model (Opus/Argon/Flash/GPT-OSS) answered the same remaining time = one shared pool."""
    import re
    m = re.search(r"Resets in (?:(\d+)h)?(?:(\d+)m)?", out)
    if not m or not (m.group(1) or m.group(2)):
        return None
    return int(m.group(1) or 0) * 3600 + int(m.group(2) or 0) * 60


# Quota records shared by every brain that has one (agy pools, codex): {"until": epoch seconds, ...} in RUNS.
# One reader and one writer so a new brain does not grow its own copy (2026-12-05, Codex joined agy here).
def quota_record_read(path):
    try:
        with open(path, encoding="utf-8") as f:
            rec = json.load(f)
        return rec if isinstance(rec, dict) else None
    except (OSError, ValueError):
        return None


def quota_record_write(path, rec):
    try:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(rec, f)
    except OSError:
        pass


def quota_wait(path, now=None):
    """Seconds left in the record at path, or 0 (no record, unreadable, or already past)."""
    rec = quota_record_read(path) or {}
    try:
        return max(0, int(float(rec.get("until", 0)) - (now or time.time())))
    except (TypeError, ValueError):
        return 0


def agy_remember_reset(out, now=None, path=None, model=None):
    sec = agy_reset_seconds(out)
    if sec is None:
        return
    quota_record_write(path or agy_quota_file(model), {"until": (now or time.time()) + sec})


def agy_quota_wait(now=None, path=None, model=None):
    """Seconds left before the shared Antigravity quota resets, or 0. Lets dispatch skip agy in seconds instead of
    spending ~20s per run on a known 429 (and a second 429 on the Gemini retry)."""
    return quota_wait(path or agy_quota_file(model), now)


# `agy usage` prints the live state of both pools without spending tokens (2026-12-25 PC, agy 1.6.1, ~6s):
#   Gemini Models\tWeekly Limit Remaining\t100%\t2026-12-29T09:31:00Z
#   Claude and GPT models\tFive Hour Limit Remaining\tdisabled
# Why it is read: on 12/25 the records said Neon and Carbon were spent until 12/29 (written 12/24 07:33) while usage
# showed Gemini at 100% and both answered SUCCESS, so auto skipped two working brains for days; and the Claude record
# had expired (12/22) while the pool was really at 0%, so every auto run paid a 429 first. A record is only a guess
# from an old 429; the usage line is the provider's own answer, so it wins when it can be read.
AGY_USAGE_CACHE_SEC = 1800


def agy_usage_parse(text):
    """{"gemini"|"claude": {"remaining": lowest % among the limits shown, "reset": epoch when the spent limits are all
    back}} or {}. The reset counts only the limits at 0%: a spent five-hour limit with weekly room left comes back at
    the five-hour reset, not the weekly one (cross review 12/25)."""
    import re
    rows = {}
    for line in (text or "").splitlines():
        cols = [c.strip() for c in line.split("\t")]
        if len(cols) < 3:
            continue
        name = cols[0].lower()
        pool = "gemini" if name.startswith("gemini") else "claude" if name.startswith("claude") else None
        m = re.fullmatch(r"(\d+(?:\.\d+)?)%", cols[2])
        if not pool or not m:
            continue  # "disabled" or a header: no limit of that kind
        ts = 0
        if len(cols) > 3:
            try:
                ts = datetime.datetime.fromisoformat(cols[3].replace("Z", "+00:00")).timestamp()
            except ValueError:
                pass
        rows.setdefault(pool, []).append((float(m.group(1)), ts))
    pools = {}
    for pool, limits in rows.items():
        remaining = min(pct for pct, _ in limits)
        spent = [ts for pct, ts in limits if pct <= 0] or [ts for _, ts in limits]
        pools[pool] = {"remaining": remaining, "reset": max(spent)}
    return pools


def agy_usage(now=None, run=None):
    """Parsed `agy usage`, cached for AGY_USAGE_CACHE_SEC in RUNS/agy-usage.json. {} when agy cannot answer."""
    now = now or time.time()
    path = os.path.join(RUNS, "agy-usage.json")
    rec = quota_record_read(path) or {}
    if rec.get("pools") is not None and now - float(rec.get("at", 0) or 0) < AGY_USAGE_CACHE_SEC:
        return dict(rec["pools"], _at=rec["pools"].get("_at", rec.get("at")))  # files from before "_at" (cross review 12/25)
    try:
        r = (run or win_subprocess.run)([agy_exe(), "usage"], capture_output=True, text=True, encoding="utf-8",
                                        errors="replace", timeout=60)
        pools = agy_usage_parse(r.stdout) if r.returncode == 0 else {}
    except (OSError, subprocess.SubprocessError):
        pools = {}
    if pools:
        pools["_at"] = now  # when it was read: a 429 recorded after this is newer news than the reading
        quota_record_write(path, {"at": now, "pools": pools})
    return pools


def agy_quota_wait_live(model, now=None, usage=None):
    """agy_quota_wait corrected by `agy usage`: a stale record is dropped when the pool has room, and a spent pool
    without a record gets one until its reset. Falls back to the record alone when usage cannot be read."""
    now = now or time.time()
    path = agy_quota_file(model)
    wait = quota_wait(path, now)
    pools = usage if usage is not None else agy_usage(now)
    live = pools.get("gemini" if (model or "").startswith("gemini-") else "claude") if pools else None
    if not live:
        return wait
    if live["remaining"] > 0:
        # The usage line shows one Gemini row for every family, while 429s are per family. A record written after the
        # reading (a family 429 inside the 30-min cache) is newer than the reading and stays; once a later reading
        # still shows room, the record goes and that family costs at most one fast 429 per reading (cross review 12/25).
        read_at = pools.get("_at")
        if wait and read_at is not None:
            try:
                if os.path.getmtime(path) >= read_at:
                    return wait
            except OSError:
                pass
        if wait:
            try:
                os.remove(path)
            except OSError:
                pass
        return 0
    until = live.get("reset") or 0
    if until > now:
        quota_record_write(path, {"until": until})
        return int(until - now)
    if until:  # the reading is up to 30 min old and its reset has passed: the limit is back, a record must not hold it
        try:
            os.remove(path)
        except OSError:
            pass
        return 0
    return wait  # spent with no readable reset: the record is all we know


# ---- Any brain: a spent balance keeps it out of auto for a while (2026-12-15) ----
# PC logs 12/01-12/15: grok answered "402 Grok Build usage balance exhausted" on its last runs and was still started 72
# times (the most of any brain), because auto had no memory of a 402: each job paid a failed try (up to 15 min) before
# reaching a brain that works. The wait grows 6h, 12h, 24h, 48h, then 72h, and auto tries once more after it.
# 2026-12-16: a balance can come back by itself (Grok Build's plan quota did, 12/09 -> 12/16), and waiting out 72h, or
# leaving nothing to try a brain at all, wasted it. So billing_probe (run by an idle job-runner) tries each spent brain
# with one tiny job every BILLING_PROBE_EVERY: a pass clears the record at once, a 402 keeps it without a new strike.
# Only the last lines of the run count, so a task that merely mentions 402 (or a file the brain read) does not trip it.
# codex and agy keep their own records (codex-quota.json, agy-quota-*.json) and are left to those. A named --brain is never
# skipped: rinku may have just paid. Success clears the record.
BILLING_MARKS = ["status 402", "Payment Required", "usage balance exhausted", "credit balance is too low",
                 "Credit balance too low", "insufficient_quota"]
BILLING_BACKOFF = [6 * 3600, 12 * 3600, 24 * 3600, 48 * 3600, 72 * 3600]
BILLING_TAIL_LINES = 40
BILLING_OWN_RECORDS = ("codex", "agy")


# 2026-12-29: grok has more than one account on the PC (Ultra in ~/.grok, premium in C:\Users\info\.grok-premium,
# picked with GROK_HOME). One shared record let Ultra's 402 keep the premium account out too: cross_review.py stopped
# before calling grok at all ("残高切れの記録あり"), so a balance that may have been there was never tried.
# A non-default GROK_HOME now keeps its own record inside that home. billing_records still scans only RUNS, so the
# idle probe keeps looking after the default account; a named run on the other home clears its own record on success.
def grok_home_extra():
    """The GROK_HOME that is not the default ~/.grok (normalised), else ""."""
    home = os.environ.get("GROK_HOME", "").strip()
    if not home:
        return ""
    norm = os.path.normcase(os.path.normpath(os.path.expanduser(home)))
    default = os.path.normcase(os.path.normpath(os.path.expanduser("~/.grok")))
    return "" if norm == default else norm


def billing_file(brain):
    if brain == "grok":
        extra = grok_home_extra()
        if extra:
            return os.path.join(extra, "dispatch-brain-cooldown-grok.json")
    return os.path.join(RUNS, "brain-cooldown-%s.json" % brain)


def billing_hit(brain, out):
    """The spent-balance text, if the run ended on one (its last BILLING_TAIL_LINES lines), else ""."""
    if brain in BILLING_OWN_RECORDS or not out:
        return ""
    for line in reversed(out.strip().splitlines()[-BILLING_TAIL_LINES:]):
        if any(m in line for m in BILLING_MARKS):
            return line.strip()[:200]
    return ""


def billing_remember(brain, reason, now=None, path=None):
    now = now or time.time()
    path = path or billing_file(brain)
    prev = quota_record_read(path) or {}
    recent = float(prev.get("until", 0) or 0) > now - 7 * 86400
    strikes = (int(prev.get("strikes", 0) or 0) if recent else 0) + 1
    until = now + BILLING_BACKOFF[min(strikes, len(BILLING_BACKOFF)) - 1]
    quota_record_write(path, {"until": until, "strikes": strikes, "reason": reason, "at": now})
    return until


def billing_wait(brain, now=None, path=None):
    return quota_wait(path or billing_file(brain), now)


def billing_clear(brain, path=None):
    try:
        os.remove(path or billing_file(brain))
    except OSError:
        pass


BILLING_PROBE_EVERY = 6 * 3600
BILLING_PROBE_TASK = "Create hello.py containing exactly: print(\"hello\")  Then git add hello.py and git commit -m probe."
BILLING_PROBE_VERIFY = "python hello.py"
BILLING_TEXT_PROBE_REPLY = "billing-probe-ok"
BILLING_TEXT_PROBE_TASK = "Reply with exactly this text and nothing else: " + BILLING_TEXT_PROBE_REPLY
HEAVY_SLOT_LOG_RE = re.compile(
    r"^\[heavy-slot\] (?:all \d+ slots busy; .* waits its turn \(.*\)|waited \d+s; running .* without a slot)$"
)


def billing_text_probe_body(out):
    """Remove dispatch metadata and heavy-slot diagnostics before exact reply matching."""
    body = out.partition("\n\n")[2] if out.startswith("# brain=") else out
    return "\n".join(line for line in body.splitlines() if not HEAVY_SLOT_LOG_RE.match(line))


def billing_records(runs=None):
    """{brain: record} for every brain-cooldown-<brain>.json in RUNS."""
    runs = runs or RUNS
    out = {}
    try:
        names = os.listdir(runs)
    except OSError:
        return out
    for n in names:
        if n.startswith("brain-cooldown-") and n.endswith(".json"):
            rec = quota_record_read(os.path.join(runs, n))
            if rec is not None:
                out[n[len("brain-cooldown-"):-len(".json")]] = rec
    return out


def billing_probe_due(rec, now=None):
    """True when a spent brain has not been tried (by a job or a probe) for BILLING_PROBE_EVERY."""
    now = now or time.time()
    last = max(float(rec.get("at", 0) or 0), float(rec.get("probed", 0) or 0))
    return now - last >= BILLING_PROBE_EVERY


def billing_probe(now=None, runs=None, runner=None, workdir=None):
    """Try each spent brain whose probe is due with one tiny job. Returns [(brain, "back" | "spent" | "failed")].
    Text-only brains pass by returning one exact short reply; agent brains keep the hello.py check.
    A pass clears the record (auto uses the brain again at once); a 402 or other failure only stamps "probed"."""
    global VERIFY_CMD
    import tempfile
    now = now or time.time()
    runs = runs or RUNS
    results = []
    for brain, rec in sorted(billing_records(runs).items()):
        if not billing_probe_due(rec, now):
            continue
        path = os.path.join(runs, "brain-cooldown-%s.json" % brain)
        d = workdir or tempfile.mkdtemp(prefix="billing-probe-%s-" % brain)
        text_probe = brain in TEXT_BRAINS
        if runner is None:
            if not text_probe:
                win_subprocess.run(["git", "init", "-q", d], capture_output=True)
            task = BILLING_TEXT_PROBE_TASK if text_probe else BILLING_PROBE_TASK
            allowed = "" if text_probe else "Read,Write,Edit,Bash"
            saved, VERIFY_CMD = VERIFY_CMD, None if text_probe else BILLING_PROBE_VERIFY
            try:
                ok, info, out, _ = run_one(brain, task, d, allowed, TIMEOUTS.get(brain, 900))
            finally:
                VERIFY_CMD = saved
        else:
            ok, info, out = runner(brain, d)
        if text_probe and ok:
            body = billing_text_probe_body(out)
            ok = (brain_result_text(brain, body) or "").strip() == BILLING_TEXT_PROBE_REPLY
        if ok:
            billing_clear(brain, path=path)
            results.append((brain, "back"))
            continue
        rec = dict(rec, probed=now)
        quota_record_write(path, rec)
        results.append((brain, "spent" if billing_hit(brain, out) else "failed"))
    return results


# ---- Codex: usage limit record and the share left for rinku's own Codex app (2026-12-05) ----
# 2026-12-05 りんく「Codex もバランスよく使いたい」: the company PC's Codex app (ChatGPT team workspace) said
# 「使用制限に達しました。続行するには、ワークスペースの利用設定を確認してください」. Before this, a Codex limit only failed the
# run (FAIL_MARKS) and auto started Codex again on every job (1-2 min warm-up each), and nothing kept a share for rinku.
# Limit texts are from the official source, openai/codex codex-rs/protocol/src/error.rs (UsageLimitReachedError):
# "You’ve hit your usage limit. ... Try again at 3:07 PM." / "... try again at Dec 6th, 2026 3:07 PM." and, for the
# workspace credit pool (no reset time in the text), "Your workspace is out of credits ..." / "You hit your spend cap ...".
CODEX_QUOTA_FILE = os.path.join(RUNS, "codex-quota.json")
CODEX_LIMIT_MARKS = ["hit your usage limit", "Your workspace is out of credits", "hit your spend cap",
                     "usage_limit_reached", "credits_depleted", "使用制限に達しました", "利用設定を確認"]
# No reset time in the text: wait 30m, 1h, 2h, 4h, then 8h at most, then try once more (a raised cap must not stay unseen).
CODEX_BACKOFF = [1800, 3600, 7200, 14400, 28800]
# Share kept for rinku's own Codex use: auto skips Codex above these (named --brain codex never skips). Env overrides.
# 5h line 70 -> 50 (2026-12-05 company PC): one ~14 min job took the 5h window 59% -> 100% ("out of credits"; week
# 25% -> 31%), so a job started just under 70% ended at 100% and left rinku nothing. The line has to leave room for one
# job. Once runs have been measured the line follows them: 100 - CODEX_KEEP_FOR_RINKU_PCT - median of the recent
# per-job use (codex_short_cap); 50 is the line until there are CODEX_RUN_USE_MIN measured jobs.
CODEX_SHORT_MAX_PCT = 50
CODEX_WEEKLY_MAX_PCT = 80
CODEX_KEEP_FOR_RINKU_PCT = 30
CODEX_RUN_USE_FILE = os.path.join(RUNS, "codex-run-use.jsonl")
CODEX_RUN_USE_MIN = 3
CODEX_RUN_USE_LAST = 10
CODEX_NAMED = False  # main() sets it when the user named --brain codex
_MONTHS = {m: i + 1 for i, m in enumerate(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"])}


# ---- Codex: read only what Codex itself said, never what it read (#339, 2026-12-05) ----
# 2026-12-05 16:56 PC run: Codex printed dispatch.py's own CODEX_LIMIT_MARKS line while working, the old whole-log
# search took it as "hit your usage limit" and kept Codex off for 30 min (the 5h window was at 0%). Any task that reads
# dispatch.py, a test of it, or an old run log tripped it. So the run uses `codex exec --json` and the verdict reads the
# structure (openai/codex codex-rs/exec/src/exec_events.rs and event_processor_with_jsonl_output.rs, main 2026-12-05):
# - one JSON event per stdout line ("In --json mode, stdout must be valid JSONL", exec/src/lib.rs);
# - Codex's own errors are the top-level events {"type":"error","message":...} and {"type":"turn.failed","error":
#   {"message":...}} (UsageLimitReached etc. arrive here), plus item.completed items of type "error";
# - tool output lives inside item.* events (command_execution.aggregated_output, agent_message.text, ...) and is
#   never Codex's verdict on itself;
# - any non-JSON line comes from the codex process (stderr: start-up/auth errors) or the shell, not from a tool.
# Logs from the human (non --json) format, e.g. an older checkout, fall back to the "ERROR:" lines the human printer
# writes for the same two events (event_processor_with_human_output.rs) plus the last 3 lines.
# Marks that are only meaningful inside a tool's output, and only when that command failed (exit code != 0).
LOCK_MARK = "index.lock': Permission denied"
CODEX_TOOL_FAIL_MARKS = [LOCK_MARK]


def codex_events(body):
    """(events, plain_lines): parsed JSONL events of `codex exec --json`, and the lines that are not JSON events."""
    events, plain = [], []
    for line in body.splitlines():
        s = line.strip()
        if s.startswith("{"):
            try:
                ev = json.loads(s)
            except ValueError:
                ev = None
            if isinstance(ev, dict) and isinstance(ev.get("type"), str):
                events.append(ev)
                continue
        plain.append(line)
    return events, plain


def _item(ev):
    it = ev.get("item") if ev.get("type") in ("item.completed", "item.updated", "item.started") else None
    return it if isinstance(it, dict) else None


def codex_own_text(body, prompt=""):
    """Only what Codex itself said about the run: its error events and its own non-JSON lines. Never tool output,
    file contents Codex read, or Codex's prose (agent_message / reasoning). The prompt is cut out first."""
    if prompt:
        body = body.replace(prompt, "")
    events, plain = codex_events(body)
    if not events:  # human-format log (no --json): Codex's "ERROR:" lines and its last words
        lines = [l for l in plain if l.strip()]
        return "\n".join([l for l in lines if l.lstrip().startswith("ERROR:")] + lines[-3:])
    own = [l for l in plain if l.strip() and not l.startswith("# ")]  # "# ..." lines are dispatch's own notes
    for ev in events:
        if ev.get("type") == "error":
            own.append(str(ev.get("message", "")))
        elif ev.get("type") == "turn.failed":
            err = ev.get("error")
            own.append(str(err.get("message", "")) if isinstance(err, dict) else str(err))
        elif ev.get("type") == "item.completed" and (_item(ev) or {}).get("type") == "error":
            own.append(str(_item(ev).get("message", "")))
    return "\n".join(own)


def codex_failed_command_output(body):
    """Output of commands Codex ran that failed (exit code != 0): `git commit` refused by the sandbox shows here.
    A successful `cat dispatch.py` does not."""
    out = []
    for ev in codex_events(body)[0]:
        it = _item(ev)
        if ev.get("type") == "item.completed" and it and it.get("type") == "command_execution" \
                and (it.get("status") == "failed" or it.get("exit_code") not in (0, None)):
            out.append(str(it.get("aggregated_output", "")))
    return "\n".join(out)


def codex_write_failures(body):
    """Paths of file edits that Codex's patch tool could not write (file_change items with status "failed").
    #340: on Windows the sandbox refused docs\\ai-workflows\\tools\\ and .claude\\hooks\\; that is a permission
    failure of the run, not a usage limit, and the result must not count as done."""
    paths = []
    for ev in codex_events(body)[0]:
        it = _item(ev)
        if ev.get("type") == "item.completed" and it and it.get("type") == "file_change" and it.get("status") == "failed":
            paths += [str(c.get("path", "?")) for c in it.get("changes") or [] if isinstance(c, dict)] or ["?"]
    return paths


def codex_final_message(body):
    """Codex's last agent_message, so the commander can read the answer without walking the JSONL."""
    msg = ""
    for ev in codex_events(body)[0]:
        it = _item(ev)
        if ev.get("type") == "item.completed" and it and it.get("type") == "agent_message":
            msg = str(it.get("text", ""))
    return msg


def _last_json_object(body):
    """Return the last JSON object emitted on one line, or None for an unknown/non-JSON shape."""
    for line in reversed(body.splitlines()):
        start = line.find("{")
        if start < 0:
            continue
        try:
            value = json.loads(line[start:])
            if isinstance(value, dict):
                return value
        except json.JSONDecodeError:
            continue
    return None


def brain_result_text(brain, body):
    """Return only a known final response; unknown output formats deliberately return None."""
    if brain == "codex":
        return codex_final_message(body)
    if brain == "agy":
        value = _last_json_object(body)
        response = value.get("response") if value else None
        return response if isinstance(response, str) else None
    if brain in ("qwen", "local"):
        value = _last_json_object(body)
        result = value.get("result") if value else None
        return result if isinstance(result, str) else None
    # These commands have a narrow stdout contract: one chat response, with no tool/event stream.
    if brain in TEXT_BRAINS or brain == "grok":
        return body.strip() or None
    # OpenCode and claude-api currently mix progress/tool output with assistant text. Until dispatch requests a
    # structured final-result format from them, skipping the check is safer than treating the whole log as a reply.
    return None


def check_handoff_violation(text, run=None):
    """Ask the canonical Node hook to inspect a result. Missing/broken Node is deliberately fail-open."""
    if not text:
        return None
    try:
        r = (run or win_subprocess.run)(["node", HANDOFF_HOOK, "--check-text"], input=text, capture_output=True,
                                    text=True, encoding="utf-8", errors="replace", timeout=10)
        if r.returncode != 0 or not r.stdout.strip():
            return None
        violation = json.loads(r.stdout).get("violation")
        reason = violation.get("reason") if isinstance(violation, dict) else None
        return reason.strip() if isinstance(reason, str) and reason.strip() else None
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError, UnicodeError):
        return None


def handoff_violation_from_output(output):
    """Read the last logged violation reason for the one-line dispatch summary."""
    found = [line[len(HANDOFF_LOG_PREFIX):].strip() for line in output.splitlines()
             if line.startswith(HANDOFF_LOG_PREFIX)]
    return found[-1] if found else None


def codex_limit_hit(body, prompt=""):
    """True when Codex itself says a usage limit / workspace credit cap stopped it (see codex_own_text: text that
    Codex read or printed from a file never counts). The prompt is cut out first: a task about limits is not a limit."""
    own = codex_own_text(body, prompt)
    return any(m in own for m in CODEX_LIMIT_MARKS)


def _local_epoch(y, mo, d, h, mi):
    return time.mktime((y, mo, d, h, mi, 0, 0, 0, -1))


def codex_reset_at(out, now=None):
    """Epoch seconds from Codex's "Try again at ..." (local time, as error.rs prints it), or None."""
    now = now or time.time()
    m = re.search(r"[Tt]ry again at ([A-Z][a-z]{2}) (\d{1,2})(?:st|nd|rd|th)?, (\d{4}),? (\d{1,2}):(\d{2})\s*([AP]M)?", out)
    if m and m.group(1) in _MONTHS:
        h = int(m.group(4)) % 12 + (12 if m.group(6) == "PM" else 0) if m.group(6) else int(m.group(4))
        return _local_epoch(int(m.group(3)), _MONTHS[m.group(1)], int(m.group(2)), h, int(m.group(5)))
    m = re.search(r"[Tt]ry again at (\d{1,2}):(\d{2})\s*([AP]M)?", out)
    if m:
        h = int(m.group(1)) % 12 + (12 if m.group(3) == "PM" else 0) if m.group(3) else int(m.group(1))
        t = time.localtime(now)
        at = _local_epoch(t.tm_year, t.tm_mon, t.tm_mday, h, int(m.group(2)))
        return at if at > now else at + 86400  # a time already past today means tomorrow
    return None


def codex_limit_reason(out):
    """out: Codex's own words (run_one passes codex_own_text), never the whole log (#339)."""
    for line in out.splitlines():
        if any(m in line for m in CODEX_LIMIT_MARKS):
            return line.strip()[:200]
    return ""


def codex_remember_limit(out, now=None, path=None, usage=None):
    """Record when Codex comes back. Order: the reset time in the text, then a full window's resets_at from the
    usage snapshot, then the backoff ladder. Returns (until, known)."""
    now = now or time.time()
    path = path or CODEX_QUOTA_FILE
    until = codex_reset_at(out, now)
    if until is None and usage:
        full = [w["resets_at"] for w in usage.values() if w and w.get("used", 0) >= 100 and (w.get("resets_at") or 0) > now]
        until = max(full) if full else None
    known = until is not None
    strikes = 0
    if not known:
        prev = quota_record_read(path) or {}
        recent = float(prev.get("until", 0) or 0) > now - 86400
        strikes = (int(prev.get("strikes", 0) or 0) if recent else 0) + 1
        until = now + CODEX_BACKOFF[min(strikes, len(CODEX_BACKOFF)) - 1]
    quota_record_write(path, {"until": until, "known": known, "strikes": strikes, "reason": codex_limit_reason(out), "at": now})
    return until, known


def codex_clear_limit(path=None):
    try:
        os.remove(path or CODEX_QUOTA_FILE)
    except OSError:
        pass


def codex_quota_wait(now=None, path=None, named=False):
    """Seconds to keep Codex off, or 0. A guessed (backoff) wait does not stop a named --brain codex: rinku may have
    just raised the cap. A reset time Codex itself gave stops both."""
    path = path or CODEX_QUOTA_FILE
    wait = quota_wait(path, now)
    if wait and named and not (quota_record_read(path) or {}).get("known"):
        return 0
    return wait


def codex_home():
    return os.environ.get("CODEX_HOME") or os.path.join(os.path.expanduser("~"), ".codex")


def codex_recent_rollouts(home=None, limit=None, days_back=3):
    """rollout-*.jsonl files under <CODEX_HOME>/sessions (YYYY/MM/DD layout and the older flat one) from the newest
    `days_back` day folders, newest name first. Only those day folders are listed, so months of history are not walked.
    ★File mtime is NOT used to pick files (2026-12-05 company PC): on Windows the Codex desktop app keeps one rollout
    open and appends to it all day, and its mtime stays at the hour it was opened. Picking "the 5 newest by mtime" left
    the desktop's 107 records out, and --quota said "読めない". Callers read the records' own timestamps instead."""
    sess = os.path.join(home or codex_home(), "sessions")
    found = []

    def files_in(d):
        try:
            return [os.path.join(d, n) for n in os.listdir(d) if n.startswith("rollout-") and n.endswith(".jsonl")]
        except OSError:
            return []

    def subdirs(d):
        try:
            return sorted((n for n in os.listdir(d) if n.isdigit() and os.path.isdir(os.path.join(d, n))), reverse=True)
        except OSError:
            return []

    found += files_in(sess)
    days = 0
    for y in subdirs(sess):
        for mo in subdirs(os.path.join(sess, y)):
            for d in subdirs(os.path.join(sess, y, mo)):
                found += files_in(os.path.join(sess, y, mo, d))
                days += 1
                if days >= days_back:
                    break
            if days >= days_back:
                break
        if days >= days_back:
            break
    found.sort(key=os.path.basename, reverse=True)  # rollout-<start time>-… : newest start first
    return found[:limit] if limit else found


def _find_key(obj, key):
    if isinstance(obj, dict):
        if isinstance(obj.get(key), dict):
            return obj[key]
        for v in obj.values():
            hit = _find_key(v, key)
            if hit is not None:
                return hit
    elif isinstance(obj, list):
        for v in obj:
            hit = _find_key(v, key)
            if hit is not None:
                return hit
    return None


def _iso_epoch(text):
    """Epoch seconds of a rollout line's "timestamp" (e.g. 2026-12-05T07:39:12.345Z), or None."""
    import datetime
    if not isinstance(text, str):
        return None
    m = re.match(r"(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$", text.strip())
    if not m:
        return None
    try:
        dt = datetime.datetime.strptime(m.group(1) + "T" + m.group(2), "%Y-%m-%dT%H:%M:%S")
    except ValueError:
        return None
    tz = m.group(4)
    if tz and tz != "Z":
        sign = 1 if tz[0] == "+" else -1
        hh, mm = int(tz[1:3]), int(tz[-2:])
        dt -= datetime.timedelta(minutes=sign * (hh * 60 + mm))
    epoch = dt.replace(tzinfo=datetime.timezone.utc).timestamp()
    return epoch + (float("0." + m.group(3)) if m.group(3) else 0.0)


def codex_rate_limit_records(home=None):
    """{"usable": (snapshot, epoch)|None, "reached": (rate_limit_reached_type, epoch)|None} over every recent rollout.
    usable = the snapshot with the newest record "timestamp" that has primary or secondary filled in.
    reached = the newest record carrying rate_limit_reached_type (codex exec stopped by the cap writes
    {"primary": null, "secondary": null, "rate_limit_reached_type": "workspace_owner_credits_depleted"}), kept only
    when it is not older than the usable snapshot. A line without a readable timestamp falls back to the file mtime."""
    best = None
    reached = None
    for path in codex_recent_rollouts(home):
        try:
            with open(path, "rb") as f:
                f.seek(0, 2)
                size = f.tell()
                f.seek(max(0, size - 512 * 1024))
                lines = f.read().decode("utf-8", "replace").splitlines()
            mt = os.path.getmtime(path)
        except OSError:
            continue
        for line in lines:
            if '"rate_limits"' not in line:
                continue
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            snap = _find_key(rec, "rate_limits")
            if not snap:
                continue
            ts = _iso_epoch(rec.get("timestamp")) if isinstance(rec, dict) else None
            ts = ts if ts is not None else mt
            if isinstance(snap.get("primary"), dict) or isinstance(snap.get("secondary"), dict):
                if best is None or ts >= best[1]:
                    best = (snap, ts)
            kind = snap.get("rate_limit_reached_type")
            if isinstance(kind, str) and kind and (reached is None or ts >= reached[1]):
                reached = (kind, ts)
    if reached and best and reached[1] < best[1]:
        reached = None
    return {"usable": best, "reached": reached}


def codex_rate_limits(home=None):
    """Latest rate_limits snapshot Codex wrote into its session rollouts, as (snapshot, record epoch), or None.
    Official shape (openai/codex codex-rs/protocol/src/protocol.rs, TokenCountEvent -> RateLimitSnapshot):
    primary/secondary = {used_percent, window_minutes, resets_at (unix seconds)}; rollouts keep TokenCount events
    (codex-rs/rollout/src/policy.rs). Any missing piece means "unknown": nothing is skipped on a guess."""
    return codex_rate_limit_records(home)["usable"]


def codex_usage(now=None, home=None, found=None):
    """{"short": {...}|None, "weekly": {...}|None} with used (%), window_minutes, resets_at; None when unreadable.
    A window whose reset time has passed counts as 0%. A window with no reset time counts only while the snapshot
    is younger than the window itself."""
    now = now or time.time()
    found = found if found is not None else codex_rate_limits(home)
    if not found:
        return None
    snap, mt = found
    out = {"short": None, "weekly": None}
    for slot, default in (("primary", "short"), ("secondary", "weekly")):
        w = snap.get(slot)
        if not isinstance(w, dict) or not isinstance(w.get("used_percent"), (int, float)):
            continue
        mins = w.get("window_minutes") if isinstance(w.get("window_minutes"), (int, float)) else None
        kind = default if mins is None else ("short" if mins <= 24 * 60 else "weekly")
        resets = w.get("resets_at") if isinstance(w.get("resets_at"), (int, float)) else None
        used = float(w["used_percent"])
        passed = resets is not None and resets <= now
        if passed:
            used = 0.0
        elif resets is None and (mins is None or now - mt > mins * 60):
            continue
        out[kind] = {"used": used, "window_minutes": mins, "resets_at": resets, "seen_at": mt, "reset_passed": passed}
    return out if (out["short"] or out["weekly"]) else None


def _pct_env(name, default):
    try:
        v = float(os.environ.get(name, ""))
        return v if 0 < v <= 100 else default
    except ValueError:
        return default


def codex_run_use_record(before, after, path=None, now=None, started=None):
    """Append how much of the 5h window one Codex job used. Returns the delta or None (nothing written).
    before/after come from codex_usage, the same reading --quota shows (a window past its reset time is 0%).
    - Same window: after - before.
    - The window had already reset when the job started (before = 0% by reset_passed) and Codex wrote a new window
      during the job: after - 0 (2026-12-05 company PC: --quota 0% -> 13%, but 80 -> 80 was recorded, #393).
    - A window that reset during the job, an unreadable side, or (with `started`) an "after" snapshot older than the
      job start (Codex had not written the new value yet, so after is just the stale before again): not recorded."""
    b, a = (before or {}).get("short"), (after or {}).get("short")
    if not b or not a:
        return None
    if started is not None and not (isinstance(a.get("seen_at"), (int, float)) and a["seen_at"] >= started):
        return None
    if b.get("resets_at") == a.get("resets_at") and not (b.get("reset_passed") and not a.get("reset_passed")):
        base = b["used"]
    elif b.get("reset_passed") and not a.get("reset_passed") and (a.get("resets_at") or 0) > (b.get("resets_at") or 0):
        base = 0.0
    else:
        return None
    if a["used"] < base:
        return None
    delta = round(a["used"] - base, 1)
    try:
        with open(path or CODEX_RUN_USE_FILE, "a", encoding="utf-8") as f:
            f.write(json.dumps({"at": int(now or time.time()), "before": base, "after": a["used"], "used": delta}) + "\n")
    except OSError:
        return None
    return delta


def codex_short_cap(path=None):
    """(5h line in %, how it was chosen). Env DISPATCH_CODEX_SHORT_MAX_PCT wins; with CODEX_RUN_USE_MIN or more
    measured jobs: 100 - CODEX_KEEP_FOR_RINKU_PCT - median of the last CODEX_RUN_USE_LAST (kept within 10..90);
    otherwise CODEX_SHORT_MAX_PCT."""
    if os.environ.get("DISPATCH_CODEX_SHORT_MAX_PCT"):
        cap = _pct_env("DISPATCH_CODEX_SHORT_MAX_PCT", None)
        if cap is not None:
            return cap, "環境変数"
    used = []
    try:
        with open(path or CODEX_RUN_USE_FILE, encoding="utf-8") as f:
            for line in f:
                try:
                    v = json.loads(line).get("used")
                except ValueError:
                    continue
                if isinstance(v, (int, float)) and v >= 0:
                    used.append(float(v))
    except OSError:
        pass
    used = used[-CODEX_RUN_USE_LAST:]
    if len(used) < CODEX_RUN_USE_MIN:
        return float(CODEX_SHORT_MAX_PCT), "既定"
    import statistics
    med = statistics.median(used)
    return max(10.0, min(90.0, 100 - CODEX_KEEP_FOR_RINKU_PCT - med)), "直近%d件の1件あたり中央値 %.0f%%" % (len(used), med)


def codex_share_reason(usage):
    """Why auto leaves Codex to rinku now (usage above the share line), or None."""
    if not usage:
        return None
    limits = (("short", "5時間", codex_short_cap()[0]),
              ("weekly", "週", _pct_env("DISPATCH_CODEX_WEEKLY_MAX_PCT", CODEX_WEEKLY_MAX_PCT)))
    for kind, label, cap in limits:
        w = usage.get(kind)
        if w and w["used"] >= cap:
            return "Codex の%s枠が %.0f%%（しきい値 %.0f%%）。残りはりんくの手作業用に残す（--brain codex なら使う）" % (label, w["used"], cap)
    return None


def _when(epoch, now):
    if not epoch:
        return "不明"
    left = max(0, int(epoch - now))
    return "%s（あと %dh%02dm）" % (time.strftime("%m/%d %H:%M", time.localtime(epoch)), left // 3600, left % 3600 // 60)


def quota_report(now=None, home=None):
    """Lines for --quota: every brain dispatch keeps a record for, without starting any brain."""
    import glob
    now = now or time.time()
    lines = []
    rec = quota_record_read(CODEX_QUOTA_FILE) or {}
    wait = quota_wait(CODEX_QUOTA_FILE, now)
    if wait:
        how = "Codex が出した時刻" if rec.get("known") else "推定・%d回目の待ち" % rec.get("strikes", 0)
        lines.append("codex: 止め中 → %s に戻る（%s）%s" % (_when(rec.get("until"), now), how, (" / " + rec["reason"]) if rec.get("reason") else ""))
    else:
        lines.append("codex: 使える（枠切れの記録なし）")
    records = codex_rate_limit_records(home)
    usage = codex_usage(now, home, found=records["usable"]) if records["usable"] else None
    if records["reached"]:
        kind, at = records["reached"]
        lines.append("  枠切れの記録: %s（%s）" % (kind, time.strftime("%m/%d %H:%M", time.localtime(at))))
    if usage:
        for kind, label in (("short", "5時間"), ("weekly", "週")):
            w = usage.get(kind)
            if w:
                lines.append("  %s枠 %.0f%% 使用・戻り %s" % (label, w["used"], _when(w.get("resets_at"), now)))
        share = codex_share_reason(usage)
        cap, how = codex_short_cap()
        lines.append("  5時間枠のしきい値 %.0f%%（%s）・週 %.0f%%" % (cap, how, _pct_env("DISPATCH_CODEX_WEEKLY_MAX_PCT", CODEX_WEEKLY_MAX_PCT)))
        lines.append("  auto: " + (share or "使う（りんくの分はしきい値の上に残る）"))
    else:
        lines.append("  使用率: 読めない（%s に rate_limits の記録なし）→ 枠切れの検知だけで動く" % os.path.join(codex_home(), "sessions"))
    for p in sorted(glob.glob(os.path.join(RUNS, "agy-quota-*.json"))):
        pool = os.path.basename(p)[len("agy-quota-"):-len(".json")]
        w = quota_wait(p, now)
        lines.append("agy %s: %s" % (pool, ("止め中 → %s に戻る" % _when(now + w, now)) if w else "使える"))
    try:
        why = claude_credit_unavailable()
    except Exception:
        why = None
    lines.append("claude-api: " + ("使わない（%s）" % why if why else "使える"))
    return lines


def agy_one_line(text):
    """cmd.exe (shell=True on Windows) cuts the command line at the first newline, so agy must get one line."""
    return " ".join(text.replace("\r", "\n").split("\n")).strip()


def agy_exe():
    p = os.path.join(os.environ.get("LOCALAPPDATA", ""), "agy", "bin", "agy.exe")
    return p if os.path.exists(p) else "agy"


def fail_marked(brain, body, skip=()):
    """FAIL_MARKS（枠切れ・認証切れの決まり文句）が、頭脳の出力にあるか。
    2026-12-02 PC 実走: Antigravity が #273（gh の一覧取得の失敗を直す仕事）をテスト通過で終え status=SUCCESS を返したのに、
    応答の説明文や、ログ先頭に書いた依頼文の中の決まり文句に当たって「全頭脳失敗」にされ、キュー全体が止まった。
    依頼文（ログの見出し）は呼び出し側で外して渡す。agy が SUCCESS を返したときは、応答の本文（response）は頭脳の作文なので見ない。"""
    if brain == "agy" and agy_status(body) == AGY_OK_STATUS:
        import re
        body = re.sub(r'"response"\s*:\s*"(?:[^"\\]|\\.)*"', '"response":""', body)
    if brain == "codex":
        # #339: Codex shows what it reads (this file's FAIL_MARKS list included). Only Codex's own words count, and
        # tool-only marks only inside a command that failed.
        failed_cmds = codex_failed_command_output(body)
        return (any(m in codex_own_text(body) for m in FAIL_MARKS if m not in skip)
                or any(m in failed_cmds for m in CODEX_TOOL_FAIL_MARKS if m not in skip))
    return any(m in body for m in FAIL_MARKS if m not in skip)


def agy_status(out):
    """Last "status" value in agy --output-format json output, or None when there is none.
    rc=0 alone is not trusted: opencode taught us a headless brain can exit 0 after doing nothing (2026-10-18)."""
    import re
    found = re.findall(r'"status"\s*:\s*"([A-Z_]+)"', out)
    return found[-1] if found else None


def agy_denied(out):
    """True when agy's JSON lists any denied action. Measured 2026-10-21: a denied RunCommand still gave
    status SUCCESS with an empty response, so SUCCESS alone would have reported a no-op run as DONE."""
    import re
    return re.search(r'"denied_actions"\s*:\s*\[\s*\{', out) is not None


SAKURA_BASE_URL = "https://api.ai.sakura.ad.jp/v1"
SAKURA_DEFAULT_MODEL = "sakura/preview/DeepSeek-V4.1-Flash-1017"


def sakura_opencode_config(model_id):
    """OpenCode config that defines the sakura provider (OpenAI-compatible). The token is referenced, never inlined."""
    return {"$schema": "https://opencode.ai/config.json",
            "provider": {"sakura": {"npm": "@ai-sdk/openai-compatible", "name": "SAKURA AI Engine",
                                    "options": {"baseURL": SAKURA_BASE_URL, "apiKey": "{env:SAKURA_AI_ENGINE_TOKEN}"},
                                    "models": {model_id: {"name": model_id}}}}}


# The Claude Code brains (qwen, local) got only environment-variable blocks, which a brain holding the shell can undo
# (2026-11-18 sakura did exactly that through `git remote set-url --push` / `env -u GH_TOKEN`). Claude Code checks
# --disallowedTools itself, per sub-command of a compound command, so the brain cannot switch it off. Same shapes as
# OPENCODE_BASH_DENY: outward writes, and the commands that would remove the blocks.
CLAUDE_DENY_TOOLS = [
    "Bash(git push:*)", "Bash(git remote:*)", "Bash(git config:*)", "Bash(git credential:*)", "Bash(git commit --no-verify:*)",
    "Bash(gh:*)", "Bash(env:*)", "Bash(unset:*)", "Bash(export:*)", "Bash(wrangler:*)", "Bash(npx wrangler:*)",
    "Bash(vercel:*)", "Bash(npx vercel:*)", "Bash(npm publish:*)", "Bash(curl:*)", "WebFetch",
]


def claude_deny_args():
    return ["--disallowedTools", ",".join(CLAUDE_DENY_TOOLS)]


def build(brain, task, allowed, model=None, cwd=None):
    env = dict(os.environ)
    task = spool_task(task, brain)
    if brain == "qwen":
        env.update(CLAUDE_COMMON, ANTHROPIC_BASE_URL=RELAY, ANTHROPIC_AUTH_TOKEN=env.get("DASHSCOPE_API_KEY", ""), ANTHROPIC_MODEL=model)
        cmd = ["claude", "-p", task, "--model", model, "--output-format", "json"] + (["--allowedTools", allowed] if allowed else []) + claude_deny_args()
    elif brain == "local":
        # 2026-12-05 PC run (RTX 4070 Ti, Ollama 0.40.21, same slugify node:test job, --brain local): qwen4:35b-a3b passed
        # in 904s and caught all 4 broken versions; qwen3.6:35b-a3b failed in 523s (a wrong expected value, never ran green).
        # Qwen 4 needs Ollama >= 0.40.21. Results: C:\Users\info\ai-gpu\qwen4-trial\SUMMARY.md on the company PC.
        # The default is the first LOCAL_AGENT_CHAIN model Ollama really has (asked via /api/tags), so swapping models on
        # a PC never breaks --brain local again (12/5: qwen3.6 was removed while a checkout still named it as default).
        model = model or pick_local_agent_model()
        # DISPATCH_OLLAMA_URL: run on the second PC (Let's note) and borrow the company PC's GPU over Tailscale,
        # e.g. http://<company-pc-tailscale-name>:11434 (2026-11-11: reachable from other devices). Default = this PC.
        env.update(CLAUDE_COMMON, ANTHROPIC_BASE_URL=os.environ.get("DISPATCH_OLLAMA_URL", "http://127.0.0.1:11434"),
                   ANTHROPIC_AUTH_TOKEN="ollama", ANTHROPIC_MODEL=model)
        cmd = ["claude", "-p", task, "--model", model, "--output-format", "json"] + (["--allowedTools", allowed] if allowed else []) + claude_deny_args()
    elif brain == "oc":
        model = model or "alibaba/qwen3.8-27b"
        cmd = ["opencode", "run", "-m", model, task]
    elif brain == "cf":
        model = model or "cloudflare/@cf/qwen/qwen3.8-27b"
        cmd = ["opencode", "run", "-m", model, task]
    elif brain == "glm":
        # OpenCode + OpenRouter GLM-5.3-Flash (320B MoE, ~18B active, MIT). Paid but very cheap
        # (~$0.15/$0.50 per 1M in/out on 2026-10-08); Opus-4.8-class coding. Placed AFTER the free
        # brains (grok/qwen/oc/cf) and BEFORE local in AUTO_CHAIN: used when free quotas are spent,
        # in preference to local (free but slow + weak at agent tasks). Key: user env OPENROUTER_API_KEY.
        model = model or "openrouter/z-ai/glm-5.3-flash"
        cmd = ["opencode", "run", "-m", model, task]
    elif brain == "muse":
        # 2026-12-09: Meta Muse Ember 1.1 during its free campaign (MUSE_FREE_UNTIL); default model: muse_default_model().
        # Spark 1.3 Contributor on Zen still answers "Model is unavailable" (12/9), reachable only by --model. Free tiers
        # may train on what is sent: no secrets or code that must not leave the PC (same stance as other free tiers).
        model = model or muse_default_model()
        cmd = ["opencode", "run", "-m", model, task]
    elif brain == "free":
        model = model or free_pool()[0]
        if model.startswith(KILO_FREE_PREFIX):
            env["OPENCODE_CONFIG_CONTENT"] = json.dumps(kilo_free_opencode_config(model[len(KILO_FREE_PREFIX):]))
        cmd = ["opencode", "run", "-m", model, task]
    elif brain == "nvidia":
        # OpenCode + NVIDIA NIM (free trial endpoints, ~40 rpm). Key: user env NVIDIA_API_KEY. Commercial use needs an
        # NVIDIA license. The model comes from NVIDIA's live catalog (nvidia_pick): a fixed name died (see NVIDIA_PREFERRED).
        model = model or ("nvidia/" + nvidia_pick())
        env["OPENCODE_CONFIG_CONTENT"] = json.dumps(nvidia_opencode_config(model[len("nvidia/"):]))
        cmd = ["opencode", "run", "-m", model, task]
    elif brain == "mistral":
        # OpenCode + Mistral Codestral (free monthly allowance; coding-specialised). Key: user env MISTRAL_API_KEY.
        # After nvidia in AUTO_CHAIN. Free tier is non-commercial / monthly-capped; can 429 when the month's used up.
        model = model or "mistral/codestral-latest"
        cmd = ["opencode", "run", "-m", model, task]
    elif brain == "hydrogen":
        # OpenCode + Google AI Studio gemini-4-hydrogen (models.dev: google/gemini-4-hydrogen).
        # PC-measured 2026-11-18 (OpenCode 1.18.35): the google provider reads ONLY GOOGLE_GENERATIVE_AI_API_KEY, not
        # GEMINI_API_KEY ("API key is missing", rc=1 in 5s). So hand the existing GEMINI_API_KEY over under that name.
        # With it: Write -> run -> git commit done in 250s, no 503.
        # A free helper, NOT a replacement for codex/grok: pro-class on the free tier, but thinking cannot be switched off
        # (low is the floor), one call took 57-89s under council conditions and 2-3 calls in 10 got 503 (2026-11-15).
        # So: long timeout, and a 503 falls through to the next brain via FAIL_MARKS. Same key's gemini-4-argon is 429
        # (paid only) - never default to argon here. Free-tier prompts may be used by Google: no secrets, no private code.
        if env.get("GEMINI_API_KEY"):
            env.setdefault("GOOGLE_GENERATIVE_AI_API_KEY", env["GEMINI_API_KEY"])
        model = model or "google/gemini-4-hydrogen"
        cmd = ["opencode", "run", "-m", model, task]
    elif brain == "sakura":
        # OpenCode + さくらのAI Engine (OpenAI-compatible, https://api.ai.sakura.ad.jp/v1). 2026-11-18 契約: 基盤モデル無償プラン。
        # Why this one: chat completions 3,000 requests/month free, and past that the free plan answers 429 instead of
        # billing (manual.sakura.ad.jp/cloud/ai-engine/02-howto.html). cf bills overage here; this one cannot.
        # An agent task spends one request per tool step, so this is a helper for small/medium tasks, not a main hand.
        # Models (chat-models.html 11/18): preview/DeepSeek-V4.1-Flash-1017, preview/GLM-5.3-Flash, preview/Kimi-K2.7-Code,
        # all max_tokens 32,000, 1 request <= about 5 min. PC 2026-11-18: hello.py -> run -> commit in 22s (default model);
        # raw API at max_tokens 1600: DeepSeek 4.0s / GLM 9.6s / Kimi 8.6s, body never empty (reasoning comes apart in
        # message.reasoning), tool_calls returned by all three. "preview/" models may change or end without notice.
        # Key: user env SAKURA_AI_ENGINE_TOKEN ("<UUID>:<secret>", Bearer). The provider is not in models.dev, so it is
        # defined inline through OPENCODE_CONFIG_CONTENT ({env:...} keeps the token out of the config text and argv).
        model = model or SAKURA_DEFAULT_MODEL
        env["OPENCODE_CONFIG_CONTENT"] = json.dumps(sakura_opencode_config(model.split("/", 1)[1]))
        cmd = ["opencode", "run", "-m", model, task]
    elif brain == "groq":
        # Groq free tier caps tokens per minute (8000 on gpt-oss-120b, similar on qwen3.8-27b), so an agent's
        # system prompt does not fit. Use it as a text-only brain: one chat completion, answer goes to the log.
        model = model or "qwen/qwen3.8-27b"
        cmd = [sys.executable, os.path.abspath(__file__), "--groq-chat", model, task]
    elif brain == "agy":
        # Antigravity CLI headless (PC-measured 2026-10-21, agy 1.2.14). Uses the Google "Claude/GPT" or "Gemini" quota,
        # separate from the Claude Code weekly limit. Model slugs: claude-opus-5-5-{low,medium,high}, claude-sonnet-5-5-*,
        # gemini-4-neon-{low,medium,high,xhigh} (2026-11-25 agy 1.5.17), gemini-4-carbon-*, gemini-4-argon-*, gemini-4-hydrogen-*,
        # gemini-3.8-flash-*. Rules reach it through AGENTS.md (it does not read CLAUDE.md).
        # NEVER add --dangerously-skip-permissions: measured that it ignores the deny list and pushed (ANTIGRAVITY-HOWTO.md).
        # Headless auto-denies anything not in userSettings.globalPermissionGrants.allow (~/.gemini/config/config.json),
        # so the allow list must be set on the PC first. In AUTO_CHAIN after free since 2026-12-13 (see the AUTO_CHAIN note);
        # a PC without the allow list fails fast and the chain moves on.
        model = model or AGY_DEFAULT_MODEL
        # 2026-11-18 PC 実走: Windows の shell=True(cmd.exe) は引数の改行でコマンドラインを打ち切る。前置きの改行で
        # 本文と --model 以降が消え、agy は前置き1行だけを受け取って止まった。改行は空白にして1行で渡す。
        cmd = [agy_exe(), "-p", agy_one_line(AGY_PREAMBLE + task), "--model", model, "--output-format", "json"]
    elif brain == "claude-api":
        # Claude Agent SDK (claude_credit.py) with the key in user env ANTHROPIC_CREDIT_API_KEY, which only that script
        # turns into ANTHROPIC_API_KEY for its own child. Same deny list as the other Claude brains; the script's
        # max-usd stops one run at $5. Cost of each run goes to <LOCALAPPDATA>/llm-proxy/claude-credit-ledger.jsonl.
        model = model or CLAUDE_CREDIT_MODEL
        cmd = [sys.executable, CLAUDE_CREDIT_SCRIPT, "run", "--cwd", os.path.abspath(cwd or os.getcwd()), "--model", model,
               "--allowed", allowed or "", "--disallowed", ",".join(CLAUDE_DENY_TOOLS), task]
    elif brain == "codex":
        # OpenAI Codex CLI headless (PC-measured 2026-11-12, codex-cli 0.147.0, ChatGPT team login).
        # - The PC's config.toml default model (gpt-6.1-sol) answers model_not_found on a ChatGPT login: always pass -m.
        # - exec never asks for approval. workspace-write lets it edit only inside the working directory (subprocess cwd = --cwd). --dangerously-bypass-* is never used.
        # - config.toml has network_access=true, so the sandbox does NOT stop git push. block_outward() stops it instead
        #   (GIT_CONFIG_PARAMETERS survives Codex's default env filter, which drops names containing KEY/TOKEN/SECRET).
        # - Rules reach it through AGENTS.md (repo + ~/.codex/AGENTS.md); it does not read CLAUDE.md.
        # - Each run spends ~1-2 min warming up: send one batched task, not many tiny ones.
        model = model or codex_model()
        # -C is required (PC 2026-11-12): without it the sandbox refused .git/index.lock, and Codex "committed" into a
        # copied .git-codex instead while reporting success. With -C the commit landed in the real repo.
        # --json (#339): one event per line, so the verdict reads Codex's own error events, not file text it printed.
        cmd = ["codex", "exec", "-m", model, "--sandbox", "workspace-write", "--skip-git-repo-check",
               "-C", os.path.abspath(cwd or os.getcwd()), "--json"] + CODEX_UNATTENDED_ARGS + [task]
    elif brain == "grok":
        model = model or "grok-build"
        cmd = [os.path.expanduser("~/.grok/bin/grok.exe"), "-p", task, "--always-approve"]
    elif brain == "gemini":
        # Text-only via the Gemini API (free tier is per model; flash-lite models have the larger daily quotas).
        # The Gemini CLI agent is NOT used: on 2026-09-16 it kept calling gemini-3.5-flash (20 requests/day free)
        # regardless of -m, and the Google-login tier answered IneligibleTierError (moved to Antigravity).
        model = model or GEMINI_CHAIN[0]
        cmd = [sys.executable, os.path.abspath(__file__), "--gemini-chat", model, task]
    else:
        sys.exit("unknown brain: " + brain)
    return cmd, env, model


# Cloudflare Workers AI は、このアカウントでは Workers Paid 契約(2026-10-19 請求画面で確認)。1日 10,000 ニューロンの無料枠を
# 超えると止まらず従量課金になる。重い作業(1回で無料枠の数倍)を auto が自動で Cloudflare に流すと、気づかず課金が積み上がる。
# ダッシュボードの記録(使用量を4時間ごとに保存)で、今日(UTC)すでに超えていれば auto では飛ばす。明示的な --brain cf は止めない(警告のみ)。
# 読めない・古い・日をまたいだ場合は止めない(ダッシュボードの故障で作業を止めない)。環境変数 CF_ALLOW_OVERAGE=1 で常に通す。
BRAINS_JSON_URL = "https://raw.githubusercontent.com/kimito-link/web-ios-android/usage-data/brains.json"
CF_RECORD_MAX_AGE_SEC = 12 * 3600


def cf_over_budget(now=None, fetch=None):
    """今日(UTC)の Cloudflare 使用量が無料枠を超えていれば、その理由の文字列。そうでなければ None。"""
    if os.environ.get("CF_ALLOW_OVERAGE"):
        return None
    import datetime
    now = now or datetime.datetime.now(datetime.timezone.utc)
    try:
        raw = (fetch or (lambda u: urllib.request.urlopen(u, timeout=5).read().decode("utf-8")))(BRAINS_JSON_URL)
        data = json.loads(raw)
        updated = datetime.datetime.fromisoformat(data["updatedAt"].replace("Z", "+00:00"))
        if updated.date() != now.date() or (now - updated).total_seconds() > CF_RECORD_MAX_AGE_SEC:
            return None  # 古い・日をまたいだ記録(ニューロンは UTC 0:00 にリセット)は信用しない
        cf = next(b for b in data["brains"] if b.get("id") == "cf")
        over = max([g.get("over") or 0 for g in cf.get("gauges", [])] or [0])
        if over > 0:
            used = max([g.get("used") or 0 for g in cf.get("gauges", [])] or [0])
            return f"Cloudflare の今日の無料枠(10,000)を超えている(使用 {used:,}・超過 {over:,})。Workers Paid なので超過分は従量課金。CF_ALLOW_OVERAGE=1 か --brain cf で通せる"
    except Exception:
        return None
    return None


ALLOW_CF = False
# glm is the only brain in AUTO_CHAIN that bills per token (OpenRouter credit, not a free tier or a flat fee).
# 2026-12-20 (free-resources, りんく「無料で使えるAPIや無料LLMなどフル活用」+ project rule: never move to paid when a free
# quota runs out): auto skips it, so every free brain failing ends with "ALL FAILED", not a charge. Name it to pay on purpose.
ALLOW_METERED = False
METERED_BRAINS = ("glm",)

# 自動の順番(auto)で、ダッシュボードの記録が「枠切れ(quota)」「つながらない(down)」と言っている頭脳は、起動せずに飛ばす。
# なぜ: 枠切れの頭脳も1つずつ起動して失敗を待つと、1件あたり数十秒〜数分を空費する(2026-10-19 は Grok・Alibaba・OpenRouter が
# 同時に切れていて Cloudflare に落ちるまで待たされた)。記録は4時間ごとに PC の定期タスクが取る(record-brain-status.mjs)。
# 古い記録(BRAIN_RECORD_MAX_AGE_SEC 超)・読めない記録では飛ばさない(ダッシュボードの故障で作業を止めない)。明示指定(--brain x)も止めない。
BRAIN_RECORD_MAX_AGE_SEC = 6 * 3600
BRAIN_RECORD_ID = {"qwen": "alibaba", "oc": "alibaba"}  # neon: no record on purpose (the "agy" row tracks the Claude pool; the Gemini pool is checked by agy_quota_wait)  # dispatch の名前 → brains.json の id(同じ名前のものは省略)
_brains_cache = {}


def brain_unavailable(brain, now=None, fetch=None):
    """記録上その頭脳が使えない(枠切れ・停止)なら理由の文字列。分からなければ None。"""
    import datetime
    now = now or datetime.datetime.now(datetime.timezone.utc)
    try:
        if fetch or "data" not in _brains_cache:
            raw = (fetch or (lambda u: urllib.request.urlopen(u, timeout=5).read().decode("utf-8")))(BRAINS_JSON_URL)
            data = json.loads(raw)
            if not fetch:
                _brains_cache["data"] = data
        else:
            data = _brains_cache["data"]
        updated = datetime.datetime.fromisoformat(data["updatedAt"].replace("Z", "+00:00"))
        if (now - updated).total_seconds() > BRAIN_RECORD_MAX_AGE_SEC:
            return None
        rid = BRAIN_RECORD_ID.get(brain, brain)
        b = next((x for x in data["brains"] if x.get("id") == rid), None)
        if b and b.get("status") in ("quota", "down"):
            return "dashboard says %s: %s (recorded %s)" % (b.get("status"), b.get("statusLabel", ""), data["updatedAt"])
    except Exception:
        return None
    return None


CLAUDE_CREDIT_SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "claude_credit.py")
CLAUDE_CREDIT_MODEL = "claude-opus-5-5"


def claude_credit_unavailable(now=None, ledger=None):
    """claude-api を飛ばす理由（鍵が無い・このサイクルの上限に達した）。使えるなら None。"""
    if not os.environ.get("ANTHROPIC_CREDIT_API_KEY"):
        return "ANTHROPIC_CREDIT_API_KEY not set"
    try:
        return _claude_credit().over_budget(now, ledger)
    except Exception:
        return None  # 帳簿が読めないだけで止めない（組織の月上限 $200 と自動チャージ off が Console 側で効いている）


def _claude_credit():
    import importlib.util
    spec = importlib.util.spec_from_file_location("claude_credit", CLAUDE_CREDIT_SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def auto_chain(now=None, ledger=None):
    """auto の順番。月の API クレジットが消える前の数日（付与日の4日前から）は claude-api を先頭へ出す。
    2026-12-05 りんく「月間くれじっとを有効活用したい」: 3番目のままだと Codex・Neon が動く限り回らず、
    10月分と同じくほぼ使わないまま消える。鍵が無い・上限に達したときは、ふだんの順番のまま。"""
    now = _utc(now)
    chain = list(AUTO_CHAIN)
    try:
        if claude_credit_unavailable(now, ledger) is None and _claude_credit().in_last_days(now):
            chain = ["claude-api"] + [b for b in AUTO_CHAIN if b != "claude-api"]
    except Exception:
        pass
    if muse_free_open(now):  # 2026-12-09: Muse Ember 1.1 の無料期間だけ先頭へ（claude-api が先頭ならその次）。期限で自動で外れる
        chain.insert(1 if chain[0] == "claude-api" else 0, "muse")
    return chain


def run_one(brain, task, cwd, allowed, timeout, model=None, _gated=False):
    """Returns (ok, info, output, model). ok is None when the brain was skipped before running."""
    if brain == "local" and not _gated:
        try:
            with ollama_gate():  # memory check and run under one lock (#589)
                return run_one(brain, task, cwd, allowed, timeout, model, _gated=True)
        except RuntimeError as e:
            return None, "local: " + str(e), "", None
    if brain == "muse":
        reason = muse_unavailable(model)
        if reason:
            return None, reason, "", None
    if brain == "free" and model and not is_free_model(model):
        return None, f"free: {model} is not a free model name (-free / :free / kilofree/); refusing so nothing is billed", "", None
    if brain == "claude-api":
        reason = claude_credit_unavailable()
        if reason:
            return None, reason, "", None
    if brain in METERED_BRAINS and not ALLOW_METERED:
        return None, f"{brain}: pay-per-token; auto never moves to paid when free quotas run out. Pass --brain {brain} to pay on purpose", "", None
    if brain == "cf" and not ALLOW_CF:
        reason = cf_over_budget()
        if reason:
            return None, reason, "", None
    if brain == "agy":
        wait = agy_quota_wait_live(model or AGY_DEFAULT_MODEL)
        if wait:
            return None, "Antigravity quota spent, resets in %dh%02dm" % (wait // 3600, wait % 3600 // 60), "", None
    if brain == "codex":
        wait = codex_quota_wait(named=CODEX_NAMED)
        if wait:
            return None, "Codex usage limit, back in %dh%02dm" % (wait // 3600, wait % 3600 // 60), "", None
        if not CODEX_NAMED:
            share = codex_share_reason(codex_usage())
            if share:
                return None, share, "", None
    if brain == "qwen":
        if not ensure_relay():
            return None, "relay down", "", None
        model = pick_alibaba_model(model)
        if not model:
            return None, "all Alibaba quotas exhausted", "", None
    if brain == "local":
        # Memory gate before the model loads (#589): never spill a model into a remote PC's RAM, nor into ours when short.
        model, why = pick_fitting_model(LOCAL_AGENT_CHAIN, model)
        if not model:
            return None, "local: " + why, "", None
    if brain == "hydrogen" and not (os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_GENERATIVE_AI_API_KEY")):
        return None, "GEMINI_API_KEY not set", "", None
    if brain == "sakura" and not os.environ.get("SAKURA_AI_ENGINE_TOKEN"):
        return None, "SAKURA_AI_ENGINE_TOKEN not set", "", None
    if brain == "groq" and not os.environ.get("GROQ_API_KEY"):
        return None, "GROQ_API_KEY not set", "", None
    if brain == "gemini":
        if not os.environ.get("GEMINI_API_KEY"):
            return None, "GEMINI_API_KEY not set", "", None
        # Free-tier quota is per model and small for some (gemini-3.5-flash: 20 requests/day on 2026-09-16).
        # Probe the chain with one tiny call and use the first model that still answers.
        model = pick_gemini_model(model)
        if not model:
            return None, "all Gemini free quotas exhausted for today", "", None
    cmd, env, model = build(brain, brief_task(brain, task, VERIFY_CMD), allowed, model, cwd)
    # opencode は subprocess の cwd より環境変数 PWD を作業場所に使う（2026-10-18 実測）。Git Bash から呼ぶと
    # 呼び出し元の PWD が残り、--cwd と別のリポで branch を切って commit した。PWD を cwd に揃えて固定する。
    env["PWD"] = os.path.abspath(cwd)
    # A Claude started by dispatch (claude-api) is the delegate itself: the hook nudge-delegate-verifiable stays quiet.
    env["DISPATCH_CHILD"] = "1"
    codex_started = time.time()
    usage_before = codex_usage() if brain == "codex" else None  # for the per-job use record (codex_run_use_record)
    if brain == "codex":
        codex_open_acl_inheritance(cwd)
    heads_before = None
    base_sha = head_sha(cwd)
    if not ALLOW_OUTWARD:
        block_outward(env)
        if cmd and cmd[0] == "opencode":
            opencode_guard(env, cwd)
        heads_before = remote_heads(cwd)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    log = os.path.join(RUNS, f"{stamp}-{brain}.log")
    t0 = time.time()
    with open(log, "w", encoding="utf-8", errors="replace") as f:
        header = f"# brain={brain} model={model} cwd={cwd}\n# task: {task}\n\n"
        f.write(header)
        f.flush()
        try:
            # One of HEAVY_SLOTS machine-wide slots, at below-normal priority: parallel dispatch runs queue instead of
            # all competing with the Claude sessions the person is typing into (heavy_slot.py).
            r = heavy_slot.run(cmd, f"dispatch-{brain}", log=f, timeout=timeout, cwd=cwd, env=env,
                               stdin=subprocess.DEVNULL, stdout=f, stderr=subprocess.STDOUT, shell=(os.name == "nt"))
            rc = r.returncode
        except subprocess.TimeoutExpired:
            rc = -1
            f.write("\n# TIMEOUT\n")
    with open(log, encoding="utf-8", errors="replace") as f:
        out = f.read()
    result_text = brain_result_text(brain, out[len(header):])
    failed = rc != 0 or fail_marked(brain, out[len(header):])
    # A commit refused on index.lock with the work left in the tree is not a failed run: dispatch commits it below
    # once --verify passes. With nothing changed it stays a failure.
    lock_only = (failed and rc == 0 and brain not in TEXT_BRAINS
                 and not fail_marked(brain, out[len(header):], skip=(LOCK_MARK,)) and has_changes(cwd))
    if lock_only:
        failed = False
    if brain == "agy" and (agy_status(out) != AGY_OK_STATUS or agy_denied(out)):
        failed = True
    if brain == "agy" and failed:
        agy_remember_reset(out, model=model)
    limit_salvage = False
    if brain == "codex":
        body = out[len(header):]
        own = codex_own_text(body, brief_task(brain, task, VERIFY_CMD))
        notes = ""
        refused = codex_write_failures(body)
        if refused:
            failed = True
            notes += ("\n# FAILED: WRITE REFUSED - Codex could not write %d file(s): %s. A sandbox permission failure, not a"
                      " usage limit (#340; probe: codex-write-probe.py).\n" % (len(refused), ", ".join(refused[:10])))
        final = codex_final_message(body)
        if final:
            notes += "\n# codex final message:\n%s\n" % final[-2000:]
        if notes:
            out += notes
            with open(log, "a", encoding="utf-8", errors="replace") as f:
                f.write(notes)
        usage_after = codex_usage()
        codex_run_use_record(usage_before, usage_after, started=codex_started)
        if any(m in own for m in CODEX_LIMIT_MARKS):
            # 2026-12-05 company PC: Codex ran out of credits at the very end of a ~14 min job whose work was done (the
            # --verify command passed by hand), and the diff was left uncommitted. A limit with changes left in the tree
            # goes on to --verify below; the limit record (Codex kept off) is written either way.
            limit_salvage = rc != -1 and not refused and has_changes(cwd)  # not a timeout, not a refused write
            failed = True
            until, known = codex_remember_limit(own, usage=usage_after)
            say("[dispatch] codex: usage limit, kept off until %s (%s)" % (time.strftime("%m/%d %H:%M", time.localtime(until)),
                                                                          "Codex's own reset time" if known else "backoff guess"))
        elif not failed:
            codex_clear_limit()
    handoff_reason = check_handoff_violation(result_text)
    if handoff_reason:
        handoff_note = "\n%s%s\n" % (HANDOFF_LOG_PREFIX, handoff_reason.replace("\r", " ").replace("\n", " "))
        out += handoff_note
        with open(log, "a", encoding="utf-8", errors="replace") as f:
            f.write(handoff_note)
    if heads_before is not None:
        leaked = pushed_from_here(heads_before, remote_heads(cwd), cwd)
        if leaked:
            failed, limit_salvage = True, False
            out += "\n# FAILED: OUTWARD PUSH DETECTED - the brain pushed %s itself. Check for PRs/merges it made before trusting anything.\n" % ", ".join(leaked)
    if brain == "codex" and codex_fake_git(cwd):
        failed, limit_salvage = True, False
        out += "\n# FAILED: .git-codex found - Codex committed into a copy of .git, not the real repo\n"
    if limit_salvage:
        failed = False  # judged by the checks and --verify below, like any finished run
    # The brain's own word is not the result (2026-11-26 cost council): the checks it was judged by must be intact, and
    # the pass/fail command must pass. Both go into the run log so the commander sees why (the usage page still
    # counts only FAIL_MARKS = availability, not quality).
    extra = ""
    if not failed and base_sha and not ALLOW_CHECK_EDITS:
        weak = weakened_checks(cwd, base_sha)
        if weak:
            failed = True
            extra += "\n# FAILED: CHECKS WEAKENED - %s. A delegated brain must not loosen the checks that judge it.\n" % "; ".join(weak)
    if not failed and VERIFY_CMD:
        vrc, vout = run_verify(VERIFY_CMD, cwd)
        extra += "\n# verify (%s): rc=%s\n%s\n" % (VERIFY_CMD, vrc, vout[-3000:])
        if vrc != 0:
            failed = True
            extra += "# FAILED: VERIFY - the pass/fail command did not pass\n"
        else:
            note = commit_on_behalf(cwd, base_sha, brain, task)
            extra += note
            if ("# FAILED:" in note or ((lock_only or limit_salvage) and head_sha(cwd) == base_sha)
                    or (limit_salvage and has_changes(cwd))):
                failed = True
            elif limit_salvage:
                extra += "# 枠切れで終わったが検査に合格したので commit を代行 (usage limit hit, --verify passed, committed on behalf)\n"
    elif not failed and lock_only:
        failed = True
        extra += "\n# FAILED: COMMIT REFUSED (index.lock) and no --verify - dispatch commits only what a check passed; the diff is left as is.\n"
    elif not failed and limit_salvage:
        failed = True
        extra += "\n# FAILED: USAGE LIMIT with changes left and no --verify - nothing checks them, so the diff is left as is.\n"
    if limit_salvage and failed and VERIFY_CMD:
        extra += "# FAILED: USAGE LIMIT - the work left in the tree did not pass; the diff is left as is.\n"
    if extra:
        out += extra
        with open(log, "a", encoding="utf-8", errors="replace") as f:
            f.write(extra)
    return (not failed), f"rc={rc} {time.time() - t0:.0f}s log={log}", out, model


ALLOW_OUTWARD = False


def block_outward(env):
    """頭脳のプロセスから外向きの書き込み（git push・gh・デプロイ）を通さない。手元の commit と fetch は通る。
    なぜ: 2026-10-18 ジョブ10で mistral が別作業のブランチへ push し、その PR にコメント・ラベル作成までした。
    push・PR 操作・デプロイは司令塔（本物の Claude）が差分を見てから行う（CLAUDE.md「外向き操作の前は止める」）。
    - git push: pushInsteadOf で送り先を存在しないスキームに差し替える（fetch は insteadOf ではないので無傷）
    - gh / wrangler / vercel: 無効なトークンを環境変数で渡す（保存済みのログインより環境変数が優先される）
    外したいときだけ --allow-outward。"""
    pairs = [("url.no-push-from-dispatch://blocked/.pushInsteadOf", p) for p in ("https://", "http://", "git@", "ssh://")]
    base = int(env.get("GIT_CONFIG_COUNT") or 0)
    for i, (k, v) in enumerate(pairs):
        env["GIT_CONFIG_KEY_%d" % (base + i)] = k
        env["GIT_CONFIG_VALUE_%d" % (base + i)] = v
    env["GIT_CONFIG_COUNT"] = str(base + len(pairs))
    # Codex CLI drops env vars whose names contain KEY/TOKEN/SECRET before running shell commands, which removes
    # GIT_CONFIG_KEY_n. GIT_CONFIG_PARAMETERS carries the same rule under a name that survives that filter.
    params = " ".join("'%s'='%s'" % (k, v) for k, v in pairs)
    env["GIT_CONFIG_PARAMETERS"] = (env.get("GIT_CONFIG_PARAMETERS", "") + " " + params).strip()
    for k in ("GH_TOKEN", "GITHUB_TOKEN", "CLOUDFLARE_API_TOKEN", "VERCEL_TOKEN"):
        env[k] = "blocked-by-dispatch"
    env["GH_PROMPT_DISABLED"] = "1"


# 2026-11-18 事故: --brain sakura（OpenCode・Kimi-K2.7-Code）が `git remote set-url --push` と `env -u GH_TOKEN` で
# block_outward を自分で外し、push・PR 作成・マージまで行った（検品より先に main へ入った。web-health-check-app#172）。
# 環境変数での止め方は、シェルを握る頭脳には外せる。OpenCode の権限設定（ツール側で判定・頭脳には外せない）でも止める。
# 最後に勝つ規則が効くので "*": "allow" を先頭に置き、外向き・止め外しの形を後ろで deny する。
OPENCODE_BASH_DENY = [
    "*git push*", "*git remote*", "*git config*", "*git credential*", "*pushInsteadOf*",
    "gh", "gh *", "* gh *", "*;gh *", "*&gh *", "*|gh *", "*gh.exe*",
    "*env -u*", "*unset *", "*GIT_CONFIG*", "*GH_TOKEN*", "*GITHUB_TOKEN*", "*Remove-Item Env:*", "*$env:*",
    "*wrangler*", "*vercel*", "*npm publish*", "*deploy*",
    "*curl *", "*Invoke-WebRequest*", "*Invoke-RestMethod*", "*iwr *", "*irm *",
] + [  # Repo copies into /tmp or C:\tmp (2026-12-03: ~40 clones a day filled the company PC's C drive by 20GB+).
    "*git*%s* %s%s" % (verb, quote, dest) for verb in ("clone", "worktree add") for quote in ("", '"', "'")
    for dest in ("/tmp", "/tmp/*", "/c/tmp", "/c/tmp/*", "?:\\tmp", "?:\\tmp\\*", "?:/tmp", "?:/tmp/*")
]
# A worktree may only go under github/_worktrees/<repo>/<name> (2026-11-16 りんく). OpenCode lets the last matching rule
# win and checks each sub-command of a compound command, so "deny every worktree add, then allow the _worktrees ones" works;
# these go before OPENCODE_BASH_DENY so a /tmp destination stays denied even when the path contains _worktrees.
# ★Intentional copy of the intent of .claude/hooks/guard-scratch-clone.mjs (the hook covers the Claude Code brains through
#   hooks-relay; OpenCode does not run hooks). test_dispatch_outward_guard.py runs both on the same commands and fails on drift.
OPENCODE_WORKTREE_RULES = [("*git*worktree add*", "deny"), ("*git*worktree add*_worktrees*", "allow")]


def _opencode_path_spellings(path):
    """OpenCode の glob に並べる絶対パス表記。Windows は区切り・ドライブ文字大小・/c/ を同じ場所として扱う。"""
    path = os.path.abspath(path).rstrip("\\/")
    spellings = {path, path.replace("\\", "/")}
    drive, tail = os.path.splitdrive(path)
    if drive:
        for letter in (drive[0].lower(), drive[0].upper()):
            spellings.add(letter + ":" + tail)
            spellings.add((letter + ":" + tail).replace("\\", "/"))
            spellings.add("/" + letter + tail.replace("\\", "/"))
    return sorted(spellings)


def _opencode_absolute_path_rules(cwd, windows=None):
    """cwd・RUNS・同じリポ専用 scratch/worktree 以外の絶対パスを bash から見せない規則。"""
    roots = [cwd, RUNS, *github_shared_dirs(cwd)]
    # The rules describe the shell's path syntax, which is not necessarily the
    # syntax of the Python process that generates them (for example, Linux CI
    # can generate a Windows-targeted config for a test or a remote runner).
    if windows is None:
        windows = os.name == "nt"
    if windows:
        # Drive paths (C:\\x, C:/x, either case) and Git Bash paths (/c/x). A token boundary avoids treating https:// as a path.
        absolute = [
            "?:\\*", "?:/*", "?:*", "* ?:\\*", "* ?:/*", "* ?:*", '*"?:\\*', '*"?:/*', '*"?:*', "*'?:\\*", "*'?:/*", "*'?:*",
            "/*", "* /*", '*"/*', "*'/*", "/?/*", "* /?/*", '*"/?/*', "*'/?/*",
            "\\\\*", "* \\\\*", '*"\\\\*', "*'\\\\*",
        ]
    else:
        absolute = ["/*", "* /*", '*"/*', "*'/*"]
    rules = [(pattern, "deny") for pattern in absolute]
    spellings = []
    for root in roots:
        for spelling in _opencode_path_spellings(root):
            spellings.append(spelling)
            rules.append(("* " + spelling, "allow"))
            rules.append(("* " + spelling + "\\*", "allow"))
            rules.append(("* " + spelling + "/*", "allow"))
            for quote in ('"', "'"):
                rules.append(("*" + quote + spelling + quote + "*", "allow"))
                rules.append(("*" + quote + spelling + "\\*", "allow"))
                rules.append(("*" + quote + spelling + "/*", "allow"))
            rules.append((spelling, "allow"))
            rules.append((spelling + "\\*", "allow"))
            rules.append((spelling + "/*", "allow"))
    # A broad allow such as ``* <root>`` must not win for a command that also
    # contains another absolute path.  Nor may ``<root>\\..`` escape the root.
    # These rules deliberately come after the root allows because OpenCode uses
    # the last matching rule.  2026-12-30 (#549): ``* <worktree>\*`` still
    # matches ``ls /outside <root>`` (the star eats the outside path, and the
    # Windows mixed list has no ``* /* *``).  Quoted ``..`` and ``~`` are not
    # drive paths, so ``ls ".."``, ``ls ~/x`` and ``Get-ChildItem .. -Name``
    # stayed allowed.  Those denies are last so they beat the root allows.
    if windows:
        mixed_absolute = [
            "* ?:\\* *", "* ?:/* *", "* ?:* *", '*"?:\\*" *', '*"?:/*" *',
            "* /?/* *", '*"/?/*" *', "*'/?/*' *", "* \\\\* *",
        ]
    else:
        mixed_absolute = ["* /* *", '*"/*" *', "*'/*' *"]
    rules.extend((pattern, "deny") for pattern in mixed_absolute)
    rules.extend((pattern, "deny") for pattern in (
        "* ..", "* .. *", "* ../*", "* ..\\*", "*\\..*", "*/..*",
        '*".."*', "*'..'*", '*"../*', "*'../*", '*"..\\*', "*'..\\*",
        "* ~", "* ~ *", "* ~/*", "* ~\\*", "* ~*",
        '*"~"*', "*'~'*", '*"~/*', "*'~/*", '*"~\\*', "*'~\\*",
    ))
    for spelling in spellings:
        for lead in ("* /* ", '*"/*" ', "*'/*' "):
            rules.append((lead + spelling + "*", "deny"))
            rules.append((lead + '"' + spelling + '"*', "deny"))
            rules.append((lead + "'" + spelling + "'*", "deny"))
    return rules


def opencode_bash_rules(base=None, cwd=None, windows=None):
    """OpenCode の bash の権限（順番つき）。base は先頭に置く既定（dispatch は {"*": "allow"}）。最後に合う規則が勝つ。"""
    bash = dict(base or {})
    bash.update(OPENCODE_WORKTREE_RULES)
    if cwd:
        bash.update(_opencode_absolute_path_rules(cwd, windows=windows))
    bash.update({pat: "deny" for pat in OPENCODE_BASH_DENY})
    return bash


def opencode_project_config():
    """配布用の opencode.json（templates/agents-config/opencode.json の正本はここ）。dispatch の外で人や AI が OpenCode を
    使うときも、同じ外向き・止め外し・置き場所の型を拒否させる。"*": "allow" は入れない（決めていない形は OpenCode の既定のまま）。
    書き出し: python dispatch.py --print-opencode-permission > templates/agents-config/opencode.json"""
    return {"$schema": "https://opencode.ai/config.json", "permission": {"bash": opencode_bash_rules()}}


def github_shared_dirs(cwd):
    """This repo's own places under github/: _scratch/REPO-dispatch and _worktrees/REPO, for a cwd inside github/ (a repo, or a
    worktree at github/_worktrees/REPO/NAME). Not the whole of _scratch or _worktrees (cross review 12/25: other jobs'
    folders were readable), and [] when cwd is not given or no ancestor is named github: nothing is opened by guess."""
    if not cwd:
        return []
    d = os.path.abspath(cwd)
    while os.path.basename(d).lower() != "github":
        parent = os.path.dirname(d)
        if parent == d:
            return []
        d = parent
    parts = os.path.relpath(os.path.abspath(cwd), d).replace("\\", "/").split("/")
    if parts[0] == "_worktrees" and len(parts) > 1:
        repo = parts[1]
    elif parts[0] in (".", "") or parts[0].startswith("_"):
        return []  # github/ itself or github/_scratch etc.: not a repo
    else:
        repo = parts[0]
    return [os.path.join(d, "_scratch", repo + "-dispatch"), os.path.join(d, "_worktrees", repo)]


def opencode_guard(env, cwd=None, windows=None):
    """OpenCode の頭脳に、外向き操作と止め外しのシェルを権限で拒否させる（OPENCODE_CONFIG_CONTENT に重ねる）。
    inline の設定は OpenCode の設定の中で最後に読まれるので、作業フォルダの opencode.json では上書きできない。"""
    try:
        conf = json.loads(env.get("OPENCODE_CONFIG_CONTENT") or "{}")
    except ValueError:
        conf = {}
    perm = conf.setdefault("permission", {})
    perm["bash"] = opencode_bash_rules({"*": "allow"}, cwd=cwd, windows=windows)
    # 2026-12-09 PC 実走: 長い・cmd.exe の特別な文字を含む依頼は spool_task() が RUNS の task-*.txt で渡すが、OpenCode は作業フォルダの
    # 外を external_directory として headless で自動拒否し（"auto-rejecting"）、sakura・hydrogen・cf が依頼を読めないまま rc=0 で終わっていた。
    # 読ませるのは dispatch 自身が書く RUNS だけ（ほかの外のフォルダは OpenCode の既定のまま）。
    # 2026-12-16 PC: BRIEF_RULES tells every brain to put scratch files under github/_scratch, and OpenCode refused the
    # mkdir there as external_directory (sakura stopped). The scratch and worktree folders the rules name are allowed too.
    # OpenCode asks for "<parent of the target>\*", so a new folder directly under _scratch asks for "_scratch\*" (PC run
    # 12/25 on 207bad3: mkdir _scratch/REPO-x was refused under a "_scratch\REPO*" rule). The scratch folder is therefore
    # made here first and the brief names it; only inside it and the repo's worktree folder may OpenCode write.
    shared = github_shared_dirs(cwd)
    for d in shared[:1]:
        try:
            os.makedirs(d, exist_ok=True)
        except OSError:
            pass
    perm["external_directory"] = {os.path.join(RUNS, "*"): "allow", **{os.path.join(d, "*"): "allow" for d in shared}}
    conf.setdefault("$schema", "https://opencode.ai/config.json")
    env["OPENCODE_CONFIG_CONTENT"] = json.dumps(conf)


def remote_heads(cwd):
    """origin のブランチの先頭 {ref: sha}。読めなければ None（ネットが無い等で作業を止めない）。"""
    try:
        r = win_subprocess.run(["git", "ls-remote", "--heads", "origin"], cwd=cwd, capture_output=True, text=True, timeout=60)
        if r.returncode != 0:
            return None
        return dict((ln.split("\t")[1], ln.split("\t")[0]) for ln in r.stdout.splitlines() if "\t" in ln)
    except Exception:
        return None


def _push_source_refs(cwd):
    """この worktree から push 元にしたと言える ref。

    fetch だけでも commit object と refs/remotes/* は共有の object store に入るため、それらは出所の証拠にしない。
    refs/heads のうち別の worktree が開いている branch も、その別セッションの push 元なので除く。
    worktree 一覧を読めないときは refs/heads を全部除き、誤って別セッションを違反扱いしない側に倒す。
    """
    def run(*args):
        try:
            return win_subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, timeout=60)
        except Exception:
            return None

    top = run("rev-parse", "--show-toplevel")
    here = os.path.normcase(os.path.realpath(top.stdout.strip())) if top and top.returncode == 0 and top.stdout else None
    worktrees = run("worktree", "list", "--porcelain")
    other_branches, wt = set(), None
    worktrees_known = bool(here and worktrees and worktrees.returncode == 0)
    if worktrees_known:
        for line in worktrees.stdout.splitlines():
            if line.startswith("worktree "):
                wt = os.path.normcase(os.path.realpath(line[len("worktree "):]))
            elif line.startswith("branch ") and wt != here:
                other_branches.add(line[len("branch "):])

    refs = run("for-each-ref", "--format=%(refname)", "refs/heads", "refs/tags")
    sources = ["HEAD"] if here else []
    if refs and refs.returncode == 0:
        for ref in refs.stdout.splitlines():
            if ref.startswith("refs/tags/") or (worktrees_known and ref.startswith("refs/heads/") and ref not in other_branches):
                sources.append(ref)
    return sources


def pushed_from_here(before, after, cwd):
    """実行中に origin で増えた・動いた branch のうち、この worktree の HEAD・branch・tag から届くもの。

    commit object があるだけでは数えない。別セッションの fetch は refs/remotes/* に、別 worktree の push 元は
    その worktree が開いている refs/heads にだけ届くため、並行した別セッションの push をここからの push と誤認しない。
    remote の先頭が所有 ref と同じ SHA の場合だけ数える（祖先・子孫という関係だけでは別 worktree の push と区別できない）。
    """
    if before is None or after is None:
        return []
    moved = [ref for ref, sha in after.items() if before.get(ref) != sha]
    sources = _push_source_refs(cwd)
    hits = []
    for ref in moved:
        for source in sources:
            try:
                source_sha = win_subprocess.run(
                    ["git", "rev-parse", "--verify", source + "^{commit}"],
                    cwd=cwd, capture_output=True, text=True, timeout=60,
                ).stdout.strip()
                reachable = source_sha == after[ref]
            except Exception:
                reachable = False
            if reachable:
                hits.append(ref)
                break
    return hits


VERIFY_CMD = None
ALLOW_CHECK_EDITS = False
VERIFY_TIMEOUT = 900


# ---- Delegate only what a machine can judge (2026-11-26 cost council) ------------------------------------------------
# Conclusion of the council: whether a job goes to another brain is decided by ONE question - can a command (tests,
# type check, lint, build) say pass or fail? If yes, a cheap brain does it and dispatch checks it. If no (design,
# look and feel, review, legal wording, store submission), a cheap brain's "done" cannot be trusted and Claude checking
# it costs as much as doing it, so the job stays with Claude. Matched on what the task ASKS FOR, not on any mention.
CLAUDE_ONLY_KINDS = [
    ("design", r"設計(し|を|書|案|して|する)|アーキテクチャ|方針を(決|立)|architect|design (doc|the|a )"),
    ("look", r"デザイン|見た目|配色|レイアウトを(作|変|直)|画面を(作り直|デザイン)|LP を作|ＬＰを作|UIを(作|作り直|デザイン)|\bUX\b|art direction|look and feel"),
    ("review", r"レビュー(して|を(して|お願い))|検品(して|を)|審査(して|を)|監査(して|を)|\breview (this|the|my|pr)\b|code review"),
    ("legal", r"法令|法的|規約(を|の)(作|書|確認)|利用規約|プライバシーポリシー|特商法|特定商取引|商標|景表法|薬機法|legal|terms of service|privacy policy|trademark"),
    ("store", r"(審査|ストア)に?提出|申請(して|を出)|submit for review|app review"),
]
CLAUDE_ONLY_LABEL = {"design": "設計・方針", "look": "見た目・UI", "review": "レビュー・審査", "legal": "法令・規約・商標", "store": "ストア提出"}


# Second opinion from the Gemini Decisions API (gemini-decision-1, 2026-12-06). The regex above misses wordings it
# does not list (色合い, 配置, おしゃれ, 目を通して判定, 法律的に, App Store の審査に出して) and fires on harmless ones
# (設計書のリンク切れ). Measured on the company PC with the free tier: 27/27 right where the regex got 18/27 (7 judgment
# jobs it would have delegated), p50 0.7s, 0 x 503, 429 only past 200 requests/minute. It is a classifier, not a writer:
# it answers one closed question per call and generates no text, so it is never a brain in AUTO_CHAIN.
# The free tier may use inputs to improve Google's products: only the task sentence is sent, never files.
# Off with DISPATCH_DECISIONS=0. No key, an error or a 429 -> None, and the regex alone decides, as before.
DECISIONS_URL = "https://generativelanguage.googleapis.com/v1beta/decisions"
DECISIONS_MODEL = "gemini-decision-1"
DECISIONS_QUESTION = {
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
DECISIONS_ADD_AT = 0.5    # a judgment kind this sure is added even when the regex saw nothing (missing one is the costly error)
DECISIONS_CLEAR_AT = 0.95  # "mechanical" this sure against a regex hit (設計書のリンク切れ) only says so in the reason: the
                           # hit still stands (lean to the safe side) and --delegate-anyway is the way out


def decisions_kind(task, timeout=15):
    """(kind, confidence) from gemini-decision-1, or None when it cannot be asked (no key, off, error, 429)."""
    key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_GENERATIVE_AI_API_KEY")
    if not key or os.environ.get("DISPATCH_DECISIONS", "1") == "0":
        return None
    body = json.dumps({"model": DECISIONS_MODEL, "input": task, "questions": DECISIONS_QUESTION}).encode()
    req = urllib.request.Request(DECISIONS_URL, data=body, method="POST",
                                 headers={"x-goog-api-key": key, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            a = json.loads(r.read().decode("utf-8")).get("answers", {}).get("kind") or {}
        kind, conf = a.get("choice"), a.get("confidence")
        if kind in CLAUDE_ONLY_LABEL or kind == "mechanical":
            return kind, float(conf if conf is not None else 0)
    except Exception:
        pass
    return None


def delegation_verdict(task, verify, text_only=False, override=None, classify=None):
    """("ok", "") / ("claude", reason) / ("need_verify", reason). Pure apart from `classify` (task -> (kind, confidence)
    or None, e.g. decisions_kind), so the rule is testable without any brain or network."""
    import re
    if override:
        return "ok", "delegated anyway: " + override
    if text_only:
        return "ok", ""  # text jobs (summaries, drafts) never touch files; the commander reads the answer
    hits = [k for k, pat in CLAUDE_ONLY_KINDS if re.search(pat, task, re.I)]
    ai = classify(task) if classify else None
    note = ""
    if ai:
        kind, conf = ai
        if kind in CLAUDE_ONLY_LABEL and conf >= DECISIONS_ADD_AT and kind not in hits:
            hits.append(kind)
        elif kind == "mechanical" and conf >= DECISIONS_CLEAR_AT and hits:
            note = "（Gemini Decisions は機械で判定できる仕事と見た(%.2f)。そうなら --delegate-anyway \"理由\" で回せる）" % conf
    if hits:
        return "claude", "「%s」は機械で合否を決められない仕事なので Claude が自分でやる%s" % (
            "・".join(CLAUDE_ONLY_LABEL[k] for k in hits), note)
    if not verify:
        return "need_verify", "合否を決めるコマンドが無い。--verify \"<テスト・型検査など>\" を付ける（決められないなら Claude が自分でやる）"
    return "ok", ""


# The commit the brain could not make (2026-12-05): Codex's Windows sandbox grants writes on the workspace only, and a
# worktree's index lives in the main repo's .git/worktrees/<name>/ - outside it - so `git commit` fails on index.lock
# (the "about 2 in 11" refusals of 11/12 were this). We do not open .git to the sandbox; dispatch, which runs as the user,
# commits instead, and only what the --verify command has passed.
SECRET_CHECK = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "templates", "diagnostics",
                            "check-secrets-not-tracked.mjs")
PROTECTED_BRANCHES = ("main", "master")


def _git(cwd, *args, stdin=None):
    try:
        r = win_subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=120, input=stdin)
        return r.returncode, r.stdout, r.stderr
    except Exception as e:
        return -1, "", str(e)


def has_changes(cwd):
    rc, out, _ = _git(cwd, "status", "--porcelain")
    return rc == 0 and bool(out.strip())


def secret_like(paths):
    """Which of these paths look like secrets. The patterns live in one place, check-secrets-not-tracked.mjs
    (looksLikeSecretFile); this asks it instead of copying them. None when it cannot be asked: then commit nothing."""
    if not paths:
        return []
    url = "file:///" + os.path.abspath(SECRET_CHECK).replace("\\", "/").lstrip("/")
    js = ("import {looksLikeSecretFile} from %s; let s='';process.stdin.on('data',d=>s+=d).on('end',()=>"
          "console.log(JSON.stringify(JSON.parse(s).filter(looksLikeSecretFile))))" % json.dumps(url))
    try:
        r = win_subprocess.run(["node", "--input-type=module", "-e", js], input=json.dumps(paths), capture_output=True,
                           text=True, encoding="utf-8", timeout=60)
        return json.loads(r.stdout) if r.returncode == 0 else None
    except Exception:
        return None


def commit_on_behalf(cwd, base_sha, brain, task):
    """Commit what the brain left uncommitted, after --verify passed. Returns a line for the run log ("" = nothing to do).
    Never on main/master or a detached HEAD, never when the brain committed itself, never secret-like files
    (.gitignore is honoured by `git add -A`). Author is whoever git config names; hooks run (no --no-verify)."""
    if brain in TEXT_BRAINS or not base_sha or head_sha(cwd) != base_sha or not has_changes(cwd):
        return ""
    rc, branch, _ = _git(cwd, "rev-parse", "--abbrev-ref", "HEAD")
    branch = branch.strip()
    if rc != 0 or branch in ("HEAD",) + PROTECTED_BRANCHES:
        return "\n# NOT COMMITTED: on %s - dispatch commits for a brain only on a work branch; the diff is left as is.\n" % (branch or "?")
    rc, _, err = _git(cwd, "add", "-A")
    if rc != 0:
        return "\n# NOT COMMITTED: git add failed: %s\n" % err.strip()[-500:]
    _, staged, _ = _git(cwd, "diff", "--cached", "--name-only", "-z")
    staged = [x for x in staged.split("\0") if x]
    secrets = secret_like(staged)
    if secrets is None:
        _git(cwd, "reset", "-q")
        return "\n# NOT COMMITTED: could not run the secret-file check (node + %s); the diff is left as is.\n" % SECRET_CHECK
    if secrets:
        _git(cwd, "reset", "-q", "--", *secrets)
    if len(secrets) == len(staged):
        return "\n# NOT COMMITTED: only secret-like files changed (%s); left unstaged.\n" % ", ".join(secrets)
    subject = (task.strip().splitlines() or ["dispatch"])[0][:100]
    msg = "%s\n\n担当AI: %s（commit は dispatch が代行）\n" % (subject, brain)
    if gh_commit.signing_key_missing(cwd):
        # 署名する設定なのに鍵がこの PC に無い: 手元の commit は必ず落ちる。鍵は持ってこない・署名も外さない（#454）ので、
        # 同じ index を GitHub 側で commit し、手元の枝をそこへ合わせる
        sha, err = gh_commit.commit_via_api(cwd, branch, base_sha, msg)
        if err:
            return "\n# FAILED: COMMIT ON BEHALF - no signing key on this PC and the GitHub API commit failed: %s\n" % err[-800:]
        note = "\n# committed on behalf of %s via the GitHub API (no signing key on this PC): %s on %s\n" % (brain, sha[:12], branch)
        if secrets:
            note += "# left out as secret-like: %s\n" % ", ".join(secrets)
        return note
    rc, _, err = _git(cwd, "commit", "-q", "-F", "-", stdin=msg)
    if rc != 0:
        return "\n# FAILED: COMMIT ON BEHALF - git commit failed: %s\n" % err.strip()[-800:]
    note = "\n# committed on behalf of %s: %s on %s\n" % (brain, (head_sha(cwd) or "?")[:12], branch)
    if secrets:
        note += "# left out as secret-like: %s\n" % ", ".join(secrets)
    return note


def head_sha(cwd):
    try:
        r = win_subprocess.run(["git", "rev-parse", "HEAD"], cwd=cwd, capture_output=True, text=True, timeout=30)
        return r.stdout.strip() if r.returncode == 0 else None
    except Exception:
        return None


TEST_PATH = r"(^|/)(tests?|__tests__|spec)/|(^|/)test_[^/]*\.py$|_test\.(py|go)$|\.(test|spec)\.[cm]?[jt]sx?$"
CHECK_PATHS = (".github/workflows/", ".claude/hooks/", ".claude/settings", ".husky/", "lefthook", ".pre-commit-config",
               "templates/diagnostics/", "vitest.config", "jest.config", "pytest.ini", "tsconfig")
SKIP_MARKS = r"\.(skip|only|todo)\(|\bx(it|describe|test)\(|@pytest\.mark\.(skip|xfail)|pytest\.skip\(|@unittest\.skip|" \
             r"--no-verify|continue-on-error:\s*true|@ts-(ignore|nocheck)|eslint-disable|# type:\s*ignore|noqa"
ASSERT_LINE = r"\bexpect\(|\bassert|\.toBe|\.toEqual|\.toThrow|self\.assert"
# Lines that are not code a check runs: generated bundles and prose. 2026-12-16 PC: two sakura runs did the work and were
# failed as CHECKS WEAKENED for extension/dist/*.js (a build output carries eslint-disable) and council/*.md (notes that
# quote skip marks). A brain cannot loosen a check by writing either; the source and config files are still read.
# Cross review 12/25 (grok): .json stays read (a package.json "pre-commit": "... --no-verify" is a real loosening), and an
# output folder only hides bundles (.js/.css/.map), never a source or test file that happens to sit under build/ or out/.
NOT_CHECK_CODE = r"(^|/)(dist|build|out|coverage|node_modules|\.next)/[^/]*(/[^/]*)*\.(min\.)?([cm]?js|css|map)$|\.min\.[cm]?js$|\.(md|mdx|txt|rst|log|csv|html?)$"


def weakened_checks(cwd, base):
    """Ways the brain loosened the checks between base and the working tree. [] when none (or not a git repo).
    Why: 2026-11-18 sakura removed its own push block. A brain judged by tests can equally skip or delete the tests,
    and then --verify passes for nothing. Flags: test files deleted, skip/ignore marks added, assertions removed from a
    test file, or the checking machinery itself (CI, hooks, test/type config) edited. --allow-check-edits lets it through."""
    import re
    def git(*a):
        r = win_subprocess.run(["git", *a], cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)
        return r.stdout if r.returncode == 0 else ""
    found = []
    for ln in git("diff", "--name-status", "-M", base).splitlines():
        parts = ln.split("\t")
        st, path = parts[0], parts[-1]
        old = parts[1] if len(parts) > 2 else path
        if st.startswith(("D", "R")) and re.search(TEST_PATH, old) and not (st.startswith("R") and re.search(TEST_PATH, path)):
            found.append("test file removed: " + old)
        if any(c in path for c in CHECK_PATHS) or any(c in old for c in CHECK_PATHS):
            found.append("check machinery edited: " + path)
    cur, removed, added = None, {}, {}
    lines = git("diff", "-U0", base).splitlines()
    # New files the brain did not `git add` are not in the diff; read them as added lines.
    for path in git("ls-files", "--others", "--exclude-standard").splitlines():
        if any(c in path for c in CHECK_PATHS):
            found.append("check machinery edited: " + path)
        try:
            with open(os.path.join(cwd, path), encoding="utf-8", errors="replace") as f:
                lines += ["+++ b/" + path] + ["+" + t for t in f.read(200000).splitlines()]
        except OSError:
            pass
    for ln in lines:
        if ln.startswith("+++ "):
            cur = ln[6:] if ln.startswith("+++ b/") else None
        elif ln.startswith("+") and not ln.startswith("+++") and cur:
            if re.search(SKIP_MARKS, ln[1:]) and (re.search(TEST_PATH, cur) or not re.search(NOT_CHECK_CODE, cur)):
                found.append("skip/ignore added in %s: %s" % (cur, ln[1:].strip()[:80]))
            if cur.endswith("package.json") and re.search(r'"(test|lint|typecheck|type-check|verify|check)[^"]*"\s*:', ln):
                found.append("check script changed in %s: %s" % (cur, ln[1:].strip()[:80]))
            if re.search(TEST_PATH, cur) and re.search(ASSERT_LINE, ln):
                added[cur] = added.get(cur, 0) + 1
        elif ln.startswith("-") and not ln.startswith("---") and cur and re.search(TEST_PATH, cur) and re.search(ASSERT_LINE, ln):
            removed[cur] = removed.get(cur, 0) + 1
    for path, n in removed.items():
        if n > added.get(path, 0):
            found.append("assertions removed from %s (-%d +%d)" % (path, n, added.get(path, 0)))
    return sorted(set(found))


def run_verify(cmd, cwd, timeout=None):
    """Run the pass/fail command. (rc, output). A brain's environment blocks are not applied: this is the commander's command."""
    # No .pyc: a rewritten file of the same size in the same second reuses the stale bytecode, so a fixed answer was
    # judged by the old one (2026-11-27: the repair round failed on "3 != 4" with the corrected test on disk).
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
    try:
        r = win_subprocess.run(cmd, cwd=cwd, shell=True, capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=timeout or VERIFY_TIMEOUT, stdin=subprocess.DEVNULL, env=env)
        return r.returncode, (r.stdout or "") + (r.stderr or "")
    except subprocess.TimeoutExpired:
        return -1, "# VERIFY TIMEOUT"


# ---- One-file jobs on free text brains (--out) ----------------------------------------------------------------------
def ollama_url():
    return os.environ.get("DISPATCH_OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")


def ollama_models(fetch=None):
    try:
        raw = (fetch or (lambda u: urllib.request.urlopen(u, timeout=5).read().decode("utf-8")))(ollama_url() + "/api/tags")
        return [m.get("name", "") for m in json.loads(raw).get("models", [])]
    except Exception:
        return []


def pick_ollama_model(preferred=None, installed=None):
    """First model of the chain that is actually installed. None if Ollama is down or has none of them."""
    have = installed if installed is not None else ollama_models()
    norm = lambda n: n if ":" in n else n + ":latest"
    names = {norm(n) for n in have}
    for m in ([preferred] if preferred else []) + OLLAMA_CODER_CHAIN:
        if m and norm(m) in names:
            return m
    return None


# Models for --brain local (Claude Code driving Ollama), best first. 12/5 PC run: see build() "local".
LOCAL_AGENT_CHAIN = ["qwen4:35b-a3b", "qwen3.6:35b-a3b", "qwen3-coder:30b"]


def pick_local_agent_model(installed=None):
    """First installed LOCAL_AGENT_CHAIN model, else the first one (Ollama down: claude then reports the real error)."""
    have = installed if installed is not None else ollama_models()
    norm = lambda n: n if ":" in n else n + ":latest"
    names = {norm(n) for n in have}
    return next((m for m in LOCAL_AGENT_CHAIN if norm(m) in names), LOCAL_AGENT_CHAIN[0])


# ---- Memory gate for Ollama models (Issue #589, 2026-12-29) -----------------------------------------------------------
# The company PC froze (taskbar dead, git/gh failing with 0xc0000142): qwen4:35b-a3b (34GB) fits only ~8GB in the
# RTX 4070 Ti, so ~26GB spilled into RAM on top of Chrome, commit 94%. It was loaded by the notebook over Tailscale
# (DISPATCH_OLLAMA_URL), and heavy_slot only guards the caller's PC. So the caller decides here, before the model loads:
#   - remote Ollama: only models that fit the remote GPU (DISPATCH_OLLAMA_REMOTE_VRAM_GB, default 12 = the company PC).
#     The caller cannot see the remote PC's free memory, so a spilling model is never sent there.
#   - this PC: a spilling model only when free RAM after the spill stays >= OLLAMA_RESERVE_GB and commit stays < 85%.
# templates/pc-janitor/ollama-memory-guard.ps1 on the GPU PC unloads a spilled model later; this gate stops the load.
OLLAMA_RESERVE_GB = 16       # same as ollama-memory-guard.ps1 ReserveGB
OLLAMA_COMMIT_LIMIT_PCT = 85  # same as ollama-memory-guard.ps1 UnloadCommitPct
# The weights are not all a model needs: the KV cache for num_ctx 16384 (ollama_chat) and CUDA buffers come on top
# (codex 2026-12-29). Counted as a fixed margin so an 11GB model is not sent to a 12GB GPU.
OLLAMA_RUNTIME_GB = 2
OLLAMA_NUM_CTX = 16384  # ollama_chat asks for this context; a model loaded with less is reloaded bigger


def ollama_is_local(url=None):
    host = urllib.parse.urlparse(url or ollama_url()).hostname or ""
    return host in ("127.0.0.1", "localhost", "::1")


def ollama_model_sizes(fetch=None):
    """{name: size in GB} from /api/tags; {} when Ollama is down."""
    try:
        raw = (fetch or (lambda u: urllib.request.urlopen(u, timeout=5).read().decode("utf-8")))(ollama_url() + "/api/tags")
        return {m.get("name", ""): m.get("size", 0) / 1e9 for m in json.loads(raw).get("models", [])}
    except Exception:
        return {}


def ollama_loaded(fetch=None):
    """{name: context_length} of models Ollama holds in memory now (/api/ps); empty when down."""
    try:
        raw = (fetch or (lambda u: urllib.request.urlopen(u, timeout=5).read().decode("utf-8")))(ollama_url() + "/api/ps")
        return {m.get("name", ""): m.get("context_length") or 0 for m in json.loads(raw).get("models", [])}
    except Exception:
        return {}


def local_vram_gb(run=None):
    """Free VRAM of this PC's first NVIDIA GPU in GB (the desktop and other apps hold some; codex 2026-12-29);
    0 when there is none (then a model lives in RAM entirely)."""
    try:
        r = (run or win_subprocess.run)(["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"],
                                        capture_output=True, text=True, timeout=10)
        return float(r.stdout.strip().splitlines()[0]) / 1024 if r.returncode == 0 and r.stdout.strip() else 0.0
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        return 0.0


def local_memory():
    """(free RAM GB, commit GB used, commit GB limit) of this PC, or None when it cannot be read."""
    try:
        if os.name == "nt":
            import ctypes

            class MS(ctypes.Structure):
                _fields_ = [("len", ctypes.c_ulong), ("load", ctypes.c_ulong), ("totalPhys", ctypes.c_ulonglong),
                            ("availPhys", ctypes.c_ulonglong), ("totalPage", ctypes.c_ulonglong),
                            ("availPage", ctypes.c_ulonglong), ("totalVirt", ctypes.c_ulonglong),
                            ("availVirt", ctypes.c_ulonglong), ("availExtVirt", ctypes.c_ulonglong)]
            ms = MS(); ms.len = ctypes.sizeof(MS)
            if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(ms)):
                return None
            g = 1024 ** 3
            return ms.availPhys / g, (ms.totalPage - ms.availPage) / g, ms.totalPage / g
        info = {}
        with open("/proc/meminfo") as fh:
            for ln in fh:
                k, v = ln.split(":", 1)
                info[k] = int(v.split()[0]) / 1024 ** 2
        return info["MemAvailable"], info["Committed_AS"], info["CommitLimit"]
    except Exception:
        return None


def ollama_fit_reason(model, size_gb, local, vram_gb, memory, remote_vram_gb):
    """Why this model must not be loaded now, or None when it may. Pure: every input is given."""
    if not (isinstance(size_gb, (int, float)) and math.isfinite(size_gb) and size_gb > 0):  # 0, None, nan (codex)
        return f"{model}: Ollama reported no size, so it cannot be checked against memory (#589)"  # fail closed (codex)
    need = size_gb + OLLAMA_RUNTIME_GB
    if not local:
        if need > remote_vram_gb:
            return (f"{model} needs {need:.0f}GB with its context but the remote GPU holds {remote_vram_gb:.0f}GB; it would "
                    f"spill {need - remote_vram_gb:.0f}GB into that PC's RAM (#589). Use a model that fits, or run on that PC")
        return None
    spill = need - vram_gb
    if spill <= 0:
        return None  # fits the GPU entirely; any spill at all is checked against free memory (codex 2026-12-29)
    if memory is None:
        return f"{model} would spill {spill:.0f}GB into RAM and this PC's free memory cannot be read (#589)"
    free, used, limit = memory
    if free - spill < OLLAMA_RESERVE_GB or (limit and (used + spill) / limit * 100 >= OLLAMA_COMMIT_LIMIT_PCT):
        return (f"{model} would spill {spill:.0f}GB into RAM; free {free:.0f}GB, commit {used:.0f}/{limit:.0f}GB "
                f"would pass the {OLLAMA_RESERVE_GB}GB reserve or {OLLAMA_COMMIT_LIMIT_PCT}% (#589)")
    return None


def remote_vram_gb():
    """DISPATCH_OLLAMA_REMOTE_VRAM_GB (default 12 = the company PC). A value that is not a positive number counts as 0,
    so every model is refused with a message naming the size instead of slipping through as nan (codex 2026-12-30)."""
    try:
        v = float(os.environ.get("DISPATCH_OLLAMA_REMOTE_VRAM_GB", "12"))
    except ValueError:
        return 0.0
    return v if math.isfinite(v) and v > 0 else 0.0


def ollama_fit_now(model, sizes=None, loaded=None):
    """ollama_fit_reason with this run's real values."""
    sizes = ollama_model_sizes() if sizes is None else sizes
    norm = lambda n: n if ":" in n else n + ":latest"
    size = next((s for n, s in sizes.items() if norm(n) == norm(model)), 0)
    local = ollama_is_local()
    loaded = ollama_loaded() if loaded is None else loaded
    if local and loaded.get(norm(model), 0) >= OLLAMA_NUM_CTX:
        # already in memory with a big enough context: its RAM is already counted in "free". Loaded with a smaller
        # context, Ollama reloads it with a bigger KV cache, so it is checked like a new load (codex 2026-12-30)
        return None
    return ollama_fit_reason(model, size, local, local_vram_gb() if local else 0, local_memory() if local else None,
                             remote_vram_gb())


@contextlib.contextmanager
def ollama_gate(wait_timeout=7200, poll=2.0):
    """One Ollama job at a time on this PC, held from the memory check until the job ends, so two dispatches cannot
    both pass the check and then load two spilling models together (codex 2026-12-29). Remote Ollama needs no gate:
    nothing that spills is ever sent there."""
    if not ollama_is_local():
        yield
        return
    d = os.path.join(tempfile.gettempdir(), "ollama-gate")
    t0 = time.time()
    path = heavy_slot.try_acquire(1, "ollama-gate", d=d)
    while path is None and time.time() - t0 < wait_timeout:
        time.sleep(poll)
        path = heavy_slot.try_acquire(1, "ollama-gate", d=d)
    if path is None:
        raise RuntimeError(f"another Ollama job held the gate for {wait_timeout}s ({d})")
    try:
        yield
    finally:
        heavy_slot.release(path)


def pick_fitting_model(chain, preferred=None, sizes=None):
    """(model, None) for the first installed model that may load now, else (None, why). A named model is not swapped."""
    sizes = ollama_model_sizes() if sizes is None else sizes
    if not sizes:
        return None, f"Ollama at {ollama_url()} is down or has no models"
    norm = lambda n: n if ":" in n else n + ":latest"
    names = {norm(n) for n in sizes}
    if preferred and norm(preferred) not in names:
        return None, f"{preferred} is not installed in Ollama at {ollama_url()}"
    cands = [preferred] if preferred else [m for m in chain if norm(m) in names]
    if not cands:
        return None, "Ollama at %s has none of %s" % (ollama_url(), ", ".join(chain))
    reasons = []
    for m in cands:
        why = ollama_fit_now(m, sizes)
        if not why:
            return m, None
        reasons.append(why)
    return None, "; ".join(reasons)


def ollama_chat(model, prompt):
    body = {"model": model, "messages": [{"role": "user", "content": prompt}], "stream": False,
            "options": {"temperature": 0.2, "num_ctx": OLLAMA_NUM_CTX}}
    req = urllib.request.Request(ollama_url() + "/api/chat", data=json.dumps(body).encode(), headers={"content-type": "application/json"})
    r = json.load(urllib.request.urlopen(req, timeout=TIMEOUTS["ollama"]))
    return r["message"]["content"]


def groq_text(model, prompt):
    key = os.environ.get("GROQ_API_KEY", "")
    body = {"model": model, "messages": [{"role": "user", "content": prompt}], "max_tokens": 6000, "temperature": 0.2}
    req = urllib.request.Request("https://api.groq.com/openai/v1/chat/completions", data=json.dumps(body).encode(),
                                 headers={"content-type": "application/json", "authorization": "Bearer " + key, "user-agent": "dispatch/1.0"})
    return json.load(urllib.request.urlopen(req, timeout=TIMEOUTS["groq"]))["choices"][0]["message"]["content"]


def gemini_text(model, prompt):
    key = os.environ.get("GEMINI_API_KEY", "")
    body = {"contents": [{"parts": [{"text": prompt}]}], "generationConfig": {"maxOutputTokens": 8192, "temperature": 0.2}}
    req = urllib.request.Request(f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={key}",
                                 data=json.dumps(body).encode(), headers={"content-type": "application/json", "user-agent": "dispatch/1.0"})
    r = json.load(urllib.request.urlopen(req, timeout=TIMEOUTS["gemini"]))
    return "".join(p.get("text", "") for p in r["candidates"][0]["content"]["parts"])


def file_brain(brain, model=None):
    """(ask(prompt)->text, model) for a FILE_CHAIN brain, or (None, reason) when it cannot run here."""
    if brain == "ollama":
        m, why = pick_fitting_model(OLLAMA_CODER_CHAIN, model)  # memory gate before the model loads (#589)
        if not m:
            return None, why

        def ask(prompt):
            with ollama_gate():  # check again under the lock: another job may have loaded a model meanwhile
                again = ollama_fit_now(m)
                if again:
                    raise RuntimeError(again)
                return ollama_chat(m, prompt)
        return ask, m
    if brain == "groq":
        if not os.environ.get("GROQ_API_KEY"):
            return None, "GROQ_API_KEY not set"
        m = model or "qwen/qwen3.8-27b"
        return (lambda p: groq_text(m, p)), m
    if brain == "gemini":
        if not os.environ.get("GEMINI_API_KEY"):
            return None, "GEMINI_API_KEY not set"
        m = pick_gemini_model(model)
        if not m:
            return None, "all Gemini free quotas exhausted for today"
        return (lambda p: gemini_text(m, p)), m
    return None, "not a file brain: " + brain


def extract_file(answer):
    """The file body from a model answer: the largest fenced block, else the whole answer without think tags."""
    import re
    answer = re.sub(r"<think>.*?</think>", "", answer, flags=re.S)
    blocks = re.findall(r"```[^\n]*\n(.*?)```", answer, flags=re.S)
    body = max(blocks, key=len) if blocks else answer
    return body.strip("\n") + "\n"


def file_prompt(task, out_rel, context, existing, failure=None):
    parts = ["You write exactly one file: %s. Reply with the complete file content in ONE fenced code block and nothing else." % out_rel,
             "Do not skip, disable or weaken any test. Do not add skip/only/todo marks. " + FILE_RULES, "", "Task:", task]
    for path, text in context:
        parts += ["", "--- %s ---" % path, text]
    if existing is not None:
        parts += ["", "--- current content of %s ---" % out_rel, existing]
    if failure:
        parts += ["", "Your previous version failed this check. Fix the file so it passes:", failure[-3000:]]
    return "\n".join(parts)


def run_file_job(task, cwd, out, verify, context_paths, chain, model=None, ask_for=None):
    """Write one file with a free text brain until `verify` passes. Returns (ok, brain, model, info).
    ask_for(brain, model) can replace file_brain() in tests."""
    root = os.path.abspath(cwd)
    target = os.path.abspath(os.path.join(root, out))
    if os.path.commonpath([root, target]) != root:
        return False, None, None, "--out must be inside --cwd: " + out
    out_rel = os.path.relpath(target, root).replace(os.sep, "/")
    context = []
    for c in context_paths:
        p = os.path.abspath(os.path.join(root, c))
        if os.path.commonpath([root, p]) != root:
            return False, None, None, "--context must be inside --cwd: " + c
        with open(p, encoding="utf-8", errors="replace") as f:
            context.append((os.path.relpath(p, root).replace(os.sep, "/"), f.read()[:30000]))
    existing = open(target, encoding="utf-8").read() if os.path.exists(target) else None
    base = head_sha(cwd)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    for brain in chain:
        ask, m = (ask_for or file_brain)(brain, model)
        if ask is None:
            say(f"[dispatch] {brain}: skipped ({m})")
            continue
        log = os.path.join(RUNS, f"{stamp}-{brain}.log")
        failure, ok, t0 = None, False, time.time()
        with open(log, "w", encoding="utf-8", errors="replace") as lf:
            lf.write(f"# brain={brain} model={m} cwd={cwd} out={out_rel} verify={verify}\n# task: {task}\n\n")
            for attempt in (1, 2):  # one repair round with the failure fed back
                try:
                    answer = ask(file_prompt(task, out_rel, context, existing, failure))
                except Exception as e:
                    lf.write("API Error: %s\n" % e)
                    break
                os.makedirs(os.path.dirname(target), exist_ok=True)
                with open(target, "w", encoding="utf-8", newline="\n") as f:
                    f.write(extract_file(answer))
                weak = weakened_checks(cwd, base) if base and not ALLOW_CHECK_EDITS else []
                if weak:
                    failure = "Rejected before running: " + "; ".join(weak)
                    lf.write("# attempt %d: CHECKS WEAKENED - %s\n" % (attempt, failure))
                    continue
                vrc, vout = run_verify(verify, cwd)
                lf.write("# attempt %d verify rc=%s\n%s\n" % (attempt, vrc, vout[-3000:]))
                if vrc == 0:
                    ok = True
                    break
                failure = vout
            if not ok:
                lf.write("# FAILED: VERIFY - file job did not pass\n")
        if ok:
            return True, brain, m, "%.0fs log=%s" % (time.time() - t0, log)
        # put the file back the way it was before the next brain starts
        if existing is None:
            if os.path.exists(target):
                os.remove(target)
        else:
            with open(target, "w", encoding="utf-8", newline="\n") as f:
                f.write(existing)
        say(f"[dispatch] {brain} ({m}) failed (log={log}); trying next")
    return False, None, None, "every file brain failed"


def groq_chat(model, task):
    """Text-only brain: one chat completion on Groq's OpenAI-compatible API. Prints the answer; exit 1 on API error."""
    key = os.environ.get("GROQ_API_KEY", "")
    body = {"model": model, "messages": [{"role": "user", "content": task}], "max_tokens": 4096, "temperature": 0.3}
    # Groq sits behind Cloudflare; the default "Python-urllib" User-Agent gets "403 error code: 1010", so send a plain UA.
    req = urllib.request.Request("https://api.groq.com/openai/v1/chat/completions", data=json.dumps(body).encode(),
                                 headers={"content-type": "application/json", "authorization": "Bearer " + key, "user-agent": "dispatch/1.0"})
    try:
        r = json.load(urllib.request.urlopen(req, timeout=300))
        print(r["choices"][0]["message"]["content"])
        return 0
    except urllib.error.HTTPError as e:
        print("API Error: %s %s" % (e.code, e.read().decode("utf-8", "replace")[:400]))
        return 1


def gemini_chat(model, task):
    """Text-only brain: one generateContent call on the Gemini API free tier. Prints the answer; exit 1 on API error."""
    key = os.environ.get("GEMINI_API_KEY", "")
    body = {"contents": [{"parts": [{"text": task}]}], "generationConfig": {"maxOutputTokens": 4096, "temperature": 0.3}}
    req = urllib.request.Request(f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={key}",
                                 data=json.dumps(body).encode(), headers={"content-type": "application/json", "user-agent": "dispatch/1.0"})
    try:
        r = json.load(urllib.request.urlopen(req, timeout=300))
        print("".join(p.get("text", "") for p in r["candidates"][0]["content"]["parts"]))
        return 0
    except urllib.error.HTTPError as e:
        print("API Error: %s %s" % (e.code, e.read().decode("utf-8", "replace")[:400]))
        return 1


def unspool(task):
    return open(task[1:], encoding="utf-8").read() if task.startswith("@") and os.path.exists(task[1:]) else task


def main():
    # PC run 2026-11-26: through a pipe (Remote Control, job-runner without PYTHONIOENCODING) Python on Windows writes
    # cp932, and the Japanese lines (CLAUDE_ONLY reasons) arrived garbled. Callers read pipes as UTF-8, so write UTF-8.
    if not sys.stdout.isatty() and hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if len(sys.argv) >= 4 and sys.argv[1] == "--groq-chat":
        sys.exit(groq_chat(sys.argv[2], unspool(" ".join(sys.argv[3:]))))
    if len(sys.argv) == 2 and sys.argv[1] == "--print-opencode-permission":
        print(json.dumps(opencode_project_config(), ensure_ascii=False, indent=2))
        return 0
    if len(sys.argv) == 2 and sys.argv[1] == "--probe-spent":  # job-runner starts this when idle (2026-12-16)
        for brain, result in billing_probe():
            say(f"[dispatch] probe {brain}: {result}")
        return 0
    if len(sys.argv) == 2 and sys.argv[1] == "--quota":
        say("\n".join(quota_report()))
        return 0
    if len(sys.argv) >= 4 and sys.argv[1] == "--gemini-chat":
        sys.exit(gemini_chat(sys.argv[2], unspool(" ".join(sys.argv[3:]))))
    ap = argparse.ArgumentParser()
    ap.add_argument("--brain", default="auto", choices=["auto", "codex", "neon", "claude-api", "agy", "grok", "gemini", "groq", "qwen", "oc", "cf", "muse", "free", "nvidia", "mistral", "hydrogen", "sakura", "glm", "local", "ollama"])
    ap.add_argument("--model", default=None, help="preferred model for the chosen brain (qwen: an Alibaba model id)")
    ap.add_argument("--cwd", default=os.getcwd())
    ap.add_argument("--allowed", default="Read,Write,Edit,Glob,Grep,Bash", help="Claude Code allowedTools (qwen/local)")
    ap.add_argument("--timeout", type=int, default=0, help="seconds per brain (0 = per-brain default)")
    ap.add_argument("--text", action="store_true", help="text-only task (translation, summary, drafting): gemini -> groq -> qwen")
    ap.add_argument("--allow-outward", action="store_true", help="let the brain git push / use gh / deploy (blocked by default)")
    ap.add_argument("--verify", default=None, help="pass/fail command run in --cwd after the brain; failing it = brain failed (required for auto)")
    ap.add_argument("--out", default=None, help="one-file job: the file to write (needs --verify). Runs FILE_CHAIN: groq -> ollama -> gemini")
    ap.add_argument("--context", action="append", default=[], help="file to show the brain in a --out job (repeatable)")
    ap.add_argument("--allow-check-edits", action="store_true", help="the task itself is to change tests/CI/hooks (otherwise such edits fail the run)")
    ap.add_argument("--delegate-anyway", default=None, metavar="REASON", help="run a job dispatch would keep for Claude; the reason goes to the log")
    ap.add_argument("--keep-rinku-share", action="store_true",
                    help="with --brain codex: still leave the share above the auto line to rinku (a machine fallback, not a person)")
    ap.add_argument("task")
    a = ap.parse_args()
    global ALLOW_OUTWARD, ALLOW_CF, ALLOW_METERED, VERIFY_CMD, ALLOW_CHECK_EDITS, CODEX_NAMED
    ALLOW_OUTWARD = a.allow_outward
    # 2026-12-29: job-runner on the notebook tries codex after free. It names --brain codex but is a machine, so it
    # passes --keep-rinku-share and the auto share line still holds (5h window went 4% -> 93% in an hour that day).
    CODEX_NAMED = a.brain == "codex" and not a.keep_rinku_share
    VERIFY_CMD = a.verify
    ALLOW_CHECK_EDITS = a.allow_check_edits
    # Delegate only what a machine can judge (2026-11-26). Explicit --brain x (job-runner, agy queue) still runs without
    # --verify, but a job of a kind no command can judge is refused for every brain. Exit 3 = "do it yourself, Claude".
    verdict, why = delegation_verdict(a.task, a.verify, a.text, a.delegate_anyway, classify=decisions_kind)
    if verdict == "claude" or (verdict == "need_verify" and (a.brain == "auto" or a.out)):
        say("[dispatch] CLAUDE_ONLY: " + why)
        return 3
    if verdict == "need_verify":
        say("[dispatch] WARNING: no --verify, so nothing checks the result: " + why)
    if a.brain == "ollama" and not a.out:
        ap.error("--brain ollama is a one-file brain: give --out and --verify (for agent work on Ollama use --brain local)")
    if a.out:
        chain = FILE_CHAIN if a.brain == "auto" else [a.brain]
        ok, brain, model, info = run_file_job(a.task, a.cwd, a.out, a.verify, a.context, chain, a.model)
        if ok:
            say(f"[dispatch] DONE brain={brain} model={model} out={a.out} {info}")
            return 0
        say("[dispatch] ALL FILE BRAINS FAILED (%s) - do it with --verify on the agent chain, or yourself" % info)
        return 1
    ALLOW_CF = a.brain == "cf"  # 明示された cf は止めない(警告だけ)
    ALLOW_METERED = a.brain in METERED_BRAINS  # 名指しのときだけ従量課金の頭脳を使う
    if ALLOW_CF:
        warn = cf_over_budget()
        if warn:
            say(f"[dispatch] WARNING: {warn}")
    chain = (TEXT_CHAIN if a.text else auto_chain()) if a.brain == "auto" else [a.brain]
    for brain in chain:
        if a.brain == "auto" and len(chain) > 1:
            gone = brain_unavailable(brain)
            if gone:
                say(f"[dispatch] {brain}: skipped ({gone})")
                continue
        real, fixed_model = BRAIN_ALIASES.get(brain, (brain, None))
        if a.brain == "auto" and len(chain) > 1:
            wait = billing_wait(real)
            if wait:
                say(f"[dispatch] {brain}: skipped (balance spent, retry in {wait // 3600}h{wait % 3600 // 60:02d}m)")
                continue
        ok, info, out, model = run_one(real, a.task, a.cwd, a.allowed, a.timeout or TIMEOUTS[real], fixed_model or a.model)
        asked = fixed_model or a.model or AGY_DEFAULT_MODEL
        # A 429 now, or a skip because usage/records say the Claude pool is spent (ok None): both leave the Gemini pool
        # to try (cross review 12/25: the skip case, the usual one once usage is read, never reached the fallbacks).
        claude_spent = (ok is None and (info or "").startswith("Antigravity quota spent")
                        and not asked.startswith("gemini-"))
        if brain == "agy" and ((ok is False and agy_pool_exhausted(out, model)) or claude_spent):
            model = model or asked
            for nxt in AGY_GEMINI_FALLBACKS:
                say(f"[dispatch] agy {model}: quota exhausted ({info}); retrying on the Gemini pool with {nxt}")
                ok, info, out, model = run_one(brain, a.task, a.cwd, a.allowed, a.timeout or TIMEOUTS[brain], nxt)
                model = model or nxt  # a skip returns no model; keep the name for the log and the next message
                if ok is not None and not (ok is False and agy_quota_hit(out)):
                    break  # ran (done or a real failure); only a skip or another 429 moves to the next family
        if brain == "muse" and ok is False and not a.model:
            if any(m in out for m in MUSE_STALE_LIST_MARKS) and opencode_refresh_models():
                say(f"[dispatch] muse {model}: {info}; refreshed opencode's model list, retrying")
                ok, info, out, model = run_one(brain, a.task, a.cwd, a.allowed, a.timeout or TIMEOUTS[brain], model)
            if ok is False and fail_marked("muse", out):  # availability only (quota, outage); a wrong answer is not retried
                say(f"[dispatch] muse {model}: {info}; retrying the same free model on OpenRouter ({MUSE_FALLBACK_MODEL})")
                ok, info, out, model = run_one(brain, a.task, a.cwd, a.allowed, a.timeout or TIMEOUTS[brain], MUSE_FALLBACK_MODEL)
        if brain == "free" and ok is False and not a.model:  # 枠切れ・混雑・答えなしなら次の無料モデルへ（最大 FREE_TRIES）
            for nxt in [m for m in free_pool() if m != model][:FREE_TRIES - 1]:
                say(f"[dispatch] free {model}: {info}; trying the next free model {nxt}")
                ok, info, out, model = run_one(brain, a.task, a.cwd, a.allowed, a.timeout or TIMEOUTS[brain], nxt)
                if ok is not False:
                    break
        if ok is None:
            say(f"[dispatch] {brain}: skipped ({info})")
            continue
        handoff_violation = handoff_violation_from_output(out)
        spent = "" if ok else billing_hit(real, out)
        if spent:
            until = billing_remember(real, spent)
            say(f"[dispatch] {brain}: balance spent; auto skips it until %s" % time.strftime("%Y-%m-%d %H:%M", time.localtime(until)))
        elif ok:
            billing_clear(real)
        if ok:
            say(f"[dispatch] DONE brain={brain} model={model} {info}")
            if handoff_violation:
                say(f"[dispatch] handoff_violation: {handoff_violation}")
            tail = [line for line in out.strip().splitlines() if not line.startswith(HANDOFF_LOG_PREFIX)]
            say("\n".join(tail[-12:]))
            return 0
        say(f"[dispatch] {brain} failed ({info}); trying next")
        if handoff_violation:
            say(f"[dispatch] handoff_violation: {handoff_violation}")
    say("[dispatch] ALL BRAINS FAILED - escalate to the human/Claude")
    return 1


if __name__ == "__main__":
    sys.exit(main())
