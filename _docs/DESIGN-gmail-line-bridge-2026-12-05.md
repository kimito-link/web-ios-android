# 設計: Gmail と LINE をつなぐ（linebot #12・#13、ai-business-secretary #8）

- Issue: kimito-link/web-ios-android#354
- 日付: 2026-12-05 ／ 担当: Claude (Opus 5.5)
- 状態: 共通部品と検査はこのキットに実装ずみ（[`templates/shared/gmail-line/`](../templates/shared/gmail-line/README.md)）。linebot・ai-business-secretary への組み込みは、そのリポに書けるスレッドで下の「先に確かめること」から始める。
- ★このワークフローのトークンでは linebot を読めない（`gh api repos/kimito-link/line-bot` が 404）。linebot のコードは読めていないので、下の見立ては Issue の本文と Google の公式資料からの判断。

## 1. 見立て（止まっている原因）

linebot #12 の症状（invalid_scope・403・refresh token が返らない・再認可が要る）は、コードの不具合より Google 側の決まりに当たっている見込みが高い。2026-12-05 に公式で読み直した決まり:

| 決まり | 出典 |
|---|---|
| `gmail.readonly`・`gmail.modify`・`gmail.metadata`・`gmail.compose` は「制限つき（restricted）」。`gmail.send` は「sensitive」、`gmail.labels` は「non-sensitive」 | https://developers.google.com/workspace/gmail/api/auth/scopes |
| 利用者の種類が「外部」で公開状態が「テスト中」の Cloud プロジェクトは、refresh token が7日で切れる（名前・メール・プロフィールだけのときを除く） | https://developers.google.com/identity/protocols/oauth2 （Refresh token expiration） |
| 利用者の種類が「内部」なら審査は要らない。外部で本番に出すなら審査が要る | https://support.google.com/cloud/answer/10311615 |
| 送ったメールがスレッドに入るのは、① threadId を付ける ② References と In-Reply-To を RFC 2822 どおりに付ける ③ 件名が一致する、の3つがそろったときだけ | https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages （threadId） |

- 「再認可が要る」は「外部＋テスト中＝7日で切れる」で説明がつく。
- 制限つきスコープを外部向けで使うと、審査と毎年の安全性診断（第三者による有料の診断）が要る。
- #13（送信記録が残らない・返信が届かない）は、③の3条件のどれかが欠けているか、Cloudflare の `send_email` binding から出していて Gmail を通っていない見込み。

## 2. 決めたこと: 道を2つに分ける

| | A. 自社で使う分（`internal`） | B. 外の利用者に売る分（`external`） |
|---|---|---|
| 対象 | 会社の Google Workspace のアドレス | gmail.com などの一般の利用者 |
| 同意画面 | 「内部」（審査なし・7日切れなし・制限つきも使える） | 「外部」かつ「本番」 |
| スコープ | `gmail.readonly` ＋ `gmail.send` | `gmail.send` だけ（制限つきは使わない） |
| 受信 | Gmail の push（`users.watch` ＋ Pub/Sub。watch は readonly 以上が要る） | 利用者が Gmail の自動転送で、こちらの受信用アドレスへ送る（Cloudflare Email Routing → Worker） |
| 送信 | 同じスレッドへ（`buildThreadReply`） | 同じ（threadId は利用者の Gmail のスレッドなので、send だけでは引けない場合は In-Reply-To/References と件名でつなぐ。§4 の確かめ3で決める） |

B を選んだ理由（判断の軸1・2）: 審査と毎年の診断費用が要らず、利用者が増えても1人あたりの固定費が増えない＝「使われるほど黒字」の式が崩れない。

ai-business-secretary #8 は同じ土台を使う。linebot の `gmail-auth` を写さず、[`templates/shared/gmail-line/`](../templates/shared/gmail-line/README.md) を両方へ無改変で配って呼ぶ。コピペ方式（Gmail とつながっていない人向けの道）は残す（消さない）。

### CANONICAL CHECK

- 判定: **ESTABLISH_REHOME**（`.decision-receipts.json` に記録ずみ）。Gmail のスコープとスレッド返信の組み立ては、linebot と ai-business-secretary の2製品で同じ意味を持つが、正本が linebot の中にあり、もう一方から import できない。製品の外（このキットの `templates/shared/`）に正本を確立し、`ai-triage` と同じく「import を持たない純粋なファイルを配布して、配布先で割れを見張る」形にする。
- 配布先へ写したら、`_docs/instruments/check-drift.mjs` の `PAIRS` に配布先のパスを足す（いまは配布先が無いので未登録）。

## 3. 作ったもの（このキット）

| ファイル | 役目 |
|---|---|
| `templates/shared/gmail-line/gmail-scopes.mjs` | 道ごとのスコープの正本・Google の決まりに当たる設定の判定 |
| `templates/shared/gmail-line/gmail-reply.mjs` | 同じスレッドに入る `{ raw, threadId }` を作る。3条件が欠けたら例外で止める |
| `templates/shared/gmail-line/check-gmail-scopes.mjs` | 配布先の CI 用。`gmail-scopes.json`（Cloud の同意画面の書き写し）と道の決まり、コードへのスコープ直書きを見て食い違えば赤。0/1/2 |
| `templates/shared/gmail-line/gmail-line.test.mjs` | vitest。上の3つの動きと、import を持たない契約 |

`npm run gmail-scopes:selftest`（`npm run verify` が拾う）で、毒を入れると赤・測れないと 2 になることを確かめる。

## 4. 先に確かめること（linebot を付けたスレッドで実測する。推測で進めない）

1. Cloud の同意画面が今「テスト中」か「内部」か・会社のアドレスが Workspace か。Cloud の API か、りんくの PC の内蔵ブラウザで AI が読み、`gmail-scopes.json` に `verifiedAt` つきで書く。
2. #13 のとき、送信が本当に Gmail API を通ったか。Worker のログと D1 の送信記録を読む。`send_email` binding から出ていたなら、Gmail に記録が無いのは当然 → 返信は `buildThreadReply` ＋ `users.messages.send` に切り替える。
3. `gmail.send` だけで threadId つきの送信が通るか（B の道で threadId を受信側から渡せるか）。会社のテスト用アカウントで1通送り、`users.threads.get` ではなく送信の応答の `threadId` で確かめる。通らなければ B は In-Reply-To/References と件名だけでつなぐ（相手側の Gmail はヘッダでスレッドにまとめる）。

## 5. 検査（これで止める）

- LINE シミュレーション（偽の利用者で本番 webhook へ署名つき POST → D1 を読む。[`docs/ai-rules/12_LINE_SIMULATION.md`](../docs/ai-rules/12_LINE_SIMULATION.md)）で「受信 → LINE に届く → 返信 → Gmail の送信済みに同じスレッドで入る」を通す。人のスマホで確かめない。
- スコープは `gmail-scopes.mjs` の1か所だけ。配布先の CI で `check-gmail-scopes.mjs --config gmail-scopes.json --scan src` を走らせ、Cloud 側の設定（の書き写し）と違えば赤。

## 6. 費用の式（[`04-paid-api-cost`](../docs/claude-md/04-paid-api-cost.md) の形）

- A の Pub/Sub: 1通の通知は数百バイト。Pub/Sub の料金は月のデータ量で決まり、無料枠（月 10 GiB、使う前に https://cloud.google.com/pubsub/pricing で読み直す）に対して、1日1,000通 × 1KB × 30日 ≒ 30MB。1回の原価 c ≒ 0、固定の無料枠を超える見込みは無い。守り: Cloud の予算アラート（無料）を 0 円超で知らせる設定にしてから使う。
- B の Cloudflare Email Routing → Worker: Email Routing は無料。Worker は既存の linebot の Worker の呼び出し回数に乗る（1通1回）。
- Gmail API: 呼び出しは無料（利用量の上限だけ）。
- 審査・安全性診断: B では制限つきスコープを使わないので発生しない（`check-gmail-scopes.mjs` が外部＋制限つきを赤にして守る）。

## 7. りんくの OK が要る所

- 同意画面を「内部」に変える操作（戻せるが本人のアカウントの設定）。確認が要る理由: 戻せない（本人のアカウントの設定を変える）。OK が出たら AI が内蔵ブラウザで変え、変えた後の画面を読み直して `gmail-scopes.json` を書き換える。
- Pub/Sub を有効にする操作（無料枠の見込みだが、課金アカウントに紐づく）。確認が要る理由: お金。§6 の式を添えて聞く。
