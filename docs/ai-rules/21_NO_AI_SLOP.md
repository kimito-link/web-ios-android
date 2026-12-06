# 21. AIスロップを足さない（2026-12-06）

## なぜ

2026-12-06 りんく「全体設計としてこれにならないようにして」。元の資料は clockmaker（池田泰延）
「AIで失敗しがちなHTMLコーディング」（2026-12-05、<https://speakerdeck.com/clockmaker/261205-ai-slop>）。

AIスロップ＝パッと見は整っているのに、定番の装飾・浅い文章・古い書き方・要らない分岐が混ざった AI の出力。
このキットは LP・SEO ページ・ストア文言・SNS 文・アプリの画面を AI に量産させるので、放っておくと全サービスに同じ型が広がる。
実際に入れた日に数えたら、kimito-skill.link（`site/`）だけで紫のグラデ（`#667eea → #764ba2`、AI の定番そのもの）10か所・
rgba のカンマ書き104・古いメディアクエリ59・「〜を、〜。」の連発13ファイル・絵文字の多いページ22・nav 1つに aria-label 20 があった。

「frontend-design スキルを通す」と文章で書いても、書く瞬間には読まれない（[11_NO_REGRESSION.md](11_NO_REGRESSION.md) と同じ教訓）。
だから**PR の足した行を機械で見て赤にする**。

## 決まり

1. **PR の足した行に、下の型を入れない。** `templates/diagnostics/check-ai-slop.mjs` が no-regression の中で見る
   （このリポは `.github/workflows/no-regression.yml`、ほかのリポは配布用 `templates/workflows/no-regression.yml` を入れれば同じ検査が毎回 web-ios-android から取ってこられる）。
   昔からある行は見ない。触った所から直る。
2. **まだファイルでない文（SNS の下書き・ストアの説明文・メール文）は、出す前に通す。**

   ```
   node templates/diagnostics/check-ai-slop.mjs --stdin --as post.txt < 下書き.txt
   ```

3. **わざとなら、理由を残して通す。** その行に `slop-ok: 理由`（CSS/JS/HTML のコメント）か、PR 本文に
   `スロップ許可: C2（理由: 既存の部品と揃えるため）` を ID ごとに1行。まとめて全部を通す書き方は無い。
4. **型を避けるだけで終わらせない。** スライドの指摘どおり、紫をやめてベージュ＋明朝にしても「別の定番」に変わるだけ。
   見た目の方向は [`frontend-design`](../../.claude/skills/frontend-design/SKILL.md) と
   [`anything-frontend-art-direction`](../../.claude/skills/anything-frontend-art-direction/SKILL.md) で、実在の作品と制作者の理由から決める
   （経緯: [`DESIGN-frontend-design-skill-2026-10-31.md`](../../_docs/DESIGN-frontend-design-skill-2026-10-31.md)・
   [`DESIGN-anything-frontend-skill-2026-11-23.md`](../../_docs/DESIGN-anything-frontend-skill-2026-11-23.md)）。

## 見る型（ID は宣言に使う）

| ID | 型 | 代わりに |
|---|---|---|
| D1 | 紫〜藍のグラデーション（色相 245〜300°・Tailwind の purple/violet/indigo） | ブランド色から決める |
| D2 | 角丸＋片側だけの太線（`rounded` と `border-l-4` など） | 区切りは余白・面の差で |
| D3 | 画面の文言に絵文字 3 つ以上（★→※ は数えない） | 使わない。要るならアイコン部品 |
| D4 | `letter-spacing` 0.15em 以上 | 和文は詰めすぎより広げすぎが崩れる |
| W1 | 「〜を、〜。」構文が1ファイルで2回以上 | 普通の語順で言い切る |
| W2 | ポエム調の決まり文句（その先へ・寄り添う・紡ぐ・次世代の・唯一無二 など） | 何が・誰に・どう効くかを具体的に |
| W3 | 同じ文（20字以上）の繰り返し | 1か所にまとめる |
| W4 | 水増し（することができます・と言えるでしょう・いかがでしたか など） | 短く言い切る |
| C1 | `rgba(0, 0, 0, 0.5)` のカンマ書き | `rgb(0 0 0 / 50%)` |
| C2 | `@media (max-width: …)` / `min-width` | `@media (width <= 600px)` の範囲の書き方（境目の隙間が出ない） |
| C3 | 半端な数値（`0.31s`・`scale(1.078)`） | `0.3s`・`1.1`（0.15s のような5刻みは通す） |
| H1 | `<div role="dialog">` の自作モーダル | `<dialog>` と `command`/`commandfor` |
| H2 | 標準の要素と同じ role・`aria-hidden="false"`・nav が1つなのに aria-label | 標準の HTML で足りる所に ARIA を足さない（二重読み上げ） |
| J1 | 主要ブラウザが対応済みの機能の有無分岐（ResizeObserver・IntersectionObserver・fetch・animation-timeline・WebGPURenderer の手動フォールバック） | 分岐ごと消す |

文章の型（W）は人が読む所だけに当てる: 画面のファイル（html/jsx/tsx/vue/svelte/astro/php）と、
`store-assets/`・`content/`・`posts/`・`sns/`・`site/`・`public/`・`lp/`・`copy/`・`fastlane/metadata/` の下の md/txt/json。AI どうしの設計書・規則文書は見ない。

## この検査が判定しないこと

- 中身が薄いか・役に立つかは測れない。測れるのは型だけ。
- キーボードとスクリーンリーダーで本当に使えるかは見ない（Playwright の検査の仕事）。
- 昔からある行。`site/` の既存の型は Issue で別に片づける。

## 型を足すとき

AI の出力に新しい定番の型を見つけたら、`check-ai-slop.mjs` の `LINE_RULES`（1行で決まるもの）か `findInFile`（ファイル全体で数えるもの）に足し、
`--selftest` に「赤になる例」と「緑のままの例」を1つずつ足す。この表にも1行足す。
