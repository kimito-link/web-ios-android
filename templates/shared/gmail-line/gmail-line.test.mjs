// templates/shared/gmail-line/gmail-line.test.mjs
//
// 何を守るか:
//   1. 道ごとのスコープ（internal = readonly+send / external = send だけ）と、Google の決まりに当たる設定を赤にすること
//   2. 返信が Gmail のスレッドに入る3条件（threadId・In-Reply-To/References・件名）を必ず満たし、欠けたら送らないこと
//   3. 共有ファイルが import を持たない（Workers・拡張でも読める）こと
//   4. check-gmail-scopes.mjs の selftest が通ること（毒で赤・測れないと2）

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ROUTES, GMAIL_SCOPE_CLASS, checkScopeConfig, findGmailScopesInText } from './gmail-scopes.mjs';
import { buildThreadReply, replySubject, buildReferences, toBase64Url } from './gmail-reply.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const SEND = 'https://www.googleapis.com/auth/gmail.send';
const READ = 'https://www.googleapis.com/auth/gmail.readonly';

function decodeRaw(raw) {
  return Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

describe('gmail-scopes', () => {
  it('外部向けの道は制限つきスコープを1つも含まない', () => {
    for (const s of ROUTES.external.scopes) expect(GMAIL_SCOPE_CLASS[s]).not.toBe('restricted');
  });

  it('正しい設定は問題なし', () => {
    expect(checkScopeConfig({ route: 'internal', consentScreen: { userType: 'internal', publishingStatus: 'testing' }, scopes: [READ, SEND] })).toEqual([]);
    expect(checkScopeConfig({ route: 'external', consentScreen: { userType: 'external', publishingStatus: 'production' }, scopes: [SEND] })).toEqual([]);
  });

  it('外部＋テスト中（7日切れ）・外部＋restricted・道と同意画面の食い違い・過不足を赤にする', () => {
    expect(checkScopeConfig({ route: 'external', consentScreen: { userType: 'external', publishingStatus: 'testing' }, scopes: [SEND] }).join()).toMatch(/7日/);
    expect(checkScopeConfig({ route: 'external', consentScreen: { userType: 'external', publishingStatus: 'production' }, scopes: [SEND, READ] }).join()).toMatch(/制限つき/);
    expect(checkScopeConfig({ route: 'internal', consentScreen: { userType: 'external', publishingStatus: 'production' }, scopes: [READ, SEND] }).length).toBeGreaterThan(0);
    expect(checkScopeConfig({ route: 'internal', consentScreen: { userType: 'internal' }, scopes: [SEND] }).join()).toMatch(/だけです/);
    expect(checkScopeConfig({ route: 'nope' }).length).toBe(1);
  });

  it('コード中のスコープ URL を拾う', () => {
    expect(findGmailScopesInText(`a "${SEND}" b 'https://mail.google.com/' ${SEND}`).sort()).toEqual(['https://mail.google.com/', SEND].sort());
    expect(findGmailScopesInText('https://www.googleapis.com/auth/calendar')).toEqual([]);
  });
});

describe('gmail-reply', () => {
  const base = {
    from: 'me@example.co.jp',
    to: 'you@example.com',
    threadId: '18c0ffee',
    parentMessageId: '<abc@mail.example.com>',
    parentReferences: '<root@mail.example.com>',
    parentSubject: 'お見積りの件',
    body: 'ありがとうございます。\n承知しました。'
  };

  it('threadId・In-Reply-To・References・件名をそろえる', () => {
    const r = buildThreadReply(base);
    expect(r.threadId).toBe('18c0ffee');
    expect(r.raw).not.toMatch(/[+/=]/);
    const mime = decodeRaw(r.raw);
    expect(mime).toContain('In-Reply-To: <abc@mail.example.com>');
    expect(mime).toContain('References: <root@mail.example.com> <abc@mail.example.com>');
    const subj = mime.match(/^Subject: =\?UTF-8\?B\?(.+)\?=$/m)[1];
    expect(Buffer.from(subj, 'base64').toString('utf8')).toBe('Re: お見積りの件');
    const body = mime.split('\r\n\r\n')[1].replace(/\r\n/g, '');
    expect(Buffer.from(body, 'base64').toString('utf8')).toBe(base.body);
  });

  it('欠けていたら送らない（#13 の再発防止）', () => {
    expect(() => buildThreadReply({ ...base, threadId: '' })).toThrow(/threadId/);
    expect(() => buildThreadReply({ ...base, parentMessageId: 'abc' })).toThrow(/parentMessageId/);
    expect(() => buildThreadReply({ ...base, to: 'x@y\r\nBcc: z@w' })).toThrow(/改行/);
    expect(() => buildThreadReply({ ...base, parentSubject: '' })).toThrow(/parentSubject/);
  });

  it('件名と References の細部', () => {
    expect(replySubject('RE: hi')).toBe('RE: hi');
    expect(replySubject('hi')).toBe('Re: hi');
    expect(buildReferences('<a@x> <b@x>', '<b@x>')).toBe('<a@x> <b@x>');
    expect(buildReferences(undefined, '<b@x>')).toBe('<b@x>');
    expect(toBase64Url('??>')).toBe('Pz8-');
  });
});

describe('契約', () => {
  it('共有ファイルは import を持たない', () => {
    for (const f of ['gmail-scopes.mjs', 'gmail-reply.mjs']) {
      expect(readFileSync(new URL(f, import.meta.url), 'utf8')).not.toMatch(/^\s*import\s/m);
    }
  });

  it('check-gmail-scopes.mjs --selftest が通る', () => {
    const out = execFileSync(process.execPath, [`${HERE}check-gmail-scopes.mjs`, '--selftest'], { encoding: 'utf8' });
    expect(out).toMatch(/selftest 合格/);
  });
});
