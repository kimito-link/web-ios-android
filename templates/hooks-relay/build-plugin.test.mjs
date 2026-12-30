// build-plugin.test.mjs — プラグイン（plugins/web-ios-android-guards）の写しが正本とずれていないか、
// クラウドのスレッド（会話ログが渡されない）で hook が実際に判定できるかを確かめる（2026-12-30）。
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { driftedFiles, pluginHooks, REPO_ROOT, PLUGIN_DIR } from './build-plugin.mjs';
import { pluginDuplicatesUserRelay, userRelayDuplicatesPlugin } from './web-ios-android-relay.mjs';

describe('build-plugin', () => {
  it('プラグインの写しが .claude/settings.json・relay と一致している（ずれたら node templates/hooks-relay/build-plugin.mjs）', () => {
    expect(driftedFiles()).toEqual([]);
  });

  it('settings の全 hook がプラグインの relay 経由になる（if・timeout も保つ）', () => {
    const s = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', if: 'Bash(git push*)', command: 'node "${CLAUDE_PROJECT_DIR}/.claude/hooks/guard-external-actions.mjs"', timeout: 10 }] }], Stop: [{ hooks: [{ type: 'command', command: 'node "${CLAUDE_PROJECT_DIR}/.claude/hooks/guard-done-claim.mjs"' }] }] } };
    const out = pluginHooks(s).hooks;
    expect(out.PreToolUse[0]).toEqual({ matcher: 'Bash', hooks: [{ type: 'command', if: 'Bash(git push*)', command: 'node "${CLAUDE_PLUGIN_ROOT}/relay.mjs" guard-external-actions.mjs', timeout: 10 }] });
    expect(out.Stop[0]).toEqual({ hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/relay.mjs" guard-done-claim.mjs' }] });
  });
});

describe('pluginDuplicatesUserRelay', () => {
  const plugin = mkdtempSync(join(tmpdir(), 'wia-plugin-'));
  mkdirSync(join(plugin, '.claude-plugin'));
  writeFileSync(join(plugin, '.claude-plugin', 'plugin.json'), '{}');
  const home = mkdtempSync(join(tmpdir(), 'wia-home-'));
  mkdirSync(join(home, '.claude'));
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: 'node "/h/web-ios-android-relay.mjs" guard-done-claim.mjs' }] }] } }));
  const f = (o) => pluginDuplicatesUserRelay({ relayDir: plugin, hookName: 'guard-done-claim.mjs', event: 'Stop', env: {}, home, ...o });
  it('PC でユーザー設定の relay 行が同じ hook を走らせるなら、プラグイン側は止める', () => expect(f()).toBe(true));
  it('クラウド（ユーザー設定を読まない）では止めない', () => expect(f({ env: { CLAUDE_CODE_REMOTE: 'true' } })).toBe(false));
  it('別の hook・別のイベントは止めない', () => {
    expect(f({ hookName: 'guard-root-cause.mjs' })).toBe(false);
    expect(f({ event: 'PreToolUse' })).toBe(false);
  });
  it('プラグイン以外から呼ばれた relay は対象外', () => expect(f({ relayDir: home })).toBe(false));
});

describe('userRelayDuplicatesPlugin', () => {
  const home = mkdtempSync(join(tmpdir(), 'wia-home2-'));
  const f = (o) => userRelayDuplicatesPlugin({ relayDir: join(home, '.claude', 'hooks'), env: { CLAUDE_CODE_REMOTE: 'true' }, home, ...o });
  it('クラウドでプラグインが無ければ、ユーザー設定の relay 行は走る', () => expect(f()).toBe(false));
  it('クラウドでプラグインが入っていれば、ユーザー設定の relay 行は止める', () => {
    const dir = join(home, '.claude', 'plugins', 'synced', 'org_user', 'uuid-1');
    mkdirSync(join(dir, '.claude-plugin'), { recursive: true });
    writeFileSync(join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'web-ios-android-guards' }));
    writeFileSync(join(dir, 'relay.mjs'), '');
    expect(f()).toBe(true);
    expect(f({ env: {} })).toBe(false); // PC では止めない（PC はプラグイン側が止まる）
    expect(f({ relayDir: dir })).toBe(false); // プラグイン自身は止めない
  });
});

describe('クラウドのスレッド（transcript_path が空）で、プラグインの hook が判定できる', () => {
  const relay = resolve(REPO_ROOT, PLUGIN_DIR, 'relay.mjs');
  const logDir = mkdtempSync(join(tmpdir(), 'wia-session-log-'));
  const env = { ...process.env, CLAUDE_CODE_REMOTE: 'true', CLAUDE_PROJECT_DIR: tmpdir(), WIA_SESSION_LOG_DIR: logDir, HOOK_OUTCOME_SHARED_DIR: '', HOOK_OUTCOME_LEDGER_OFF: '1', VITEST: '' };
  const base = { session_id: `t-${Date.now()}`, transcript_path: '', cwd: REPO_ROOT };
  const run = (hook, extra) => {
    const r = spawnSync(process.execPath, [relay, hook], { input: JSON.stringify({ ...base, ...extra }), encoding: 'utf8', env, cwd: REPO_ROOT });
    return /"(permissionDecision|decision)"\s*:\s*"(deny|block)"/.test(r.stdout || '') || r.status === 2 ? 'deny' : 'allow';
  };
  const push = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push -u origin claude/x' } };

  it('CLAUDE.md を読む前の push は止め、Read を記録した後は通す', () => {
    expect(run('guard-external-actions.mjs', { ...push, tool_use_id: 'p1' })).toBe('deny');
    const lines = readFileSync(join(REPO_ROOT, 'CLAUDE.md'), 'utf8').replace(/\n$/, '').split('\n');
    run('record-session-log.mjs', { hook_event_name: 'PostToolUse', tool_name: 'Read', tool_use_id: 'r1', tool_input: { file_path: join(REPO_ROOT, 'CLAUDE.md') }, tool_response: { type: 'text', file: { content: lines.join('\n'), startLine: 1, numLines: lines.length, totalLines: lines.length } } });
    expect(run('guard-external-actions.mjs', { ...push, tool_use_id: 'p2' })).toBe('allow');
  });

  it('本人の「全体設定に」を記録せずに終わるのを止める', () => {
    run('record-session-log.mjs', { hook_event_name: 'UserPromptSubmit', prompt: 'これからは返信の最初に結論を書いて。全体設定にして' });
    expect(run('guard-decision-recorded.mjs', { hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'わかりました。' })).toBe('deny');
  });
});
