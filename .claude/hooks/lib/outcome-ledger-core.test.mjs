// outcome-ledger-core のテスト。純関数 validateRecord / dedupKey / appendIfNew / parseLedger / makeRecord を直接叩く。
import { describe, it, expect } from 'vitest';
import {
  SCHEMA_VERSION,
  HOOKS,
  DECISIONS,
  validateRecord,
  dedupKey,
  appendIfNew,
  parseLedger,
  makeRecord,
} from './outcome-ledger-core.mjs';

/** 検査を通る1行を作る(上書きで崩せる)。 */
const ok = (over = {}) => ({
  schema: SCHEMA_VERSION,
  hook: 'require-claude-md-read',
  decision: 'deny',
  sessionId: 'session_01ABC',
  toolUseId: 'toolu_01XYZ',
  reasonCategory: 'unread',
  at: '2026-10-21T02:30:00Z',
  ...over,
});

describe('validateRecord', () => {
  it('正しい1行は合格', () => {
    expect(validateRecord(ok()).ok).toBe(true);
  });
  it('オブジェクトでない入力は not-an-object', () => {
    expect(validateRecord(null).violations[0].rule).toBe('not-an-object');
    expect(validateRecord([]).violations[0].rule).toBe('not-an-object');
  });
  it('未知のキーを弾く', () => {
    const r = validateRecord(ok({ extra: 1 }));
    expect(r.ok).toBe(false);
    expect(r.violations.some((v) => v.rule === 'unknown-key')).toBe(true);
  });
  it('schema が違えば弾く', () => {
    expect(validateRecord(ok({ schema: 2 })).ok).toBe(false);
  });
  it('対象外の hook を弾く(ブロッキング3本＋ratchet のみ)', () => {
    expect(validateRecord(ok({ hook: 'warn-long-running-session' })).ok).toBe(false);
    for (const h of HOOKS) expect(validateRecord(ok({ hook: h })).ok).toBe(true);
  });
  it('decision は deny/allow/ask のみ', () => {
    for (const d of DECISIONS) expect(validateRecord(ok({ decision: d })).ok).toBe(true);
    expect(validateRecord(ok({ decision: 'block' })).ok).toBe(false);
  });
  it('sessionId / toolUseId の不正な文字種を弾く', () => {
    expect(validateRecord(ok({ sessionId: 'has space' })).ok).toBe(false);
    expect(validateRecord(ok({ toolUseId: 'bad/slash' })).ok).toBe(false);
    expect(validateRecord(ok({ sessionId: '' })).ok).toBe(false);
  });
  it('reasonCategory は小文字・数字・ハイフンの短い語だけ(自由文・秘密を構造的に排除)', () => {
    expect(validateRecord(ok({ reasonCategory: 'over-budget-increase' })).ok).toBe(true);
    expect(validateRecord(ok({ reasonCategory: 'Has Space' })).ok).toBe(false);
    expect(validateRecord(ok({ reasonCategory: 'sk-secretlike' })).ok).toBe(true); // 形式は通るが…
    expect(validateRecord(ok({ reasonCategory: 'contains_underscore' })).ok).toBe(false);
    expect(validateRecord(ok({ reasonCategory: 'a'.repeat(49) })).ok).toBe(false); // 長すぎ
  });
  it('at は ISO8601', () => {
    expect(validateRecord(ok({ at: 'yesterday' })).ok).toBe(false);
  });
});

describe('dedupKey', () => {
  it('(sessionId, toolUseId, hook) で決まる', () => {
    expect(dedupKey(ok())).toBe('session_01ABC\u0000toolu_01XYZ\u0000require-claude-md-read');
  });
  it('決定時刻や理由が違っても同じツール呼び出しなら同じ鍵', () => {
    expect(dedupKey(ok({ at: '2026-10-21T09:00:00Z', reasonCategory: 'stale' }))).toBe(dedupKey(ok()));
  });
  it('hook が違えば別の鍵(1呼び出しで複数 hook が deny しうる)', () => {
    expect(dedupKey(ok({ hook: 'guard-external-actions' }))).not.toBe(dedupKey(ok()));
  });
});

describe('appendIfNew(冪等)', () => {
  it('空の台帳には追記できる', () => {
    expect(appendIfNew([], ok())).toMatchObject({ added: true, reason: 'ok' });
  });
  it('同じ鍵の行が既にあれば追記しない(duplicate)', () => {
    const existing = [ok()];
    expect(appendIfNew(existing, ok({ at: '2026-10-21T10:00:00Z' }))).toMatchObject({ added: false, reason: 'duplicate' });
  });
  it('同じセッション・同じ呼び出しでも別 hook は追記できる', () => {
    const existing = [ok()];
    expect(appendIfNew(existing, ok({ hook: 'guard-external-actions' })).added).toBe(true);
  });
  it('別のツール呼び出し(toolUseId 違い)は追記できる', () => {
    const existing = [ok()];
    expect(appendIfNew(existing, ok({ toolUseId: 'toolu_02NEW' })).added).toBe(true);
  });
  it('不正な行は invalid で追記しない', () => {
    expect(appendIfNew([], ok({ schema: 99 }))).toMatchObject({ added: false, reason: 'invalid' });
  });
  it('既存に壊れた行が混じっていても落ちず、正しい重複だけ検出する', () => {
    const existing = [{ garbage: true }, ok()];
    expect(appendIfNew(existing, ok()).reason).toBe('duplicate');
    expect(appendIfNew(existing, ok({ toolUseId: 'toolu_other' })).added).toBe(true);
  });
});

describe('parseLedger', () => {
  it('空・空白は空配列', () => {
    expect(parseLedger('')).toEqual([]);
    expect(parseLedger('   \n  ')).toEqual([]);
  });
  it('壊れた行・配列行は飛ばし、オブジェクト行だけ返す', () => {
    const text = [JSON.stringify(ok()), 'not json', JSON.stringify([1, 2]), JSON.stringify(ok({ toolUseId: 'toolu_2' }))].join('\n');
    const rows = parseLedger(text);
    expect(rows.length).toBe(2);
  });
});

describe('makeRecord', () => {
  it('必要な項目から検査済みの1行を組み立てる(decision 既定は deny)', () => {
    const r = makeRecord({ hook: 'check-claude-md-budget-ratchet', sessionId: 'session_1', toolUseId: 'toolu_1', reasonCategory: 'gaming' });
    expect(r.ok).toBe(true);
    expect(r.record).toMatchObject({ schema: 1, decision: 'deny', hook: 'check-claude-md-budget-ratchet' });
  });
  it('at を渡さなければ現在時刻(ISO)を埋め、検査を通る', () => {
    const r = makeRecord({ hook: 'require-claude-md-read', sessionId: 'session_1', toolUseId: 'toolu_1', reasonCategory: 'unread' });
    expect(r.ok).toBe(true);
    expect(validateRecord(r.record).ok).toBe(true);
  });
  it('不正な入力は record=null・ok=false', () => {
    const r = makeRecord({ hook: 'nope', sessionId: 'session_1', toolUseId: 'toolu_1', reasonCategory: 'x' });
    expect(r.ok).toBe(false);
    expect(r.record).toBe(null);
  });
});

describe('許可一覧の漏れ（2026-12-29: guard-done-claim 等の記録が黙って捨てられていた）', () => {
  it('止める hook は recordOutcome で結末を残す（記録しない止め＝守られたか数えられない、2026-12-31）', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join, dirname } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const dir = join(dirname(fileURLToPath(import.meta.url)), '..');
    // 決まりの守り具合を数える対象でない安全柵。新しく足す止める hook はここに足さず recordOutcome を呼ぶ。
    const NOT_COUNTED = ['block-local-file-in-ai-browser.mjs', 'guard-agent-desktop.mjs', 'guard-console-window.mjs', 'guard-fit-window.mjs', 'guard-github-root.mjs', 'guard-pr-draft.mjs', 'guard-scratch-clone.mjs', 'guard-unrequested-removal.mjs'];
    const silent = readdirSync(dir)
      .filter((n) => n.endsWith('.mjs') && !n.endsWith('.test.mjs') && !NOT_COUNTED.includes(n))
      .filter((n) => { const src = readFileSync(join(dir, n), 'utf8'); return /permissionDecision: 'deny'|decision: 'block'|exit\(2\)/.test(src) && !/recordOutcome\(/.test(src); });
    expect(silent).toEqual([]);
  });

  it('recordOutcome を呼ぶ hook は全部 HOOKS にある', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join, dirname } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const { HOOKS } = await import('./outcome-ledger-core.mjs');
    const dir = join(dirname(fileURLToPath(import.meta.url)), '..');
    const missing = [];
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.mjs') && !n.endsWith('.test.mjs'))) {
      const src = readFileSync(join(dir, f), 'utf8');
      if (!/recordOutcome\(/.test(src)) continue;
      // 引用符・数字入りの名前・別の変数名も拾う。名前が1つも取れないファイルも漏れとして赤にする（2026-12-30 別AIレビュー）
      const names = [...src.matchAll(/hook:\s*['"`]([a-z0-9-]+)['"`]/g), ...src.matchAll(/const [A-Z_]*HOOK[A-Z_]*\s*=\s*['"`]([a-z0-9-]+)['"`]/g)].map((m) => m[1]);
      if (!names.length && f !== 'record-outcome.mjs') missing.push(`${f}: hook の名前が読み取れない`);
      for (const n of names) if (!HOOKS.includes(n)) missing.push(`${f}: ${n}`);
    }
    expect(missing).toEqual([]);
  });
});
