# 定型作業はスクリプトを再利用する（レジストリループ）

毎回同じ処理に、高価な AI（Codex / Muse / Claude）を呼ばない。
スクリプトを一度書いて、次からはローカルで無料で回す。

AI ルーターや判定サービスは作らない。判定の既定は `scripts/registry.json` の表照合だけ。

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

## 置いてあるもの

| ファイル | 役割 |
|---|---|
| `scripts/registry.json` | 作業名 → パス・コマンド・入力・説明・テスト |
| `scripts/lookup-script.mjs` | 照合 CLI（`--selftest` / `--validate` / `--list` / `--json`） |
| `scripts/lib/script-registry-core.mjs` | 照合と検証の純関数 |

レジストリに足す行には、必ず `tests`（実行コマンド）を書く。path はリポ根からの相対パス。`..` は不可。

## やらないこと

- 照合の既定経路で LLM や API を呼ばない
- 既存の `dispatch.py` をルーターに置き換えない（頭脳への仕事の渡し方は、従来どおり）
- ストア提出やリリースをこのループから自動で起こさない
