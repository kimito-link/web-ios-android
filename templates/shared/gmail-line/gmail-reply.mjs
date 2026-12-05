// templates/shared/gmail-line/gmail-reply.mjs
//
// LINE で書いた返事を、元のメールと「同じスレッド」に入る形で Gmail API（users.messages.send）へ渡す
// 中身を組み立てる純粋な関数。外部依存ゼロ（import を書かない。Workers・Node 18+ の btoa/TextEncoder だけ使う）。
//
// ■ なぜ要るか（linebot #13「送信記録が残らない・返信が相手のスレッドに入らない」）
//   Gmail がスレッドに入れる条件は3つそろったときだけ（公式 users.messages の threadId の説明）:
//     1. リクエストに threadId を付ける
//     2. References と In-Reply-To を RFC 2822 どおりに付ける
//     3. Subject が一致する
//   どれか1つ欠けても送信自体は通ってしまうので、気づかない。ここでは欠けていたら送らずに例外にする。
//   ★Cloudflare の send_email binding から出したメールは Gmail の「送信済み」に残らない。返信は必ずこの形で Gmail API から出す。
//
// ■ 出典: https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages （2026-12-05 読み直し）
//
// ■ 守ること（契約）: import を書かない（gmail-scopes.mjs と同じ理由）。

const MESSAGE_ID_RE = /^<[^<>\s@]+@[^<>\s@]+>$/;

function assertHeaderValue(name, value) {
  if (typeof value !== 'string' || value === '') throw new Error(`${name} がありません`);
  if (/[\r\n]/.test(value)) throw new Error(`${name} に改行が入っています（ヘッダの差し込みを防ぐため送りません）`);
}

function utf8Base64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

/** Gmail API の raw に入れる base64url（パディングなし）。 */
export function toBase64Url(text) {
  return utf8Base64(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** 元の件名から返信の件名を作る（既に Re: があれば重ねない）。 */
export function replySubject(original) {
  const s = String(original || '').trim();
  return /^re:/i.test(s) ? s : `Re: ${s}`;
}

/** RFC 2822: References は「親の References ＋ 親の Message-ID」。重複は除く。 */
export function buildReferences(parentReferences, parentMessageId) {
  const ids = String(parentReferences || '').match(/<[^<>\s]+>/g) || [];
  if (!ids.includes(parentMessageId)) ids.push(parentMessageId);
  return ids.join(' ');
}

function encodeHeaderWord(text) {
  // ASCII だけならそのまま、日本語などは RFC 2047 の encoded-word にする。
  return /^[\x20-\x7e]*$/.test(text) ? text : `=?UTF-8?B?${utf8Base64(text)}?=`;
}

/**
 * users.messages.send に渡す本文 { raw, threadId } を作る。
 * @param {{from: string, to: string, threadId: string, parentMessageId: string,
 *          parentReferences?: string, parentSubject: string, body: string}} p
 */
export function buildThreadReply(p) {
  assertHeaderValue('from', p?.from);
  assertHeaderValue('to', p?.to);
  assertHeaderValue('threadId', p?.threadId);
  assertHeaderValue('parentMessageId', p?.parentMessageId);
  if (!MESSAGE_ID_RE.test(p.parentMessageId)) {
    throw new Error(`parentMessageId が <...@...> の形ではありません: ${p.parentMessageId}`);
  }
  if (p.parentReferences != null && /[\r\n]/.test(p.parentReferences)) {
    throw new Error('parentReferences に改行が入っています');
  }
  assertHeaderValue('parentSubject', p?.parentSubject);
  if (typeof p.body !== 'string') throw new Error('body がありません');

  const headers = [
    `From: ${p.from}`,
    `To: ${p.to}`,
    `Subject: ${encodeHeaderWord(replySubject(p.parentSubject))}`,
    `In-Reply-To: ${p.parentMessageId}`,
    `References: ${buildReferences(p.parentReferences, p.parentMessageId)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64'
  ];
  const b64 = utf8Base64(p.body).replace(/.{1,76}/g, '$&\r\n');
  const mime = `${headers.join('\r\n')}\r\n\r\n${b64}`;
  return { raw: toBase64Url(mime), threadId: p.threadId };
}
