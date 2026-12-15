import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { firstTime } from './notice-once.mjs';

describe('notice-once（同じ知らせは同じセッションで1回だけ・2026-12-15）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'notice-once-'));
  it('2回目の同じ中身は出さない（会社PCで github 直下の知らせが 1,014 回出ていた）', () => {
    expect(firstTime('github-root', 's1', 'A', dir)).toBe(true);
    expect(firstTime('github-root', 's1', 'A', dir)).toBe(false);
  });
  it('中身が変わったら出す・別のセッションでも出す', () => {
    expect(firstTime('github-root', 's1', 'B', dir)).toBe(true);
    expect(firstTime('github-root', 's2', 'A', dir)).toBe(true);
  });
  it('前に出した中身へ戻っても出し直さない（dot の一覧が行ったり来たりしても繰り返さない）', () => {
    expect(firstTime('dot-findings', 's3', 'x', dir)).toBe(true);
    expect(firstTime('dot-findings', 's3', 'y', dir)).toBe(true);
    expect(firstTime('dot-findings', 's3', 'x', dir)).toBe(false);
  });
  it('書けない場所でも止めない（出す）', () => {
    writeFileSync(join(dir, 'A-is-a-file-not-a-dir'), '');
    expect(firstTime('h', 's', 'z', join(dir, 'A-is-a-file-not-a-dir', 'x'))).toBe(true);
  });
});
