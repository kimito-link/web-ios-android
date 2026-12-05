// agents-config/install.mjs のテスト。一時ディレクトリを対象リポに見立てる（本物のリポには触らない）。
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { install, plan, missingOpencodeRules } from './install.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const quiet = () => {};
let tmp;
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'agents-config-')); });
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

describe('agents-config install', () => {
  it('無ければ GEMINI.md と opencode.json を置き、2回目は何もしない', () => {
    install({ target: tmp, log: quiet });
    expect(readFileSync(join(tmp, 'GEMINI.md'), 'utf8')).toMatch(/^@AGENTS\.md$/m);
    const oc = JSON.parse(readFileSync(join(tmp, 'opencode.json'), 'utf8'));
    expect(oc.permission.bash['*git push*']).toBe('deny');
    expect(plan(tmp).every((s) => s.action === 'keep')).toBe(true);
  });
  it('--dry-run は何も書かない', () => {
    const steps = install({ target: tmp, dryRun: true, log: quiet });
    expect(steps.map((s) => s.action)).toEqual(['create', 'create']);
    expect(existsSync(join(tmp, 'GEMINI.md'))).toBe(false);
  });
  it('既にあるファイルは上書きせず、足りない所を知らせる', () => {
    writeFileSync(join(tmp, 'GEMINI.md'), '# 自前の決まり\n');
    writeFileSync(join(tmp, 'opencode.json'), JSON.stringify({ model: 'x', permission: { bash: { '*git push*': 'deny' } } }));
    const lines = [];
    const steps = install({ target: tmp, log: (l) => lines.push(l) });
    expect(steps.map((s) => s.action)).toEqual(['differs', 'differs']);
    expect(readFileSync(join(tmp, 'GEMINI.md'), 'utf8')).toBe('# 自前の決まり\n');
    expect(JSON.parse(readFileSync(join(tmp, 'opencode.json'), 'utf8')).model).toBe('x');
    expect(lines.join('\n')).toMatch(/上書きしない/);
  });
  it('既存の opencode.json が JSON でなければ触らずに止める', () => {
    writeFileSync(join(tmp, 'opencode.json'), '{ broken');
    expect(() => install({ target: tmp, log: quiet })).toThrow(/JSON として読めない/);
    expect(readFileSync(join(tmp, 'opencode.json'), 'utf8')).toBe('{ broken');
  });
  it('欠けた型の数え方: allow に変えた型も欠けと数え、bash 全体が deny なら欠けなし', () => {
    const want = JSON.parse(readFileSync(join(HERE, 'opencode.json'), 'utf8'));
    const all = Object.keys(want.permission.bash).length;
    expect(missingOpencodeRules({}, want)).toHaveLength(all);
    expect(missingOpencodeRules({ permission: { bash: { ...want.permission.bash, '*git push*': 'allow' } } }, want)).toEqual(['*git push*: deny']);
    expect(missingOpencodeRules({ permission: { bash: 'deny' } }, want)).toEqual([]);
  });
});
