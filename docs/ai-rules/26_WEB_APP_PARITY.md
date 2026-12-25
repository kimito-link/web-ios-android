# 26. Web とアプリの両立

> **今の到達点: 採用（2026-12-23）。** 対象は、同じサービスを Web と iOS／Android のアプリ（Expo・Capacitor・TWA・同梱型）の両方で出しているすべてのリポ。
> なぜ要るか: りんくの言葉（2026-12-23）。「原因は Web 版が開いていたことではなく、アプリの画面なのに、ログインの確認が Web 版用の作りになっていたことでした。同じ作りが無いか、コードも確かめてください」「web とネイティブの両立してるのは、ニコ生とか、ニコニコ関係のアプリなので、それが参考になるかもしれませんね」「全体設定としてそれを何か設定してほしいです」。
> 金型: [`templates/auth-state/`](../../templates/auth-state/README.md)／止める検査: `lint-pre-submission` の **CHECK 45**（[`check-auth-parity.mjs`](../../templates/scripts/check-auth-parity.mjs)）。
> 番号 25 は「人の表示」。

## 1. 決まり

1. **アカウントは1つ、ログイン中かはサーバーが決める。** Web・iOS アプリ・Android アプリ・アプリの中の WebView は、どれも同じ「自分は誰？」（例 `GET /api/me`）に聞いて決める。画面ごと・殻ごとに別の決め方を作らない。
2. **ブラウザにしか無いものでログイン中かを決めない。** `Platform.OS === 'web'` の枝だけで立てる・`document.cookie`・`localStorage`・`sessionStorage`・`window.Clerk`・`typeof window` はアプリでは無いか、あっても中身が違う。これで決めると、アプリではログインしていても「はじめる」「X で参加する」が出る（12/23 の事故の形）。
3. **分からないときはゲスト扱いにしない。** 読み込み中・通信の失敗・サーバーの不調は「分からない」。この間は「ログイン」も「マイページ」も出さず、前がログイン中ならそのまま。「ログイン」の入口を出すのはサーバーが 401／403 を返したときだけ。
4. **アプリのログインは OS のログイン画面で行い、戻りの印をアプリに入れる。** 外の Safari／Chrome に飛ばしたままにしない（そこで付いた Cookie はアプリに届かない）。iOS は `ASWebAuthenticationSession`、Android は Custom Tabs で開き、Universal Link／App Link で戻して、受け取った印をアプリの保管（Expo は SecureStore）か WebView に入れる（OAuth のネイティブアプリ向けの決まり [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252)）。
5. **アプリから Web へ移るときもログインを引き継ぐ。** アプリのログインは端末のブラウザに引き継がれない。マイページなどを Web で開くときは、サーバーが出す1回きり・数分で切れる引き継ぎの印で開く（Clerk なら sign-in token。長く使える鍵を URL に載せない）。仕組みが無いうちに「アプリでは入口を隠す」で逃げるのは一時対応で、根本の Issue を立てる。
7. **アプリのログインは、サービスのログイン画面ごと本物のブラウザで開く（2026-12-25 追加）。** ボタンごとにアプリの中で X・Google・Apple を開かない。iOS は `ASWebAuthenticationSession`、Android は Custom Tabs で、サービスのログイン画面（Web 版と同じ選択肢）をそのまま開き、ログインが済んだらサーバーが1回きりの印（Clerk なら 120 秒の sign-in token）を出して、アプリの scheme で戻す。そのブラウザで前に入っていれば1回押すだけで戻る。
   - 見本はすれ違ひ通信の `lib/auth/open-kimito-auth-session.ts`（`WebBrowser.openAuthSessionAsync`、`preferEphemeralSession: false`）。Capacitor の殻は kimito.link の `KimitoWebAuth`（Android）／`webAuth`（iOS）と `/native-x/start/` → `/native-x/done`。
   - ★WebView（アプリの中の画面）では Google のログインが動かない（Google が埋め込みの WebView を断る。X の画面の中の「Google でログイン」も同じで、Android では真っ白になった）。**Google を隠して逃げない。** 隠すと「ふだん Google で入る人」が入れなくなる（12-24 りんく「普段は Google」）。本物のブラウザで開けば Google も使える。
   - Android の Custom Tab は `setPackage` でブラウザを名指しし、`<queries>` を書く。名指ししないと自分の App Link に横取りされる。
8. **審査と動作確認には、X を通らないデモアカウントを用意する（2026-12-25 追加）。** ログインが X・Google・Apple だけのアプリでも、ID とパスワードで入れる「デモアカウントでログイン（Demo account）」をログイン画面の一番下に小さな下線の文字で置く。サーバーが照合して、審査専用のユーザー（Clerk なら external_id で探し、無ければ作る。作るユーザーには必ずメールアドレスかユーザー名を付ける。どちらも無いと ticket を断られる。メールアドレスを切っている Clerk ではメールで作ると 422 になるので、ユーザー名で作る）に1回きりの印で入れる。
   - 理由: X のデモ垢は、X が端末や回線ごとログインを「一時的に制限」することがあり、審査員も私たちもログイン後の画面を確かめられなくなる（2026-12-25 kimito.link で実際に起きた）。すれ違ひは 12-10 に 2.1(a) で却下されたあと、この作りにして通っている。
   - パスワードはリポに置かない（環境変数 `REVIEW_DEMO_PASSWORD`、12文字以上）。無いときは無効（403）。失敗10回で一時停止。App Store Connect と Play Console の審査情報（ログインの詳細）には、X のアカウントではなくこの ID とパスワードを書く。
   - 確かめ方（2026-12-25 kimito.link で通した手順）: 開発用の Clerk で、①ID と正しいパスワードで /dashboard/ に入れる ②マイページの主な画面が X 連携なしでも止まらない ③`REVIEW_DEMO_PASSWORD` を消すと「デモアカウントは現在使えません」になる、の3つを Playwright で見る。
   - 止める検査: `lint-pre-submission` の **CHECK 46**（[`check-review-demo.mjs`](../../templates/scripts/check-review-demo.mjs)）。りんく（2026-12-25）「すれちがいでやったみたいなことできる？」「できるならキットにも伝えてこの方針を」。
   - 見本: すれ違ひ `server/review-demo-login.ts`（#211・#235）、kimito.link `lib/server/review-demo-login.ts` と `components/ReviewDemoLogin.tsx`。
6. **確かめは3つの面で。** 画面を直したら「ログイン済みの人」として Web・iOS アプリ・Android アプリの3つで開き、ゲストの入口が出ないこと・ログインしていない人には出ることを AI が見る（Playwright・エミュレータ・Appium。人に頼まない）。

## 2. ニコニコから取ったこと

ニコニコ（ニコニコ動画・ニコニコ生放送）は、同じ niconico アカウントで PC／スマホのブラウザとアプリ（「niconico」「ニコニコ生放送」）を出している。ドワンゴの公式発表を見ると、機能は面ごとに出す時期が違う。たとえば「会員登録・ログイン無し視聴」は PC・スマホブラウザが先で、アプリは「追って対応予定」だった（[ドワンゴ 2018-02 のお知らせ](https://dwango.co.jp/news/6952315457164751125/)）。

ここから取ったのは「アカウントと権利はサーバーに1つ、面（Web・アプリ）は同じ答えを別々に見せるだけ」という分け方。どの面がどこまで対応したかを決まった表で持ち、ずれは表で見えるようにする。ニコニコの中の作り（Cookie の受け渡しなど）は公開資料で確かめられなかったので、ここでは写していない。

## 3. どう満たすか

| 決まり | 満たし方 |
|---|---|
| サーバーが決める | `resolveAuthState({ fetchMe })` だけでログインの状態を決める。`fetchMe` の中で印の渡し方を殻ごとに変える（Web と Capacitor は Cookie つき、Expo は SecureStore の印を Bearer で） |
| 分からないときはゲストにしない | `nextAuthState(prev, result)` が unknown のとき前のログイン中を残し、`authView(state).showGuestCta` が signed-out のときだけ true |
| 部品は1か所 | `templates/auth-state/auth-state.mjs` をリポの1か所にコピーし、先頭の `auth-state: canonical` の印を残す |

## 4. 止める仕組み（AI が自分で回す）

| いつ | 何が | 何をする |
|---|---|---|
| ストアに出す前 | `lint-pre-submission` の **CHECK 45** | アプリの殻があるリポで、ログイン中を表す値（`isAuthenticated`・`isSignedIn`・`loggedIn` など）を `Platform.OS === 'web'`・`document.cookie`・`localStorage`・`window.Clerk`・`typeof window` で決めている行が部品の外にあれば **fail**。殻ごとに別の判定フックを選んでいる・部品が無い・部品が2つ・部品の試験が無いは warn |
| ストアに出す前 | `lint-pre-submission` の **CHECK 46** | アプリの殻があり、ログインが外のアカウント（`oauth_x`・`useSSO`・`authenticateWithRedirect` など）だけなのに、サーバーの `REVIEW_DEMO_PASSWORD` と画面の「デモアカウントでログイン（Demo account）」がそろっていなければ **fail**。パスワードで入る道があれば ok。Clerk の標準ログイン画面だけ（設定次第で分からない）は warn。`scripts/`・`.github/` のキットの道具は数えない |
| いつでも | `node scripts/check-auth-parity.mjs`（各リポ）／`npm run auth-parity:check:selftest`（このキット） | 同じ判定をその場で見る |

- 数えないもの: コメントの中、サーバーだけのファイル（`server/`・`api/`・`scripts/`）、アプリの殻が無い Web だけのリポ（skip）。
- 判定しないこと: 画面に本当にゲストの入口が出ていないか。1の6のとおり3つの面で開いて AI が見る。

## 5. 棚卸し（2026-12-23、コード検索で調べた）

| アプリ | 今 | 直すこと |
|---|---|---|
| すれ違ひ | 事故の元（`app/u/[slug].tsx` が Web のときだけログイン中にしていた）は、Web 用とアプリ用の判定フックを選ぶ形に直っている | 2つのフックを部品1つ（サーバーに聞く）にまとめる（CHECK 45 で warn）。`clerk-auth-bridge.tsx` のサーバーへの同期も Web だけ |
| 動員ちゃれんじ | アプリのログインは SecureStore にあり、kimito.link へ引き継げないので、ヘッダーの「マイページ」をアプリでは隠している（一時対応） | 1の5の引き継ぎの印を作って入口を戻す |
| kimito.link | ヘッダーの「X で参加する」は `.guest-only` の先出しに変わった | 部品を入れ、Capacitor の殻でもサーバーに聞いて決める |
| Voice・エクソソーム・返信秘書・henshin-hisho | `window.Clerk` を読み込んでログインを決める作り（Capacitor の殻で本番 Web を読む） | 部品を入れ、`window.Clerk` の有無でなくサーバーの答えで決める |

## 6. 棚卸し（2026-12-25、決まり7・8）

| アプリ | ログインを本物のブラウザで（7） | X を通らないデモアカウント（8） |
|---|---|---|
| すれ違ひ | 済み（`open-kimito-auth-session.ts`） | 済み（#211・#235） |
| kimito.link | Android・iOS とも X は済み。Google も出す直しは #711（本番に出た） | 作成中（ブランチ `claude/review-demo-login`。開発用 Clerk でログイン・14画面・止めたときの表示を確認済み） |
| Voice | Android は X だけ Chrome タブ（#249）。Google はまだ隠している | まだ |
| エクソソーム | iOS は X だけログインシート（#128）。Google はまだ隠している | まだ |
| 動員ちゃれんじ | 未調査 | 未調査 |
