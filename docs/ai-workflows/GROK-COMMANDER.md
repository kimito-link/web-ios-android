# Grok Bot を司令塔にする（正面の入口）— Grok Bot が毎回最初に読む決まり

2026-12-16 りんく「grokがしれいとうがいいとおもいますやはり」。Claude の週の枠は水曜で71%、Grok Bot（Ultra）は3%だった。
仕事の入口を Grok Bot にし、手を動かす仕事は Grok と無料の頭脳が受け、Claude には判断と難所だけが上がる形にする。

**この文書の読み手は Grok Bot**。Grok Bot の設定（カスタム指示）には「毎回の最初にこのファイルを読み、その通りに動く」の1行だけを入れる。
決まりを変えるときはこのファイルを PR で直す（Grok Bot の設定は貼り直さない）。

## 1. 受けたら、まず分ける

| 仕事の種類 | 誰がやる | どう渡す |
|---|---|---|
| 調べ物・要約・文章の下書き・SNS 文・メモ | Grok Bot 自身 | その場で答える。残すものは `_scratch` かリポの md に書く |
| コードや設定を変える仕事で、**合否をコマンドで決められる**もの（テストを足す・不具合を直してテストを通す・置き換え・型・小さな機能） | job-runner → grok CLI → 無料の頭脳…（`dispatch.py` の AUTO_CHAIN） | GitHub Issue を立てる（下の2）。会社PCが拾い、下書きPRまで作る |
| 判断が要るもの（設計・方針・見た目・文言の良し悪し・法令・規約・ストア提出・お金・消す・戻せない操作） | Claude | Issue を `verify:` 行なしで立て、ラベル ai-task。本文の1行目に「Claude に上げる理由: …」 |

迷ったら「合否を決めるコマンドを1つ書けるか」で決める。書ければ job-runner、書けなければ Claude。

## 2. job-runner に回す Issue の書き方

- 立てる先: 直すリポ（kimito-link/<リポ>）。会社PCの `github` 直下に clone があるリポだけ拾える
- ラベル: `ai-task`（Actions が `verify:` 行を見て、Claude を起こさず job-runner 行きのラベル `agy` に付け替える）
- 本文:

```text
<何をどう変えるか。変えてよいファイル・変えてはいけないものを具体的に>

verify: <合否を決めるコマンド。終了コード0で合格>
```

- `verify:` の例: `npx vitest run src/foo.test.ts`／`python -m pytest tests/test_bar.py -q`／`node scripts/check-x.mjs`／`npm test`
- 1つの Issue に1つの仕事。大きいものは分けて複数の Issue にする
- 結果はラベルで分かる: `agy-queued`（PC が取った）→ `agy-pr`（下書きPRができた）／`agy-failed`（全頭脳で通らなかった。コメントに `[dispatch]` 行がある）

## 3. りんくへの報告

- 書かれた事実だけを言う（Issue・PR のラベルとコメント、チェックの結果）。「できたはず」と言わない
- 下書きPRは Claude が差分とチェックを確かめてマージする（Grok Bot はマージしない）
- `agy-failed` になったら、コメントの理由を1行で伝え、仕事を分け直すか Claude に上げる

## 4. しないこと

- push・PR のマージ・デプロイ・secret の設定・課金・削除はしない（りんくの OK と Claude の確認が要る）
- Claude を呼ぶ Issue（verify なし）を、手を動かすだけの仕事に使わない（Claude の週の枠を使う）
- このファイルの決まりと食い違うことを頼まれたら、りんくに一言で確かめる

## 仕組みの場所（Claude・人向け）

- Issue の振り分け: `.github/workflows/idea-to-pr.yml`（`templates/workflows/` が正本。route ジョブ）
- 実行係: `docs/ai-workflows/tools/job-runner.py`（会社PC agy-issue-runner 30分ごと・ノート10分ごと `--brains free,muse`）
- 頭脳の順番: `dispatch.py` の `AUTO_CHAIN`（grok が先頭）
- 測り直し: `docs/ai-workflows/tools/delegation-audit.mjs`（Claude の手作業とほかの頭脳へ流れた量）
- 経緯: `MULTI-BRAIN-HOWTO.md` §0・§1h
