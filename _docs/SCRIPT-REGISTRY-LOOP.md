# 定型作業はスクリプトを再利用する（レジストリループ）

毎回同じ処理に、高価な AI（Codex / Muse / Claude）を呼ばない。
スクリプトを一度書いて、次からはローカルで無料で回す。

判定の既定は `scripts/registry.json` の表照合だけ（外部の有料 API は使わない）。任意で、開発側だけで動くローカルの Jeff を一次判定に使える（下の「Jeff を使うとき」）。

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
   小さくて作業がはっきりしていれば Muse か Codex 向き。大きな設計や原因のわからないバグは、別のエージェントで進める。  
   足したら `node scripts/lookup-script.mjs --validate` と `npm run script-registry:selftest` を通す。

5. 次に同じ種類の仕事が来たら、また 1 に戻る。

## Jeff を使うとき（任意・開発側だけ）

Jeff は無料でローカルに置く判定モデル（コード MIT、重み Apache-2.0、元は小さな Qwen）。文章やコードは書かず、渡した選択肢の中から一番近いものを1つ選ぶだけ。だから「既存のスクリプトのどれか？」「誰がやるか？」のような一次判定にだけ使う。

- **使う条件**: 環境変数 `JEFF_ENDPOINT` にローカルの Jeff（jeff-serve）の URL があるときだけ。例 `http://127.0.0.1:8765`。
  ループバック（localhost / 127.x / ::1）以外の URL は使わない。外部の有料 API（JeffHub・TypeSafe の Jev など）には繋がない。
- **呼び方**: Jev 互換の `POST {JEFF_ENDPOINT}/v1/systemone`。先に `GET {JEFF_ENDPOINT}/health` を短い時間（既定 0.8 秒）で確かめ、`ready` か `degraded` のときだけ聞く。
  要求は `{ model: "jeff-latest", questions: { <問い>: { type: "choice", instructions, criteria: { <選択肢>: <説明> } } }, state }`。
  応答の `answers.<問い>.choice`（選ばれた選択肢）と `confidence` を読む。
- **表照合に戻るとき（黙って戻る）**: `JEFF_ENDPOINT` が無い・ローカルでない・届かない・時間切れ（判定は既定 5 秒）・応答が壊れている・選択肢に無い答え・確信が 0.5 未満。
  結果は今までどおりの表照合（振り分けはキーワード規則）。エラーでは止めない。
- **どちらで決めたか**: 出力の1行目 `decided_by: jeff` または `decided_by: keyword`（`--name` のときは `name`）。`--json` では `decided_by` と、Jeff を使わなかった理由 `jeff.reason`。
- **遅さ**: 22 ms/判定は高性能 GPU の値。CPU だけの機械では遅い（姉妹リポの追憶 PR #1036 では CPU 4 スレッドで 1 回 183 ms、メモリ約 1.9GB）。
  重みは数 GB ある。遅い PC では時間切れで表照合に戻るだけで、困らない。
- **日本語**: Jeff のモデルカードは「English and text only」。日本語の作業文での当たり具合は、ここでは測っていない。

| 入口 | Jeff に聞くこと | 選択肢 |
|---|---|---|
| `node scripts/lookup-script.mjs "<作業>"` | この作業を、既存のスクリプトのどれかがやるか | レジストリの全行 ＋ `none-of-these`（どれでもない） |
| `node scripts/route-task.mjs "<作業>"` | この作業は誰がやるか | `existing-script` / `muse`（小さくてはっきりしたコーディング） / `codex` / `other-agent`（大きな設計・難しいバグ） |

振り分けのキーワード規則（Jeff が無いとき）: レジストリに当たれば `existing-script` → 「大きな設計」「原因不明」などがあれば `other-agent` → 「ちょっと」「文言」などがあれば `muse` → それ以外は `codex`。
`route-task.mjs` は振り分けを表示するだけで、作業をどこにも渡さない。既存の `dispatch.py` の代わりではない。

環境変数（すべて任意）: `JEFF_ENDPOINT`（ローカルの Jeff）、`JEFF_MODEL`（既定 `jeff-latest`）、`JEFF_PROBE_TIMEOUT_MS`（既定 800）、`JEFF_TIMEOUT_MS`（判定の時間切れ、既定 5000）、`JEFF_MIN_CONFIDENCE`（既定 0.5）。

### Jeff を製品に入れない

- Jeff は開発側の一次判定だけに使う。**製品・Chrome 拡張・ネイティブアプリ・ストア提出物には入れない。**
- ここの入口（`scripts/lookup-script.mjs`・`scripts/route-task.mjs`・`scripts/lib/jeff-judge.mjs`）は、配布物のビルドに含めない。

## 置いてあるもの

| ファイル | 役割 |
|---|---|
| `scripts/registry.json` | 作業名 → パス・コマンド・入力・説明・テスト |
| `scripts/lookup-script.mjs` | 照合 CLI（`--selftest` / `--validate` / `--list` / `--json`） |
| `scripts/lib/script-registry-core.mjs` | 照合と検証の純関数 |
| `scripts/route-task.mjs` | 振り分け CLI（既存スクリプト / Muse / Codex / 別のエージェント、`--json` / `--selftest`） |
| `scripts/lib/task-route-core.mjs` | 振り分けのキーワード規則（純関数） |
| `scripts/lib/jeff-judge.mjs` | ローカルの Jeff を呼ぶ部品（ループバックだけ、失敗は投げずに戻す） |
| `scripts/lib/jeff-judge.test.mjs` | 偽の Jeff（127.0.0.1 の node:http）と、Jeff なしの戻り道のテスト（vitest） |

レジストリに足す行には、必ず `tests`（実行コマンド）を書く。path はリポ根からの相対パス。`..` は不可。

## やらないこと

- 照合の既定経路で LLM や API を呼ばない（`JEFF_ENDPOINT` があるときだけ、ローカルの Jeff に聞く）
- Jeff を製品・拡張・ストア提出物に入れない
- 既存の `dispatch.py` をルーターに置き換えない（頭脳への仕事の渡し方は、従来どおり）
- ストア提出やリリースをこのループから自動で起こさない
