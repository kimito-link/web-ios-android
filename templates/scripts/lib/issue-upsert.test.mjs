import { describe, expect, it } from 'vitest';
import { AUTO_LABEL, countAutoOpen, findByKey, normalizeKey, planResolve, planUpsert, readAutoMark, writeAutoMark } from './issue-upsert.mjs';

const now = Date.parse('2026-12-05T00:00:00Z');

describe('issue-upsert（#352: 自動の Issue を同じ鍵なら1件にする）', () => {
  it('無ければ立て、同じ鍵で2回呼んでも Issue は1件のまま（回数と最後の日時を書き直す）', () => {
    const first = planUpsert({ issues: [], key: 'ci:build.yml', title: 'CI が赤', body: '本文', now });
    expect(first.op).toBe('create');
    expect(readAutoMark(first.body)).toMatchObject({ key: 'ci:build.yml', count: 1 });
    const issues = [{ number: 7, state: 'open', title: 'CI が赤', body: first.body }];
    const second = planUpsert({ issues, key: ' CI:Build.yml ', title: 'CI が赤', body: '新しい本文', now: now + 1000 });
    expect(second).toMatchObject({ op: 'update', number: 7 });
    expect(readAutoMark(second.body)).toMatchObject({ key: 'ci:build.yml', count: 2, lastSeen: '2026-12-05T00:00:01.000Z' });
    expect(second.body.startsWith('新しい本文')).toBe(true);
  });

  it('閉じた後にまた起きたら、新しく立てずに開け直す', () => {
    const body = writeAutoMark('x', { key: 'k', count: 3 });
    expect(planUpsert({ issues: [{ number: 2, state: 'closed', body }], key: 'k', title: 't', body: 'y', now })).toMatchObject({ op: 'reopen', number: 2 });
  });

  it('同じ鍵が既に複数あるときは、開いている物の古い番号へ寄せる', () => {
    const b = writeAutoMark('', { key: 'k', count: 1 });
    const issues = [
      { number: 9, state: 'open', body: b },
      { number: 3, state: 'closed', body: b },
      { number: 5, state: 'open', body: b },
    ];
    expect(findByKey(issues, 'k').number).toBe(5);
  });

  it('直ったら、開いている同じ鍵の Issue を全部閉じる。無ければ何もしない', () => {
    const b = writeAutoMark('', { key: 'k', count: 1 });
    const issues = [
      { number: 1, state: 'open', body: b },
      { number: 2, state: 'open', body: writeAutoMark('', { key: 'other', count: 1 }) },
      { number: 4, state: 'open', body: b },
    ];
    expect(planResolve({ issues, key: 'k' })).toEqual({ op: 'close', numbers: [1, 4] });
    expect(planResolve({ issues: [], key: 'k' })).toBeNull();
  });

  it('空の鍵は止める（全部が1件にまとまる事故を防ぐ）', () => {
    expect(() => normalizeKey('  ')).toThrow();
  });

  it('山の数: ボットが立てた物と自動起票ラベルの物だけを数え、PR と閉じた物は数えない', () => {
    const issues = [
      { state: 'open', user: { type: 'Bot' } },
      { state: 'open', user: { type: 'User' }, labels: [{ name: AUTO_LABEL }] },
      { state: 'open', user: { type: 'User' } },
      { state: 'closed', user: { type: 'Bot' } },
      { state: 'open', user: { type: 'Bot' }, pull_request: {} },
    ];
    expect(countAutoOpen(issues)).toBe(2);
  });
});
