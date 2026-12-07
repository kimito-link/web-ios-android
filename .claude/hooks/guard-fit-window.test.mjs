import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { decide, classify, HOW_TO_FIT, OPEN_APP_NOTICE } from './guard-fit-window.mjs';

const C = 'mcp__claude-in-chrome__';
const use = (name, input = {}) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });

function run(input, { marker = false, entries = [] } = {}) {
  const set = [];
  const r = decide(
    { hook_event_name: 'PreToolUse', session_id: 's1', transcript_path: '/x.jsonl', ...input },
    { hasMarker: () => marker, setMarker: (id) => set.push(id), readEntries: () => entries },
  );
  return { r, set };
}

describe('guard-fit-window', () => {
  it('窓を合わせる前のスクショは止める', () => {
    const { r } = run({ tool_name: `${C}computer`, tool_input: { action: 'screenshot' } }, { entries: [use(`${C}tabs_context_mcp`)] });
    expect(r.deny).toBe(HOW_TO_FIT);
    expect(r.deny).toMatch(/resize_window/);
  });

  it('browser_batch の中のクリックも止める（短い名前でも）', () => {
    const { r } = run(
      { tool_name: `${C}browser_batch`, tool_input: { actions: [{ name: 'computer', input: { action: 'left_click' } }] } },
      { entries: [use(`${C}navigate`)] },
    );
    expect(r.deny).toBeTruthy();
  });

  it('resize_window を呼ぶと印を残して通す', () => {
    const { r, set } = run({ tool_name: `${C}resize_window`, tool_input: { width: 1024, height: 1232, tabId: 1 } });
    expect(r).toBeNull();
    expect(set).toEqual(['s1']);
  });

  it('resize_window を含む browser_batch は通す', () => {
    const { r, set } = run({
      tool_name: `${C}browser_batch`,
      tool_input: { actions: [{ name: 'resize_window', input: {} }, { name: 'computer', input: { action: 'screenshot' } }] },
    });
    expect(r).toBeNull();
    expect(set).toEqual(['s1']);
  });

  it('印があれば通す', () => {
    expect(run({ tool_name: `${C}computer`, tool_input: {} }, { marker: true }).r).toBeNull();
  });

  it('印が無くても会話ログに resize_window があれば通して印を書く（途中で hook を入れたとき）', () => {
    const entries = [use(`${C}browser_batch`, { actions: [{ name: `${C}resize_window`, input: {} }] })];
    const { r, set } = run({ tool_name: `${C}computer`, tool_input: {} }, { entries });
    expect(r).toBeNull();
    expect(set).toEqual(['s1']);
  });

  it.each([`${C}navigate`, `${C}javascript_tool`, `${C}read_page`, `${C}get_page_text`, `${C}tabs_context_mcp`, 'Bash'])(
    '文字で読む道具・ほかの道具は止めない: %s',
    (name) => {
      expect(run({ tool_name: name, tool_input: {} }).r).toBeNull();
    },
  );

  it('会話ログが読めない・セッションIDが無いときは止めない', () => {
    expect(run({ tool_name: `${C}computer`, tool_input: {} }, { entries: [] }).r).toBeNull();
    expect(decide({ tool_name: `${C}computer`, tool_input: {} }, { hasMarker: () => false, readEntries: () => [use('x')] })).toBeNull();
  });

  it.each(['mcp__remote-devices__computer_open_application', 'mcp__computer-use__open_application'])(
    'PCアプリを開いた後は最大化を知らせる: %s',
    (name) => {
      const r = decide({ hook_event_name: 'PostToolUse', tool_name: name, tool_input: {} });
      expect(r.notice).toBe(OPEN_APP_NOTICE);
      expect(r.notice).toMatch(/super\+up/);
    },
  );

  it('PostToolUse のほかの道具には何も言わない', () => {
    expect(decide({ hook_event_name: 'PostToolUse', tool_name: `${C}computer`, tool_input: {} })).toBeNull();
  });

  it('classify', () => {
    expect(classify(`${C}resize_window`, {})).toEqual({ fits: true, onScreen: false });
    expect(classify(`${C}computer`, {})).toEqual({ fits: false, onScreen: true });
  });

  it('実行すると deny の JSON を返す（標準入力・会話ログのファイルを通して）', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'fitwin-'));
    const t = join(dir, 't.jsonl');
    writeFileSync(t, JSON.stringify(use(`${C}tabs_context_mcp`)) + '\n');
    const file = fileURLToPath(new URL('./guard-fit-window.mjs', import.meta.url));
    const input = { hook_event_name: 'PreToolUse', session_id: `test-${Date.now()}-${Math.random()}`, transcript_path: t, tool_name: `${C}computer`, tool_input: {} };
    const out = spawnSync(process.execPath, [file], { input: JSON.stringify(input), encoding: 'utf8' });
    expect(JSON.parse(out.stdout).hookSpecificOutput.permissionDecision).toBe('deny');
  });
});
