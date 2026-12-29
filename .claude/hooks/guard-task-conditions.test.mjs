import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { judgeStop, judgeTool, CONDITION_RE, main } from './guard-task-conditions.mjs';
import { run } from './lib/task-conditions.mjs';

process.env.HOOK_OUTCOME_LEDGER_OFF = '1';
const user = (text) => ({ type: 'user', message: { role: 'user', content: text } });
const use = (name, input) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'x', name, input }] } });
const said = (text) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const cond = { id: 'c1', text: '拡張を完全にしてから申請', blocks: '申請|webstore|submit', until: '会社PCの動作検査が最後まで通る', status: 'open' };

describe('guard-task-conditions Stop（2026-12-29 返信サジェスト「完全にしてから申請」が守られなかった）', () => {
  it('本人が条件を言ったのに台帳へ書かずに終えるのを止める', () => {
    expect(judgeStop([user('拡張を完全にしてから申請して'), said('了解です')]).block).toBe(true);
  });
  it('task-conditions.mjs add を呼べば通す', () => {
    expect(judgeStop([user('完全にしてから申請して'), use('Bash', { command: 'node .claude/hooks/lib/task-conditions.mjs add --text "完全にしてから申請" --blocks "申請"' })]).block).toBe(false);
  });
  it('「条件不要: 理由」で通す', () => {
    expect(judgeStop([user('ログインしてから見て'), said('見ました。条件不要: 一度きりの順番で今済んだ')]).block).toBe(false);
  });
  it('条件の言い回しが無ければ見ない', () => {
    expect(judgeStop([user('この画面の色を変えて'), said('変えました')]).block).toBe(false);
  });
  it('言い回し', () => {
    for (const t of ['確認が全部済んでから出して', 'まだマージしないで', '本人がOKするまで公開しない', '申請の前に動作を確かめて']) expect(CONDITION_RE.test(t)).toBe(true);
  });
});

describe('guard-task-conditions PreToolUse', () => {
  it('開いた条件の操作（コマンド）を止める', () => {
    expect(judgeTool('Bash', { command: 'npx chrome-webstore-upload upload' }, [cond])).not.toBeNull();
  });
  it('返事で「申請の作業へ進めます」は止め、「申請は止めます」は止めない', () => {
    expect(judgeTool('mcp__hearthbot__post_message', { text: '確認できたので申請の作業へ進めます。' }, [cond])).not.toBeNull();
    expect(judgeTool('mcp__hearthbot__post_message', { text: '申請の作業は止めます。先に確認を終わらせます。' }, [cond])).toBeNull();
    expect(judgeTool('mcp__hearthbot__post_message', { text: '動作の検査が済んでから申請します。' }, [cond])).toBeNull();
  });
  it('道具そのものの呼び出しは止めない・条件が無ければ止めない', () => {
    expect(judgeTool('Bash', { command: 'node lib/task-conditions.mjs done --id c1 --check "npm run verify:extension"' }, [cond])).toBeNull();
    expect(judgeTool('Bash', { command: 'npx chrome-webstore-upload' }, [])).toBeNull();
  });
});

describe('task-conditions 台帳', () => {
  it('add → 差し込み → 失敗する検査では外れない → 成功で外れる', () => {
    const env = { TASK_CONDITIONS_PATH: join(mkdtempSync(join(tmpdir(), 'tc-')), 'c.json') };
    expect(run(['add', '--text', '完全にしてから申請', '--blocks', '申請'], { env }).code).toBe(0);
    const id = run(['list'], { env }).out.split(':')[0];
    const ctx = main(JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: 'つづけて' }), { ...process.env, TASK_CONDITIONS_PATH: env.TASK_CONDITIONS_PATH });
    expect(ctx.text).toContain('完全にしてから申請');
    expect(run(['done', '--id', id, '--check', 'exit 1'], { env }).code).toBe(1);
    expect(run(['drop', '--id', id, '--reason', 'もういい'], { env }).code).toBe(1);
    expect(run(['done', '--id', id, '--check', 'exit 0'], { env }).code).toBe(0);
    expect(run(['list'], { env }).out).toBe('開いている条件はありません');
  });
});
