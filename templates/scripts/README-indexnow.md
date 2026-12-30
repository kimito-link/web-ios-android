# 更新したページを Bing などへ知らせる（IndexNow）

Google 以外の検索エンジン（Bing・Yandex・Naver・Seznam・Yep など）に、
「このページが変わった」をすぐ知らせる仕組み。無料・登録不要・鍵はサイトに公開する値なので秘密の管理も要らない
（2026-12-28 採用。出どころは下の「経緯」）。

Google はこの仕組みに入っていない。**Yahoo! JAPAN にも届かない**（Yahoo! JAPAN の検索結果は Google の技術で作られているため）。
日本の検索の大半を占める Google と Yahoo! JAPAN には、sitemap.xml を Search Console に出しておく方が効く。
IndexNow で増えるのは Bing（と Bing の結果を使う DuckDuckGo・Yahoo! の海外版など）からの分。
参加している検索エンジンの一覧（公式）: https://www.indexnow.org/searchengines.json

## 仕組み

1. 自分で決めた鍵（8〜128 文字の英数字とダッシュ）を中身にした `<鍵>.txt` を、サイトの一番上に置く。
2. 更新したページの URL の一覧に同じ鍵を付けて `https://api.indexnow.org/IndexNow` へ送る。
3. 受け取った検索エンジンは、サイトの `<鍵>.txt` の中身が送られた鍵と同じかを確かめ、同じなら持ち主からの知らせとして扱う。
   1つの検索エンジンに送れば、参加しているほかの検索エンジンにも共有される。

仕様の出典: https://www.indexnow.org/documentation

## 道具

```bash
# まず送らずに、何が送られるかだけ見る
node templates/scripts/indexnow-submit.mjs --base https://reviewcheck.jp --key <鍵> --dry-run
# 送る（毎週はテンプレの workflow が回す）
node templates/scripts/indexnow-submit.mjs --base https://reviewcheck.jp --key <鍵> --days 8
```

- sitemap.xml と、robots.txt の `Sitemap:` に書いた sitemap を全部読み、`<lastmod>` が直近 `--days` 日（既定 8 日）のページだけ送る。sitemap index なら中の sitemap も読む（`--sitemap` を渡したときはその1本だけ）。
  ★sitemap.xml の外に sitemap を足したら robots.txt に書く。2026-12-28 まで道具は sitemap.xml しか読まず、doin の `sitemap-events.xml`（チャレンジのページ）は一度も送られていなかった（#575）。
- 1本まるごと `<lastmod>` が無い sitemap があると、そこで止める（終了コード 2）。そのページは一度も送られないので、黙って飛ばさない。
- 送る前に `<鍵>.txt` が本番で開けて中身が鍵と同じかを確かめ、違えば送らずに終了コード 2 で止める。
- 終了コード: 0=送った・送るものが無かった / 1=はねられた / 2=前提が欠けている（sitemap・鍵ファイルが読めない、lastmod が1本まるごと無い）。
- 送れなかった URL（通信失敗・429・鍵ファイルが読めない）は `--pending <ファイル>` に残し、直近 `--days` 日から外れても次の回で先に送る。残してから 28 日を超えたものは外す。`--dry-run` はファイルを書き換えない。金型は Actions の artifact `indexnow-pending`（公開 URL だけ。鍵は入れない）で次の月曜へ渡す（#575）。
- 判定は `lib/indexnow-core.mjs`（テスト: `lib/indexnow-core.test.mjs`）。
- 毎週回す金型: [`templates/workflows/indexnow-weekly.yml`](../workflows/indexnow-weekly.yml)（毎週月曜 9:00 JST・Secrets 不要）。

## 入れるときの注意

- **`<lastmod>` は本当に中身が変わった日にする。** ビルドした時刻を全ページに入れている sitemap
  （2026-12-28 時点の reviewcheck.jp がそう）だと、ビルドのたびに全ページが「更新」になり、毎週全部を送ることになる。
  ページ数が少ないうちは害は小さいが、送りすぎは 429（送りすぎ）やスパム扱いの元になるので、ページが増える前に直す。
  道具は [`sitemap-lastmod.mjs`](sitemap-lastmod.mjs)（各リポの `scripts/` に写し、`check-drift` の PAIRS で見張る）。
  ページ→元ファイルの対応表 JSON を各リポに置き、日付は次のどちらかで出す。分からないときはビルド日に戻さず止める。
  - **git**: 元ファイルを最後に変えたコミットの日。GitHub Actions でビルドするサイト（`actions/checkout` に `fetch-depth: 0`）。
    例: すれ違ひ・doin・エクソソーム。
  - **table**: 対応表に中身のハッシュと日付を持たせてコミットする。Vercel の Git 連携のように浅い clone でビルドするサイト。
    中身を変えた PR で `--update-table` を流し、CI と prebuild の `--check-table` が直し忘れを赤にする。例: kimito.link。
  - テストには `--check-map public/sitemap.xml`（履歴なしで、sitemap の全ページが対応表にあるかだけ見る）。
- 鍵はリポの Variables に入れる（Secrets にしない）。サイトに公開している値なので隠す意味がなく、隠すと設定の手間だけ増える。
- 送ったからといって必ず載るわけではない。載るかどうかは検索エンジンが決める。

## 経緯

2026-12-28、Claude Code で作った無料ツール集サイトを半年で Google 月10万表示にした個人の運用記録（X の記事）を読み、
この基盤に無かったものだけを採用した。採用したのは次の3つ。

| 記事のやり方 | ここでの形 |
|---|---|
| Bing などへ毎週月曜、直近8日の更新を IndexNow で送る | この道具と金型 |
| 5〜8位・表示60〜140・クリック0〜2 のページを、実際の検索語で1か所だけ直し、7日後に前後を比べる | [`README-seo-keyword-gap.md`](README-seo-keyword-gap.md)「クリックされないページを直す」と `lib/seo-ctr-loop-core.mjs` |
| 似た解説ばかりで AdSense に「有用性の低いコンテンツ」と落とされた→ツールを実際に動かした記録で書き直した | 同じ README の「似たページを量産しない」 |

採用しなかったもの:

- Search Console の「インデックス登録をリクエスト」を自作の Chrome 拡張で毎朝押す — 人の画面を機械に押させる作りで、
  AI は人の普段の Chrome に繋がない決まり（[`11-verification-rules.md`](../../docs/claude-md/11-verification-rules.md)）とも合わない。Google もページが多いときは sitemap を勧めている。
- 毎朝の見回り — 既に [`auto-debug-watch.yml`](../../.github/workflows/auto-debug-watch.yml) が毎晩全サイトを歩いている。
- 名前と説明文を1ファイルに足すと題名・OGP・構造化データ・sitemap が揃う作り — 作り方の考え方としては正しいが、
  サイトごとの作り（Next.js・Expo・静的HTML）に依存するので、共通の道具にはせず各サイトを作るときの指針にとどめる。
