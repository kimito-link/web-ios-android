# diagnostics/ — 汎用コード診断キット

**どんなJS/TSプロジェクトにも使える、依存ゼロの出荷事故ゲート4本＋実行ランナー。**
web-ios-androidキット固有ではなく、`github/`配下のどのリポにも `node diagnostics/run.mjs <対象ディレクトリ>` を
実行するだけで使える。思想は [`../../docs/ai-rules/04_SELF_VERIFICATION.md`](../../docs/ai-rules/04_SELF_VERIFICATION.md) §5「工程ガード」の具体化。

## 使い方

```bash
# 4本まとめて実行（対象ディレクトリを省略するとcwd）
node templates/diagnostics/run.mjs /path/to/other-repo

# 1本だけ実行したいとき
node templates/diagnostics/check-lockfile-sync.mjs /path/to/other-repo
```

gitリポジトリでない・package.jsonが無い等、チェックの前提が対象に存在しない場合は
fail-closedではなく`skip`として扱う（対象外を機械的に確定できないものを赤にしない）。

## 中身

| スクリプト | 検出すること | 対応拡張子/前提 |
| --- | --- | --- |
| `../scripts/check-tracked-imports.mjs`（正本はこちら・コピーしない） | git未追跡ファイルへのimport（`git add`忘れ）。git clone直後(CI/Vercel)の実体を再現 | `.js/.mjs/.ts/.tsx/.jsx` |
| `check-lockfile-sync.mjs` | package.jsonとpackage-lock.jsonの依存不一致（lockfile更新忘れ） | npm(lockfileVersion 2/3、packages形式)。yarn/pnpmはskip |
| `check-secrets-not-tracked.mjs` | `.env`・鍵/証明書ファイル等の秘密情報が誤ってgit追跡されていないか | git管理下のみ |
| `check-large-tracked-files.mjs` | 巨大ファイル（既定5MB超）の誤追跡 | git管理下のみ。閾値は第2引数で変更可 |
| `check-deletion-coverage.mjs` | ★退会時の削除漏れ（ユーザー別の保存先が削除に入っているか）。`--mode redis`（キー接頭辞）/ `--mode sql`（drizzle のテーブル）| 要 `--deletion` と `--scan`。意図的に消さないものは `--exclude`（★削除ファイルに理由が書かれていることまで検査する）|
| `check-unrequested-removal.mjs` | ★**AIの修正で頼まれていない機能が消えていないか**（既定ブランチとの差分から、消えたボタン・リンク・ルート・公開関数・テスト・コードのファイル・大きな削除・features.json の目印を拾う）。コミット/PR に `消してよい: 名前（理由）` があるものだけ通す。正本: [`../../docs/ai-rules/11_NO_REGRESSION.md`](../../docs/ai-rules/11_NO_REGRESSION.md) | git管理下。差分が取れなければ2(測れず)。hook `guard-unrequested-removal.mjs` が commit/push 前に同じ判定を使う |
| `check-features-alive.mjs` | ★**「今動いている機能の一覧」（`features.json`）が全部そろっているか**。`--smoke <URL>` で本番/プレビューのページも開く | `features.json` が無ければ2(測れず)。一覧に書いていない機能は見ない |
| `check-ai-slop.mjs` | ★**AIスロップの型を足していないか**（既定ブランチとの差分の足した行から、紫のグラデ・角丸＋片側線・絵文字の乱発・ポエム調・「〜を、〜。」・同じ文の繰り返し・水増し・rgba のカンマ書き・古いメディアクエリ・半端な数値・自作モーダル・要らない ARIA・対応済み機能の分岐を拾う）。行に `slop-ok: 理由` か PR に `スロップ許可: ID（理由）` があるものだけ通す。正本: [`../../docs/ai-rules/21_NO_AI_SLOP.md`](../../docs/ai-rules/21_NO_AI_SLOP.md) | git管理下。差分が取れなければ2(測れず)。中身が薄いかは測れない。`--stdin` でファイルでない文も見る |
| `check-external-constants-freshness.mjs` | ★**外の誰かが決めた数字を写したまま古くなっていないか**（API単価・無料枠・審査期限）。値そのものは取りに行かず「最後に人が確かめた日」を見る | 設定 `external-constants.json`。対象に `export const X = "YYYY-MM-DD"` が要る。★実際の値が変わったかは判定しない |
| `check-selftest-coverage.mjs` | ★検査自身が「サボると赤くなるか」を確かめているか（メタ検査） | このキット自身を見る |
| `check-symptom-index.mjs` | 症状の言葉から原因の索引を引けるか | `SYMPTOMS.md` 等。無ければskip |
| `check-cross-checked.mjs` | ★**1つの手段だけで断定していないか**（別の手段でも確かめた回数を数える） | `--baseline <数>` で下限。減ったら赤 |
| `check-inline-script-syntax.mjs` | ★**HTMLの中に直接書いたJSの構文**（eslintが素通りする死角） | 依存ゼロ。HTMLが無ければskip |
| `check-extension-verify-wired.mjs` | ★**Chrome拡張に「本物のブラウザで自動検証」が入っているか**（[`../extension-verify/`](../extension-verify/README.md) の設定・npm script か CI への配線・AGENTS.md への記載・未検証の画面が無いこと） | 拡張の manifest.json（manifest_version あり）を追跡するリポだけ。無ければpass |
| `check-human-script-no-wait.mjs` | ★**人に渡すスクリプト(.cmd/.bat/.ps1)が Enter 待ちで止まらないか・.cmd が英数字だけか**（`pause`・`set /p`・`Read-Host` 等。意図的な待ちは `human-wait-ok: <理由>` で外す。ひな型は [`../hands-free-runner/`](../hands-free-runner/README.md)） | `.cmd`/`.bat`/`.ps1` を追跡するリポだけ。無ければpass |
| `check-timing-instrumented.mjs` | 「遅い」と言われる経路に**時間**を測る計器があるか | `.ahk/.js/.mjs/.ts/.cs/.py` |
| `check-heartbeat-present.mjs` | ★製品が「異常なし」を自分で名乗れるか（心拍） | ログを書く製品のみ。書かなければskip |
| `check-instruments-reachable.mjs` | ★計器が**あるのに動かない**形（try に飲まれて一度も記録されない） | ラチェット。実測値を基準に |
| `check-silent-hang-guard.mjs` | ★**コンソールが無いと固まる**書き方（進捗バーの抑止漏れ） | `.ps1/.psm1`。他言語は表で追加 |
| `check-hotkey-scope.mjs` | ★AutoHotkey製常駐アプリで**前面判定(WinActive)の無いホットキー**（他アプリのキーボードを奪う） | `.ahk`。無ければskip |
| `check-build-fresh.mjs` | ★配る実体（exe/app/apk）が**ソースより古い**（ビルドが無言で失敗している） | 成果物。無ければskip |
| `check-shared-parts-used.mjs` | ★共有部品が**あるのに使われず**同名の関数を自前で持つ数 | ラチェット。`--shared-dir` で場所指定 |
| `check-orphan-worktrees.mjs` | ★git worktreeが**片方向だけ切れた**孤児になっていないか（双方向: 登録→フォルダ／フォルダ→親リポ） | キット自身（対象リポ）を見る。無ければpass |
| `check-near-duplicates.mjs` | ★**同名ではない**「少しずつ違う実装」が複数箇所に増える数（基準⑦の機械検出）。行を正規化し連続一致の塊を検出 | ラチェット。`--baseline` で下限。`.js/.mjs/.cjs/.jsx/.ts/.tsx/.html` |
| `check-gates-are-wired.mjs` | ★検査を**作った/格上げしたのに誰も呼んでいない**数 | ラチェット。`--dirs` で置き場所指定 |
| `check-docs-match-code.mjs` | 説明した置き場所と、コードが実際に探す場所のズレ | キット自身を見る |
| `check-doc-rot.mjs` | ★AI向け指示書（CLAUDE.md）が指す実体が消えていないか（**文書→実体**の向き。上の1本は**コード→文書**で向きが逆・補完関係） | `CLAUDE.md`。無ければ skip |
| `check-decision-receipt.mjs` | ★新規source fileがある変更にDecision Receiptがあるか（`_docs/DESIGN-canonical-boundary-rules.md`） | `.decision-receipts.json`。無ければ新規ファイル0件でも記録不要 |
| `check-file-header-comment.mjs` | ★新しく追加したソースファイルの先頭に、役割・使い方・なぜ要るかのコメントがあるか（**新規だけ**赤。既存は対象外・`--all` で現状を数えるだけ。コメントの中身の正しさは見ない） | git リポジトリ。比較元(origin/main等)が無ければ skip |
| `check-claude-md-budget.mjs` | ★指示書(CLAUDE.md)の**「必読の核」が肥大化していないか**(`<!-- core:end` マーカーまでの行数が上限300行以内か。マーカーが無いリポは対象外)。核を小さく保つのは、hook の全文Read判定を軽くするため(実損: 1300行超を毎回読み直した)。核に入れる内容の良し悪しは見ない | CLAUDE.md が無い／核の宣言が無いなら対象外 |
| `check-agents-md-map.mjs` | ★`AGENTS.md` の**「キットの地図」が最新か**(決まり `docs/ai-rules/`・進め方 `docs/ai-workflows/`・金型 `templates/*/README.md` の一覧と、各ファイルの見出しから作った題が揃っているか、AGENTS.md が24,000バイト以内か、decisions.json の決定の一覧「決めたこと台帳」が今の台帳と同じか)。Codex・Antigravity・OpenCode 系は CLAUDE.md を読まないので、新しい決まりが漏れると届かない(2026-11-27)。古ければ `--write` で書き直す。題の中身の良し悪しは見ない | AGENTS.md も docs/ai-rules/ も無いなら対象外 |
| `check-brain-chain-doc.mjs` | ★頭脳の**自動の順番の書き写しが実物とずれていないか**(`docs/ai-workflows/tools/dispatch.py` の `AUTO_CHAIN` と、`MULTI-BRAIN-HOWTO.md` の `<!-- auto-chain:begin -->`〜`end` 内の並びが同じ順か。CLAUDE.md の核に「名前→名前→名前」の順番が書かれていないか)。実損: 核に古い順番と実在しない予備の頭脳が残り、HOWTO の表は1つ抜けていた(2026-12-05)。順番の良し悪しは見ない | キット自身を見る。`dispatch.py` が無いなら対象外 |
| `check-tests-are-run.mjs` | ★**テストらしきファイル（`*.test.mjs` 等）が、CI で走る vitest の対象か、`vitest.config.mjs` の `NOT_RUN_BY_VITEST`（file・runBy・why）で宣言した代わりのどちらかで走るか**（CI のどこかが vitest を走らせているか・宣言の無い除外が無いか・宣言の runBy の script が実在してそのファイルを指し CI から呼ばれるか）。実損: vitest の 72 ファイル・819 件が CI で走らず、7 ファイルが壊れたまま誰も気づかなかった(2026-12-05・Issue #309)。テストの中身の正しさは見ない | vitest を使わないリポは対象外。`vitest.config.ts`・include を既定から変えた設定は測れず exit 2 |
| `check-decisions-enforced.mjs` | ★**持ち主が決めたことの台帳（リポ直下の `decisions.json`）が、実際に拒否する hook／赤にする検査に結び付いているか**（件に enforcedBy も unenforced も無い・enforcedBy の path が無い／配線されていない／hook が拒否を返さない・止める検査の無い件が比較元より増えた・宣言なしで件を消した・CLAUDE.md の核の日付つき本人決定を指す件が無い・核の「作業別の決まり」の表の行の正本を source にする件が無い、で赤）。実損: 本人の決定が文章にしか無く、別のセッションの AI が繰り返し破った。注意だけの hook は 13 日出続けても効かなかった(2026-12-05)。hook が「その決定を」止めているかの意味は見ない | `decisions.json` が無いリポは対象外(skip) |
| `check-default-model.mjs` | ★**既定のモデルが本人の決定（`decisions.json` の `opus-default-fable-plan` の rule に書かれた `claude-…`）と同じ値で入るか**（`.claude/settings.json` の `model`・`templates/hooks-relay/install.mjs` の `MODEL_DEFAULT` がずれている・`templates/cloud-env/setup.sh` が入口を呼ばない／別のモデルを入れる、で赤）。実損の形: 決定が unenforced で、設定がずれても全セッションが黙って別のモデルで始まる(2026-12-05)。いつ Fable に切り替えるかは見ない | キット自身を見る。決定が無いなら対象外 |
| `check-github-root.mjs` | ★**github 直下にリポ（本物の git）と決まった置き場（`_outputs`・`_scratch`・`_archive`・`_worktrees` 等、正本は `.claude/hooks/lib/github-root-layout.mjs` の `ALLOWED`）以外が無いか**。実損: AI が作業ごとに直下へ出力・worktree・ログを置き、直下が 93 項目に散らかった(2026-12-05)。書く瞬間は hook `guard-github-root.mjs` が拒否し、これは後から残ったものを拾う。中身の要不要は見ない | `--root` 省略時は上へたどって探す。github 直下が無い環境は skip |
| `check-hidden-scheduled-tasks.mjs` | ★**Windows の定期タスクを窓が出る形（`pwsh`・`powershell`・`cmd`・`node`・`python`・`.cmd` を直接、`-WindowStyle Hidden` 付きでも）で登録するコードが無いか**。`New-ScheduledTaskAction -Execute` と `schtasks /Create /TR` を見て、変数は同じファイルの代入を1段たどる。実損: `register-disk-janitor.ps1` が 15分おきのタスクを `pwsh -WindowStyle Hidden` で登録し、窓が15分ごとに出た(2026-12-14)。直し方は `templates/pc-janitor/hidden-task.ps1`。PC に登録済みのものは見ない（`runaway-guard.ps1` が包み直す） | `--selftest` |
| `check-docs-no-human-steps.mjs` | ★ルール・手順書（git 追跡の CLAUDE.md・AGENTS.md・docs 配下の .md）に**人がやる手順が理由なしで書かれていないか**（「本人が貼る」「りんくに押してもらう」等。同じ行に `人の手: <理由>` があれば外す。正本 `docs/ai-rules/08_NO_HUMAN_HANDS.md` §2.5） | コードブロック・引用・インラインコードは数えない。言い回しを変えた頼みごとは見ない |
| `check-vercel-build-skip.mjs` | ★Vercel にビルドさせるリポが**要らないビルドを省く仕組み（`ignoreCommand`）を入れているか**（呼ぶスクリプトの実在も見る。共通の判定は [`../vercel/`](../vercel/README.md)） | git 追跡の `vercel.json` ごと。無ければ pass。ダッシュボード側の設定・省けた回数は見ない |
| `check-auth-domains-allowed.mjs` | ★アプリ内ログインが外部ブラウザへ飛ばない設定か（Capacitor の `server.allowNavigation` に、そのアプリが**使っている**ログイン手段のドメインが入っているか。iOS 固有・設定を読むだけで実機は測らない。使っていない手段は要求しない） | `--config capacitor.config.ts --scan <ソースdir>`。引数が無ければ測れず exit 2 |
| `check-gate-bypass.mjs` | ★Gateを無効化・迂回して成功扱いにしていないか（`continue-on-error: true`、コメントアウトされた検証ステップ） | `.github/workflows/*.yml`。無ければskip |
| `check-hooks-wired.mjs` | ★`.claude/hooks/`のフックが孤児（settings.jsonから未参照）でないか。プロジェクト内では配線済みだがグローバル`~/.claude/settings.json`には未反映のズレも警告 | キット自身（対象リポ）を見る。`.claude/hooks/`が無ければskip |

### ★`check-silent-hang-guard` がなぜ要るか（2026-08-26・実損）

ある製品のビルドが **`Compress-Archive` から返ってこなくなった**。
exe のコンパイルまでは成功するのに zip だけができず、
★**エラーも出ず、stderr も空**。数分待っても終わらない。配布作業が止まった。

最初は「1.5MB の圧縮だから重いのだろう」と考えた。★**これが誤り。**

| 入力 | 既定のまま | 進捗バーを抑止 |
|---|---|---|
| 1KB のファイル1つ | ★**返ってこない** | ★**402 ms** |
| 1.5MB の exe | （同上） | ★**669 ms** |

★**1KB でも固まる。** サイズは無関係だった。
真因は**進捗バーの描画**で、コンソールを持たない環境
（AIのツール実行・CI・出力のリダイレクト下）で待ち続けていた。
`$ProgressPreference = 'SilentlyContinue'` の**1行**で解決した。

**★この型が怖い理由**：失敗が「エラー」ではなく**無言の停止**として現れる。

- 例外が出ない ⟹ try/catch では捕まらない
- 終了コードも返らない ⟹ 「赤か緑か」で見ている検査に映らない
- ★**「重いから遅い」と誤診しやすく、内訳を測るまで永久に見つからない**

**★毒で校正済み**：実際に固まっていた修正前の `build.ps1` を食わせると、
★**赤くなり原因の2箇所（`Compress-Archive` / `Invoke-WebRequest`）を名指し**した。
修正後は緑。自己検査6本（`--selftest`）には、
「コメントの中の抑止を有効と数える」偽の緑も固定してある。

### ★`check-hotkey-scope` がなぜ要るか（2026-09-01・実損。soushin-suggest.linkから移植）

AutoHotkey製の常駐ツールで、オーナーが作業中に**「スペースキーを打っても変換されない」**
状態になった。★製品を `Stop-Process` した瞬間に直った＝製品が原因。同じ日に2回起きた。

真因は1行だった：

```ahk
#HotIf IsLauncherAlive() && !IvIsOpen()      ← ★WinActive が無い
Space::IvShowHovered()
```

`IsLauncherAlive()` は「生きているか」であって「前面にいるか」ではない。ウィンドウが前面
でなくても真になり続けるので、★メモ帳でもブラウザでも `Space` がこのホットキーへ吸われた。
他の4本（数字キー・Enter・`^+f`）は全部 `WinActive` を条件に持っていて無事だった。
**1本だけ仲間外れ**だったのを、誰も気づけなかった。

★この検査は綴りでも件数でもなく**条件式の形**を見る。`WinActive` を消せばその場で赤になる。
マウス専用ホットキーは対象外（押した場所が対象を決めるので前面判定が無くても安全）。
`; hotkey-scope-exempt: 理由` を直前行に書けば例外にできる（理由を書かせることで
「なんとなくの例外」を作らせない）。

**★AutoHotkey前提の検査であり、強制しない**：対象に `.ahk` が1件も無ければ `skip`
（`check-heartbeat-present` の「ログを書かない製品には心拍を求めない」と同じ設計）。

**★毒で校正済み**：実損時のコード（`WinActive`無し）を食わせると赤くなり、真犯人の
`Space`を行番号つきで名指しした。修正後のコードは緑。selftest 11ケースには、
「Hotkey関数形式（`Hotkey "Enter", Foo`）の見落とし」「`::`を含む普通の式の誤読
（`ComCall(...)`等）」という、移植元で実際に踏んだ2つの穴も固定してある。

### ★`check-heartbeat-present` がなぜ要るか（2026-08-24・実損）

ある製品で、**製品を起動する重い検査76本（1回22分）**を回していた。
実測すると、**そのスイートが見つけた製品の不具合は0件**だった。
同じ期間の実際の不具合5件は、**オーナーの報告3件**と
**★製品自身が吐いた診断ログ2件**から見つかっていた。

⟹ 重い検査を減らして「製品自身の記録」へ寄せたくなる。**ただし穴が1つある。**

症状が出たときだけ書くログでは、
**「何も起きなかった」と「計器そのものが動いていなかった」が同じ見た目**になる。
実際その製品には「起動時の例外は `OnError` を経由せず、
仕込んだ記録は**一度も呼ばれなかった**」という一次記録がある。

★だから**心拍（症状が無くても定期的に1行書く）が要る**。
最後の心拍から「いつ動かなくなったか」が分かって初めて、沈黙を正常と区別できる。

**★この検査自身が偽の緑を3回出した**（実装中に実測で判明）。
自己検査に3つとも固定してある:

| 偽の緑 | 何を心拍と誤認したか |
|---|---|
| 同じファイルに在るだけ | `SetTimer` と `FileAppend` が別々の用途で同居していた |
| ★1回きりの実行 | `SetTimer(f, -5000)` は**負の周期＝1回だけ**。繰り返さない |
| 関数の外の記録 | 固定長で切ったせいで、別の関数の `FileAppend` を拾っていた |

### ★`check-orphan-worktrees` がなぜ要るか（2026-09-14・実損）

`github/`直下のディレクトリ整理作業（低頻度プロジェクトを`_archive/`へ移動）で、
`traffic-seo`が3つのgit worktree（`.cursor/worktrees/traffic-seo/{rbu,tap,veo}`）を
持っていることに気づかず移動した。移動後、それらのworktreeで`git status`を実行すると
`fatal: not a git repository`で失敗した。

★**壊れ方の正体はgitのどのコマンドでも掃除できない**:

```
登録側: <親リポ>/.git/worktrees/<name>/gitdir → <worktreeフォルダ>/.git   ✓存在する
フォルダ側: <worktreeフォルダ>/.git → <親リポ>/.git/worktrees/<name>     ✗消滅
```

片方向だけ切れているため、`git worktree remove`は`error code 7: '.git' is not a .git file`
で失敗し、`git worktree prune`はフォルダが存在するので拾わず、`git worktree list`は
正常なworktreeとして表示し続ける。★**gitのどのコマンドでも掃除できず、しかも異常に
見えない。** だから何ヶ月も溜まる（実際に他プロジェクトで同型の孤児が二桁件数、
数GB〜十数GB規模で放置されていた）。

修復自体は「worktree側の`.git`ファイルを新しいパスへ書き換える」だけで済んだが、
**気づかなければ何もエラーが出ないまま孤児が積み上がり続ける**。これが検査を作った理由。

★この検査が判定しないこと: 孤児を消してよいかは判定しない。データ消失リスクがあるため、
検出だけに留める（削除の判断は`git cat-file -e`でオブジェクトの実在を確認してから）。

## 設計方針

- **依存ゼロ**：すべてNode標準API（`node:fs`/`node:child_process`/`node:path`/`node:url`）のみ。対象リポに何もインストールしない。
- **正本を増やさない**：`check-tracked-imports.mjs`は`../scripts/`の既存実装をそのまま呼ぶ。diagnostics/にはコピーを作らない。
- **fail-closed、ただし前提が無ければskip**：「gitリポジトリでない」「package.jsonが無い」等はエラーでなく`skip`（対象外の確定）。実際に検査した上で問題ありなら`exit 1`。
- **純ロジックとI/Oの分離**：各スクリプトは`export function`で単体テスト可能な純粋関数を持ち、`isMain`判定時のみファイルシステム/gitに触れる（`check-tracked-imports.mjs`と同じ流儀）。

## 個別ページ

紹介ページ: [`../../site/features/health-check/`](../../site/features/health-check/index.html)（「🔍 出荷する前に、コードそのものを検査する『診断キット』」節。★2026-08-22に独立ページ`site/features/diagnostics/`から統合済み。旧パスへのリンクは張らないこと）。

---

## diagnostics.json（対象リポが置く案内板・任意）

キットは既定の置き場所を探しますが、**対象リポが自分で宣言**すればそれを優先します。
JS以外の製品や、置き場所の流儀が違うリポはこれで参加できます。

対象リポのルートに置きます:

```json
{
  "symptoms": "_docs/SYMPTOMS.md",
  "index": "../ai-hub/index.json",
  "checks": "scripts",
  "checkPattern": "^check-.*\.(mjs|js|ps1)$"
}
```

| キー | 意味 |
|---|---|
| `symptoms` | 症状IDが書いてあるファイル。**拡張子は問わない**（`.md` の見出し `## SS-01 …` も拾う） |
| `index` | 原因の索引（`triggers` を持つ JSON） |
| `checks` | ゲートが置いてあるディレクトリ |
| `checkPattern` | **どれがゲートか**の正規表現 |
| `sharedDir` | 共有部品の置き場所（`check-shared-parts-used` が使う）。既定は `shared`/`common`/`lib/shared` |
| `srcDir` | 画面ソースの置き場所（`check-timing-instrumented` が使う）。Next.js なら `app` 等 |
| `nearDupBaseline` | `check-near-duplicates` のラチェット上限（既知の塊数）。宣言が無ければ初回実行時の値を提案 |

### ★`sharedDir` / `srcDir` がなぜ要るか（2026-09-01・実損）

kimitolink-linktree（Next.js）で診断を回すと、**2本が同時に「測れませんでした」**になった。
どちらも引数を渡せば測れるのに、★ランナーは `checks`/`checkPattern` しか読まないので
**渡す手段が無く、ランナー経由では永久に測れなかった**。

★このとき「キット側に `lib` を決め打ちで足す」のは誤り。README が上に書いているとおり、
**足し忘れた側が黙って skip になる**設計は必ず腐る。場所を知っているのは対象リポなので、
宣言で解く。

★あわせてキット側の穴も3つ実測で見つかった（どれも JS/TS のリポで詰まる）:
`.tsx`/`.jsx` が対象拡張子に無い／`export function` と `const f = () => {}` を関数と
認識しない／`handleSubmit` のような camelCase のハンドラ名を「操作」と見なさない。

### ★なぜ「決め打ちを増やす」ではなく宣言にしたか

言語や置き場所の流儀は変わり続けます。キット側にファイル名を足し続ける設計は、
**足し忘れた側が黙って skip になる**（一番危ない壊れ方）ので必ず腐ります。

★**場所を知っているのは対象リポ**なので、対象リポに宣言させます。
これなら**キットを一度も更新しなくても、新しい言語のリポが自分で参加できます。**

### ★`checkPattern` が要る理由（実例）

対象を `.ps1` まで広げた途端、あるリポの `verify-*.ps1` が **70本まとめて「欠落」**に数えられました。
しかしそれらは**製品を起動して測るプローブ**で、校正は毒フィクスチャで行います。
`--selftest` を要求すると★**通すためだけの空のselftest**を書かせることになり、このキットの掟に反します。

⟹ ★**種類が違うものを同じ物差しで測らない。** どれがゲートかは対象リポが決めます。

### ★壊れていても診断は止まりません

`diagnostics.json` が不正なJSONでも、**無視して既定の探索に戻る**だけです。
★これは案内板であって関門ではありません。案内板が汚れていることを理由に診断を落とすと、
いつか必ず「JSONの書き間違いで全リポの診断が止まる日」が来ます。
