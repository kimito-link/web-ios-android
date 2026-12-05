# gmail-line — Gmail と LINE をつなぐ共通部品

linebot（#12・#13）と ai-business-secretary（#8）が同じものを使う。linebot の `gmail-auth` を写さず、このフォルダを配布先へ**無改変で**写して両方から呼ぶ。
設計・決めた理由・先に確かめること: [`_docs/DESIGN-gmail-line-bridge-2026-12-05.md`](../../../_docs/DESIGN-gmail-line-bridge-2026-12-05.md)

| ファイル | 役目 |
|---|---|
| `gmail-scopes.mjs` | スコープの正本（道ごと: `internal`＝readonly+send ／ `external`＝send だけ）と、Google の決まりに当たる設定の判定 |
| `gmail-reply.mjs` | LINE の返事を元のメールと同じスレッドへ送る `{ raw, threadId }` を作る（threadId・In-Reply-To・References・件名の3条件が欠けたら送らない） |
| `check-gmail-scopes.mjs` | 配布先の CI で走らせる検査。`gmail-scopes.json` とコードの直書きを見て、食い違えば赤（0/1/2） |

`gmail-scopes.mjs`・`gmail-reply.mjs` は import を持たない（Cloudflare Workers・Chrome 拡張・Node のどこでも読める）。

## 配布先でやること（AI がやる）

1. このフォルダを配布先の `src/shared/gmail-line/` などへ写す（`.test.mjs` も一緒に）。
2. OAuth の URL を組み立てる所は `ROUTES[route].scopes.join(' ')` だけを使う。スコープ文字列を直書きしない。
3. Cloud の同意画面を読み（Cloud の API か、りんくの PC の内蔵ブラウザで AI が読む）、リポ直下に `gmail-scopes.json` を書く:

```json
{
  "route": "internal",
  "consentScreen": { "userType": "internal", "publishingStatus": "production", "verifiedAt": "2026-12-05", "source": "Cloud の同意画面（Audience）" },
  "scopes": [
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/gmail.send"
  ]
}
```

4. CI に `node src/shared/gmail-line/check-gmail-scopes.mjs --config gmail-scopes.json --scan src` を足す（exit 2 も赤として扱う）。
5. 返信は `buildThreadReply()` の戻り値をそのまま `POST https://gmail.googleapis.com/gmail/v1/users/me/messages/send` の本文にする。Cloudflare の `send_email` binding では送らない（Gmail の送信済みに残らない）。

## この部品が判定しないこと

- Cloud の同意画面そのもの（`gmail-scopes.json` の書き写しを信じる。`verifiedAt` が古ければ読み直す）。
- 実際に refresh token が出るか・送信がスレッドに入るか（LINE シミュレーションで測る。[`docs/ai-rules/12`](../../../docs/ai-rules/)）。
