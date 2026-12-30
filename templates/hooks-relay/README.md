# hooks-relay — web-ios-android の hook を、ほかのプロジェクトのセッションにも効かせる（2026-11-16）

## なぜ要るか

- web-ios-android の hook（`guard-external-actions` など）は、このリポの `.claude/settings.json` からは `${CLAUDE_PROJECT_DIR}` で呼べる。
  ほかのプロジェクト（line-bot 等）のセッションからは、hook の場所が分からない。
- そこで `~/.claude/settings.json` に `node "<~/.claude/hooks>/web-ios-android-relay.mjs" <hook名.mjs>` と書き、
  中継（relay）が web-ios-android の checkout を探して、その `.claude/hooks/<hook名.mjs>` を起動する。
- 以前は relay の実体が PC の `~/.claude/hooks/` にだけあり、新しい PC のたびに人の手と記憶に頼っていた。今はこのフォルダが正本。

## 入れ方（新しい PC・クラウド環境は、この1コマンドで全部）

```
node templates/hooks-relay/install.mjs --dry-run   # 何を足す・消すかだけ見る（何も書かない）
node templates/hooks-relay/install.mjs             # 入れる
```

PC では AI が Remote Control でこの checkout の上で走らせる。クラウドは [`../cloud-env/setup.sh`](../cloud-env/README.md) が
リポを `~/.claude/web-ios-android` へ浅く clone して同じ1行を呼ぶ。入口はこれ1本（2026-12-05 一本化。以前は PC で
`auto-mode/install.mjs` を別に走らせ、クラウドは手書きの5本だけを写していて、18本とずれていた）。

- relay を `~/.claude/hooks/web-ios-android-relay.mjs` に置き、隣の `web-ios-android-relay.json` にこの checkout の場所を書く。
- このリポの `.claude/settings.json` に配線されている hook を全部、relay 経由のコマンドにして `~/.claude/settings.json` に入れる。
  一覧は手で持たない。hook を増やしたら、プロジェクトの `.claude/settings.json` に配線してもう一度走らせるだけで PC にもクラウドにも届く。
- 同じイベントで同じ hook 名を呼ぶ古い行（旧クラウドの `~/.claude/hooks/<名前>.mjs` 直書き・別の場所の旧 relay 行）は消して、relay 行1本にする。ほかの hook・設定には触らない。
- `env` に `CLAUDE_CODE_AUTO_COMPACT_WINDOW=300000`（12/10 に20万から戻した。土台が約16.6万あり20万では要約が空回りする） を足す（settings.json にも、走らせている環境の変数にも値が無いときだけ。クラウドは環境の既定 500000 のまま）。
- `model` に既定のモデル `claude-opus-5-5`（`MODEL_DEFAULT`）を入れる。`model` が既にある PC・`ANTHROPIC_MODEL` がある環境・クラウド（`CLAUDE_CODE_REMOTE=true`。画面で選ぶ）では入れない。決定 `opus-default-fable-plan`、ずれは `check-default-model` が赤にする（2026-12-05）。
- `autoMode` に本人の常設の許可（[`../auto-mode/rules.json`](../auto-mode/README.md)）を入れる。既定の `$defaults` は残す。
- このリポの `.claude/skills/` を `~/.claude/skills/` へ写す（下の「スキルもそろえる」）。
- 書き換えるときだけ、前の設定を `settings.json.bak-hooks-relay-<日時>` に残す。2回目は何も書かない（バックアップも増えない）。
- ★PC では auto mode が「自分の設定を書き換える操作」として AI の実行を止めることがある（[`../auto-mode/README.md`](../auto-mode/README.md)）。

## claude.ai のクラウドスレッドへはプラグインで届ける（2026-12-30）

- **クラウドのスレッドは `~/.claude/settings.json` もリポの `.claude/settings.json` の hooks も読まない**（公式 [claude-projects](https://code.claude.com/docs/en/claude-projects)「Hooks in .claude/settings.json: Not run」、[hooks](https://code.claude.com/docs/en/hooks)「Cloud sessions don't read your local ~/.claude/settings.json」）。setup.sh が入れる relay 行は、クラウドでは1回も起動しない（12/30 に中継へ記録を足して実測: 0回）。setup.sh は checkout（`~/.claude/web-ios-android`）を置く役だけが効く。
- 届く道は claude.ai のアカウントに入れたプラグイン。[`build-plugin.mjs`](build-plugin.mjs) が `.claude/settings.json` から [`plugins/web-ios-android-guards/`](../../plugins/web-ios-android-guards/) と `.claude-plugin/marketplace.json` を作る（手で直さない。`--check` とテストがずれを赤にする）。hook を足したら `node templates/hooks-relay/build-plugin.mjs` を走らせて一緒に commit する。
- 入れる場所は https://claude.ai/customize/plugins（マーケットプレイスに `kimito-link/web-ios-android` を足し、`web-ios-android-guards` を入れる）。人の手: claude.ai のアカウント設定は本人のログインでしか変えられない（API・CLI が無い）。1回だけ。
- クラウドでは hook に渡る `transcript_path` が空。会話ログを読む hook のために、`record-session-log.mjs` が同じ形の作業記録を残し、`lib/transcript-reads.mjs` の `readStdin` が差し替える（[`lib/session-log.mjs`](../../.claude/hooks/lib/session-log.mjs)）。
- アカウントのプラグインは PC の Claude Code にも届くので、relay の `pluginDuplicatesUserRelay` が、ユーザー設定に同じ hook の relay 行がある PC ではプラグイン側を止める（二重に走らせない）。

## relay の動き（[`web-ios-android-relay.mjs`](web-ios-android-relay.mjs)）

checkout（`package.json` の name が `web-ios-android` で `.claude/hooks/` があるフォルダ）を次の順で探す:

1. 環境変数 `WEB_IOS_ANDROID_DIR`
1.5 `install.mjs --main-mirror` が書いた記録（`{"root": …, "mirror": true}`）の root ＝ main だけを置く専用の worktree（下の「main-latest」）
2. 作業ディレクトリとその祖先。各階層で「そこ自身」と「その下の `web-ios-android`」（兄弟リポの形）
3. install.mjs が書いた `web-ios-android-relay.json` の `root`
4. 各 PC の決まった置き場所（`.claude/hooks/warn-long-running-session.mjs` の `findWebIosAndroidRoot` と同じ並び。片方を変えたらもう片方も）
5. `~/.claude/web-ios-android`（hook 専用の浅い clone）

- stdin・stdout・stderr・終了コードはそのまま通す。止めるかどうかは起動した hook だけが決める。
- `~/.claude/hooks/` の relay は写しにすぎず、記録した checkout（`web-ios-android-relay.json` の root）に新しい `templates/hooks-relay/web-ios-android-relay.mjs` があれば、そちらへ処理を渡す（2026-12-05 Issue #335）。記録が無い・壊れている・先に relay が無いときは、上の探し方（1・2・4・5）で最初に見つかった checkout の relay へ渡す。relay の改善は checkout の `git pull` だけで各PCに届き、`~/.claude/hooks/` を書き換える手作業（auto mode が AI に許さない）が要らない。止めるときは `WIA_RELAY_NO_DELEGATE=1`。
- 共通部品 `lib/transcript-reads.mjs` の `readStdin` で入力を読む hook は、relay と**同じ node の中で**走らせる（2026-12-05。以前は hook ごとに node をもう1つ起動していた＝起動が2倍）。stdin を自分で読む hook（UserPromptSubmit の2本など）は従来どおり別の node。判定は `canRunInProcess`、戻すときは環境変数 `WIA_RELAY_SPAWN=1`。
- 引数はファイル名だけ。パス区切り・`..` は受け付けない。
- checkout が無い・hook が無い・引数が不正のときは、既存の hook 群と同じく fail-open（起動せず exit 0、stderr に1行）。
- ★二重に走らせない（2026-12-05）: いまのプロジェクト（`CLAUDE_PROJECT_DIR`、無ければ stdin の `cwd` の git の最上位）が、
  同じ hook を同じイベント・同じ matcher で直接配線していれば（`.claude/settings.json` か `settings.local.json`）、relay は何もせず exit 0。
  web-ios-android 自身を開いたときに、ユーザー設定とプロジェクト設定で同じ hook が2回走っていたため。
  「同じ hook」と見なすのは、そのプロジェクトが web-ios-android の checkout のときか、プロジェクトの hook ファイルの中身が本体と同じとき。
  古いコピーを配線したプロジェクトでは、正本の方も走らせる。relay 経由の行は「直接の配線」に数えない。

## hook は main だけを置く worktree（main-latest）から読む（PC、2026-12-22・#292・Issue #335 の決定）

本体の checkout は作業中のセッションのブランチに切り替わる。そこから hook を読むと、main に入った hook が効かず、書きかけの hook が全プロジェクトに効く（12/3 は #291 の `guard-scratch-clone` が他プロジェクトで動かず、12/15 は本体が main より8コミット遅れで #451 が会社PCで効かなかった）。

```
node templates/hooks-relay/install.mjs --main-mirror
```

- `github/_worktrees/web-ios-android/main-latest` に `origin/main` の切り離した worktree を作り（あれば `git fetch origin main` → `git checkout --detach origin/main`）、`.keep-worktree` を置いて disk-janitor の片づけから外す。
- 記録（`web-ios-android-relay.json`）に `{"root": "<main-latest>", "mirror": true}` を書く。relay はこの root を作業フォルダの祖先より先に見る（環境変数 `WEB_IOS_ANDROID_DIR` はその前のまま）。root が無い・壊れているときは今までの順に戻る（fail-open）。`--main-mirror` を付けずに走らせ直しても、mirror の記録は外さない。
- 鮮度: relay が1日1回、裏で `git fetch origin main` → `git checkout --detach origin/main` を起動する（印は relay の隣の `web-ios-android-relay.mirror-fetched`。hook は待たせない）。止めるときは `WIA_RELAY_NO_REFRESH=1`。決定は「SessionStart で」だったが、relay 経由の SessionStart hook が無いので、どのイベントでも印で1日1回にしぼる。手が空いた job-runner（`no jobs` の直前。free の probe と同じ場所）も、記録が mirror なら1時間に1回 `git -C <root> fetch origin main` と `git -C <root> checkout --detach origin/main` を行う（印は relay.json の隣の `web-ios-android-relay.job-fetched`。root が無い・壊れているときは何もしない）。
- origin/main をキャッシュへ展開する案（#293）は採らなかった: hook が `lib/` を相対 import するので worktree の方が単純で壊れにくい（#335 の決定3）。
- 書きかけの hook を他プロジェクトで試すときは `WEB_IOS_ANDROID_DIR=<作業中の checkout>`。
- クラウドは `~/.claude/web-ios-android` が main の浅い clone なので付けない。

## 関係あるコマンドのときだけ起動する（`if`、2026-12-05）

hook は1本ごとに node を1つ起動する。会社PCで8セッション同時に動かしたとき、Bash 1回で node 約10個（CPU 約2.6秒分）を起動し、
CPU 約90% の一因になっていた（判定そのものは数ミリ秒で、重いのは起動）。そこで「git push のときだけ」のような hook には、
プロジェクトの `.claude/settings.json` で Claude Code の [`if`](https://code.claude.com/docs/en/hooks)（権限ルールの書き方。`Bash(*push*)` など）を付ける。
- install.mjs は `if` も relay 行へ写す。1つの hook が `if` 違いで何行にもなるので、(matcher, if) ごとに1本で数える。`if` の無い古い relay 行は置き換える。
- `if` は狭くしすぎると守りが消える。キーワードを含むかだけの広い形（`*push*`）にし、[`hook-if-filters.test.mjs`](../../.claude/hooks/hook-if-filters.test.mjs) が「hook が反応する見本のコマンドで必ず起動する」「echo 等では起動しない」を確かめる。
- 新しい hook を足すとき、特定のコマンドにしか反応しないなら `if` を付け、その見本を同じテストに足す。どのツールでも見る hook（会話ログを数える等）は付けない。
- install はついでに、呼んでいるファイルが無い hook（文字化けしたパス等。毎回失敗して起動の分だけ無駄）を `★注意` で知らせる。
- 書いた後に、relay の写し・checkout の記録・settings.json の relay 行が指すファイルが**実在するか確かめ、無ければ失敗**する（`verifyInstalled`。kimito-link-reply-suggest #796 の日本語パス文字化けと同じ壊れ方を止める・Issue #353）。日本語を含むパスのテストあり。

## テスト

```
npx vitest run templates/hooks-relay/
```

一時ディレクトリを HOME・`~/.claude` に見立てる。本物の `~/.claude` には触らない。

## スキルもそろえる（2026-11-23）

`install.mjs` は hook の配線と一緒に、このリポの `.claude/skills/<名前>/` を `~/.claude/skills/<名前>/` へ丸ごと写す（正本はリポ側なので上書き。その PC だけの個人スキルには触らない）。
リポにスキルを足したら、各PCで走らせ直すだけで全プロジェクトに効く（AI が Remote Control で走らせる）。経緯: `_docs/DESIGN-anything-frontend-skill-2026-11-23.md`。
