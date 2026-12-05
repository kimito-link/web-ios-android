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
- `env` に `CLAUDE_CODE_AUTO_COMPACT_WINDOW=300000` を足す（settings.json にも、走らせている環境の変数にも値が無いときだけ。クラウドは環境の既定 500000 のまま）。
- `autoMode` に本人の常設の許可（[`../auto-mode/rules.json`](../auto-mode/README.md)）を入れる。既定の `$defaults` は残す。
- このリポの `.claude/skills/` を `~/.claude/skills/` へ写す（下の「スキルもそろえる」）。
- 書き換えるときだけ、前の設定を `settings.json.bak-hooks-relay-<日時>` に残す。2回目は何も書かない（バックアップも増えない）。
- ★PC では auto mode が「自分の設定を書き換える操作」として AI の実行を止めることがある（[`../auto-mode/README.md`](../auto-mode/README.md)）。

## relay の動き（[`web-ios-android-relay.mjs`](web-ios-android-relay.mjs)）

checkout（`package.json` の name が `web-ios-android` で `.claude/hooks/` があるフォルダ）を次の順で探す:

1. 環境変数 `WEB_IOS_ANDROID_DIR`
2. 作業ディレクトリとその祖先。各階層で「そこ自身」と「その下の `web-ios-android`」（兄弟リポの形）
3. install.mjs が書いた `web-ios-android-relay.json` の `root`
4. 各 PC の決まった置き場所（`.claude/hooks/warn-long-running-session.mjs` の `findWebIosAndroidRoot` と同じ並び。片方を変えたらもう片方も）
5. `~/.claude/web-ios-android`（hook 専用の浅い clone）

- stdin・stdout・stderr・終了コードはそのまま通す。止めるかどうかは起動した hook だけが決める。
- 引数はファイル名だけ。パス区切り・`..` は受け付けない。
- checkout が無い・hook が無い・引数が不正のときは、既存の hook 群と同じく fail-open（起動せず exit 0、stderr に1行）。
- ★二重に走らせない（2026-12-05）: いまのプロジェクト（`CLAUDE_PROJECT_DIR`、無ければ stdin の `cwd` の git の最上位）が、
  同じ hook を同じイベント・同じ matcher で直接配線していれば（`.claude/settings.json` か `settings.local.json`）、relay は何もせず exit 0。
  web-ios-android 自身を開いたときに、ユーザー設定とプロジェクト設定で同じ hook が2回走っていたため。
  「同じ hook」と見なすのは、そのプロジェクトが web-ios-android の checkout のときか、プロジェクトの hook ファイルの中身が本体と同じとき。
  古いコピーを配線したプロジェクトでは、正本の方も走らせる。relay 経由の行は「直接の配線」に数えない。

## テスト

```
npx vitest run templates/hooks-relay/
```

一時ディレクトリを HOME・`~/.claude` に見立てる。本物の `~/.claude` には触らない。

## スキルもそろえる（2026-11-23）

`install.mjs` は hook の配線と一緒に、このリポの `.claude/skills/<名前>/` を `~/.claude/skills/<名前>/` へ丸ごと写す（正本はリポ側なので上書き。その PC だけの個人スキルには触らない）。
リポにスキルを足したら、各PCで走らせ直すだけで全プロジェクトに効く（AI が Remote Control で走らせる）。経緯: `_docs/DESIGN-anything-frontend-skill-2026-11-23.md`。
