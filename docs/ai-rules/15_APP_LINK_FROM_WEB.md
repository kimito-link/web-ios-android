# 15_APP_LINK_FROM_WEB — アプリがある Web サービスには、必ずアプリへの導線を入れる（全プロジェクト共通）

> **今の到達点: 採用（2026-11-22）。CLAUDE.md 冒頭「★★アプリがある Web にはアプリへの導線」の正本。**
> 役割: iPhone / Android のアプリがある Web サービス（LP・サイト・Web 版アプリの画面）には、**自分のアプリの App Store と Google Play への導線**を
> 必ず置く。公開中なのに無ければ、提出前の点検と週1の見張りが止める・知らせる。
> なぜ要るか: りんくの指示（2026-11-22「web系のもので、アプリがあるものは必ずアプリへの導線を入れて欲しい」）。
> 同じ日に本番を開いて数えたら、ストアに出ているアプリ（10サービス）のうち、Web のトップに自分のアプリへのリンクがそろっていたのは3件だけだった。
> 関連: [07_GROWTH_METRICS.md](07_GROWTH_METRICS.md)（北極星 LTV÷CPA）／[10_STORE_FIELDS.md](10_STORE_FIELDS.md)（ストア側の欄）／
> 入れ方の金型 [`templates/web/`](../../templates/web/README.md)／根拠の KB [`_docs/web-to-app-install-best-practices.md`](../../_docs/web-to-app-install-best-practices.md)。

## 0. 一言でいうと

**Web に来た人を、アプリに連れて行ける形にしておく。** 公式バッジ（App Store・Google Play）を、端末に合わせて出し分けて置き、
iPhone の Safari には `<meta name="apple-itunes-app">` の1行で純正バナーを出す。

## 1. なぜ事業に効くか（07 の物差しで）

| 物差し | 効き方 |
|---|---|
| CPA（下げたい） | 検索・SNS・紹介で Web に来た人は、広告費ゼロで来た人。そこからアプリに送れれば、アプリの入手単価がそのぶん下がる |
| LTV（上げたい） | アプリはホーム画面のアイコン・通知で戻ってこられる。Web だけの人より続きやすい |
| ストア順位 | ストア外から来た入手もダウンロード数に数えられ、ストア内の順位・検索の露出につながる |
| ガードレール | Web だけで用が済む人を邪魔しない。全画面をふさぐ「アプリを入れて」は出さない（Google 検索の評価も下がる） |

## 2. 決まり

1. **対象**: iPhone か Android のアプリがストアで公開中のサービスの Web すべて（LP・本体サイト・Web 版アプリの画面）。最低でもトップページ。
   公開前のストアは問わない（リンクが 404 になる）。公開されたら、その日から入れる。
2. **置くもの**（金型 [`templates/web/`](../../templates/web/README.md) をそのまま使う）:
   - 公式バッジ（自作のボタンにしない・画像を変えない・Google を Apple より小さくしない）
   - 端末で出し分け（iPhone→App Store だけ／Android→Google Play だけ／PC→両方）
   - iPhone の Safari 用バナー `<meta name="apple-itunes-app" content="app-id=<ascAppId>, app-argument=<そのページのURL>">`
     （Next.js なら `metadata.itunes.appId`）
3. **置き場所**: ファーストビューに固執しない。機能の説明・利用者の声・プライバシーの説明のあとに置き、長いページでは同じ導線をくり返す。
   スマホでは画面下に小さく固定してもよい（全画面をふさがない）。詳しくは KB §2。
4. **ニコニコに倣う：使いやすさが先、そのうえで CVR・LTV を上げ CPA を下げる**（2026-12-23 りんく「webからアプリをインストールしてもらう導線もニコニコを見習って欲しい」
   「まずはユーザーにとっての使いやすさは大事」「cvr LTV最大化 cpaの最小化めざして」。ニコ生の視聴ページを iPhone・Android の画面で開いて確かめた形）:
   - **Web はそのまま使えるようにする**。ページを開いただけでストアへ飛ばさない・全画面でふさがない・「スマホはアプリで」と Web の中身を閉じない。ストアへは押したときだけ。
     （ニコ生は番組を Web のまま見せ、操作の並びに「アプリで開く」を置くだけ。ニコ動のスマホブラウザ版を止めてアプリへ寄せた形は真似しない。）
   - **中身のあるページ（動画・放送・記事・プロフィール・結果）には「アプリで開く」**を、共有・あとで見ると同じ並びに小さく置く。押すとアプリの同じ画面、入っていなければ
     その端末のストア1つと「Web のまま見る」を並べたページ（金型 `app-open-button.html`・`app-open-fallback.html`）。開く用の住所は本番と別のサブドメインにする
     （同じドメインのリンクでは iPhone がアプリを開かない。ニコ生も `cas.nicovideo.jp/app/lv…` を使う）。入っているのに開かない人への説明も添える。
   - **ストアへのリンクに出所の印を付ける**（ニコ生は `utm_source=nicolive_spweb&utm_medium=watch&utm_campaign=launchapp&utm_content=lv…`）。
     App Store は `pt=<appleProviderToken>&ct=<サービス>_web_<場所>`、Google Play は `referrer=utm_source=<サービス>_web&utm_medium=<場所>&utm_campaign=web_install`
     （「アプリで開く」から来たものは `utm_campaign=app_open`）。これで App Store Connect・Play Console の入手元に Web 発の数が出て、
     置き場所ごとの CVR（押された数→入手）を [07](07_GROWTH_METRICS.md) §7 の成長の段の台帳で比べられる。`pt=` は会社で1つなので、AI が App Store Connect の
     キャンペーンリンクの画面から一度取って各リポの `app.config.json` の `stores.appleProviderToken` に入れる。
5. **アプリの中では出さない**（Capacitor・WebView で開いているときは隠す。金型がそうする）。
6. **リンクは自分のアプリの ID で**。同じ運営のほかのアプリへのリンク（相互リンク）は、自分のアプリへの導線の代わりにならない。
7. **新しいアプリを出したら**、[`templates/scripts/lib/app-links.json`](../../templates/scripts/lib/app-links.json) に1行足す
   （id・名前・直すリポ・Web の URL・ascAppId・playPackageName）。足すのも AI がやる。

8. **アプリの得の伝え方と出すきっかけ（ニコ動のスマホ Web に倣う）**（2026-12-24 りんく「ウェブ版とアプリ版の訴求は参考になるので、全体設計を参考にしてください」。ニコ動の動画ページの iPhone の画面）:
   - **取るもの**: 見出しは使う人の得を1つ（ニコ動「ニコ動アプリは会員登録が不要！」）、利点は2つまで、主ボタン「アプリで開く」のすぐ下に同じ幅の「Web で続ける」と ×、
     「アプリが入っているのに開かないとき」の説明。文言は各リポの `app.config.json` の `stores.appPitch`（見出し30字・利点40字×2）に置き、金型が読む。
     **そのアプリで本当にできることだけ**を書く（ストアの説明と食い違う得・まだ無い機能を書かない）。
   - **取らないもの**: 開いてすぐ画面の真ん中を覆う窓。Google は「アプリの案内も、中身を隠す窓は避け、画面の一部だけの帯にする」としている
     （[公式](https://developers.google.com/search/docs/appearance/avoid-intrusive-interstitials)）。検索から来た人の離脱と順位に響く。
   - **出し方**: 上の帯は iPhone の Safari のバナー（ニコ動の上の帯と同じ役。2 の apple-itunes-app）。得の案内は金型 `app-pitch-sheet.html` で、画面の下3割まで・暗幕なし・
     最初に開いたページでは出さず、同じ訪問の2ページ目からか、アプリの方が良くできる操作（通知を受け取る・履歴を残す など `data-app-pitch` を付けたもの）を押したときだけ。
     × か「Web で続ける」で14日出さない。入っていない人が開く用の住所で見るページ（`app-open-fallback.html`）にも同じ利点を並べる。

## 2.5 Web とアプリを行き来する（ニコ生の場面ごと）

2026-12-23 りんく「課金以外にもWEBネイティブの切り替えUIXUX　ニコ生をみならったものをすべての全体にいれたい」。
ニコ生の番組ページを iPhone・Android・PC の画面で開き、`.well-known` と行き先を確かめた形（KB §6.5）。**どの場面でも「見ていた中身」を見失わせない**のが芯。

| 場面 | ニコ生がしていること | うちの決まり（金型） |
|---|---|---|
| 共有された URL を押す | `live.nicovideo.jp/.well-known/apple-app-site-association` に `/watch/lv*` などを書き、assetlinks も置く。入っていればアプリの同じ番組、無ければ Web | 中身のあるページのパスを AASA（`apple-app-site-association.example`）と assetlinks に書く。**JSON で返す**（Web の画面の HTML が 200 で返るのは置いていないのと同じ）。アプリ側はそのパスで同じ画面を開く |
| Web のページで「アプリで開く」 | iPhone は別ドメイン `cas.nicovideo.jp/app/lv…`、Android は `intent://play/lv…;package=…;end`。入っていなければ App Store（`ct=app_lv…`）・Google Play | `app-open-button.html`（iPhone は開く用のサブドメイン、Android は intent://）。入っていない人には `app-open-fallback.html` |
| iPhone の Safari のバナー | ページごとに `app-argument=nicocas://play/lv…`（その番組） | `app-switch-meta.html`。**トップ以外のページで app-argument をトップのままにしない** |
| X などのアプリの中で押す | `al:*` と `twitter:app:*` をページごとに出す | 同じく `app-switch-meta.html` |
| PC で見る | 「アプリで開く」は出さず、インストールの案内へ | PC ではボタンを出さない（金型がそうする） |
| ログインしてから戻る | ログインの URL に `next_url=<今のページ>` | ログインの後は元のページへ戻す（ログインの決め方そのものは [26](26_WEB_APP_PARITY.md)） |

- 止める仕組み: `check-app-link.mjs --registry` が、本番の AASA・assetlinks が JSON で自分のアプリを指しているか、Safari のバナーに app-argument があるかを見て warn にする（アプリ側のリリースが要るので赤にしない）。
- アプリ側（ユニバーサルリンクの受け口・Associated Domains）はストアの審査を通るので、各アプリの次の版に入れる（Issue で渡す）。

## 3. 止める・知らせる仕組み（AI が自分で回す）

| いつ | 何が | 何をする |
|---|---|---|
| ストアに出す前 | `lint-pre-submission` の **CHECK 37**（`check-app-link.mjs`） | そのリポの Web のソースに、公開中のストアへの導線が無ければ **fail**。開いただけでストアへ飛ばす書き方（meta refresh・`location.replace`）も **fail**。Safari バナーが無い・ストアのリンクに出所の印（`ct=`・`referrer=`）が無いときは warn。Web のページが無いリポは skip |
| 週1（月曜）と一覧を変えたとき | `.github/workflows/app-link-watch.yml`（`check-app-link.mjs --registry`） | 一覧の全ページを本番でブラウザで開き、導線が無いページがあれば Issue（ai-task）を立てる。iPhone の画面で開いて2秒後に、窓やアプリの案内が画面の3割以上をふさいでいれば **fail**（§2 の8） |
| いつでも | `npm run app-link:check`（このキット）／`node scripts/check-app-link.mjs`（各リポ） | 同じ判定をその場で見る。`--offline` は公開中かを調べない |

- 公開中かは App Store の公開検索（iTunes Lookup）と Google Play のページで AI が自分で確かめる。ネットに出られないときは warn に下げる（赤にしない）。
- **判定しないこと**: 置き場所・文言・見た目の良し悪し、押された数、「アプリで開く」が中身のページにあるか・アプリの同じ画面が開くか（アプリごとに画面の作りが違うので、入れたときに Appium／エミュレータで AI が開いて確かめる）、`pt=` が正しいか。導線を入れたあとは、各サービスの数字（Web→ストアへのクリック）で配置を A/B テストする（KB §2・§7）。

## 4. Issue が立ったら（AI がやる）

1. ✗ の行の「直す場所」のリポで、金型を入れる（すでに導線の部品があればそれを使う。新しく作らない＝CLAUDE.md の実装前ルール）。
2. 作業ブランチ→PR→チェックが緑ならマージ→本番に出たのを `check-app-link.mjs --registry` で確かめる。
3. Issue に結果を書いて閉じる。人に「スマホで見て」と頼まない（ブラウザで iPhone / Android の画面にして自分で見る）。

## 5. 2026-11-22 時点の状況（はじめの棚卸し）

本番を Playwright で開いて数えた結果（`check-app-link.mjs --registry`）。

| サービス | Web | 結果 |
|---|---|---|
| WEBサイト健康診断 | web-health-check.link / app.web-health-check.link | 両方あり・Safari バナーなし |
| ゆっくりエクソソーム | yukkuri-exosome.link | 両方あり・Safari バナーなし |
| リバースハック | partner.reverse-re-birth-hack.com | 両方あり・Safari バナーなし |
| サイト侵害チェック | malwarecheck.site | App Store が無い（Google Play はある） |
| Kimito Link Voice | voice.kimito.link | 両方なし |
| 動員ちゃれんじ | doin.kimito.link / doin.kimito.link/lp | 両方なし |
| kimito.link | kimito.link | 両方なし |
| すれ違ひ通信 | surechigai.kimito.link | Google Play が無い（iPhone 版は公開前） |
| 追憶のきらめき ライブビュー | tsuioku-no-kirameki.com | Google Play が無い（iPhone 版は公開前） |
| AI返信秘書 | henshin-hisho.link | Google Play が無い（iPhone 版はまだ無い）。直す場所はトップの元 `kimito-link-reply-suggest` の `henshin-hisho-lp.html`（本体リポ `henshin-hisho` ではない。Issue #180） |

直すのは各リポの PR（または Issue ai-task）で進める。最新の状態は週1の見張りの出力を見る。
