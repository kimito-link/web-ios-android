# claude-desktop-folders — Claude アプリの Remote Control 登録フォルダを、画面なしで読んで判定する

> **今の到達点: 試作（2026-12-03・Issue #296）。** 読むだけと判定まで。外す操作（ファイルの書き換え）はまだ入れていない（下の「外し方」）。
> 正本の決まり: [`docs/ai-rules/08_NO_HUMAN_HANDS.md`](../../docs/ai-rules/08_NO_HUMAN_HANDS.md) §5（棚卸しの表）。

## 何のためか

Claude アプリ（デスクトップ）の Remote Control に登録できるフォルダには上限（6個）がある。2026-12-03 に満杯になったとき、
アプリは自分の画面を画面取り込みから隠すので AI は computer use で外せず、しかも司令塔は**登録状況を確かめずに**外す候補を推測で出した
（出した Desktop・`D:\TripKit\github` は実際は6個に入っていなかった）。この道具は、

1. 登録一覧がアプリのどのファイル・どのキーにあるかを、データフォルダを**読むだけ**で探す
2. 新しく登録する前に「親が入っているから足さない／空きがある／重複を外せば空く／満杯」を**一覧から**判定する

ことで、外す・足さないを推測なしで決められるようにする。

## 決まり: 個別のリポを登録しない。親の `github` を1つ登録する

Remote Control はフォルダの中のリポを全部使えるので、`github` を1つ登録すれば足りる。新しく登録する前に、必ず `--plan` で判定する。

- `skip`（親が登録済み）→ 足さない。そのまま親フォルダで作業する（`git -C <リポ>` や `cd`）。
- `add-replace` → 親を足し、中に入っている個別の登録を外す。
- `remove-then-add` → 他の登録の中に含まれている登録（親が既に入っているもの）を外してから足す。
- `full` → 外しても困らない重複が無い。推測で外さず、親フォルダへの集約を計画する。

## 使い方（AI が Remote Control でその PC 上で走らせる）

```powershell
cd "C:\Users\info\OneDrive\デスクトップ\Resilio\github\web-ios-android"
# 1) 読むだけ。パスの入っている場所（ファイル::キー）を全部並べる
node templates/claude-desktop-folders/folders.mjs
# 2) list_devices で分かった登録フォルダを渡す → 一致する場所に ★、判定も出す
node templates/claude-desktop-folders/folders.mjs --list '["C:\\Users\\info\\OneDrive\\デスクトップ\\Resilio\\github"]' --plan "C:\\Users\\info\\OneDrive\\デスクトップ\\Resilio\\github\\line-bot"
```

- 登録一覧は、まず `list_devices` の結果をそのまま `--list` に渡す（推測で組み立てない）。
- 結果は `~/.ai-runs/claude-desktop-folders/state.json` に書かれる。AI はそれを読んで続きを決める。
- 読む場所: Windows `%APPDATA%\Claude`・`%LOCALAPPDATA%\AnthropicClaude`、Mac `~/Library/Application Support/Claude`、Linux `~/.config/Claude`。
  キャッシュ・ログ・VM 等の大きなフォルダは読まない。JSON と `Local Storage\leveldb` の生データからパスを拾う。
- ★が付いた場所（`exact` = 中身が `list_devices` と同じ）が、アプリが登録一覧を持っている場所。Issue #296 の調査1はこれで答えが出る。
  一致する場所が無ければ、一覧はファイルの外（サーバー側）にある可能性が高い。そのときは state.json の `places` を Issue に残す。

## 外し方（まだ道具に入れていない。理由つき）

- **ファイルを書き換えて外すのは、★`exact` の場所が分かってから**。Electron アプリは起動中に設定を持っていて、終了時に上書きし直すことがあるので、
  書き換えるならアプリを終了してから・元のファイルを控えに取ってから行い、再起動後にもう一度この道具で読んで外れたことを確かめる。
- 一覧がサーバー側にある（★が付かない）なら、ファイルの書き換えでは外れない。Remote Control の公式の操作（CLI・API）で外せるかを先に1回叩いて確かめる。
- auto mode が止めた場合は、その理由（他アプリの設定の書き換え）を Issue に残す。外すのは登録の整理で、消す・お金・戻せない操作ではない
  （控えから戻せる）。

## 試験

```bash
node templates/claude-desktop-folders/folders.test.mjs   # npm run claude-desktop-folders:selftest
```

一時フォルダに偽のデータフォルダを作って読む。本物の設定には触らない（書き換えないことも試験で確かめている）。
