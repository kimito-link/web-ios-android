# Web→アプリDL導線 ベストプラクティス ナレッジベース

ホームページ/LP から iOS・Android アプリの **インストールを最大化** するための導線設計KB。
対象: 日本市場・日本語UX中心、無料（課金なし）のセルフケア/健康習慣系アプリ。
金型は [`../templates/web/`](../templates/web/)。
**アプリがある Web には導線を必ず置く**のが全体ルール（[`docs/ai-rules/15_APP_LINK_FROM_WEB.md`](../docs/ai-rules/15_APP_LINK_FROM_WEB.md)、点検は `check-app-link.mjs`）。

> **出典の質**: バッジ規定（Apple/Google公式）・Firebase Dynamic Links停止・健康アプリ要件は
> **一次情報（Apple/Google公式）で確証**。CTA配置/反復/単一化/スティッキー/PWA摩擦は
> マーケティングブログ起点で外部A/Bテスト事例の裏付けあり（数値は方向性の根拠として扱い、
> 自サイトで必ずA/Bテストする）。調査時点 2026-06。バッジ規定は随時更新されるため実装前に再確認。

---

## TL;DR

1. **公式バッジを使う・自作ボタンで代替しない**（Apple/Google公式、確度高）。
2. **両バッジは同じ高さに揃え、Google を Apple より小さくしない**（Google公式、確度高）。
3. **Apple の "App Store" は英語のまま**。日本語化されるのは「Download on the」→「で入手」部分のみ。
4. **CTAはファーストビュー固執より、文脈を読ませた後＋反復配置**（健康系は安心材料を読んでから決める）。
5. **主要CTAは1つに絞る**（複数CTA競合は避ける）。
6. **UAでストア出し分け**（iOS→App Store / Android→Play / PC→両方）。
7. **iOS Smart App Banner はメタタグ1行**でSafariに純正バナー（SDK不要）。
8. **Firebase Dynamic Links は 2025-08-25 に完全停止**。新規採用厳禁、既存リンクは404。
9. **PWAは主役にしない**（ホーム追加操作が不明瞭で離脱）。ネイティブDLを主、PWAは補助。
10. **健康アプリは Google Play で申告フォーム＋公開URLのプライバシーポリシー必須**。

---

## 1. 公式バッジ（最重要・規約準拠）

- **Apple**: 公式バッジを使用必須。`"App Store"` は常に英語、翻訳・独自ローカライズバッジ作成は禁止。
  apple.com のアイコン/ロゴ/画像の流用も禁止。日本語バッジの表記は **「App Storeで入手」**。
  > Apple Marketing Guidelines: *"The service mark App Store always appears in English. Never translate App Store or create your own localized badge."*
  - 出典: https://developer.apple.com/app-store/marketing/guidelines/
- **Google**: ダウンロード誘導には primary logo lockup ではなく **「Get it on Google Play」バッジ**を使う。
  他ストアバッジと並べる場合、**Google バッジは同サイズか、それ以上**にする。
  > *"make sure the Google Play badge is the same size or larger than the other badges."*
  - 出典: https://partnermarketinghub.withgoogle.com/brands/google-play/visual-identity/badge-guidelines/
- **取得元URL**（`fetch-store-badges.mjs` で再現）:
  - Apple: `https://toolbox.marketingtools.apple.com/api/v2/badges/download-on-the-app-store/black/ja-jp`
  - Google: `https://play.google.com/intl/ja/badges/static/images/badges/ja_badge_web_generic.png`

## 2. CTAの配置・個数

- **ファーストビュー固執は誤り**（"主要CTAは必ず above the fold" は反証 0-3）。高意図ユーザー向けには
  上部が有効だが、**文脈・機能説明・社会的証明が必要な場合は下部CTAの方が高CVR**。
  長いページは**キー情報セクションごとに同一CTAを反復**。
  - 出典: landingpageflow.com / bitly.com（A/Bテスト事例: 下部CTA +20〜304%, Moz +52%）
- **主要CTAは1つに絞る**（"Download/Watch Demo/Subscribe" を同時に並べない）。
  Unbounce 18,639ページ分析で単一CTAページが最高CVR。
  - 出典: tyrads.com / Unbounce
- **スティッキー/フローティングCTAはモバイルで強い**（親指ゾーンに常時表示）。
  - 出典: landingpageflow.com / Online Dialogue（モバイル29%勝率）

## 3. デバイス出し分け

- UAで **iOS→App Store単独 / Android→Play単独 / PC等→両方** を出し分けると摩擦が下がる。
- iPad（iPadOS 13+ は `MacIntel` を名乗る）は `maxTouchPoints>1` で iOS 扱いにする。
- 両方並べる場合、CSSで高さを統一し Google を小さくしない（§1のGoogle要件）。

## 4. Web→ストア→初回起動の摩擦低減（技術）

- **iOS Smart App Banner**: `<meta name="apple-itunes-app" content="app-id=..., app-argument=...">` の
  1行で iOS Safari に純正バナー。SDK不要。**ただしメタタグ単体では deferred deep link は提供しない**
  （「新規ユーザーに文脈保持」主張は反証 0-3）。Safari 以外・Android では作用しない。
  - 出典: airbridge.io / branch.io
- **Firebase Dynamic Links は 2025-08-25 に完全停止**。既存リンクは HTTP 404。
  失われた3機能 = deferred deep linking / クロスプラットフォームルーティング / クリック・インストール計測。
  → **新規は絶対に使わない**。deferred deep link が要るなら **Branch / AppsFlyer(OneLink) / Airbridge** 等のMMPへ。
  （※「GoogleがOneLinkを公式推奨代替に指定」は反証 0-3。Googleは特定ベンダーを公式推奨していない。）
  - 出典: firebase.google.com/support/dynamic-links-faq / appsflyer.com / airbridge.io
- 無料アプリでも、Web上の選択を初回起動に引き継ぐ等のパーソナライズをするなら MMP 導入を検討。

## 5. PWA vs ネイティブDL の両立

- **PWAは主役にしない**。ホーム画面追加は明示操作が必要で、やり方を知らないユーザーが多く離脱要因。
  主要CTAはネイティブのストアバッジ、PWAは「ブラウザで今すぐ使う」程度の補助に留める。
  - 出典: mynavi-creator.jp ほか

## 6. 信頼性・健康アプリ要件（日本）

- **Google Play の健康アプリ**:
  (a) Play Console「アプリのコンテンツ」で **健康アプリ申告フォーム記入必須**、
  (b) プライバシーポリシーは **地理制限なし・アクセス制限なしの公開有効URL（PDF不可・編集不可）**。
  > Google Play Console ヘルプ（ja）: *"プライバシー ポリシーは必ず…一般公開の有効な URL（PDF は不可）で参照可能、かつ編集不可に…"*
  - 出典: https://support.google.com/googleplay/android-developer/answer/12261419?hl=ja
- 健康/セルフケア系は **データの扱い（端末内のみ・第三者提供なし・登録不要）を平易な日本語で明記**し、
  導線の安心材料に転用する。

## 6.5 ニコニコ（ニコ生）の実例（2026-12-23 実測）

Web とネイティブの両方を長く続けているサービスの実物。iPhone 15・Pixel 7 の画面にして Playwright で開いた。

- **ニコ生の視聴ページ**（`sp.live.nicovideo.jp/watch/lv…`）: 番組は Web のまま見られる。タイトルの下の操作の並び
  （アプリで開く・あとで見る・ニコニ広告・共有・その他）の1つとして「アプリで開く」がある。全画面の案内は出ない。
- その行き先は別ドメインの `https://cas.nicovideo.jp/app/lv…?utm_source=nicolive_spweb&utm_medium=watch&utm_campaign=launchapp&utm_content=lv…`。
  同じ番組の ID を渡してアプリの同じ画面を開き、utm で「スマホ Web の視聴ページから」と数えている。
- ニコ動の側も `nicovideo.applink.nicovideo.jp/?link=…/watch/sm9&utm_source=nicovideo_spweb` という別ドメインの開く用の住所を使い、
  「アプリインストール済みでアプリ起動できない場合」の説明を横に置いている。
- どちらのページにも `apple-itunes-app` は無かった（このキットでは Safari バナーは置く。置いても Web を邪魔しないため）。
- 真似しないこと: ニコ動はスマホブラウザ版の視聴を止めてアプリへ寄せた時期がある（今回の実測は海外からの表示で、その案内が出た）。Web で見たい人を追い返すので、このキットでは採らない。
- 追加で確かめたこと（同日）: PC の番組ページは `apple-itunes-app` に `app-argument=nicocas://play/lv…`、`al:*`・`twitter:app:*` をページごとに出す。Android の「アプリで開く」は `intent://play/lv…#Intent;scheme=nicocas;package=jp.co.dwango.nicocas;end`。iPhone の `cas.nicovideo.jp/app/lv…` はアプリが無いと App Store へ 302（`ct=app_lv…`）。`live.nicovideo.jp` と `sp.live.nicovideo.jp` の AASA は `/watch/lv*` などを指す。ログインは `next_url` で元の番組へ戻す。
→ 決まりは [15番 §2 の4・§2.5](../docs/ai-rules/15_APP_LINK_FROM_WEB.md)。金型は `templates/web/app-open-button.html`・`app-open-fallback.html`。

- **ニコ動のスマホ Web（2026-12-24、りんくの iPhone の画面）**: 動画ページを開くと中央に窓「ニコ動アプリは会員登録が不要！」・利点2つ（再生が手軽／視聴履歴の保存やプッシュ通知）・
  青い「アプリを利用する」・灰色で同じ幅の「引き続きWeb版で視聴する」・×・「アプリインストール済みでアプリ起動できない場合」。上には別の得（バックグラウンド再生）と「開く」の帯。
  取ったのは中身（得の見出し1つ・利点2つ・Web に残る道を主ボタンと同じ重さで・開かない人への説明）。取らなかったのは「開いてすぐ中央を覆う」出し方:
  Google 検索セントラルは app install prompts も「intrusive interstitials」に含め、画面の一部だけの帯を勧めている
  （https://developers.google.com/search/docs/appearance/avoid-intrusive-interstitials）。金型 `app-pitch-sheet.html`（下3割・暗幕なし・2ページ目から）。
  ★12/24 に本番の全ページを iPhone の画面で測ったら、yukkuri-exosome.link のトップが開いて2秒で画面の全部をふさぐ「ようこそ」の窓を出していた（8秒後も残る）。

## 7. 計測（未解決・要追加調査）

- まず入れるもの（2026-12-23 決定）: ストアのリンクの出所の印。App Store は `pt=`（会社で1つ）と `ct=`（場所ごと・30文字まで）を付けると
  App Store Connect の「キャンペーン」に出る（出典: Apple「Campaign links」 https://developer.apple.com/help/app-store-connect-analytics/acquisition/campaign-links/ ）。
  Google Play は `referrer=utm_source=…&utm_medium=…&utm_campaign=…` を付けると Play Console の入手元に出る。

- ATT / 個人情報保護法下で Web→ストア遷移→インストール→初回起動を結合計測する具体手法
  （SKAdNetwork/AdAttributionKit、Google Play Install Referrer、MMPの deferred/probabilistic）は
  本KB調査では実装詳細まで未確定。導入時に各MMP一次ドキュメントを参照する。

---

## 反証された「定説」（やってはいけない/信じない）

| 定説 | 判定 | 正しい理解 |
| --- | --- | --- |
| 主要CTAは必ずファーストビューに置く | ✗ 0-3 | 文脈が要る商材は下部/反復の方が高CVR |
| Firebase Dynamic Links を使う | ✗（停止済） | 2025-08-25 完全停止・404。MMPへ移行 |
| Smart App Banner のメタだけで deep link 文脈を引き継げる | ✗ 0-3 | メタ単体では deferred deep link 不可 |
| Google は言語一致のローカライズバッジ使用を義務化 | ✗ 0-3 | 言語一致の義務は確認できず |
| Google が OneLink を公式推奨代替に指定 | ✗ 0-3 | 特定ベンダーの公式推奨はない |

---

## 適用チェックリスト（新規アプリで Web 導線を作るとき）

- [ ] `fetch-store-badges.mjs` で公式バッジを取得（改変しない）
- [ ] 見える高さを 48px にそろえる（Google の PNG は余白込みなので 72px＋負のマージン＝金型の `.store-badge--play`。Google ≧ Apple）
- [ ] `<head>` に `apple-itunes-app` メタ（app-id / app-argument）
- [ ] UA 出し分け（iOS/Android/PC）＋ Capacitor内は非表示
- [ ] 主要CTAは1つ。機能/社会的証明/プライバシーの各節後に反復配置
- [ ] 健康系なら Play 申告フォーム＋公開URLプライバシーポリシー
- [ ] FDL を使っていない（使っていたら即移行）
- [ ] 公開後、実トラフィックで配置/文言をA/Bテスト
