# 25. 人の表示

> **今の到達点: 採用（2026-12-23、同日夕に更新）。** 対象は kimito.link シリーズの、人を出すすべてのアプリ（iOS・Android・Web・Chrome 拡張の画面）。
> なぜ要るか: りんくの指示（2026-12-23）。最初の版は「押すと、その人のアカウントに直接飛べるようにする」。同日夕の更新版で「押すと、その人の kimito.link のプロフィールページを開く。X などへは、そのページから飛ぶ。いきなり X へは飛ばさない」に変わり、見本（デモ）の人の決まりが足された。
> 金型: [`templates/person-chip/`](../../templates/person-chip/README.md)／止める検査: `lint-pre-submission` の **CHECK 44**（[`check-person-display.mjs`](../../templates/scripts/check-person-display.mjs)）。
> 番号 24 は「直しを別の AI にレビューさせる」。

## 1. 決まり（りんくの原文どおり）

### 人の表示（kimito.link シリーズ共通）
1. 人を出すところは全部、アイコン・アカウント名・@ID・フォロワー数をセットで出す。
2. 押すと、その人の kimito.link のプロフィールページを開く。X などへは、そのページから飛ぶ。いきなり X へは飛ばさない。
3. kimito.link の公開ページがまだ無い人は、アプリの中のプロフィール画面を出す。本人にだけ「kimito.link でページを作る」を見せる。本人の操作なしに、ページを作ったり公開したりしない。
4. 取れていない数字は作らない。フォロワー数が無いときは「フォロワー未取得」と出す。
5. ゲストや退会した人は、押せない形にする。@ID や画像は出さない。

### 見本（デモ）の人
6. 存在しない人や、架空の @ID を出さない。
7. 見本には、ゆっくり3人（りんく・こん太・たぬ姉）を使う。3人がそれぞれ使っていて、お互いに参加している様子を見せる。
8. 見本には【デモ】と付け、本物の人数や順位には混ぜない。

読み方（AI が決めた細目）:
- kimito.link のプロフィールページは `https://kimito.link/<X のユーザー名を小文字>`（kimitolink-linktree の `app/(public)/[username]`）。ページがあるか（`hasKimitoPage`）は、kimito.link の `GET /api/public-page/exists?u=a,b,c`（Clerk の登録と公開設定だけを見る・X は呼ばない・50人まで・CORS は *）を部品の `fetchKimitoPages()` で一覧ごとに1回聞いて決める（2026-12-23 追加、kimitolink-linktree#681）。聞けなければ無い扱い（アプリの中のプロフィールへ）。
- 自分の札（ヘッダー・マイページ）も同じ4つを出す。押す先は自分の kimito.link のページ。無ければ「kimito.link でページを作る」を出す（押したら作る画面へ行くだけ）。
- 公開ページが無い人のアプリの中のプロフィール画面は、アイコン・名前・@ID・フォロワー数に、取れていれば bio を出す。本人にだけ `KIMITO_PAGE_PITCH`（見出し「詳しい内容は kimito.link のページで」と作るメリット4行）と「kimito.link でページを作る」（`KIMITO_CREATE_PAGE_HREF`）を添える（2026-12-23 りんく「使うメリットもちゃんと入れて」）。
- 「フォロワー 0人」は、取れた数が 0 のときだけ。取れていないのに 0・「—」・作った数を出さない。
- 見本の3人は X に実在するアカウント（@yukkurilink・@yukkurikonta・@yukkuritanunee）で、kimito.link のページもある（2026-12-23 に 200 を確かめた）。見本にフォロワー数を書き込まない。本物の数を取れたときだけ出し、取れなければ「フォロワー未取得」。
- キャラクターの絵・OG 画像（押せない絵）は対象外。

## 2. どう満たすか

| 決まり | 満たし方 |
|---|---|
| 4つをセット | `personCard({...})` が4つの表示用の値と `missing` を返す。画面の試験で `missing` が空かを見る |
| 押すと kimito.link | `personCard().href` は `kimitoProfileHref()`（ページがある人）か `inAppProfileHref`（無い人）。X の URL にはならない |
| X へはプロフィールページから | `xProfileHref(username, shell)` は kimito.link のプロフィールページの画面（先頭に `person-link: profile-page` の印）の「X で見る」だけで使う。Capacitor の Android は `twitter://` で X アプリへ渡す（x.com を allowNavigation に入れているとアプリの中で X が開いて戻れないため） |
| ページの有無 | `fetchKimitoPages(names)` が `Map<小文字の名前, boolean>` を返す。答えを `hasKimitoPage` に渡す |
| ページを作る | `personCard().createPage` が本人でページが無いときだけ true |
| フォロワー未取得 | `formatFollowers()` が数の無いとき「フォロワー未取得」を返す |
| ゲスト・退会 | `personCard({ status: 'guest' / 'deleted' })` は href・@ID・画像なし、`clickable: false` |
| 見本 | `DEMO_PEOPLE`（ゆっくり3人）と `DEMO_BADGE`（【デモ】）。`personCard({ demo: true })` で3人以外なら `missing` に `demoPerson` |

各リポは `templates/person-chip/person-link.mjs` を **1か所だけ** にコピーし、先頭の `person-link: canonical` の印を残す（TypeScript のリポは同じ中身の .ts、ブラウザに直接読ませるリポは同じ中身の IIFE にしてよい）。

## 3. 止める仕組み（AI が自分で回す）

| いつ | 何が | 何をする |
|---|---|---|
| ストアに出す前 | `lint-pre-submission` の **CHECK 44** | X のプロフィールの URL を決まった部品の外で組んだら **fail**。部品の `xProfileHref` を、プロフィールページの印の無い画面で使ったら **fail**（札から X へ直接飛んでいる）。部品が古い版（`kimitoProfileHref` が無い）・部品が無いのに @ID とフォロワー数を出す・部品が2つ・試験が無いは warn |
| いつでも | `node scripts/check-person-display.mjs`（各リポ）／`npm run person-display:check:selftest`（このキット） | 同じ判定をその場で見る |

- 数えないもの: 共有・フォロー・ログインの URL（`intent/`・`i/`・`share` など）、コメントの中、サーバーだけのファイル（`server/`・`api/`・`scripts/`）。
- 判定しないこと: 画面の札に4つが本当に出ているか・見本の人が3人だけか（画面の数だけ違う）。部品の試験（`missing`）と、各アプリで Playwright／エミュレータで撮って AI が見る。

## 4. 棚卸し（2026-12-23 夕、コードで調べた）

| アプリ | 今（最初の版で X へ直接にしていた所） | 直すこと |
|---|---|---|
| kimito.link（linktree） | 分析の「フォローしてくれた人」が X へ直行（`components/dashboard/XProfileRowLink.tsx`） | 札は kimito.link のページ／ダッシュボード内の表示へ。公開プロフィールページ（`app/(public)/[username]`）に `profile-page` の印を付け、そこから X へ |
| Voice | トップの「声を頼める人」（`services/heroOwners.js`）・依頼ページ（`services/orderPage.js`）が X へ直行 | 札は kimito.link のページ（無ければ Voice の声の主ページ） |
| すれ違ひ | すれ違った相手・近くの人が X へ（#272） | 札はアプリ内のプロフィール（無ければ）／kimito.link のページ |
| 動員ちゃれんじ | 動員のプロジェクトが #427 で X へ直行にした | 同じ。動員のプロジェクトへ Issue で渡す |
| エクソソーム・リバースハック・返信秘書・追憶 | X の人の表示は自分のアカウントだけ／別の配信サービスの人 | 自分の札に4つと kimito.link のページ。追憶は配信サービスの人なので対象外 |
