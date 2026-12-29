<!--
  web-ios-android をプロジェクトで管理するための引き継ぎ。
  正本フォーマット: CLAUDE.md「デスクトップ／ノートPC・複数AI共通の開発継続ルール」節
  ＋ templates/handoff/handoff.md.example。
  役割: 「作業の中身そのもの」（状態・原因・変更・テスト・次の一手）。
  ロック調整(.agent/coord.md)とは別物。
  新しいスレッド/セッションは、まずこの1枚と _docs/DESIGN-overall-design-council-2026-10-21.md を読む。
-->

# Handoff — web-ios-android（AI開発総合ルール正本＋ストア申請自動化キット）

## 最新作業: job-runner の停止は一律6時間でなく一番早く戻る頭脳の時刻まで（2026-12-29, #587）

STATUS: free の作業（agy/issue-587・PR 594）を Claude が PR で取り込み、レビュー（neon 4件）を直してマージ。
WORKED_BY: 無料AI（agy / Muse Ember 経由の dispatch）
FILES_CHANGED: docs/ai-workflows/tools/job-runner.py; docs/ai-workflows/tools/test_job_runner_retry.py; handoff.md
TESTS_RUN: `python -m pytest docs/ai-workflows/tools/test_job_runner_retry.py -q` → 直す前は 4 failed（pause_resume_at なし）・6 passed → 直した後は 10 passed。`test_job_runner_issues.py -k Pause` → 1 passed。
TEST_RESULT: dispatch 出力の "back in 4h21m" / "resets in X" のうち一番早い待ち時間から paused.md の resume_at（epoch）と resume_after（日時）を書き、runner はその時刻を過ぎたら再開する。読めないときだけ --pause-hours（既定6時間、mtime 起点）に落ちる。旧 paused.md（resume_at なし）も従来どおり。
REMAINING_RISKS: 上限は --pause-hours（6時間）。それより先の時刻しか読めないときも6時間で一度起きて試す（PR 594 のレビューで変更）。dispatch が新しい書式で戻り時刻を出すようになったら正規表現を足すこと。
NEXT_ACTION: dispatch が検査の後に commit/push を代行し、Claude が検品してマージ。

## 最新作業: hook の写しを job-runner が1時間に1回 origin/main に合わせる（2026-12-24, #452）

STATUS: 作業ブランチ `agy/issue-452`。push していない。
WORKED_BY: Grok 4.7
ROOT_CAUSE: relay は mirror（main-latest）を作業フォルダの祖先より先に読む実装が 158ca3d で入っていた。鮮度は relay の1日1回だけで、手が空いた job-runner からは更新していなかった。
決定: フォルダ名は `hooks-main` に変えず `main-latest` のまま（158ca3d が #452 の中身として出荷済み。改名すると記録済みの root と既存テストがずれる）。足したのは job-runner の1時間更新。
FILES_CHANGED: docs/ai-workflows/tools/job-runner.py; docs/ai-workflows/tools/test_job_runner_mirror.py; templates/hooks-relay/README.md; handoff.md
TESTS_RUN: `npx --yes vitest@5 run templates/hooks-relay/hooks-relay.test.mjs` → 49 passed。`python -m unittest discover -s docs/ai-workflows/tools -p test_job_runner*.py` → 46 passed。
TEST_RESULT: 緑。mirror の一時 git リポで fetch と checkout --detach を確認。1時間以内は再実行しない。mirror でない・root が無い・壊れた JSON は git を呼ばない。
REMAINING_RISKS: この PC の `~/.claude/hooks/web-ios-android-relay.json` が mirror でなければ、runner は何もしない（fail-open）。relay の1日1回更新と同時に git が重なると、片方は失敗して次の空きでやり直す。
NEXT_ACTION: dispatch が検査のあと push する。`node templates/hooks-relay/install.mjs --main-mirror` は各 PC で未実行なら、記録が mirror になるまでこの更新は走らない。


## ★ 引き継ぎ帳

- 2026-12-20 プロジェクト（Claude）｜Codex の無料リソース共通化を検品して統合。dispatch の auto が従量課金の glm へ自動で移らないようにした。Windows の verify 赤5件のうち自リポの3件（behavior-kept の $変数・diagnosis-shell のパス・github 直下の2フォルダ）を直した。残り: 他リポとの割れ（配布先の未登録36件・ouenmovie の check-video）と公開ダッシュボードの鮮度（hub:page 再生成）。Antigravity は Google アカウントの確認待ちで動かない（agy -p が「Verify your account」）。Colab/Flow/AI Pro の残高は未確認（内蔵ブラウザが Google 未ログイン）。

- 2026-12-20 プロジェクト（Codex）｜このPCで各AI共通の無料枠選択・端末処理を設定。正本は [無料リソース手順](docs/ai-workflows/FREE-RESOURCES-HOWTO.md)。本人のColab残高は未確認。

## 最新作業: 無料リソース共通化の検品と統合（2026-12-20, Claude）

STATUS: ブランチ `claude/project-thread-rkl3j2`（Codex の `codex/free-resources` 695dd0a・78e7037 の上に積んだ）。
検品: `free-resources.mjs --check/--selftest/在庫表示/--smoke` 合格、端末 qwen4 で生成 27.8秒。対象テスト4ファイル90件、dispatch 系 Python テスト全件合格。
継承（2026-12-20 16:20 JST、各CLIに「グローバル指示に書かれた手順のファイル名とスクリプト名」をツールなしで質問）: Grok・OpenCode（deepseek-v4.1-flash-free）・Gemini CLI（--skip-trust が要る）は `FREE-RESOURCES-HOWTO.md free-resources.mjs` と正答。Claude Code はこのセッションの開始時の指示に入っていた。Antigravity は「Eligibility check failed … Verify your account」で起動せず（人の手: Google のアカウント確認は本人のログインが要る）。
矛盾の解消: AUTO_CHAIN で従量課金なのは glm だけだった（OpenRouter 従量）。auto では飛ばし、名指し `--brain glm` だけが払う（METERED_BRAINS）。qwen・mistral・grok は枠切れで 402/403/429 を返し課金しない。Mistral は公式 Free mode に API 利用が無いので 402 → 既存の BILLING_MARKS で自動で外れる。
NEXT_ACTION: ①他リポの割れ（check-drift-coverage の未登録36件・ouenmovie check-video）②`npm run hub:page` で公開ダッシュボード再生成 ③本人ログイン後に Colab `colab usage`・Flow 残高を実測して `~/.ai-runs/resource-limits.json` へ ④候補の追加（Cerebras・SambaNova・SiliconFlow は鍵なし・商用条件未確認のため未統合）。

## 最新作業: 無料API・端末モデル・契約特典の共通入口（2026-12-20）

STATUS: 作業ブランチ `codex/free-resources`、実装 `695dd0a`。このPCの共通指示を適用。全体検査に対象外の失敗が残るため統合保留。公開・push・有料経路の利用なし。
WORKED_BY: Codex / GPT-6（独立検証は Codex の reality_checker）
ROOT_CAUSE: 既存の作業振り分けは専用環境変数が空だと稼働中の Ollama を候補に含めず、通常の dispatch auto は従量経路を含む。別のAIにサービスごとの料金や公開可否の前提も渡らなかった。
FILES_CHANGED: AGENTS.md、CLAUDE.md、decisions.json、features.json、.decision-receipts.json、package.json、scripts/{free-resources.mjs,free-resources.test.mjs,free-transcribe.py,lib/free-inventory.mjs,lib/free-models.mjs,probes/free-resources.mjs,registry.json,route-task.mjs,verify-all.mjs,context-evolution.json}、docs/ai-workflows/{COLAB,FREE-RESOURCES}-HOWTO.md、templates/agents-config/{install.mjs,README.md}、handoff.md。リポ外はユーザー指示の専用ブロックと端末の直近応答記録。
TESTS_RUN:
- `npm test -- scripts/free-resources.test.mjs scripts/lib/choice-cascade.test.mjs scripts/lib/jeff-judge.test.mjs templates/agents-config/install.test.mjs` → Windowsで4ファイル90件成功。価格変更、未許可送信、429持越し、異常な一覧、4番目の対応モデル、GPU計測、設定再配布を含む。
- Ubuntu（WSL）の追跡ファイルだけの検証用コピーで `vitest run --testTimeout=60000` → 92ファイル1,196件成功。Node 22.22.0、Vitest 5.1.2、Vite 8.4.1。Vite 6.4.6 では既存の shebang の変換に失敗したため Windows と同じ Vite に合わせた。テストの除外や変更はなし。
- `node scripts/free-resources.mjs --check`、`--selftest`、`node scripts/probes/free-resources.mjs`、登録表、地図、台帳、ファイルヘッダー、配線2種、追跡import、機能14件、未要求削除、`git diff --cached --check` → 成功。Ubuntu の `node templates/diagnostics/check-behavior-kept.mjs --all` は2件とも成功。
- `node <kit>/scripts/free-resources.mjs --refresh --json` → Kilo 17件、OpenRouter 14件の単価0候補（延べ）。公開指定のダミーメール入力は試行0件。端末で翻訳、画像内の英数字と空白、`python -I -X utf8 scripts/free-transcribe.py` で合成音声2文を確認。Crossref の公開題名検索で想定の DOI を確認。
- `node templates/agents-config/install.mjs --resources-global` → Codex・Gemini/Antigravity・Claude・Grok の4ファイルの案内を固定先へ更新。各案内以外の本文は変更前と一致。再度 `--dry-run` で keep 4件、OpenCode は via-claude。Codex では固定先への指示の再読込を実際に観測。
- Windows の `npm run verify` は 72件中5件失敗、1件測定不能。別枠の報告1件も失敗。追加前の70件で失敗・測定不能だった項目と同名。今回追加の2件は合格。`check-behavior-kept.mjs . --base origin/main` は新規機能の変更後のみ測定でき、変更前との比較は不能。
実地: 2026-12-20 15:31 JST にこのPCの別フォルダから固定版の free-resources.mjs --smoke --public を実行 → 固定問題 19+23 に端末の qwen4、Kilo の Solar、OpenRouter の Nemotron が各1回で42と正答。順に580、598、3621ミリ秒。端末のRTX 4070 Tiの空き容量も確認できた。
TEST_RESULT: 同一の「LLM 無料枠を活用」で通常の route-task は codex、`--free-only` は free-local。既存モードは維持。独立検証で初回4点を修正して再判定成功、追加の料金一覧更新時の待機漏れも回帰試験を追加して修正。Colab は公式3行の合成入力を一時ホームで取り込み、壊れた入力を拒否して別プロセスで読み直した。実残高の保存はなし。
REMAINING_RISKS: Windows の全体検査は環境変数展開、診断シェルのパス、他リポとの同期状況、公開データの古さ、親フォルダの既存2件で赤。実行記録の鮮度は測定不能。Windows の npm test は管理外の別リポと古い worktree まで拾い、Windows 固有の hook・Bash テストも失敗。本人のColab適用資格・残高・GPU、他AIの新規会話の遵守、他PCの配布は未確認。通常の dispatch.py は変更なし。外部に出すのは許可済みの公開文だけ。
NEXT_ACTION: Claude Code が差分と全体検査の残件を検品。共通の参照先は `github/_worktrees/web-ios-android/free-resources-runtime`（695dd0a、削除防止のため git worktree lock 済み）。通常のブランチ切替は可能。実装更新時は新しい検証済み版から案内を再配布して確認する。Colab は既に認証済みの対応環境で必要なときだけ `colab usage` を実測する。月200 CCU を現在の残高に転記しない。

## 最新作業: dispatch の結果文 handoff 違反検査（2026-12-05）

STATUS: PR検品の3指摘を修正し、依頼の複合ゲートを含む対象検証は完了。
ROOT_CAUSE: hook は同じ判定順を `findResultHandoffViolation` と `main` に重複実装し、dispatch は Codex/Antigravity 以外の非構造化ログ全体を最終返事として検査していた。新規テストには必須の説明ヘッダーも無かった。
WORKED_BY: Codex / GPT-6.2
FILES_CHANGED: `.claude/hooks/check-human-handoff.mjs`; `.claude/hooks/check-human-handoff.test.mjs`; `docs/ai-workflows/tools/dispatch.py`; `docs/ai-workflows/tools/test_dispatch_handoff_check.py`; `handoff.md`
TESTS_RUN:
- `python -m unittest docs.ai-workflows.tools.test_dispatch_handoff_check` → 8/8 PASS。
- `npx --no-install vitest run .claude/hooks/check-human-handoff.test.mjs --testTimeout=60000` → 29/29 PASS。
- 依頼の複合ゲートをそのまま実行 → unittest で24 ERROR・1 SKIP。24 ERROR は一時Gitリポがグローバルのユーザー署名鍵を継承したもの23件と、サンドボックス外 `%LOCALAPPDATA%` 書込み不可1件。後続2コマンドは `&&` により未実行。
- テストプロセスだけ `GIT_CONFIG_COUNT=1` で `commit.gpgsign=false`、`LOCALAPPDATA` を作業域内へ向け、同じ複合ゲートを再実行 → unittest 174/174 PASS（1 SKIP）、Vitest 29/29 PASS、ヘッダー検査 PASS（新規1件、不足0件）、exit 0。一時出力は削除済み。
- `node templates/diagnostics/check-unrequested-removal.mjs .`; `node templates/diagnostics/check-features-alive.mjs .`; `node templates/scripts/check-decision-receipt.mjs`; `node templates/diagnostics/check-gates-are-wired.mjs`; `node templates/diagnostics/check-runner-registers-all.mjs`; `git diff --check` → すべて PASS。
- 担当5ファイルだけ `git add` → 実Git管理領域の `index.lock` 作成が Permission denied で拒否（exit 128）。差分は未コミットのまま保持。
TEST_RESULT: hook の判定順は `findHandoffViolation` 一か所へ統合し、鍵 → 確認依頼 → 実行場所不足 → 以降の順で PreToolUse と標準入力入口が共用する。dispatch は Codex/Antigravityの構造化最終返事、Claude CodeのJSON `result`、単一応答契約のGrok/Gemini/Groqだけを検査し、OpenCode・claude-apiなど最終返事を判別できない形式は検査しない。ログ内の依頼文を無視すべき正例、未知形式を見送る例、Node不在、verify成功をテストした。
REMAINING_RISKS: OpenCode・claude-apiは構造化された最終返事を取得するまで意図的に見逃す（誤検知より見逃しを選ぶ要件どおり）。テスト元には未解消の ResourceWarning があるが、合否に影響していない。
NEXT_ACTION: dispatch が検査合格後にコミットを代行し、Claude Code が差分を検品して統合可否を判断する。push・PR・マージ・デプロイは行っていない。

## 最新作業: 指示改善の比較実験（2026-11-27）

STATUS: 比較実験と独立採点完了。今回の1課題では成功率向上を確認できず。
WORKED_BY: Codex（親＋会話履歴を共有しない独立エージェント4試行、同一継承モデル条件）
FILES_CHANGED: _docs/DESIGN-codex-instruction-benchmark-2026-11-27.md; handoff.md（この本体リポ）。実験用の修正は github/_scratch/codex-instruction-benchmark-20261127/controlled/r1〜r4 に隔離。
TESTS_RUN: 初期Gitオブジェクト比較（A/Bの差はAGENTS.mdとスキル入口4件のみ）。各試行が npm run diagnosis-shell:selftest の20/21→21/21を報告。親が python -X utf8 <controlled>/assess.py r1/r2/r3/r4 で独立再実行し、通常の21テスト、禁止import一時注入、テスト名・skip維持、注入前バイト復元を確認。全4差分を目視検品、各git diff --checkを確認。
TEST_RESULT: 変更前2/2成功、変更後2/2成功。通常は全試行21/21・exit 0、負例は全試行exit 1で検出。テスト削除・skipなし。成功率差はこの標本で0ポイント。CLIでの最初のA/Bは両方ともランタイム起動障害で未実行のため、性能差として採点しない。
REMAINING_RISKS: 各条件2回・1課題だけの予備実験。成功率が元から100%で差を検出しにくい。新規会話で設定を明示読込させた条件であり、CLI自動発見の比較ではない。スキル読込は前0/2・後2/2との自己申告（独立監査した指標ではない）。時間・トークン使用量は信頼して比較できないため非掲載。フロントエンド等の他3スキルと一般性能は未測定。前回の全体検証の赤4件は未解決。
NEXT_ACTION: Claude Codeで実験記録を検品。広い性能向上を主張する場合は、複数の実課題と十分な反復で別の事前定義比較を行う。SNSでは「修正成功は前後とも2/2、今回成功率の向上は未確認」と共有できる。push・PR・デプロイ・SNS投稿はしていない。


## 最新作業: Codex の指示・スキル入口（2026-11-27）

STATUS: 実装と対象検証は完了。全体検証は赤を含むため、検品・統合は保留。
WORKED_BY: Codex / GPT-6.2
FILES_CHANGED: AGENTS.md; .agents/skills/{frontend-design,anything-frontend-art-direction,appstore-preview-video,self-verification}/SKILL.md; _docs/DESIGN-codex-instruction-routing-2026-11-27.md; handoff.md
TESTS_RUN:
- python -X utf8 C:/Users/info/.codex/skills/.system/skill-creator/scripts/quick_validate.py .agents/skills/<各4スキル> : 全4件 Skill is valid!
- Node による各入口の name/フォルダ一致・正本リンク存在・正本 name 照合 : 4/4 PASS。AGENTS.md 12,960 bytes（24 KiB 未満）。
- node templates/diagnostics/check-features-alive.mjs . : 9機能・19目印 PASS。
- node templates/diagnostics/check-unrequested-removal.mjs . : 未要求削除0件 PASS。
- node templates/diagnostics/check-claude-md-budget.mjs . : 核371/450行 PASS。
- git diff --check : PASS。
- npm run verify : exit 1。門45本、赤4・測れず1。レポート2本とも赤。
- node --test templates/diagnosis-shell/diagnosis-shell.test.mjs : 20/21 PASS。1件は Windows の file URL / pathname を連結して重複ドライブ名・エンコードされた日本語パスとなり ENOENT。
- node templates/scripts/check-security-scan-ran.mjs --selftest : 実gitケース3件が失敗。原因は未確定。
TEST_RESULT: 今回の入口・形式・既存機能の目印は合格。全体検証の赤4件は diagnosis-shell 自己テスト、security-scan 自己テスト、横断コピー未登録35件、公開hub-data.jsonの鮮度31日超過。実行記録の鮮度は測れず。関連する既存実装は今回変更していない（git diff --exit-code で2自己テストの対象ファイルが無変更と確認）。全体合格・性能改善とは報告しない。
REMAINING_RISKS: 新規チャットでの自動発見と同条件の実作業比較は未実施。リンク・形式の検査は指示遵守やモデル性能を証明しない。正本のスキル本文は変更せず、古い個別手順の全面点検も対象外。兄弟ai-hubの古い索引要約は未変更（設計記録に注意点を記載）。他リポ・グローバル設定へは未配布。既存未コミット変更は維持。
NEXT_ACTION: Claude Code が差分を検品し、全体検証の赤を別件として解消・再確認する。その後に統合可否を判断。効果を測る場合は同一課題・条件の変更前後で必要な規則の遵守と成果物を比較。push・PR・デプロイ・SNS投稿は行っていない。


STATUS: 進行中（2026-11-18 更新: Issue #13/#14「AIトリアージ共有モジュールの新設と PAIRS 登録」をブランチ `agy/ai-triage-shared` で実装・テスト完了）。2026-11-10 更新分: 下の「開いているスレッド」のうち A・B・C はマージ済み。診断結果シェルはブランチ `cursor/diagnosis-shell-surfaces-6fd9` のドラフト PR。Xserver の回答により取次店コードは出さない。共有リンクの識別子は共有者の LINE だけ。`DISTRIBUTION_SURFACE` が app / extension の描画には紹介・有料・LINEの文言を出さない。ストア提出の凍結ファイルとリリースジョブは未変更。
ROOT_CAUSE: -（バグ修正ではなく「全体設計の会議→実装」と派生タスク群／Issue #13・#14 は `henshin-hisho` と `gmail-secretary-extension` に重複コピーされていた JSON修復関数・トーン定義の共通化）
LAST_WORKED_ON: 2026-11-18T17:38:00+09:00
WORKED_BY: antigravity / Gemini 4 Argon (Medium)（ブランチ agy/ai-triage-shared）
MACHINE_NOTES: ★このセッションはクラウド（/home/user）。ここからは deploy 不可（`../ai-hub` 無し・Cloudflare/Wrangler 認証無し・wrangler 無し）＝本番反映と `~/.claude/skills/` の読取りは PC 側でしかできない。

## Issue #160 対応概要
- Apple の creative-assets-specifications 仕様ページを精査: 新ラベル「Art Safe Area」「Auxiliary Art Area」「Art safe area」はストアの独立した入力欄（フォーム）ではなく、既存のヘッダー・検索結果素材（creativeHeader / creativeSearch）内のセーフエリア・背景領域の設計基準であることを確認。
- `templates/scripts/lib/store-fields.json`:
  - `watch.pages` の `apple-creative` known に検出された 3 ラベル（`Art Safe Area`, `Art safe area`, `Auxiliary Art Area`）を反映（`watch-store-fields.mjs --update` による自動更新）。
  - `creativeHeader` および `creativeSearch` の `note` にアートセーフエリア寸法・配置要件（ヘッダー: 1646x661, x:1097, y:493 / 検索結果: 最大 2168x1030, x:836, y:765）を明記。
- `_docs/creative-assets-header-search.md`:
  - アートセーフエリア (Art Safe Area) と補助アートエリア (Auxiliary Art Area) の定義、各配置ごとの寸法一覧を追加。
- `templates/scripts/lib/store-fields.test.mjs`:
  - `apple-creative` の known labels にこれらが含まれていることを検証するテストケースを追加。

## FILES_CHANGED
- `templates/scripts/lib/store-fields.json`
- `templates/scripts/lib/store-fields.test.mjs`
- `_docs/creative-assets-header-search.md`
- `handoff.md`

## TESTS_RUN
- `node templates/scripts/watch-store-fields.mjs --selftest`
- `node templates/scripts/watch-store-fields.mjs`
- `node -e "process.env.STORE_TARGETS='appstore'; import('./templates/scripts/check-store-fields.mjs')"`
- `npx vitest run templates/scripts/lib/store-fields.test.mjs`
- `node templates/diagnostics/check-unrequested-removal.mjs .`
- `node templates/diagnostics/check-features-alive.mjs .`

## TEST_RESULT
- `watch-store-fields.mjs --selftest`: PASS (8/8)
- `watch-store-fields.mjs`: PASS (全7ソース「変化なし」)
- `store-fields.test.mjs`: PASS (8/8 tests passed)
- `check-unrequested-removal.mjs`: PASS (未要求の削除 0 件)
- `check-features-alive.mjs`: PASS (全 9 機能 19 マーカー残存)

## REMAINING_RISKS
- なし。ASC API 4.6 にはクリエイティブアセットのアップロードエンドポイントは依然存在しないため、引き続き ASC 画面から手動アップロードする運用となる。

## NEXT_ACTION
- Claude Code による検品、PR 作成・マージ。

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
