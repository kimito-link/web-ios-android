# 25. 人の表示

> **今の到達点: 採用（2026-12-23 20:07 JST に改定）。** 対象は X のアカウントの人を出す kimito.link シリーズのすべてのアプリ（iOS・Android・Web・Chrome 拡張の画面）。
> なぜ要るか: りんくの指示。同じ日の朝は「押すとその人の X へ直接」だったが、夜に「押すと kimito.link のプロフィールページ。X へはそのページから」に改めた（下の §1 が今の原文）。
> 金型: [`templates/person-chip/`](../../templates/person-chip/README.md)／止める検査: `lint-pre-submission` の **CHECK 44**（[`check-person-display.mjs`](../../templates/scripts/check-person-display.mjs)）。
> 番号 24 は「直しを別の AI にレビューさせる」。

## 1. 決まり（りんくの原文どおり）

人の表示（kimito.link シリーズ共通）:

1. 人を出すところは全部、アイコン・アカウント名・@ID・フォロワー数をセットで出す。
2. 押すと、その人の kimito.link のプロフィールページを開く。X などへは、そのページから飛ぶ。いきなり X へは飛ばさない。
3. kimito.link の公開ページがまだ無い人は、アプリの中のプロフィール画面を出す。本人にだけ「kimito.link でページを作る」を見せる。本人の操作なしに、ページを作ったり公開したりしない。
4. 取れていない数字は作らない。フォロワー数が無いときは「フォロワー未取得」と出す。
5. ゲストや退会した人は、押せない形にする。@ID や画像は出さない。

見本（デモ）の人:

6. 存在しない人や、架空の @ID を出さない。
7. 見本には、ゆっくり3人（りんく・こん太・たぬ姉）を使う。3人がそれぞれ使っていて、お互いに参加している様子を見せる。
8. 見本には【デモ】と付け、本物の人数や順位には混ぜない。

読み方（AI が決めた細目）:
- 「kimito.link のプロフィールページ」＝ `https://kimito.link/<小文字の名前>/`（本体の `buildPublicProfileUrl` と同じ形）。
- 公開ページがあるかは kimito.link の `GET /api/public-page/exists?u=a,b,c`（最大50人・1時間キャッシュ・誰でも読める）で聞く。答えが来るまで・聞けなかったときは「まだ分からない」として、アプリの中のプロフィールへ（勝手に「無い」と決めない）。
- アプリの中のプロフィール画面には「X で見る」を置いてよい（X の URL を使ってよいのはここだけ）。アプリにプロフィール画面が無ければ、ページが無い人の札は押せない形にする。
- 「kimito.link でページを作る」の行き先は `https://kimito.link/dashboard/`（ログインして本人が作る）。こちらからページを作る・公開する処理は書かない。
- フォロワー数 0 は取れている数なので「フォロワー 0人」。null・負・NaN が「フォロワー未取得」。
- ゲスト＝ログインしていない参加者・匿名の参加者。名前は「ゲスト」、退会した人は「退会したユーザー」。
- 見本の3人は `DEMO_PEOPLE`（@yukkurilink・@yukkurikonta・@yukkuritanunee。どれも実在し kimito.link の公開ページがある）。見本の数字（参加人数・順位・歩数など）も本物の集計に足さない。
- 自分の札（ヘッダー・マイページ）も同じ4つを出す。押す先も同じ（自分の kimito.link のページ、無ければアプリの中の自分のプロフィール＋「kimito.link でページを作る」）。
- キャラクターの絵・OG 画像（押せない絵）は対象外。

## 2. どう満たすか

| 決まり | 満たし方 |
|---|---|
| 4つをセット | `personCard({ iconUrl, name, username, followers, hasKimitoPage, inAppProfileHref, status, isSelf })` の値で並べる。画面の試験で `missing` が空かを見る |
| 押すと kimito.link | 札の `href` は `personHref()` が決める（ページあり→kimito.link、無い・分からない→`inAppProfileHref`、どちらも無い→押せない）。X の URL は返さない |
| ページの有無 | `fetchKimitoPages(names)` で一覧の人をまとめて1回聞く（`Map<小文字の名前, boolean>`） |
| 本人にだけ「ページを作る」 | `personCard().showCreatePage`／`createPageHref`（`isSelf` で、ページが無いと分かったときだけ true） |
| フォロワー未取得 | `formatFollowers()` が取れていない数を「フォロワー未取得」にする。欄を消さない |
| ゲスト・退会 | `status: 'guest' | 'deleted'` で、押せない・@ID と画像と数を出さない札になる |
| 見本 | `demoPersonCard('rinku' | 'konta' | 'tanunee')`。名前に【デモ】、`demo: true`。数える所で `demo` を見て外す |
| プロフィール画面の「X で見る」 | `xProfileHref(username, shell)`。Capacitor の Android だけ `twitter://`（アプリの中で X の Web が開いて戻れないのを避ける） |

各リポは `templates/person-chip/person-link.mjs` を **1か所だけ** にコピーし、先頭の `person-link: canonical` の印を残す（TypeScript のリポは同じ中身の .ts にしてよい）。

## 3. 止める仕組み（AI が自分で回す）

| いつ | 何が | 何をする |
|---|---|---|
| ストアに出す前 | `lint-pre-submission` の **CHECK 44** | X のプロフィールの URL（`x.com/${…}`・`'twitter.com/' + …`・`twitter://user`）を決まった部品の外で組んでいたら **fail**。部品が古い版（`kimitoProfileHref`・`personHref` が無い＝札から X へ飛ぶ版）でも **fail**。@ID とフォロワー数を出す画面があるのに部品が無い・部品が2つ・部品の試験が無いは warn |
| いつでも | `node scripts/check-person-display.mjs`（各リポ）／`npm run person-display:check:selftest`（このキット） | 同じ判定をその場で見る |

- 数えないもの: 共有・フォロー・ログインの URL（`intent/`・`i/`・`share` など）、コメントの中、サーバーだけのファイル（`server/`・`api/`・`scripts/`）。
- 判定しないこと: 画面の札に4つが本当に出ているか・見本が3人だけか（画面の数だけ違う）。各アプリで Playwright／エミュレータで撮って AI が見る。

## 4. 棚卸し（2026-12-23 夜、コードで調べた）

| アプリ | 今 | 直すこと |
|---|---|---|
| kimito.link | 朝のルールで札から X へ（`lib/x/x-profile-link.ts`） | 別のスレッドが本体側を直す。札の行き先を公開ページへ |
| すれ違ひ | 朝のルールで部品（`lib/x/person-link.ts`）を入れ、札から X へ | 部品を今の版にし、札を kimito.link／相手のページ（`/u/<slug>`）へ |
| 動員ちゃれんじ | 参加者・応援・ランキングはアプリ内のプロフィールへ。`lib/x-profile.ts` が部品の外で X の URL を組む | 部品を入れ、札を kimito.link／アプリ内のプロフィールへ |
| Voice | 朝のルールで部品（`js/modules/person-link.js`）を入れ、札から X へ | 部品を今の版にし、札を kimito.link／声の主のページへ |
| エクソソーム | 人の表示は自分の札だけ | 自分の札を kimito.link／「kimito.link でページを作る」へ |
