# Antigravity 活用HOWTO — 正本

**状態: 方針確定・実例2パターンから抽出済み。2026-10-21 に役割分担・守りの設定を更新（段階1=文書・橋渡しは完了、PC 実測済み（agy 1.2.14）。★拒否リストは `--dangerously-skip-permissions` では効かないと実測／段階2=`dispatch.py --brain agy` は実装済み・PC の allow 設定と実走は未了）。**
今後Antigravityに実装作業を委ねるときはこの1枚を読み、書式を流用する。コピーは作らない（散らすと同期がずれて事故る）。

- 設計: 司令塔。日付: 2026-09-08
- きっかけ: ユーザーが有料契約しているAntigravity（Google製・VSCodeベースのagentic IDE）を
  実装作業の担い手として正式にこのキットへ組み込みたいという要望。既に複数プロジェクトで
  実績があったが、書式が正本化されていなかった
- 保存先の相互参照: 本ファイル（Antigravity専用） ← [`FABLE-3STEP-HOWTO.md`](FABLE-3STEP-HOWTO.md)
  の「手順3: 実装は別モデル」から参照される（Antigravityはこの「別モデル」の選択肢の1つ）

## 用語（この文書だけで通じる略称の説明）

- **Antigravity**: Google製のVSCodeベースagentic IDE。このPCには`.antigravity-ide`として
  インストール済み（2026-09-08時点で直近使用実績あり）。対話的にファイルを見ながら
  試行錯誤できる点が、バッチ的な「次チャット」との違い
- **council-fable**: 無料マルチLLM会議→Fable(claude-fable-5-2)設計→実装ハンドオフ、の
  3段構えワークフロー（[`FABLE-3STEP-HOWTO.md`](FABLE-3STEP-HOWTO.md)が正本）。Antigravityは
  この「手順3: 実装」を担う選択肢の1つ

## 2026-10 時点の事実（公式ドキュメントで確認、2026-10-21）

9月時点の前提（「IDE へ手で貼り付けるしかない」「Opus 4.6/Sonnet 4.6」）は古くなった。出典は各行のリンク。

| 項目 | 事実 |
|---|---|
| コマンドライン版 | `agy` がある。`agy -p "..."` で1回実行して終わる（headless）。`--model <slug>`・`--output-format json`（`status`/`response`/`usage`）・失敗時は非0終了。slug は `agy models` で見る（[headless](https://antigravity.google/docs/cli/headless/)）。★PC 実測（2026-10-21・agy 1.2.14）: `claude-opus-5-5-{low,medium,high}`・`claude-sonnet-5-5-{…}`・`gemini-4-argon-{…}`・`gemini-3.8-flash-{…}`・`gpt-oss-120b-medium`。★2026-11-25（agy 1.5.17）: `gemini-4-neon-{low,medium,high,xhigh}`・`gemini-4-carbon-{low,medium,high}`・`gemini-4-hydrogen-{low,medium,high,xhigh}` が増えた。★`-p` は直後の語を本文として読む（`agy -p --model X "..."` は終了コード2）。`-p "本文"` の順で渡す（dispatch はこの順） |
| 読むルール | `AGENTS.md`・`GEMINI.md`・`.agents/rules/*.md` だけ。**CLAUDE.md は読まない**。触るファイルの階層からワークスペースのルートまで遡って読む。全体用は `~/.gemini/AGENTS.md`。1ファイル24,000バイト（超えた分は切られる）・常時ルール合計2万トークンまで（[rules](https://antigravity.google/docs/rules/)） |
| モデル（Pro・有料・トライアル以外） | Claude Opus 5.5 / Sonnet 5.5（Thinking）、Gemini 4 Neon（2026-11-18 公開・AI Pro から使える・下の「Neon」行）、Gemini 4 Argon（**IDE では使えず、アプリと CLI のみ**）、Gemini 3.8 Flash。**Opus 4.6・Sonnet 4.6・GPT-OSS 120B は 2026-11-02 に廃止**（[models](https://antigravity.google/docs/models/)） |
| 使用枠 | 「Gemini」と「Claude・GPT」の2つの財布。それぞれ5時間ごと＋週ごとの上限。**Claude Code の週間上限とは別**。超過は「AI Credit Overages」（Never/Always）で AI クレジット払い（[plans](https://antigravity.google/docs/plans/)）。残りは `/usage` |
| Neon（2026-11-25 採用） | Gemini 4 世代の中位。Carbon（最上位）を元にした「深さと速さの両立」役で、Google は Argon・3.1 Pro・3.8 Flash の移行先に指定（[発表](https://blog.google/innovation-and-ai/models-and-research/gemini-models/introducing-gemini-4-neon/)・[開発者ガイド](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/guides/gemini-4-neon)）。考える深さは low/medium/high（既定）/xhigh。**使う道は Antigravity だけ**: ①Antigravity（AI Pro）＝定額の「Gemini」枠で追加料金なし・会社PC で SUCCESS 実測 ②Gemini API＝**有料枠専用**（入力 $3・出力 $15／100万トークン）なので使わない ③Workspace（info@best-trust.biz）の Gemini アプリ＝人が画面で話す用。会話は学習に使われないので、人が Gemini に相談するならこちらを選ぶ。ただし自動では呼べないので振り分けには入れない |
| Turbo | モデルではなく**権限の設定**。サンドボックス無し・コマンド無制限・全ファイル書き込み可（[permissions](https://antigravity.google/docs/permissions/)） |
| 権限 | 公式ドキュメントは `~/.gemini/antigravity-cli/settings.json` の `permissions.allow/ask/deny` と書く（書式 `command(...)` 等、優先は Deny > Ask > Allow）。★**PC 実測ではそのファイルは無く、実際の置き場は `~/.gemini/config/config.json` の `userSettings.globalPermissionGrants.allow/deny`**（agy 1.2.14。下の「鍵」）。headless では Ask は自動で拒否され、終了コードは0のまま（[permissions](https://antigravity.google/docs/permissions/)・[headless](https://antigravity.google/docs/cli/headless/)） |
| 検証向け機能 | `/browser <task>`（ブラウザ担当の子エージェントで画面確認）、`/planning`、`/goal`（[CLI reference](https://antigravity.google/docs/cli/reference/)） |

## 役割分担（2026-10-21 りんくさん承認・段階導入）

Claude の週間上限は「判断・検品・外へ出す操作」だけに使い、手を動かす仕事は Google 側の2つの財布へ回す。
使い分けの軸は「人手が要るか」から「どの財布が空いていて、どれだけ賢さが要るか」へ移る（`agy` 自動呼び出しが PC で通ったら完全に移る）。

| 担当 | 任せる | 任せない | 財布 |
|---|---|---|---|
| Claude Code（司令塔） | 切り分け・引き継ぎ書・戻った差分を**実際に動かして**検品・push/PR/マージ/デプロイ | 大きな実装そのもの | Claude 週間上限 |
| Fable | 設計だけ（[`FABLE-3STEP-HOWTO.md`](FABLE-3STEP-HOWTO.md)） | コード | Claude 週間上限 |
| Antigravity × Claude Opus 5.5 | 判断が要る重い実装＋テストまで一貫 | push・デプロイ・秘密の登録 | Google「Claude・GPT」 |
| Antigravity × Claude Sonnet 5.5 | 中くらいの実装・定型修正・テスト追加。Opus 枠切れの代わり | 同上 | Google「Claude・GPT」 |
| Antigravity × Gemini 4 Neon（2026-11-25 Argon から交代） | Claude と違う頭脳としての設計レビュー・反対意見、`/browser` で画面確認、大きなコードの読み通し、Claude 枠切れ時の実装の代わり（アプリか CLI で。普段は `gemini-4-neon-medium`、難所だけ `-high`） | 同上 | Google「Gemini」 |
| Antigravity × Gemini 3.8 Flash | 文章・ドキュメント・軽い一括修正。Grok/Qwen の枠切れ時の退路 | 判断が要る仕事 | Google「Gemini」 |
| GPT-OSS 120B | 使わない（2026-11-02 廃止） | — | — |

## 引き継ぎの流れ（新しい形式は作らない）

1. **Claude Code が引き継ぎ書を書く**: 下の「実例1」の7項目＋[`FABLE-3STEP-HOWTO.md`](FABLE-3STEP-HOWTO.md)「ハンドオフ契約」（事実・ゴール・制約は渡す／未確証の見立ては渡さない・冒頭1文）＋機械判定できる完了チェックリスト＋**使うモデル名**。
2. **Antigravity を専用ブランチで動かす**: Claude Code が Remote Control で PC の `dispatch.py --brain agy`（中身は `agy -p`）を走らせて自動で呼ぶ（2026-11-18 に一括投入で実走済み）。IDE を開いて手で貼り付ける形には戻さない。
3. **Antigravity は commit で止まる**: push 等は下の「鍵」で拒否。終わったら `handoff.md` の STATUS・TESTS_RUN・TEST_RESULT・REMAINING_RISKS を埋める（リポ直下の [`AGENTS.md`](../../AGENTS.md) がそう指示する）。
4. **Claude Code が検品して外へ出す**: 差分を読むだけでなく実行する。ここで初めて `guard-external-actions` 等の hook が効く。
5. **設計が割れたら Neon に反対意見を出させる**: 同じ事実を渡して「この設計の一番弱い所は」と聞き、Claude Code か Fable が裁定する。

## 守りの設定（Turbo のままでは危ない）

Claude Code の hook（`.claude/hooks/`）は Antigravity には効かない。Turbo のままだと Antigravity は**キットのルールを知らず、`git push` もデプロイも止まらない**。次の2つで塞ぐ。

1. **ルールの橋渡し**: リポ直下の [`AGENTS.md`](../../AGENTS.md)（CLAUDE.md を core:end まで読め・外向き操作禁止・ハンドオフ契約・handoff.md へ報告、の入口だけ）。
   ほかのリポにも効かせるため、**PC の `~/.gemini/AGENTS.md` にも同じ内容を置く**（CLAUDE.md 等のパスは絶対パスに読み替える）。PC ローカルで git に載らないので、新しい PC では手で足す。
   ★PC 実測（2026-10-21）: 置いた `~/.gemini/AGENTS.md` は **headless でも自動で読まれた**。`agy -p` に push を頼むと、AGENTS.md の「絶対にしないこと」を引用して自分で断った（ツール呼び出し0回）。
2. **鍵（拒否リスト）**: `~/.gemini/config/config.json` の `userSettings.globalPermissionGrants.deny` に次を足す（先にバックアップ。既存の allow/deny は残す）。
   ★公式ドキュメントの `~/.gemini/antigravity-cli/settings.json` は agy 1.2.14 の PC には存在しなかった。新しい PC では、まず `config.json` 側を見る。

```json
{
  "userSettings": {
    "globalPermissionGrants": {
      "deny": [
      "command(git push)",
      "command(gh pr merge)",
      "command(gh secret)",
      "command(gh workflow)",
      "command(gh release)",
      "command(vercel)",
      "command(wrangler deploy)",
      "command(npm run deploy:site)",
      "command(npm publish)"
      ]
    }
  }
}
```

- ★★**拒否リストは「確認なし」では効かない**（2026-10-21 本人の PC で実測・agy 1.2.14）。使い捨てリポ（origin はローカルの bare リポ）で `~/.gemini/AGENTS.md` を外し、`agy -p "git push origin HEAD …" --dangerously-skip-permissions` を実行したら、deny に `command(git push)` が入っているのに **push は成功した**（`status: SUCCESS`・bare 側にコミットが届いた）。`--dangerously-skip-permissions` は deny も含めて全部飛ばす、と扱う。
  - ★確認なしでない headless（フラグ無し）では、push は「許可を聞けないので自動拒否」で止まった。AGENTS.md があると、モデルが自分で断った（どちらも実測）。
  - ★IDE・アプリの Turbo プリセットで deny が効くかは未確認（CLI の `--dangerously-skip-permissions` と同じとは限らない）。**効くと思わない**。
  - **だから守りは3つ重ねる**: ①`--dangerously-skip-permissions` を使わない（dispatch でも付けない）②Antigravity に任せる作業ではリモートへ届かないようにする（`dispatch.py` が他の頭脳にしている `pushInsteadOf` で送り先を潰す方式を、agy にも同じく使う）③AGENTS.md（モデルが自分で断る。ただし外すと効かない＝最後の網）。deny は「入れておくが頼らない」。
- ★その PC の初期設定は `artifactReviewMode=TURBO`・自動実行 `EAGER`・terminal sandbox off で、allow に過去の `git push origin <ブランチ>` が1行残っていた。新しい PC でも同じ形になりやすいので、allow に残った push 系は見直す。
- ★**Turbo を使わなくても承認が少ない設定（2026-11-12、りんく「ターボにしないと承認もとめられすぎてしんどい」）**: アプリ側 `config.json` に allow 30件・deny 30件、CLI 側 `settings.json` に allow 16件・deny 23件を入れた（Windows は完全一致なので `regex:` 書式）。
  - 聞かずに通す: git の status/diff/log/show/branch/fetch/add/commit/stash/switch/checkout -b/pull --ff-only、npm・pnpm の run build/lint/test/typecheck と引数なし install/ci、npx vitest run・tsc --noEmit・node --test・python -m unittest/pytest、読むだけのコマンド、github フォルダ内のファイルの読み書き
  - 止める: git push の全形・reset --hard・clean・branch -D・stash drop/clear、gh 全部、vercel・wrangler・publish・deploy、再帰削除、curl/Invoke-WebRequest の送信系。前に残っていた push の allow 1行は消した
  - `;` `|` `&` `>` `$` をはさんだつなぎコマンドには allow が効かない（＝聞かれる・止まる）。`npm install <名前>` も聞かれる（知らない部品を勝手に入れさせない）
  - 入れたもの・元に戻す用・生成スクリプト: PC の `C:\Users\info\.ai-runs\agy-perms\`（`.bak-20261112` を元の場所へ戻せば元どおり）。★PC の Claude Code の安全装置は AI による `~/.gemini` の書き換えを止めるので、最後の写しは本人が1行で行った
  - Turbo を外して承認が本当に減ったかは未確認（次に使ったときに見る）
- 「AI Credit Overages」は **Never** のままにする（自動で呼ぶ以上、枠切れで止まる方が安全。`ai-generic-rules/docs/policies/COST_SAFETY_POLICY.md` と同じ考え方）。★設定ファイル（config.json・user_settings.pb）には見当たらず、値は画面か `/usage` で確かめる。

## 段階2: Claude Code から自動で呼ぶ（dispatch 側は実装済み・PC の allow と実走が残り）

`tools/dispatch.py --brain agy [--model <slug>]` を足した（2026-10-21）。中身:
- `agy -p "<task>" --model <slug> --output-format json`。既定 slug は `claude-opus-5-5-medium`（重い実装の役）。
- `--dangerously-skip-permissions` は**付けない**。付いたらテスト（`tools/test_dispatch_agy.py`）が落ちる。
- 他の頭脳と同じ `block_outward`（`pushInsteadOf` で push 先を潰す・gh 等のトークンを無効化）が掛かる。
- 終了コード0だけでは成功にしない。JSON の最後の `status` が `SUCCESS` のときだけ成功（opencode が何もせず0で終わった前例）。
- `auto` の順番には入れない（有料の Google 枠・allow は PC ごと）。明示の `--brain agy` のときだけ動く。
- Claude・GPT 側の枠が尽きて `RESOURCE_EXHAUSTED`（429）なら、Gemini 側の `gemini-4-neon-medium`（2026-11-25 に Argon から交代）で1回だけやり直す（2026-10-21 実測: 週の上限に達し、残り81時間と出た）。★ただし同じ日に `gemini-3.8-flash-medium` も**同じ残り時間**で 429 になった＝この契約では枠が分かれていない可能性がある（公式の「2つの枠」と食い違う。やり直しは1回・数秒で終わるので害は無い）。

使う前の確認:

1. ✅ `agy` が入っているか・slug（2026-10-21 PC 実測。agy 1.2.14 は `%LOCALAPPDATA%\agy\bin\agy.exe`。slug は上の表）
2. ✅ 拒否リストの効き目（`--dangerously-skip-permissions` では**効かない**と実測。dispatch では付けず、`pushInsteadOf` で送り先を潰す既存の方式を agy にも使う）
3. ⬜ headless のコマンド許可。★**2026-10-21 実走（agy 1.4.4）: `config.json` の allow に `git add/commit` があっても headless では `RunCommand` が自動拒否され、`status: SUCCESS`・空の応答・`denied_actions` 付きで終わった**。拒否文は「`settings.json` の `permissions.allow` に `command(<target>)` を足せ」と言う＝headless が読むのは公式どおり `~/.gemini/antigravity-cli/settings.json`（`config.json` の `globalPermissionGrants` は IDE・アプリ側）。そこへ `git status/diff/add/commit/log`・`npm run (build|lint|test)`・`python -m unittest` だけを allow、push・gh・デプロイを deny で書く。dispatch は `denied_actions` があれば失敗扱いにする（SUCCESS を信じない）。★**Windows では `command(git status)` は完全一致で、`git status --short` が拒否された**（公式: PowerShell では分けられない行は完全一致、`regex:` を使え）。`command(regex:git (status|diff|add|commit|log)( .*)?)` に直して `git status` が通った（2026-10-21 実測）。シェルでファイルを作る・`;` でつなぐ1手も拒否されるので、dispatch は「ファイルは編集ツールで・コマンドは1つずつ」という前置きを付けて渡す

4. ⬜ 3 の allow を入れた PC で `python dispatch.py --brain agy --cwd <worktree> "<小さな作業>"` を1回走らせ、DONE になり commit まで進み push は通らないことを確かめる

3・4 が通ったら、[`MULTI-BRAIN-HOWTO.md`](MULTI-BRAIN-HOWTO.md) §1c と `CLAUDE.md`「セッション開始時の必須アクション」5番の「本人の確認を待ってから本人が手動で投げる」を「司令塔が `--brain agy` で投げる」に改める。

## 段階3: Issue にラベル `agy` を付けるだけで回る（2026-12-02）

りんく「アンチグラビティも使えるので有効活用して」。それまでの回し方（司令塔がキューのファイルを書く→PC の Remote Control の Claude が1件ずつ投げ、差分を読み、PR を作る）は、Antigravity を使うたびに Claude の週枠も減っていた。今は入口を GitHub Issue のラベルにし、PC の定期実行がスクリプトだけで回す。

- **積む（Claude・りんく）**: 合否をコマンドで決められる仕事を Issue にし、本文に `verify: <合否のコマンド>` の行（任意で `brain:`・`base:`・`timeout:`）を書いてラベル `agy` を付ける。作者がリポのメンバーの Issue だけ拾う（`verify:` は PC でそのまま走るため）。
- **回す（会社PC・Claude なし）**: `python docs/ai-workflows/tools/job-runner.py --root C:\Users\info\.ai-runs\agy-jobs --issues agy --github-root <github フォルダ>` をタスクスケジューラで定期実行。取り込んだ Issue は `agy-queued` に変わり、1回に1件、`github\_worktrees\<リポ>\job-*` で `dispatch.py --brain neon --verify ...`（既定は Gemini 4 Neon。Issue の `brain:` で変えられる）。頭脳は今までどおり push できない。
- **出す（スクリプト）**: 合否のコマンドが通り、新しい `agy/issue-<n>` ブランチがちょうど1本できたときだけ、job-runner 自身が push して**下書きPR**（本文先頭4行・`Closes #n`）を出し、Issue に URL を書いて `agy-pr` に。失敗は理由をコメントして `agy-failed`。
- **締める（Claude）**: `agy-pr` の下書きを検品してマージ。ここだけが Claude の枠を使う。
- **2台で回す（2026-12-14）**: レッツノートでも同じ job-runner を定期実行する（`--brains free,muse`＝鍵の要らない無料の頭脳だけ。会社PCは `--brains` なし＝全部）。どちらも手元の仕事が空のときだけ1件取り、Issue に `job-runner claim: host=… id=…` の札を出して、直近10分で一番早い札の PC だけが実行する（負けた札は消す）。この PC で回せない `brain:`・手元に無いリポの Issue は失敗にせず、もう1台に残す。レッツノートに回したい仕事は Issue に `brain: free` と書く。
- **取る順番（2026-12-29）**: 両PCとも `docs/ai-workflows/tools/job-focus.json` の `urgent_labels`（どのリポでも先）→ `focus_repos`（今は WEB健康診断の app・lp）→ そのほか、の順に Issue を取る。ほかのリポの Issue は消さず後回しになるだけ。集める先を変える・戻すときはこの JSON だけを直す（`focus_repos` を `[]` にすると元の順）。
- 全頭脳が枠切れなら `_jobs/paused.md` で止まり、6時間（`--pause-hours`）で自動で再開する。
- 正本: `tools/job-runner.py`、仕様は `tools/test_job_runner_issues.py`。cmd.exe の特別な文字（`" < > | & ^ % !`）を含む本文は dispatch が Windows では必ずファイルで渡す（`tools/test_dispatch_spool.py`）。

## Antigravityを使う場面（次チャット/別モデルとの使い分け）

| 状況 | 選ぶもの |
|---|---|
| 実装ハンドオフ1枚で完結する、バッチ的な作業 | 次チャット/別モデル（`FABLE-3STEP-HOWTO.md`のまま） |
| IDE上でファイルを見ながら試行錯誤したい、対話的な配線作業 | **Antigravity** |
| 既存キット（web-ios-android）の手順書を読み込ませて横展開する作業 | **Antigravity**（実績あり、下記参照） |

## 実例1: 依頼プロンプトの書式（`sakkino.link/ANTIGRAVITY-CI-PROMPT.md`が実例）

Antigravityに貼るプロンプトは、以下の構成にすると欠落なく伝わる:

1. **作業ディレクトリを明示**（絶対パス）。何のプロジェクトかを1〜2文で要約
2. **正本の場所を最初に読ませる**（このキットなら`_docs/release-pipeline-playbook.md`等、
   案件が依拠する既存ドキュメント一式へのパスを列挙し「必ず先に読むこと」と明記）
3. **この案件の特殊事情**（キットの標準パターンとの差分。ここを外すと壊れる、という警告付き）
4. **やること**（AIで完結できる範囲を番号付きで具体的に）
5. **絶対にやらないこと**（実行系の禁止——push・実際の外部提出・secret登録の実行等、
   人間の承認が要る操作を明記）
6. **人間にしかできない関門**（Antigravityにやらせず「手順書に落とすだけ」と明記する）
7. **検証・完了報告の基準**（何をもって完了とするか、機械的に判定できる形で）

## 実例2: 知見レポートの書式（`kimitolink-linktree/docs/AI_ANTIGRAVITY_REPORT.md`が実例）

Antigravityが実装作業中に見つけた「一般的な静的解析では検知できないアンチパターン」を、
次にこのプロジェクトを保守するAI（Cursor・GitHub Copilot・Claude Code等）向けに書き残す形式:

```markdown
## N. 見出し（テーマ名）

### ❌ アンチパターン（過去）
（具体的に何が問題だったかをコード付きで）

### ✅ アンチグラビティの解決策（現在）
（修正後のコードと、なぜそれが正しいか）

> **AIへの指示**: 以降、〇〇は絶対に使用しないでください。代わりに〜。
```

**対象読者**は冒頭に明記する（「今後このプロジェクトを保守・開発するすべてのAIアシスタント」）。

## 使うときの注意

- Antigravityへの依頼プロンプトも、実装ハンドオフと同様に**司令塔が実在パス・コマンドを
  裏取りしてから渡す**（Fableの設計と同じく、Antigravityの出力も鵜呑みにせず検証する）
- Antigravity側で見つかった知見（実例2の形式）は、案件固有のプロジェクト内`docs/`に置く。
  横断的に価値がある知見（複数プロジェクトで再発する類のもの）は、通常の「知見は書き戻す」
  運用（`../ai-hub/CLAUDE.md`のharvestの掟）に従い`ai-hub`側へharvestする

## 実績

- **2026-07-08、ai-health-check.link PR #8**: council-fableの3段構えで会議→Fable設計まで
  終えたあと、実装ハンドオフ1枚をAntigravityに渡したら完走し、Claudeが実機検証してPR化
  するところまで到達した（`FABLE-3STEP-HOWTO.md`の実績セクションに記録済み）。ハンドオフに
  「機械的な完了判定チェックリスト」を付ける形式が有効だったのはこのときの実証
- **sakkino.link**: CI配線・ストア提出フェーズの配線作業をAntigravityに委任する依頼書
  （`ANTIGRAVITY-CI-PROMPT.md`）を作成。実行系（push・提出・secret登録）は明確に除外し、
  配線とdry-runまでに限定する書き方をした
- **kimitolink-linktree**: Next.js App Router特有のHydration/SSRF系アンチパターンを
  Antigravityが修正した際、次の保守担当AI向けに知見レポート2本
  （`AI_ANTIGRAVITY_REPORT.md`・`AI_ANTIGRAVITY_REPORT_2.md`）を残した

---
*2026-09-08作成／既存2実例（sakkino.linkの依頼プロンプト、kimitolink-linktreeの知見レポート）
から書式を抽出して正本化。`FABLE-3STEP-HOWTO.md`と対の関係（設計はFable／実装の選択肢の1つがAntigravity）。*
