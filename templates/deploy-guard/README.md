# templates/deploy-guard — 公開の前に本番と比べて、元から動いていたものを消す公開を止める

正本のルール: [`docs/ai-rules/11_NO_REGRESSION.md`](../../docs/ai-rules/11_NO_REGRESSION.md)（§2 の「Web を公開する直前・直後」）

2026-12-05、worktree から `npm run deploy:site` したら gitignore のデータが無く、本番の /hub/status/・/hub/revenue/ が
「未収集」の空ページで上書きされた。「元から動いていたもの」を一覧だけでなく**本番そのもの**から機械が知り、公開の直前に比べる。

## 何をするか

`compare-production.mjs --dir <公開フォルダ> --url <本番URL>` が、本番の sitemap.xml・本番ページ内のサイト内リンク・
設定の `pages`・`features.json` の smoke のパスから本番のページを集め、成果物の全 HTML と比べる。次のどれかで exit 1（公開しない）:

| 止める条件 | 既定のしきい値 |
|---|---|
| 本番にあるページが成果物に無い | — |
| 本文の文字数・リンク数・表の行数が大きく減った | 半分を超えて減り、かつ 本文 200 字／リンク 3／行 3 以上減った |
| 「未収集」「no data」など空を示す目印が、本番に無いのに出た | 目印は `DEFAULTS.emptyMarkers`＋設定の `emptyMarkers` |
| 本番に出ている id・data-testid・サイト内 href が消えた | — |

しきい値の根拠（実測）は `compare-production.mjs` の `DEFAULTS` の上に書いた。本番が読めないときは exit 2（公開しない）。
認証などで読めないページは「比べられなかった」と出し、成果物だけの自己検査（空の目印・本文 80 字以上）は必ず行う。

公開の直後は `templates/scripts/deploy-cloudflare-pages.mjs` が、全 HTML が本番で成果物と一致し `features.json` の smoke が通るかを確かめ、
外れたら Cloudflare Pages API で公開前に控えた本番デプロイへ自動で戻して exit 1（`CLOUDFLARE_API_TOKEN` が要る）。

## 入れ方（AI がやる）

1. `package.json` の公開スクリプトで、生成の後・公開の前に挟む（このリポの `deploy:site` が見本）。公開せず比べるだけの `deploy:…:check` も足す。
2. リンクから辿れない本番ページがあれば、リポ直下の `deploy-guard.json` の `pages` に書く。

## 意図した削除・縮小を通す

1件ずつ、対象と理由を書く（`消してよい: 名前（理由）` と同じ作法。完全一致で照らす）:

```
node templates/deploy-guard/compare-production.mjs --dir site --url https://kimito-skill.link --allow "/old-page/（新ページに統合したため）" --allow "/ href=/old-page（同上）"
```

続けて使う宣言は `deploy-guard.json` の `allow` に書き、公開が済んだら消す。本番がまだ無い初回だけ `--first-deploy`。
機械用の結果は `--json <file>`（どのページの何が減ったか）。
