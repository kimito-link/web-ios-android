// 自動デバッグの判定部品の自己検査（毒を入れたら赤くなるか）。npm run auto-debug:selftest
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  groupFindings,
  isSafeTarget,
  isThirdPartyNoise,
  pickTarget,
  planActions,
  priorityOf,
  readMark,
  readTitleSig,
  rng,
  signatureOf,
  writeMark,
} from './lib.mjs';
import { fetchExistingIssues, issueBody, parseIssueList, readReplay } from './report.mjs';

const f = (o = {}) => ({ type: 'js-exception', url: 'https://a.example/item/123', message: 'x is undefined at 42', ...o });
const DAY = 86400000;

test('同じ画面・同じ種類なら、毎回変わる数字が違っても同じ指紋', () => {
  assert.equal(signatureOf(f()), signatureOf(f({ url: 'https://a.example/item/999?q=1', message: 'x is undefined at 77' })));
  assert.notEqual(signatureOf(f()), signatureOf(f({ type: 'console-error' })));
  // 呼び出し履歴だけ違う同じ例外は1件にまとめる
  const e = (stack) => f({ type: 'console-error', message: `Error: Unable to find tRPC Context.\n    at ${stack}` });
  assert.equal(signatureOf(e('q (https://a.example/x.js:102:9206)')), signatureOf(e('Object.useQuery (https://a.example/y.js:5:1)')));
  assert.notEqual(signatureOf(f()), signatureOf(f({ url: 'https://a.example/cart/1' })));
});

test('同じ回の重複は数としてまとめ、重複数で優先度が上がる', () => {
  const g = groupFindings([f(), f(), f({ type: 'server-5xx' })]);
  assert.equal(g.length, 2);
  assert.equal(g.find((x) => x.type === 'js-exception').count, 2);
  assert.equal(priorityOf(1), 'P3');
  assert.equal(priorityOf(3), 'P2');
  assert.equal(priorityOf(10), 'P1');
});

test('台帳の印は本文に埋めて読み戻せる', () => {
  const b = writeMark('本文', { sig: 'abc', count: 2 });
  assert.deepEqual(readMark(b), { sig: 'abc', count: 2 });
  assert.deepEqual(readMark(writeMark(b, { sig: 'abc', count: 5 })), { sig: 'abc', count: 5 });
});

test('新規は起票・開いていれば回数を足す・閉じたのに再発なら開け直す', () => {
  const now = Date.parse('2026-11-28T00:00:00Z');
  const [a, b, c] = groupFindings([f(), f({ type: 'server-5xx' }), f({ type: 'blank-screen' })]);
  const issues = [
    { number: 1, state: 'OPEN', body: writeMark('', { sig: b.signature, count: 2, lastSeen: '2026-11-27T00:00:00Z' }) },
    { number: 2, state: 'CLOSED', body: writeMark('', { sig: c.signature, count: 1, lastSeen: '2026-11-01T00:00:00Z' }) },
  ];
  const acts = planActions({ issues, found: [a, b, c], now });
  assert.deepEqual(acts.map((x) => x.op).sort(), ['bump', 'create', 'reopen']);
  assert.equal(acts.find((x) => x.op === 'bump').priority, 'P2');
});

test('14日出なければ自動で閉じ、閉じた Issue を手順でたどって出なければ確認済み（1回だけ）', () => {
  const now = Date.parse('2026-11-28T00:00:00Z');
  const issues = [
    { number: 3, state: 'OPEN', body: writeMark('', { sig: 'old', count: 1, lastSeen: new Date(now - 15 * DAY).toISOString() }) },
    { number: 4, state: 'OPEN', body: writeMark('', { sig: 'new', count: 1, lastSeen: new Date(now - 2 * DAY).toISOString() }) },
    { number: 5, state: 'CLOSED', body: writeMark('', { sig: 'fixed', count: 1 }) },
    { number: 6, state: 'CLOSED', body: writeMark('', { sig: 'done', count: 1, verified: 'x' }) },
  ];
  const replayed = new Map([['fixed', false], ['done', false]]);
  const acts = planActions({ issues, found: [], replayed, now });
  assert.deepEqual(acts.map((x) => `${x.op}#${x.number}`).sort(), ['close#3', 'verified#5']);
});

test('本番で押してはいけないものと外のサイトは押さない', () => {
  const o = 'https://a.example';
  assert.equal(isSafeTarget({ kind: 'link', href: 'https://a.example/about', text: '会社概要' }, o), true);
  assert.equal(isSafeTarget({ kind: 'link', href: 'https://b.example/', text: '外' }, o), false);
  assert.equal(isSafeTarget({ kind: 'button', text: 'アカウントを削除' }, o), false);
  assert.equal(isSafeTarget({ kind: 'button', text: '購入する' }, o), false);
  assert.equal(isSafeTarget({ kind: 'link', href: 'https://a.example/logout', text: '' }, o), false);
});

test('同じ種なら同じ歩き方（＝そのまま再現手順になる）', () => {
  const t = [1, 2, 3, 4, 5].map((i) => ({ kind: 'link', href: `https://a.example/${i}` }));
  const walk = (seed) => {
    const r = rng(seed);
    return Array.from({ length: 6 }, () => pickTarget(t, new Set(), r).href);
  };
  assert.deepEqual(walk(7), walk(7));
  assert.notDeepEqual(walk(7), walk(8));
});

test('起票本文に残した再現手順と印を読み戻せる', () => {
  const g = { ...groupFindings([f()])[0], startUrl: 'https://a.example/', seed: 3, step: 2, reproduced: true };
  g.replay = { startUrl: g.startUrl, seed: 3, signature: g.signature, steps: [{ kind: 'link', href: 'https://a.example/x' }] };
  const body = issueBody(g, { sig: g.signature, count: 1 });
  assert.deepEqual(readReplay(body), g.replay);
  assert.equal(readMark(body).sig, g.signature);
});

test('同じ夜の found に同じ指紋が複数あっても、新規起票・既存更新ともに1件へまとめる', () => {
  const now = Date.parse('2026-12-02T00:00:00Z');
  const sig = signatureOf(f());
  const dupFound = [
    { ...f(), signature: sig, count: 2, reproduced: false },
    { ...f(), signature: sig, count: 1, reproduced: true, replay: { startUrl: 'https://a.example/', seed: 1, steps: [] } },
  ];

  // 新規: 2件ではなく1件だけ起票し、count は合算 (3 -> P2)・reproduced は OR・replay も保持
  const created = planActions({ issues: [], found: dupFound, now });
  assert.equal(created.length, 1);
  assert.equal(created[0].op, 'create');
  assert.equal(created[0].mark.count, 3);
  assert.equal(created[0].priority, 'P2');
  assert.equal(created[0].finding.reproduced, true);
  assert.ok(created[0].finding.replay);

  // 既存あり: 2回 bump せず1回だけ bump し、count は既存 + 合算分
  const existing = [{ number: 217, state: 'OPEN', body: writeMark('', { sig, count: 4, lastSeen: '2026-12-01T00:00:00Z' }) }];
  const bumped = planActions({ issues: existing, found: dupFound, now });
  assert.equal(bumped.length, 1);
  assert.equal(bumped[0].op, 'bump');
  assert.equal(bumped[0].number, 217);
  assert.equal(bumped[0].mark.count, 7);
});

test('本文の auto-debug 印が消えた・壊れた既存 Issue でも題名の [auto-debug:指紋] で見つけて重複起票しない', () => {
  const now = Date.parse('2026-12-02T00:00:00Z');
  const [g] = groupFindings([f()]);
  assert.equal(readTitleSig(`[auto-debug:${g.signature}] 画面の JavaScript が落ちた: a.example/item/123`), g.signature);
  assert.equal(readTitleSig('関係ない Issue'), null);

  // 本文が空・印なしでも題名から既存 OPEN を拾って bump（新規 create にしない）
  const openNoMark = [{ number: 243, state: 'OPEN', title: `[auto-debug:${g.signature}] test`, body: '手で編集して印が消えた本文' }];
  const a1 = planActions({ issues: openNoMark, found: [g], now });
  assert.equal(a1.length, 1);
  assert.equal(a1[0].op, 'bump');
  assert.equal(a1[0].number, 243);
  assert.equal(a1[0].mark.sig, g.signature);
  assert.equal(a1[0].mark.count, 2);

  // 本文の印が壊れた JSON でも題名から既存 CLOSED を拾って reopen（新規 create にしない）
  const closedBrokenMark = [{ number: 244, state: 'CLOSED', title: `[auto-debug:${g.signature}] test`, body: '<!-- auto-debug {broken -->' }];
  const a2 = planActions({ issues: closedBrokenMark, found: [g], now });
  assert.equal(a2.length, 1);
  assert.equal(a2[0].op, 'reopen');
  assert.equal(a2[0].number, 244);
});

test('同じ指紋の既存 Issue が複数あるとき、OPEN を優先し、同状態なら最も古い番号を安定して選ぶ', () => {
  const now = Date.parse('2026-12-02T00:00:00Z');
  const [g] = groupFindings([f()]);

  // 新しい順で OPEN(#241) → CLOSED(#217) が来ても、CLOSED を reopen せず OPEN(#241) を bump する
  const mixed = [
    { number: 241, state: 'OPEN', body: writeMark('', { sig: g.signature, count: 1, lastSeen: '2026-12-01T00:00:00Z' }) },
    { number: 217, state: 'CLOSED', body: writeMark('', { sig: g.signature, count: 5, lastSeen: '2026-11-28T00:00:00Z' }) },
  ];
  const a1 = planActions({ issues: mixed, found: [g], now });
  assert.equal(a1.length, 1);
  assert.equal(a1[0].op, 'bump');
  assert.equal(a1[0].number, 241);

  // 複数の OPEN があっても、配列順に依存せず最古の番号(#217)を1件だけ bump する
  const multiOpen = [
    { number: 241, state: 'OPEN', body: writeMark('', { sig: g.signature, count: 1, lastSeen: '2026-12-01T00:00:00Z' }) },
    { number: 217, state: 'OPEN', body: writeMark('', { sig: g.signature, count: 3, lastSeen: '2026-11-29T00:00:00Z' }) },
    { number: 230, state: 'OPEN', body: writeMark('', { sig: g.signature, count: 2, lastSeen: '2026-11-30T00:00:00Z' }) },
  ];
  const a2 = planActions({ issues: multiOpen, found: [g], now });
  assert.equal(a2.length, 1);
  assert.equal(a2[0].op, 'bump');
  assert.equal(a2[0].number, 217);
  assert.equal(a2[0].mark.count, 4);
});

test('既存 Issue 一覧の取得が失敗・空出力・壊れた JSON なら fail-closed で止める（0件扱いしない）', () => {
  assert.throws(() => parseIssueList(''), /出力が空/);
  assert.throws(() => parseIssueList('   \n'), /出力が空/);
  assert.throws(() => parseIssueList('{broken'), /JSON/);
  assert.throws(() => parseIssueList('{"not":"array"}'), /配列ではない/);

  assert.throws(
    () => fetchExistingIssues(() => ''),
    /出力が空/,
  );
  assert.throws(
    () =>
      fetchExistingIssues(() => {
        throw new Error('gh failed');
      }),
    /gh failed/,
  );

  // ラベル検索と題名検索の結果を number で重複排除してマージし、ラベルが外れた Issue も拾う
  const calls = [];
  const merged = fetchExistingIssues((args) => {
    calls.push(args);
    if (args.includes('--label')) {
      return JSON.stringify([{ number: 217, state: 'OPEN', title: '[auto-debug:19382f11e0] a', body: '' }]);
    }
    if (args.includes('--search')) {
      return JSON.stringify([
        { number: 217, state: 'OPEN', title: '[auto-debug:19382f11e0] a', body: '' },
        { number: 225, state: 'OPEN', title: '[auto-debug:8634c4b470] b', body: '' },
      ]);
    }
    throw new Error(`unexpected args: ${args.join(' ')}`);
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(
    merged.map((x) => x.number),
    [217, 225],
  );
});

test('外部部品の下調べ(Turnstile)は数えず、自分のサイトのエラーは数える', () => {
  for (const t of [
    '%c%d font-size:0;color:transparent NaN',
    '%c%o font-size:0;color:transparent {}',
    "Connecting to 'data:,' violates the following Content Security Policy directive: \"connect-src 'self' https://hagen.challenges.cloudflare.com\"",
    "Fetch API cannot load data:,. Refused to connect because it violates the document's Content Security Policy.",
  ]) assert.equal(isThirdPartyNoise(t), true, t);
  for (const t of [
    "Error: Unable to find tRPC Context. Did you forget to wrap your App inside 'withTRPC' HoC?",
    "Connecting to 'https://api.example.com/' violates the following Content Security Policy directive",
    'Fetch API cannot load https://kimito.link/api. Refused to connect',
    '%c見出し font-size:20px',
  ]) assert.equal(isThirdPartyNoise(t), false, t);
});
