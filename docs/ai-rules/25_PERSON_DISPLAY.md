# 25. 人の表示

> **今の到達点: 採用（2026-12-23、同日夕と 12-24 に更新）。** 対象は kimito.link シリーズの、人を出すすべてのアプリ（iOS・Android・Web・Chrome 拡張の画面）。
> なぜ要るか: りんくの指示（2026-12-23）。最初の版は「押すと、その人のアカウントに直接飛べるようにする」。同日夕の更新版で「押すと、その人の kimito.link のプロフィールページを開く。X などへは、そのページから飛ぶ。いきなり X へは飛ばさない」に変わり、見本（デモ）の人の決まりが足された。12-24 にさらに「サイトごとのオリジナルなページがある場合は、そのページを挟んだ上で」「全部その固有のプロフィールページを用意しておいて、その後に、そこから kimito.link に飛べるように」「全部 kimito.link シリーズで統一」に変わった（2 と 3）。
> 金型: [`templates/person-chip/`](../../templates/person-chip/README.md)／止める検査: `lint-pre-submission` の **CHECK 44**（[`check-person-display.mjs`](../../templates/scripts/check-person-display.mjs)）。
> 番号 24 は「直しを別の AI にレビューさせる」。
> 4 の棚卸しは 12-23 夕の版の記録。12-24 からの行き先は 5 の棚卸しが正。

## 1. 決まり（りんくの原文どおり）

### 人の表示（kimito.link シリーズ共通）
1. 人を出すところは全部、アイコン・アカウント名・@ID・フォロワー数をセットで出す。
2. 押すと、まずそのサービスの中のその人のプロフィールページを開く（すれ違ひなら足あとのページ）。そのページから kimito.link のプロフィールへ進める。X などへは kimito.link のページから飛ぶ。いきなり X へは飛ばさない。（2026-12-24 りんく）
3. kimito.link 自身では、kimito.link のプロフィールページがその人のページ。サービスにその人のページが無い人（利用者でない人）は、kimito.link のプロフィールを開く。本人にだけ「kimito.link でページを作る」を見せる。本人の操作なしに、ページを作ったり公開したりしない。
4. 取れていない数字は作らない。フォロワー数が無いときは「フォロワー未取得」と出す。
5. ゲストや退会した人は、押せない形にする。@ID や画像は出さない。

### 見本（デモ）の人
6. 存在しない人や、架空の @ID を出さない。
7. 見本には、ゆっくり3人（りんく・こん太・たぬ姉）を使う。3人がそれぞれ使っていて、お互いに参加している様子を見せる。
8. 見本には【デモ】と付け、本物の人数や順位には混ぜない。

読み方（AI が決めた細目）:
- 行き先の順（12-24）: ① そのサービスの人のページ（`inAppProfileHref`）→ ② 無ければ kimito.link のプロフィール `https://kimito.link/x-user/<小文字の名前>/`（`kimitoPersonHref`。公開ページがあればそこへ回り、無ければ kimito.link の中のプロフィール）→ ③ どちらも無い・ゲスト・退会は押せない。
- サービスの人のページには、4つ（アイコン・名前・@ID・フォロワー数）と「kimito.link のプロフィール」（`personCard().kimitoHref`）を必ず出す。X の @ID が分かる人なら全員に出す（公開ページの有無で出し分けない）。X へのボタンはサービスの人のページに置かず、kimito.link のページから。
- kimito.link のプロフィールページは `https://kimito.link/<X のユーザー名を小文字>`（kimitolink-linktree の `app/(public)/[username]`）。ページがあるか（`hasKimitoPage`）は、kimito.link の `GET /api/public-page/exists?u=a,b,c`（Clerk の登録と公開設定だけを見る・X は呼ばない・50人まで・CORS は *）を部品の `fetchKimitoPages()` で一覧ごとに1回聞いて決める（2026-12-23 追加、kimitolink-linktree#681）。聞けなければ無い扱い（`kimitoHref` は `/x-user/` になる。押した先 `href` はページの有無に関わらずサービスの人のページ、それも無ければ `/x-user/`）。
- 自分の札（ヘッダー・マイページ）も同じ4つを出す。押す先はほかの人と同じく、まずそのサービスの自分のページ（kimito.link 自身では自分の kimito.link のページ）。kimito.link のページが無ければ、本人にだけ「kimito.link でページを作る」を出す（押したら作る画面へ行くだけ）。
- 公開ページが無い人のアプリの中のプロフィール画面は、アイコン・名前・@ID・フォロワー数に、取れていれば bio を出す。本人にだけ `KIMITO_PAGE_PITCH`（見出し「詳しい内容は kimito.link のページで」と作るメリット4行）と「kimito.link でページを作る」（`KIMITO_CREATE_PAGE_HREF`）を添える（2026-12-23 りんく「使うメリットもちゃんと入れて」）。
- 「フォロワー 0人」は、取れた数が 0 のときだけ。取れていないのに 0・「—」・作った数を出さない。
- 見本の3人は X に実在するアカウント（@yukkurilink・@yukkurikonta・@yukkuritanunee）で、kimito.link のページもある（2026-12-23 に 200 を確かめた）。見本にフォロワー数を書き込まない。本物の数を取れたときだけ出し、取れなければ「フォロワー未取得」。
- キャラクターの絵・OG 画像（押せない絵）は対象外。

## 2. どう満たすか

| 決まり | 満たし方 |
|---|---|
| 4つをセット | `personCard({...})` が4つの表示用の値と `missing` を返す。画面の試験で `missing` が空かを見る |
| 押すとサービスの人のページ | `personCard().href` は `inAppProfileHref`、無ければ `kimitoPersonHref()`。X の URL にはならない |
| そこから kimito.link | サービスの人のページは `personCard().kimitoHref`（公開ページがあれば `kimitoProfileHref()`、無ければ `/x-user/`）へのボタンを出す |
| X へはプロフィールページから | `xProfileHref(username, shell)` はプロフィールページの画面（先頭に `person-link: profile-page` の印。12-24 からは kimito.link のページが本線）だけで使う。Capacitor の Android は `twitter://` で X アプリへ渡す（x.com を allowNavigation に入れているとアプリの中で X が開いて戻れないため） |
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
| Voice | トップの「声を頼める人」（`services/heroOwners.js`）・依頼ページ（`services/orderPage.js`）が X へ直行 | 札は Voice の声の主ページ（12-24 から。そこから kimito.link。見本の3人のように声の主ページが無い人は kimito.link） |
| すれ違ひ | すれ違った相手・近くの人が X へ（#272） | 札は足あとのページ（12-24 から。そこから kimito.link） |
| 動員ちゃれんじ | 動員のプロジェクトが #427 で X へ直行にした | 同じ。動員のプロジェクトへ Issue で渡す |
| エクソソーム・リバースハック・返信秘書・追憶 | X の人の表示は自分のアカウントだけ／別の配信サービスの人 | 自分の札に4つと kimito.link のページ。追憶は配信サービスの人なので対象外 |

## 5. 棚卸し（2026-12-24、12-24 の決まりに合わせて）

| サービス | その人のページ | 直したこと |
|---|---|---|
| kimito.link | 公開ページ `/<名前>`・無い人は `/x-user/<名前>/` | 変更なし（自分がそのページ） |
| すれ違ひ | 足あとのページ `/u/<slug>` | 一覧は先に足あとのページへ。足あとのページに「kimito.link のプロフィール」を全員に。「X で見る」は kimito.link のページへ |
| 動員ちゃれんじ | `/profile/<番号>`（利用者でない人は無し→kimito.link） | 一覧は先に `/profile` へ。そこに「kimito.link のプロフィール」 |
| Voice | 声の主ページ `/order/<名前>` | 一覧は先に `/order` へ。そこに「kimito.link のプロフィール」 |
| エクソソーム | 他人を出す画面が無い（自分の札だけ） | 変更なし |

★アプリ（iOS・Android）は JS を中に入れて出しているので、ストアの版を出すまで変わらない。「本番に出た」は Web と、アプリの版を分けて言う（12-24、iPhone 1.0.4 に入っていなかった）。
