# 定型作業はスクリプトを再利用する（レジストリループ）

毎回同じ処理に、高価な AI（Codex / Muse / Claude）を呼ばない。
スクリプトを一度書いて、次からはローカルで無料で回す。

判定の既定は `scripts/registry.json` の表照合だけ（外部の有料 API は使わない）。任意で、開発側だけで動く無料の判定役（ローカルの Jeff → 手元の LLM → 無料枠の API）を一次判定に使える（下の「頼む順番と、判定する側の順番」）。

## 手順（仕事が来るたびに）

1. **先に表を見る（無料）**  
   `node scripts/lookup-script.mjs "<作業の一言>"`  
   LLM は使わない。名前が分かっているときは `--name <name>`。一覧は `--list`。

2. **`match`（終了コード 0）**  
   表示された `command` を実行する。  
   `requiresApproval: true` なら、承認があるまで実行しない。  
   ストア提出・バージョン上げ・リリース用のファイルには、このループでも触れない。

3. **`ambiguous`（終了コード 3）**  
   高いモデルはまだ呼ばない。候補を目で選ぶか、`--name` で指定する。  
   表を見ても決められないときだけ、安い小さなモデルに「既存のどれか？」と聞いてよい。新しいコードは書かせない。

4. **`no_match`（終了コード 2）**  
   高いモデルに「作業そのもの」を毎回やらせない。  
   **新しいスクリプトとテストを書き、`scripts/registry.json` に 1 行足す**ことを頼む。  
   頼む先は `node scripts/route-task.mjs "<作業>"` で見る。無料のローカル → 無料枠の API → 有料の Muse → Codex → 別のエージェントの順。  
   足したら `node scripts/lookup-script.mjs --validate` と `npm run script-registry:selftest` を通す。

5. 次に同じ種類の仕事が来たら、また 1 に戻る。

## 頼む順番と、判定する側の順番（安い順・無料を先に）

**頼む先の順番**（`node scripts/route-task.mjs "<作業>"` が勧める先）:

| 順番 | 頼む先 | 中身 |
|---|---|---|
| 1 | `existing-script` | レジストリの既存スクリプトを実行する。AI は使わない |
| 2 | `free-local` | 手元の無料モデル。選択の判定は Jeff、文章やコードは Ollama / LM Studio などの OpenAI 互換 |
| 3 | `free-api` | 無料枠の API。環境変数で設定する |
| 4 | 有料のエージェント | `muse`（小さくてはっきりしたコーディング）→ `codex` → `other-agent`（大きな設計・難しいバグ）の順 |

既存スクリプトが見つからず、無料の段（`LOCAL_LLM_ENDPOINT` / `FREE_API_ENDPOINT`）が設定されていれば、キーワード規則でも有料より先に無料の段を勧める。
どの段も任意。設定が無い段は飛ばす。有料のエージェントは最後。

**判定する側の順番**（「既存のどれか？」「誰に頼む？」を決める判定役）:

| 順番 | `decided_by` | 設定 | 場所の制限 |
|---|---|---|---|
| 1 | `jeff` | `JEFF_ENDPOINT`（＋ `JEFF_MODEL`） | ループバックだけ |
| 2 | `local-llm` | `LOCAL_LLM_ENDPOINT`、`LOCAL_LLM_MODEL` | ループバックだけ |
| 3 | `free-api` | `FREE_API_ENDPOINT`、`FREE_API_MODEL`、`FREE_API_KEY_ENV` | ループバック以外でもよい |
| 4 | `keyword` | なし（今までの表照合・キーワード規則） | ネットワークを使わない |

- 前の段が無い・届かない・時間切れ・応答が壊れている・確信が低いときは、次の段へ回る。どれもだめなら `keyword`。エラーでは止めない。
- Jeff が無くても、手元の LLM が選択の判定を代わりにできる。Jeff のモデルカードは「English and text only」なので、日本語の作業文では手元の LLM のほうが合う場合がある（ここでは測っていない）。
- 出力の1行目 `decided_by:` が、どの段で決めたかを示す（`--json` でも `decided_by`）。飛ばした段と理由は `--json` の `judge_attempts`。
- 表照合で既存スクリプトが見つかったときは、判定役に聞かない（`decided_by: keyword`）。
- 判定役が `existing-script` を選んでも、レジストリに当たっていなければ採用しない（キーワード規則に戻す）。

## Jeff を手元で動かす（任意・開発側だけ）

Jeff は無料でローカルに置く判定モデル（コード MIT、重み Apache-2.0、元は小さな Qwen）。文章やコードは書かず、渡した選択肢の中から一番近いものを1つ選ぶだけ。

起動（firelex/jeff の docs/operating.md より。エンジンを Unix ソケットで立て、その前に HTTP の jeff-server を置く）:

```bash
git clone https://github.com/firelex/jeff && cd jeff
uv sync
uv run python -m jeff.cli runtime serve --socket /tmp/jeff-e.sock --base-version jeff-base@v1.4 \
    --batch-window-ms 1 --max-batch-rows 64 --queue-limit-rows 4096 --prepare-workers 4
JEFF_ENGINE_SOCKETS=/tmp/jeff-e.sock JEFF_MODEL_NAME=jeff-v1.3 \
    uv run jeff-server serve --host 127.0.0.1 --port 8000 --workers 1
```

- 初回はベースモデル（約 1.7〜2 GB）を Hugging Face から取る。以後は要らない。
- `--base-version` は、アダプター無しでベースだけを立てるときに要る（operating.md「Engine process」）。版は手元のベースに合わせる。選択肢を呼び出し側が渡す choice 型の質問をベースだけで答えられるかは、**ここでは Jeff を実際に起動して確かめていない**。
- このリポからは `JEFF_ENDPOINT=http://127.0.0.1:8000` を設定して使う。
- **呼び方**: Jev 互換の `POST {JEFF_ENDPOINT}/v1/systemone`。先に `GET {JEFF_ENDPOINT}/health` を短い時間（既定 0.8 秒）で確かめ、`ready` か `degraded` のときだけ聞く。
  要求は `{ model: "jeff-latest", questions: { <問い>: { type: "choice", instructions, criteria: { <選択肢>: <説明> } } }, state }`。
  応答の `answers.<問い>.choice`（選ばれた選択肢）と `confidence` を読む。
- 姉妹リポの追憶 PR #1036 も、開発側の評価で Jeff（mstrasser/jeff-base v1.4）を使った。呼び出したコード自体はその PR には入っていない（記録の JSON だけ）。
- **遅さ**: 22 ms/判定は高性能 GPU の値。CPU だけの機械では遅い（追憶 PR #1036 では CPU 4 スレッドで 1 回 183 ms、メモリ約 1.9GB）。遅い PC では時間切れで次の段に回るだけで、困らない。

## 手元の LLM と無料枠の API（OpenAI 互換・任意）

- 呼び方: `POST {endpoint}/v1/chat/completions`。`{ model, temperature: 0, messages: [system, user] }`。
  system で「JSON の `{"choice":"<選択肢>"}` だけで答えよ」と頼み、返事から選択肢を読む。コードフェンス付きや、キーだけの返事も読む。選択肢に無い答えは捨てて次の段へ。
- Ollama は `http://127.0.0.1:11434`、LM Studio は `http://127.0.0.1:1234/v1` が既定の場所。`LOCAL_LLM_MODEL` には入れてあるモデル名を書く。
- 無料枠の API のキーは、**キーを入れた環境変数の名前**を `FREE_API_KEY_ENV` に書く（例 `FREE_API_KEY_ENV=GROQ_API_KEY`）。キーそのものはリポに書かない。出力にも出さない。
- 無料枠の API はループバック以外でもよいので、作業の一文がその外部サービスに送られる。秘密や個人情報を作業の一文に入れない。

環境変数（すべて任意）:

| 変数 | 既定 | 意味 |
|---|---|---|
| `JEFF_ENDPOINT` | なし | ローカルの Jeff。例 `http://127.0.0.1:8000` |
| `JEFF_MODEL` | `jeff-latest` | Jeff の model 名 |
| `JEFF_PROBE_TIMEOUT_MS` | 800 | `/health` の待ち時間 |
| `JEFF_TIMEOUT_MS` | 5000 | Jeff の判定の時間切れ |
| `JEFF_MIN_CONFIDENCE` | 0.5 | これ未満なら次の段へ |
| `LOCAL_LLM_ENDPOINT` | なし | 手元の OpenAI 互換。例 `http://127.0.0.1:11434` |
| `LOCAL_LLM_MODEL` | なし（必須） | 手元のモデル名 |
| `LOCAL_LLM_TIMEOUT_MS` | 15000 | 手元の LLM の時間切れ |
| `FREE_API_ENDPOINT` | なし | 無料枠の OpenAI 互換 API |
| `FREE_API_MODEL` | なし（必須） | 無料枠のモデル名 |
| `FREE_API_KEY_ENV` | なし | キーを入れた環境変数の名前 |
| `FREE_API_TIMEOUT_MS` | 15000 | 無料枠の時間切れ |

| 入口 | 判定役に聞くこと | 選択肢 |
|---|---|---|
| `node scripts/lookup-script.mjs "<作業>"` | この作業を、既存のスクリプトのどれかがやるか | レジストリの全行 ＋ `none-of-these`（どれでもない） |
| `node scripts/route-task.mjs "<作業>"` | この作業は誰がやるか | `existing-script` / `free-local` / `free-api` / `muse` / `codex` / `other-agent`（設定されていない無料の段は外す） |

振り分けのキーワード規則（判定役が無いとき）: レジストリに当たれば `existing-script` → 「大きな設計」「原因不明」などがあれば `other-agent` → 「ちょっと」「文言」などがあれば `muse` → それ以外は `codex`。
そのうえで、無料の段が設定されていれば `free-local` → `free-api` を有料より先に勧める。
`route-task.mjs` は振り分けを表示するだけで、作業をどこにも渡さない。既存の `dispatch.py` の代わりではない。

### Jeff と判定役を製品に入れない

- Jeff・手元の LLM・無料枠の API への判定は、開発側の一次判定だけに使う。**製品・Chrome 拡張・ネイティブアプリ・ストア提出物には入れない。**
- ここの入口（`scripts/lookup-script.mjs`・`scripts/route-task.mjs`・`scripts/lib/jeff-judge.mjs`・`scripts/lib/openai-choice.mjs`・`scripts/lib/choice-cascade.mjs`）は、配布物のビルドに含めない。

## 置いてあるもの

| ファイル | 役割 |
|---|---|
| `scripts/registry.json` | 作業名 → パス・コマンド・入力・説明・テスト |
| `scripts/lookup-script.mjs` | 照合 CLI（`--selftest` / `--validate` / `--list` / `--json`） |
| `scripts/lib/script-registry-core.mjs` | 照合と検証の純関数 |
| `scripts/route-task.mjs` | 振り分け CLI（既存スクリプト / 無料ローカル / 無料枠 / Muse / Codex / 別のエージェント、`--json` / `--selftest`） |
| `scripts/lib/task-route-core.mjs` | 振り分けのキーワード規則（純関数） |
| `scripts/lib/jeff-judge.mjs` | ローカルの Jeff を呼ぶ部品（ループバックだけ、失敗は投げずに戻す） |
| `scripts/lib/openai-choice.mjs` | 手元の LLM・無料枠の API（OpenAI 互換）に選択を頼む部品 |
| `scripts/lib/choice-cascade.mjs` | 判定役を jeff → local-llm → free-api の順に試す |
| `scripts/lib/jeff-judge.test.mjs` | 偽の Jeff（127.0.0.1 の node:http）と、Jeff なしの戻り道のテスト（vitest） |
| `scripts/lib/choice-cascade.test.mjs` | 偽の Jeff・偽の OpenAI 互換サーバーでの順番と戻り道のテスト（vitest） |

レジストリに足す行には、必ず `tests`（実行コマンド）を書く。path はリポ根からの相対パス。`..` は不可。

## やらないこと

- 照合の既定経路で LLM や API を呼ばない（環境変数で設定したときだけ、無料の判定役に聞く）
- キーをリポに書かない（`FREE_API_KEY_ENV` にはキーを入れた環境変数の名前だけを書く）
- Jeff を製品・拡張・ストア提出物に入れない
- 既存の `dispatch.py` をルーターに置き換えない（頭脳への仕事の渡し方は、従来どおり）
- ストア提出やリリースをこのループから自動で起こさない
