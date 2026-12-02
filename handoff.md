<!--
  web-ios-android をプロジェクトで管理するための引き継ぎ。
  正本フォーマット: CLAUDE.md「デスクトップ／ノートPC・複数AI共通の開発継続ルール」節
  ＋ templates/handoff/handoff.md.example。
  役割: 「作業の中身そのもの」（状態・原因・変更・テスト・次の一手）。
  ロック調整(.agent/coord.md)とは別物。
  新しいスレッド/セッションは、まずこの1枚と _docs/DESIGN-overall-design-council-2026-10-21.md を読む。
-->

# Handoff — web-ios-android（AI開発総合ルール正本＋ストア申請自動化キット）

STATUS: 進行中（2026-12-02 更新: Issue #270「Vercel判定: ブランチ最初のデプロイの比較元を本番ブランチとの共通祖先（git merge-base）にする」をブランチ `agy/issue-270` で実装・テスト完了）。2026-11-18 更新: Issue #13/#14「AIトリアージ共有モジュールの新設と PAIRS 登録」をブランチ `agy/ai-triage-shared` で実装・テスト完了。2026-11-10 更新分: 下の「開いているスレッド」のうち A・B・C はマージ済み。診断結果シェルはブランチ `cursor/diagnosis-shell-surfaces-6fd9` のドラフト PR。Xserver の回答により取次店コードは出さない。共有リンクの識別子は共有者の LINE だけ。`DISTRIBUTION_SURFACE` が app / extension の描画には紹介・有料・LINEの文言を出さない。ストア提出の凍結ファイルとリリースジョブは未変更。
ROOT_CAUSE: `templates/vercel/vercel-ignore-build.mjs` が前回 SHA 不在時（ブランチ最初のデプロイ）に、`git fetch --depth=1` のため `merge-base` が取れず `origin/main` の tip へフォールバックしたり、fetch 失敗時に浅い clone の最古コミット（`rev-list --max-parents=0 HEAD`）へフォールバックしていたため、ほかの人が `main` に入れた変更まで差分に入り余計なビルドが発生していた。
LAST_WORKED_ON: 2026-12-02T13:17:00+09:00
WORKED_BY: antigravity / Gemini 4 Neon (Medium)（ブランチ agy/issue-270）
MACHINE_NOTES: ★このセッションは Windows ローカル worktree（`job-gh-kimito-link-web-ios-android-270`）。`agy/issue-270` に commit して停止（push・PR・マージは Claude Code が検品後に実施）。

## Issue #270 対応概要
- `templates/vercel/vercel-ignore-build.mjs`:
  - `firstDeployBase(baseArg, ref)` を本番ブランチ（`origin/main` / `origin/master` または `--base`）との共通祖先（`git merge-base`）専用に変更。
  - ローカルに `origin/<name>` があり `merge-base` が取れればそれを使用。浅い clone で取れない場合は `FETCH_DEPTHS = [10, 50, 200]` の順で `origin <name>` と `HEAD` 側（`origin <ref>` / `--deepen`）の fetch を段階的に深くして共通祖先を探す。
  - 共通祖先が取れない場合（fetch 不可・無関係な履歴・上限深さ到達）は `origin/<name>` 先頭（tip）や浅い clone 最古コミットへフォールバックせず `sha: null` を返し、従来どおり安全側（BUILD）に倒す。
  - 配布先リポ（各リポの `vercel.json` の `ignoreCommand`）の呼び出し方は変更なし。
- `templates/vercel/vercel-ignore-build.test.mjs`:
  - 一時 git リポを用いた 6 ケースの統合テストを新設（通常 clone / 浅い clone での fetch 深掘り / `site/` 変更時の BUILD / fetch 不可時の BUILD / 無関係な履歴時の BUILD / ローカルブランチ名 `master` 時の判定）。
- `templates/vercel/README.md` / `.decision-receipts.json`:
  - README に新しい挙動とテストコマンドを反映。新規テストファイルの Decision Receipt (`LOCAL`) を記録。

## FILES_CHANGED
- `templates/vercel/vercel-ignore-build.mjs`
- `templates/vercel/vercel-ignore-build.test.mjs`
- `templates/vercel/README.md`
- `.decision-receipts.json`
- `handoff.md`

## TESTS_RUN
- `node --test templates/vercel/vercel-ignore-build.test.mjs`
- `node templates/vercel/vercel-ignore-build.mjs --selftest`
- `node templates/diagnostics/check-vercel-build-skip.mjs --selftest`
- `node templates/diagnostics/check-file-header-comment.mjs`
- `node templates/diagnostics/check-features-alive.mjs .`
- `node templates/scripts/check-decision-receipt.mjs`

## TEST_RESULT
- `node --test templates/vercel/vercel-ignore-build.test.mjs`: PASS (6/6 tests passed, 0 fail)
- `node templates/vercel/vercel-ignore-build.mjs --selftest`: PASS (`selftest: 14 ok`)
- `node templates/diagnostics/check-vercel-build-skip.mjs --selftest`: PASS (`selftest: ok`)
- `node templates/diagnostics/check-file-header-comment.mjs`: PASS (先頭コメント不足 0 件)
- `node templates/diagnostics/check-features-alive.mjs .`: PASS (機能 9 件・目印 19 個残存)
- `node templates/scripts/check-decision-receipt.mjs`: PASS (根拠あり 1 件)

## REMAINING_RISKS
- 既存の配布先リポ（`tsuioku`・`reply-suggest` 等）の `scripts/vercel-ignore-build.mjs` への反映（写し直し）は本 Issue のスコープ外のため、PR マージ後に別途展開する。
- Vercel 上の環境で `origin` への `git fetch` が認証等で弾かれるリポでは、共通祖先が取れないため安全側（BUILD）に倒れる。

## NEXT_ACTION
- Claude Code がブランチ `agy/issue-270` の差分とテストを検品し、push・PR 作成・マージを行う。その後、配布先リポの `scripts/vercel-ignore-build.mjs` を最新化する。

## このプロジェクトは何か（1行）
AI開発の総合ルール（CLAUDE.md＝設計の心臓部）と、Chrome拡張/Web/iOS/Android のストア申請自動化キットを束ねた横断開発基盤。設計方針 = 事業指標の最大化（北極星 LTV÷CPA・正本 docs/ai-rules/07_GROWTH_METRICS.md） × 100年メンテナンスフリー（コード構成は 01_CORE_RULES §2-1） × 商品インパクト。

## 開いているスレッド（プロジェクトのスレッドに割るならこの単位）

### スレA: PR #101「全体設計 会議バックログ P0–P10＋デザイン名前翻訳プロンプト」
- 状態: **マージ済み（00fe3b5、2026-10-26）・本番反映済み**。以下は当時の記録。
- URL: https://github.com/kimito-link/web-ios-android/pull/101 （base: main / head: claude/charming-knuth-is4kx6 / 13 commits・27 files・+1582/-90）
- 内容: P0 ratchet予算hook／P2 dispatcher不採用＋既存check-hooks-wiredにnpm配線／P3 結末台帳(冪等・fail-open・末尾64KiB走査)／P4 配信HTML宣言検査＋lp/をunlisted宣言／P5 _preamble単一注入／P6 否定形hint-box是正／P7 warn-long-running 1回/セッション／P9 FABLE ハンドオフ契約／P10 JIT三層設計／追加: DESIGN-NAMING-PROMPT.md。
- NEXT_ACTION: ①人がレビュー→マージ ②**PC側で本番反映**: `git checkout claude/charming-knuth-is4kx6 && git pull && npx wrangler login（初回のみ）&& npm run deploy:site`。終わったらクラウドセッションに「done」と伝えれば本番URLのマーカー（_preamble・unlisted・composeCopyText・「じゃないよ」消失）を再取得して確認する。
- 監視: 作成セッションが `subscribe_pr_activity` で #101 を見張り中（CI/レビュー/マージのイベントで起床）。安全網チェックインも armed（約50分→以降4時間間隔・変化無しなら静かに再アーム）。

### スレB: appstore-preview-video スキルの格上げ（マージ済み: #108・490621d）
- 目的: 個人設定 `~/.claude/skills/appstore-preview-video/SKILL.md`（261行・git管理外）を repo の `.claude/skills/` へ格上げし共有化。前例 self-verification と同型（precedence Enterprise>Personal>Project ＝ **両方に置く・personalは消さない**）。
- 確定済みの手順（再設計しない）: ①repo に `.claude/skills/appstore-preview-video/SKILL.md` を作成（personal版の内容そのまま）②`_docs/instruments/check-drift.mjs` の PAIRS に self-verification(L660-663)と同型エントリ追加（canonical=repo側・copies=homedir側）③`node _docs/instruments/check-drift.mjs` で登録確認 → commit/push（同ブランチ＝PR #101 に乗る）。
- **BLOCKER**: 261行の SKILL.md 本文がクラウドに無い（`find /` で不在を確認済み・PC固有）。**ユーザーが本文をペースト/添付したら即実行**。でっち上げはしない。

### スレC: 人の手を使わない全体設計（2026-10-28）
- 本人指示「全体設計として人間の手は使わない設計で」。正本 `docs/ai-rules/08_NO_HUMAN_HANDS.md`＋CLAUDE.md 冒頭★★★＋設計決定書「人の手を使わない」節。
- 状態: **マージ済み（#118・2c6cbd3、2026-10-28）・本番反映済み**。以後、人に渡すスクリプトはひな型 `templates/hands-free-runner/` から作る。

### スレD: Fable 5.2 で全体設計を見直す（2026-11-10）
- 結果の正本: [`_docs/DESIGN-fable-5-2-review-2026-11-10.md`](_docs/DESIGN-fable-5-2-review-2026-11-10.md)。
- 状態: 下書きPR（ブランチ claude/project-thread-hjnnu3）。参照切れ・古い数字の修正と、Fable 5.1→5.2 の書き換えまで。
- 承認の表は 2026-11-10 にりんくのOKで核へ入れた。NEXT_ACTION: PR のマージ（りんくのOK）。核の経緯を外へ移す作業は別PRで分けて行う。
- 2026-11-16: §4 の 1〜4 を反映（1=#137 で経緯移設済み、2=委譲の目安を核5番と MULTI-BRAIN-HOWTO §1b へ、3=0〜3番を短縮、4=`templates/hooks-relay/` に relay とインストーラ）。ブランチ claude/project-thread-vhchvh。

### スレE: AIの修正で他の機能を壊さない仕組み（2026-11-14）
- 本人指示「これがおこらないようにして」「サイト全体で」（AIにバグを直させたらログイン・検索・設定が消えた、という話を受けて）。
- 正本 `docs/ai-rules/11_NO_REGRESSION.md`＋CLAUDE.md 冒頭★★。判定 `templates/diagnostics/check-unrequested-removal.mjs`（消えたボタン・リンク・関数・テスト・ファイル・大きな削除を拾い、`消してよい: 名前（理由）` の無いものを赤）と `check-features-alive.mjs`（`features.json` の機能一覧）。
- 止める場所: hook `guard-unrequested-removal.mjs`（commit・push・PR作成の前に拒否）／CI `no-regression.yml`（PR・週1で本番 smoke）／配布用 `templates/workflows/no-regression.yml`（判定は web-ios-android から毎回取る）。
- NEXT_ACTION: ①PC とクラウドの `~/.claude/settings.json` へ hook を配線（全リポで効かせる）②各サービスのリポへ `features.json` と workflow を入れる。

### スレF: Issue #13/#14 AIトリアージ共有モジュールの新設と PAIRS 登録（2026-11-18）
- 設計の正本: [`_docs/DESIGN-ai-triage-shared-module-2026-09-08.md`](_docs/DESIGN-ai-triage-shared-module-2026-09-08.md) / [`_docs/IMPLEMENTATION-HANDOFF-ai-triage-shared-module-2026-09-08.md`](_docs/IMPLEMENTATION-HANDOFF-ai-triage-shared-module-2026-09-08.md)（C-1・C-2節）。
- 状態: **本リポ側の正本作成・単体テスト・PAIRS登録まで完了（ブランチ `agy/ai-triage-shared` で commit 済み・push 待ち）**。
- FILES_CHANGED（本スレッド分）:
  - `templates/shared/ai-triage/json-repair.mjs`（新設: `henshin-hisho/backend/src/triage.js` から7関数を外部依存ゼロの純粋関数として抽出）
  - `templates/shared/ai-triage/draft-tone.mjs`（新設: `henshin-hisho/backend/src/draft-gen.js` から `DRAFT_TONE_INSTRUCTIONS` と `pickTone` を抽出）
  - `templates/shared/ai-triage/ai-triage.test.mjs`（新設: 8項目の単体テスト＋外部依存ゼロ契約の検証）
  - `_docs/instruments/check-drift.mjs`（PAIRS に `json-repair.mjs`・`draft-tone.mjs` の2組を `copies: []` で登録）
  - `package.json`（`ai-triage:selftest` を追加）
  - `.decision-receipts.json`（`ESTABLISH_REHOME` を記録）
- PAIRS の `copies` を空配列（`copies: []`）にした理由（Issue #14 の指示どおり）:
  - `henshin-hisho/backend/src/` は現在フラットな構成で `shared/` サブディレクトリが未作成（置き場所が `backend/src/shared/` か `backend/src/` 直下か未確定・未配布）。`gmail-secretary-extension/sw/features/gmail-inbox/` 側も同様に未配布。
  - 実ファイルが配布される前に `copies` へパスを書くと `check-drift.mjs` が `inconclusive`（比較できたコピーが0本）になるため、今の時点では正本の存在確認と `check-drift-coverage.mjs` の監視対象名供給として `copies: []` で登録した。
- TESTS_RUN / TEST_RESULT（本スレッド分）:
  - `node --test templates/shared/ai-triage/ai-triage.test.mjs` → 8 tests pass (0 fail)
  - `node _docs/instruments/check-drift.mjs` → 新規追加した2組（`AIトリアージ共有: JSON修復（json-repair）` / `AIトリアージ共有: 返信下書きトーン定義（draft-tone）`）ともに `✅ pass`（`{"正本":1,"コピー":0}`）
  - `node _docs/instruments/check-drift-coverage.mjs` → `✅ pass`（`{"走査":331,"登録済み":57,"未登録":0,"除外":274}`）
  - `node templates/scripts/check-decision-receipt.mjs` → `✅ 合格 (根拠あり 3件)`
  - `node templates/diagnostics/check-file-header-comment.mjs` → `OK（新規の検査対象 2 件・先頭コメント不足 0 件）`
  - `node templates/diagnostics/check-unrequested-removal.mjs .` / `node templates/diagnostics/check-features-alive.mjs .` → ともに `✅`
- REMAINING_RISKS（本スレッド分）:
  - `henshin-hisho` と `gmail-secretary-extension` への実ファイル配布（C-3）および各リポの `triage.js`・`draft-gen.js` の `import` 書き換え（C-4）はまだ行っていない（今回のスコープは `henshin-hisho` 側を読むだけ・変更しない指示）。
- NEXT_ACTION（本スレッド分）:
  1. Claude Code がブランチ `agy/ai-triage-shared` の差分を検品し、push・PR作成・マージを行う。
  2. `henshin-hisho` と `gmail-secretary-extension` 側で配置先パス（例: `backend/src/shared/` 等）を確定して `rollout-workflow.mjs` で配布し、`triage.js` / `draft-gen.js` を `import` に置き換えたうえで、`check-drift.mjs` の `PAIRS` の `copies` に実在パスを追記する。

### 据え置き（意図的・順序原則。蒸し返さない）
- P1 バッチ2(これ以上): 2026-11-10 に「経緯の移設」を実施（核 396 → 320 行・上限 450。規範は核に残し、経緯の原文は `_docs/DESIGN-claude-md-decay-2026-09-24.md`「移設（2026-11-10）」へ）。
- P8（commit-verification を block 昇格）: P3 台帳に deny 実データ0件＝FP率が出ないため、データが溜まるまで保留。

## FILES_CHANGED（PR #101・主なもの）
`.claude/hooks/`（check-claude-md-budget-ratchet / guard-external-actions / require-claude-md-read / check-ask-preceded-by-research / warn-long-running-session ＋ lib/outcome-ledger-core・record-outcome と各 .test.mjs）／`scripts/verify-served-html-declared.mjs`／`.served-html-baseline.json`／`site/`（index.html・scripts/ai-box.js・assets/data/ai-instructions.json・sitemap/sitemap-manifest.json）／`docs/ai-workflows/`（FABLE-3STEP-HOWTO・DESIGN-NAMING-PROMPT）／`_docs/DESIGN-overall-design-council-2026-10-21.md`・`DESIGN-jit-injection-three-tier-2026-10-21.md`／`CLAUDE.md`（核 431→370）・`package.json`。

## CHANGES（一言）
会議の裁定を P0–P10 で実装（新基盤を増やさず既存hook/検査/HOWTOを正しい順で接続）＋デザイン名前翻訳プロンプト正本化。100年設計の自己監査で P3 の無限肥大リスクを末尾走査で根治。

## TESTS_RUN / TEST_RESULT
`npx vitest run .claude/hooks/ site/scripts/`＝緑／各 `--selftest`（served-declared・hooks-wired 等）＝OK／`check-claude-md-budget.mjs`＝核370/450 OK／CI(verify.yml: `npm run verify`)＝**success**。★既知の pre-existing（本件無関係・このcloneの生成物欠落）: `templates/expo-native/asset-name-collision.test.ts`(assets未生成)・`verify-internal-links` の `/hub/status/`。CI(verify.yml)はvitestを走らせないのでCIは緑。

## REMAINING_RISKS
- 本番反映(deploy)未実施＝公開サイトは旧版のまま（PC側 deploy 必須）。
- スレB は本文待ちで未着手。
- P3 の FP率データはこれから蓄積（P8 はそれ待ち）。

## 継続の作法（新スレッドが最初に読むもの）
1. この `handoff.md`。
2. `_docs/DESIGN-overall-design-council-2026-10-21.md`（各項目 ✅/⏸ と根拠＝status正本）。
3. 並列で動くなら `.agent/coord.md`（ロック）。commit/push 前に必ず読む。
4. 外向き操作(push/merge/deploy)の前は guard-external-actions hook の条件（CLAUDE.md全文Read・coord接触・PRチェック緑）を満たす。
