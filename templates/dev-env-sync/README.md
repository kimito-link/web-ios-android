# dev-env-sync — 別のPCに同じ開発環境を1コマンドで揃える

メインPC(デスクトップ)で開発しているリポを、ノートなど別のPCでも同じ状態で開発・拡張読み込みできるようにする。

```powershell
node C:\Users\info\ai-repos\web-ios-android\templates\dev-env-sync\sync.mjs --open-chrome
```

- リポ一覧と拡張の読み込み先は `repos.json`(読み込み先は各リポの `extension-verify.json` の `extensionDir` と同じ)。
- クローンは web-ios-android と同じ親フォルダ(既定 `C:\Users\info\ai-repos`)に並べる。tsuioku などの npm script が `../web-ios-android` を参照するため。
  **Resilio などの同期フォルダには置かない**(`.git` と `node_modules` が別PCとぶつかる)。
- 正本は GitHub。メインPCの作業は push / マージ済みのものだけが届く。未push の作業は届かない(各リポの `unpushed` に手元の未push が出る)。
- 未コミット変更は消さない。build の生成物(`buildOutputs`)だけの差分は戻してから pull し、build で作り直す。
- gitignore されていて clone に来ないが拡張が import する手元ファイル(`localFiles`。例: 返信サジェストの `sw/constants.local.js`)は、無ければリポの雛形(鍵は空)からコピーする。あれば上書きしない。これが無いと service worker が読み込めず「Service Worker (無効)」になる。
- 2回目以降は lock が変わったリポだけ `npm ci` する。
- 結果: `<root>/dev-env-state.json`(道具の版・各リポのブランチ/最終コミット/警告)、`<root>/ext-paths.txt`(読み込み先。1つ目はクリップボードにも入る)。

## 拡張を Chrome に入れる

- 初回だけ: `chrome://extensions` → デベロッパーモード ON → 「パッケージ化されていない拡張機能を読み込む」で `ext-paths.txt` の各パスを選ぶ。
- 以後はコード更新のたびに `sync.mjs` を流して、拡張カードの再読み込みボタン。
- AI は人の普段の Chrome に繋がない(リモートデバッグで読み込みを代行しない)。

## コミット

- 署名鍵が無いPC(ノートなど)ではローカルでコミットしない。`gh api` で `PUT repos/<owner>/<repo>/contents/<path>`(branch 指定)を使い、GitHub 側でコミットを作る。鍵は持ってこない・署名も外さない。

## オプション

| 引数 | 意味 |
|---|---|
| `--root <dir>` | クローンを置く親フォルダ |
| `--branch <repo>=<branch>` | 既定ブランチ以外を使う |
| `--no-install` / `--no-build` | npm ci / build を飛ばす |
| `--open-chrome` | 最後に `chrome://extensions` を開く |
| `--dry-run` | git・npm・ファイル書き込みをしない |
