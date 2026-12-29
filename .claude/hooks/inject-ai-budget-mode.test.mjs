// vitest（npm test）と node --test（dispatch の verify）の両方で走らせる（scripts/lib/budget-mode.test.mjs と同じ形）。
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';

function shimExpect(actual) {
  const show = (v) => String(JSON.stringify(v) ?? v).slice(0, 200);
  const check = (pass, msg) => { if (!pass) throw new assert.AssertionError({ message: msg, actual }); };
  const make = (neg) => ({
    toBe: (e) => check(neg ? !Object.is(actual, e) : Object.is(actual, e), `expected ${show(actual)} ${neg ? "not " : ""}toBe ${show(e)}`),
    toContain: (e) => { const has = typeof actual === "string" ? actual.includes(e) : actual?.includes?.(e); check(neg ? !has : !!has, `expected ${show(actual)} ${neg ? "not " : ""}toContain ${show(e)}`); },
  });
  return { ...make(false), not: make(true) };
}
const vt = process.env.VITEST ? await import('vitest') : null;
const nt = vt ? null : await import('node:test');
const describe = vt?.describe ?? nt.describe;
const it = vt?.it ?? nt.it;
const beforeEach = vt?.beforeEach ?? nt.beforeEach;
const expect = vt?.expect ?? shimExpect;
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { run } from './inject-ai-budget-mode.mjs';

const NOW = Date.parse('2026-11-26T00:00:00.000Z');
const dir = mkdtempSync(join(tmpdir(), 'budget-hook-'));
const file = join(dir, 'usage.json');
const write = (weekly, fable) =>
  writeFileSync(
    file,
    JSON.stringify({
      updatedAt: '2026-11-25T22:00:00.000Z',
      current: { windows: { weekly: { percentUsed: weekly, resetsAt: '2026-11-29T06:59:59.744Z' }, fable: { percentUsed: fable, resetsAt: '2026-11-29T06:59:59.744Z' } } },
    }),
  );

describe('inject-ai-budget-mode', () => {
  beforeEach(() => {
    process.env.AI_BUDGET_USAGE_FILE = file;
  });
  it('段階が変わったときだけ出す(同じセッションで同じ段階は二度出さない)', async () => {
    const sid = `t-${Math.random()}`;
    write(75, 98);
    const first = await run({ session_id: sid }, NOW);
    expect(first).toContain('強い節約');
    expect(await run({ session_id: sid }, NOW)).toBe('');
    write(96, 98);
    expect(await run({ session_id: sid }, NOW)).toContain('ほぼ空');
  });
  it('記録が1回抜けたら（8時間前）古いと知らせ、古い週%で案内しない（#585）', async () => {
    writeFileSync(
      file,
      JSON.stringify({
        updatedAt: '2026-11-25T16:00:00.000Z',
        current: { windows: { weekly: { percentUsed: 36, resetsAt: '2026-11-29T06:59:59.744Z' }, fable: { percentUsed: 10, resetsAt: '2026-11-29T06:59:59.744Z' } } },
      }),
    );
    const t = await run({ session_id: `t-${Math.random()}` }, NOW);
    expect(t).toContain('8時間前で止まっている');
    expect(t).toContain('record-claude-usage');
    expect(t).not.toContain('週 36%');
  });
  it('読めない記録でも落ちない(stale として知らせる)', async () => {
    writeFileSync(file, 'broken');
    expect(await run({ session_id: `t-${Math.random()}` }, NOW)).toContain('record-claude-usage');
  });
  it('usage-plan.json を読めれば無料リセットを入れ、壊れていれば今までどおり（リセットの数が変われば出し直す）', async () => {
    const sid = `t-${Math.random()}`;
    write(75, 10);
    const plan = join(dir, 'plan.json');
    writeFileSync(plan, JSON.stringify({ freeResets: [{ expiresAt: '2026-11-28T00:00:00.000Z' }] }));
    process.env.AI_BUDGET_PLAN_FILE = plan;
    const withReset = await run({ session_id: sid }, NOW);
    expect(withReset).toContain('無料リセットが1回残っている');
    writeFileSync(plan, 'broken');
    const without = await run({ session_id: sid }, NOW);
    expect(without).toContain('強い節約');
    expect(without).not.toContain('無料リセット');
    delete process.env.AI_BUDGET_PLAN_FILE;
  });
});
