// setup.sh が「PC と同じ入口（templates/hooks-relay/install.mjs）を呼ぶだけ」になっているかを、一時 HOME で実際に走らせて確かめる。
// 本物の ~/.claude には触らない。clone は CLOUD_ENV_CHECKOUT でこの checkout を渡して飛ばす（clone の部分は bash -n で文法だけ見る）。
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { projectHookEntries, relayCommand } from '../hooks-relay/install.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const SCRIPT = join(HERE, 'setup.sh');
const script = readFileSync(SCRIPT, 'utf8');
const hasBash = spawnSync('bash', ['--version']).status === 0;

let home;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'cloud-env-'));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const run = () =>
  spawnSync('bash', [SCRIPT], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: '', CLOUD_ENV_CHECKOUT: ROOT },
  });

describe('templates/cloud-env/setup.sh', () => {
  it('hook の一覧を手で持たない（PC と同じ入口を呼ぶだけ）', () => {
    expect(script).toMatch(/templates\/hooks-relay\/install\.mjs/);
    expect(script).not.toMatch(/\.claude\/hooks\/[A-Za-z0-9._-]+\.mjs/);
    expect(script).toMatch(/\$HOME\/\.claude\/web-ios-android/); // relay が探す「hook 専用の浅い clone」と同じ場所
  });
  it.skipIf(!hasBash)('bash の文法が通る', () => {
    expect(spawnSync('bash', ['-n', SCRIPT]).status).toBe(0);
  });
  it.skipIf(!hasBash)('一時 HOME で走らせると、プロジェクトの hook 全部・auto mode が入り、2回目は何も変えない', () => {
    const r1 = run();
    expect(r1.status).toBe(0);
    const p = join(home, '.claude', 'settings.json');
    const after1 = readFileSync(p, 'utf8');
    const s = JSON.parse(after1);
    const relay = join(home, '.claude', 'hooks', 'web-ios-android-relay.mjs');
    expect(existsSync(relay)).toBe(true);
    const entries = projectHookEntries(JSON.parse(readFileSync(join(ROOT, '.claude', 'settings.json'), 'utf8')));
    expect(entries.length).toBeGreaterThanOrEqual(18);
    for (const e of entries) {
      expect(s.hooks[e.event].flatMap((g) => g.hooks.map((h) => h.command)), e.hookName).toContain(relayCommand(relay, e.hookName));
    }
    expect(s.autoMode.allow[0]).toBe('$defaults');

    const r2 = run();
    expect(r2.status).toBe(0);
    expect(readFileSync(p, 'utf8')).toBe(after1);
    expect(readdirSync(join(home, '.claude')).filter((n) => n.startsWith('settings.json.bak'))).toHaveLength(0);
  });
  it.skipIf(!hasBash)('古い setup.sh が書いた直書きの行（/root/.claude/hooks/<名前>.mjs）は relay 行に置き換わる', () => {
    mkdirSync(join(home, '.claude'), { recursive: true });
    const old = {
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node "/root/.claude/hooks/guard-unrequested-removal.mjs"', timeout: 15 }] }],
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node "/root/.claude/hooks/budget-mode/.claude/hooks/inject-ai-budget-mode.mjs"', timeout: 10 }] }],
      },
    };
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify(old));
    expect(run().status).toBe(0);
    const text = readFileSync(join(home, '.claude', 'settings.json'), 'utf8');
    expect(text).not.toMatch(/\/root\/\.claude\/hooks\/(guard-unrequested-removal|budget-mode)/);
    const s = JSON.parse(text);
    const cmds = s.hooks.UserPromptSubmit.flatMap((g) => g.hooks.map((h) => h.command));
    expect(cmds.filter((c) => c.includes('inject-ai-budget-mode.mjs'))).toHaveLength(1);
  });
  it.skipIf(!hasBash)('入口が無い場所でも起動は止めない（exit 0）', () => {
    const r = spawnSync('bash', [SCRIPT], { encoding: 'utf8', env: { ...process.env, HOME: home, CLOUD_ENV_CHECKOUT: join(home, 'nowhere') } });
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/無い/);
  });
});
