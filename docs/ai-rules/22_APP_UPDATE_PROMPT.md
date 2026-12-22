# 22. 更新の案内

> **今の到達点: 採用（2026-12-22）。** 対象は iOS・Android・Chrome 拡張機能のすべてのアプリ（新規・既存とも）。
> なぜ要るか: りんくの指示（2026-12-22「新しい版が出たら更新を促す」）。直した不具合・新しい機能は、古い版のままの人には届かない。
> 同じ日に org のコードを検索したら、アプリ内で更新を案内していたのは 2 件（どちらも自前）だけだった（§5）。
> 金型: [`templates/app-update/`](../../templates/app-update/README.md)／止める検査: `lint-pre-submission` の **CHECK 41**（[`check-app-update.mjs`](../../templates/scripts/check-app-update.mjs)）。
> 関連: [19_EU_PRODUCT_LIABILITY.md](19_EU_PRODUCT_LIABILITY.md)（安全のための更新を出さないと免責されない＝出した更新を届ける道も要る）／
> 開発中の拡張の入れ替えは別物 [`templates/extension-self-update/`](../../templates/extension-self-update/README.md)。

## 1. 決まり（りんくの原文どおり）

1. 新しい版を公開したら、古い版を使っている人に、アプリ内で更新を案内するつくりにする。
2. 案内は、ストアで実際に入手できるようになってから出す。審査中の版では出さない。
3. 案内には「何が良くなったか」を一言添え、ボタン1つで更新できるようにする。
   - iOS: App Store のアプリページを開く
   - Android: Google Play のアプリ内更新を使う。使えないときは Play のページを開く
   - Chrome 拡張機能: 自動更新が基本。新しい版の準備ができたら知らせ、ボタンで再読み込みして反映する
4. ふだんの更新は「あとで」で閉じられるようにし、同じ版の案内を何度も出さない。
5. 更新が必須の画面は、古い版では動かない・安全でないときだけ使う。
6. 版の確認に失敗しても、アプリはふつうに使えるようにする。
7. この仕組みがまだ無いアプリは、次に出す版に入れる。
8. リリース前に、古い版で案内が出ることと、最新版では出ないことを確認する。

## 2. どう満たすか（金型の作り）

| 決まり | 金型での満たし方 |
|---|---|
| 2 審査中は出さない | 「新しい版」はストアが教える版だけ: iOS＝iTunes Lookup（公開中の版だけ返る）、Android＝Play のアプリ内更新（公開済みのときだけ「ある」）、拡張＝`runtime.onUpdateAvailable`（ストアの版が届いたときだけ）。ストアに直接きけない TWA だけ `app-release.json` の `live` を使い、公開を確かめてから AI が書く |
| 3 一言・ボタン1つ | 一言は `app-release.json` の `notes["<版>"]` → 無ければストアの更新内容の1行目。ボタンは iOS＝App Store のページ、Android＝アプリ内更新（だめなら Play のページ）、拡張＝`runtime.reload()` |
| 4 あとで | 「あとで」を押した版を端末に覚え、その版では二度と出さない。次の版が出たらまた出す |
| 5 必須は限る | `minSupported` と `requiredReason` の**両方**があり、ストアにその版以上が出ているときだけ必須（「あとで」なし）。理由が空なら必須にしない。最低限の版が審査中なら必須にしない（更新できない人を閉じ込めない） |
| 6 失敗しても使える | 判定・通信・保存のどれが失敗しても案内を出さないだけ。例外を外へ出さない |
| 8 出す前に確かめる | `update-core.test.mjs` をアプリに写して走らせる。画面は Playwright／エミュレータで古い版の番号・最新の番号の両方を撮って見る |

## 3. 止める仕組み（AI が自分で回す）

| いつ | 何が | 何をする |
|---|---|---|
| ストアに出す前 | `lint-pre-submission` の **CHECK 41** | 案内が無い（決まり7）・`decideUpdatePrompt` を使うのに出す版の一言が `app-release.json` に無い（決まり3）なら **fail**。自前の案内・試験が無い・必須の理由が空は warn |
| いつでも | `node scripts/check-app-update.mjs`（各リポ）／`npm run app-update:check:selftest`（このキット） | 同じ判定をその場で見る |

- 対象の見分け: `app.config.json` の `stores.ascAppId`（iOS）・`stores.playPackageName`（Android）、`"manifest_version": 3` の `manifest.json`（拡張）。
- 判定しないこと: 一言の中身の良し悪し、案内の見た目。必須にした理由が本当に「動かない・安全でない」か（`requiredReason` を読んで AI が決める）。

## 4. 版を出すときの流れ（AI がやる）

1. 出す版の `notes` に一言を書く（例「検索が2倍速くなりました」。「不具合を修正」だけにしない）。
2. 古い版を止める必要があるときだけ `minSupported` と `requiredReason` を書く（例: 古い版はログインの仕組みが変わり使えなくなる）。
3. `lint-pre-submission` を通してストアへ出す。
4. 公開になったら、TWA のアプリだけ `live.android` を書いて Web を出す。ほかはストアが教えるので何もしない。

## 5. 2026-12-22 時点の状況（はじめの棚卸し）

`gh api search/code`（各リポの既定のブランチ）で、更新案内の印（`decideUpdatePrompt`・`@capawesome/capacitor-app-update`・
`expo-in-app-updates`・`AppUpdateManager`・`runtime.onUpdateAvailable`・`app-release.json`）を探した結果。決まり7により、どれも次に出す版で入れる（CHECK 41 が止める）。

| アプリ | リポ | 面 | 今 |
|---|---|---|---|
| ゆっくりエクソソーム | yukkuri-exosome.link | iOS（Capacitor）・Android（TWA） | 自前（`src/js/app-update.js`）。一言・審査中の扱いを金型に寄せる |
| Kimito Link Voice | kimito-link-voice.com | iOS・Android（Capacitor） | 自前（`app-release.json` を読む）。同上 |
| WEBサイト健康診断 | web-health-check-app | iOS・Android・拡張 | 無し |
| サイト侵害チェック | malwarecheck.site | iOS・Android・拡張 | 無し |
| 動員ちゃれんじ | doin-challenge.com | iOS・Android | 無し |
| リバースハック | partnership_program_website | Android（TWA）・iOS | 無し |
| kimito.link | kimitolink-linktree | iOS・Android | 無し |
| すれ違ひ通信 | surechigai-romi.link | iOS・Android | 無し |
| 追憶のきらめき | tsuioku-no-kirameki.com | iOS・Android・拡張 | 無し（拡張は開発版の入れ替えだけ） |
| AI返信秘書 | kimito-link-reply-suggest | Android・iOS・拡張 | 無し（拡張は開発版の入れ替えだけ） |
| 富士山コンパス | compass | iOS・Android | 無し |
| resend-app | resend-app | iOS・Android | 無し |
| 拡張（そのほか） | linebot（frima・line-import）・reviewcheck.jp・reply-copilot-v8 | 拡張 | 無し |

各リポの作業はそれぞれのプロジェクトで、その次の版に合わせて入れる（このキットは金型と検査を持つ）。
