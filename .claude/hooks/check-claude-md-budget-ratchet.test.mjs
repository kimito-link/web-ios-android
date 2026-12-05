// check-claude-md-budget-ratchet のテスト。純関数 applyEdit()/decideRatchet() を直接叩く。
// mk(n, marker, extra): n 行の核本文 + core:end マーカー + extra 行(核の外)。measureCore の coreLines は n+1。
import { describe, it, expect } from 'vitest';
import { applyEdit, decideRatchet } from './check-claude-md-budget-ratchet.mjs';
import { DEFAULT_CORE_MAX } from '../../templates/diagnostics/check-claude-md-budget.mjs';

const mk = (n, marker = true, extra = 0) =>
  [
    ...Array.from({ length: n }, (_, i) => `行${i}`),
    ...(marker ? ['<!-- core:end -->'] : []),
    ...Array.from({ length: extra }, () => '外'),
  ].join('\n');

describe('decideRatchet', () => {
  it('予算内の編集は allow', () => {
    expect(decideRatchet(mk(100), mk(110), 300).decision).toBe('allow'); // 核 101→111 ≤300
  });

  it('増やして超過は deny(ラチェット)', () => {
    const r = decideRatchet(mk(310), mk(320), 300); // 核 311→321、どちらも >300
    expect(r.decision).toBe('deny');
    expect(r.reason).toMatch(/増やせません|増加/);
  });

  it('超過しているが減らす方向は warn(通す)', () => {
    const r = decideRatchet(mk(320), mk(310), 300); // 核 321→311(実削除10行)、まだ >300
    expect(r.decision).toBe('warn');
  });

  it('超過から上限内まで実削除したら allow', () => {
    expect(decideRatchet(mk(310), mk(280), 300).decision).toBe('allow'); // 核 311→281 ≤300・実削除30行
  });

  it('core:end マーカーを消す編集は deny', () => {
    const r = decideRatchet(mk(100), mk(100, false), 300);
    expect(r.decision).toBe('deny');
    expect(r.reason).toMatch(/マーカー/);
  });

  it('マーカーが2つになる編集は deny', () => {
    const r = decideRatchet(mk(100), `${mk(10)}\n${mk(10)}`, 300);
    expect(r.decision).toBe('deny');
  });

  it('マーカーを上へ動かして下へ退避しただけ(gaming)は deny', () => {
    // pre: 核311(>300)・全311。post: 核291(≤300に見える)・全311(消していない=20行を下へ退避しただけ)。
    const r = decideRatchet(mk(310, true, 0), mk(290, true, 20), 300);
    expect(r.decision).toBe('deny');
    expect(r.reason).toMatch(/退避|消えて/);
  });

  it('マーカーが無いリポは対象外(allow)', () => {
    expect(decideRatchet(mk(100, false), mk(200, false), 300).decision).toBe('allow');
  });

  it('増やしても上限内なら allow', () => {
    expect(decideRatchet(mk(250), mk(298), 300).decision).toBe('allow'); // 核 251→299 ≤300
  });

  it('既定の上限は 300 行(2026-12-05 に 450 から下げた)', () => {
    expect(DEFAULT_CORE_MAX).toBe(300);
    expect(decideRatchet(mk(250), mk(299)).decision).toBe('allow'); // 核 251→300 ちょうど
    expect(decideRatchet(mk(250), mk(300)).decision).toBe('deny'); // 核 251→301 >300
  });
});

describe('applyEdit', () => {
  it('Write は content をそのまま返す', () => {
    expect(applyEdit('old', 'Write', { content: 'new全文' })).toBe('new全文');
  });

  it('Edit は最初の1件を置換する', () => {
    expect(applyEdit('aXbXc', 'Edit', { old_string: 'X', new_string: 'Y' })).toBe('aYbXc');
  });

  it('Edit replace_all は全件置換する', () => {
    expect(applyEdit('aXbXc', 'Edit', { old_string: 'X', new_string: 'Y', replace_all: true })).toBe('aYbYc');
  });

  it('Edit で old_string が無ければ null(止めない)', () => {
    expect(applyEdit('abc', 'Edit', { old_string: 'Z', new_string: 'Y' })).toBeNull();
  });

  it('NotebookEdit 等は対象外(null)', () => {
    expect(applyEdit('abc', 'NotebookEdit', { new_source: 'x' })).toBeNull();
  });
});
