import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { judgeStop, judgeTool, CONDITION_RE, main } from './guard-task-conditions.mjs';
import { run } from './lib/task-conditions.mjs';

process.env.HOOK_OUTCOME_LEDGER_OFF = '1';
const user = (text) => ({ type: 'user', message: { role: 'user', content: text } });
const use = (name, input, id = 'x') => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const res = (text, id = 'x', is_error = false) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error }] } });
const said = (text) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const cond = { id: 'c1', text: '拡張を完全にしてから申請', blocks: '申請|webstore|submit', until: '会社PCの動作検査が最後まで通る', status: 'open' };

describe('guard-task-conditions Stop（2026-12-29 返信サジェスト「完全にしてから申請」が守られなかった）', () => {
  it('本人が条件を言ったのに台帳へ書かずに終えるのを止める', () => {
    expect(judgeStop([user('拡張を完全にしてから申請して'), said('了解です')]).block).toBe(true);
  });
  it('task-conditions.mjs add を呼べば通す', () => {
    const add = use('Bash', { command: 'node .claude/hooks/lib/task-conditions.mjs add --text "完全にしてから申請" --blocks "申請"' });
    expect(judgeStop([user('完全にしてから申請して'), add, res('条件を記録しました: c1')]).block).toBe(false);
  });
  it('失敗した add では通さない（別AIレビュー）', () => {
    const add = use('Bash', { command: 'node .claude/hooks/lib/task-conditions.mjs add --text "x"' });
    expect(judgeStop([user('完全にしてから申請して'), add, res('add には --text と --blocks が要ります', 'x', true)]).block).toBe(true);
  });
  it('本人の言葉の無い通知の後でも、本人の条件を見る・不具合の報告は見ない', () => {
    expect(judgeStop([user('完全にしてから申請して'), user('<task-notification>done</task-notification>'), said('了解')]).block).toBe(true);
    expect(judgeStop([user('更新してから動かなくなった'), said('見ます')]).block).toBe(false);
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
  it('説明の欄・逆順・つなぎの迂回（別AIレビュー）', () => {
    expect(judgeTool('Bash', { command: 'npm run verify:extension', description: '申請前の動作確認' }, [cond])).toBeNull();
    expect(judgeTool('mcp__hearthbot__post_message', { text: '申請してから確認します。' }, [cond])).not.toBeNull();
    expect(judgeTool('mcp__hearthbot__post_message', { text: '申請の条件を記録しました。' }, [cond])).toBeNull();
    expect(judgeTool('Bash', { command: 'node lib/task-conditions.mjs list && npx chrome-webstore-upload submit' }, [cond])).not.toBeNull();
    expect(judgeTool('PowerShell', { command: 'node lib/task-conditions.mjs done --id c1 --check "npm run submit-check"' }, [cond])).toBeNull();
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
    expect(run(['add', '--text', 'x', '--blocks', '|申請'], { env }).code).toBe(1);
    expect(run(['done', '--id', id, '--check', 'exit 0'], { env }).code).toBe(0);
    expect(run(['list'], { env }).out).toBe('開いている条件はありません');
  });
});

describe('2回目の別AIレビュー（2026-12-30）の指摘', () => {
  it('引用符の外の & で迂回できない・引用符の中の | && は道具の引数として通す・"$(…)" は通さない', async () => {
    const { isSelfCall } = await import('./guard-task-conditions.mjs');
    expect(isSelfCall('node lib/task-conditions.mjs list & npx chrome-webstore-upload submit')).toBe(false);
    expect(isSelfCall('node lib/task-conditions.mjs add --text "x" --blocks "申請|submit"')).toBe(true);
    expect(isSelfCall('node lib/task-conditions.mjs done --id c1 --check "a && b"')).toBe(true);
    expect(isSelfCall('node lib/task-conditions.mjs done --id c1 --check "$(submit)"')).toBe(false);
    expect(isSelfCall("node 'C:/x y/task-conditions.mjs' list")).toBe(true);
  });
  it('「申請の作業を開始します」「申請を実行します」を止める', () => {
    for (const text of ['では申請の作業を開始します', '申請を実行します']) expect(judgeTool('mcp__hearthbot__post_message', { text }, [cond])).not.toBeNull();
  });
  it('「申請はまだなので、先に確認を進めます」「申請してからでは遅いので先に確認します」は止めない', () => {
    for (const text of ['申請はまだなので、先に確認を進めます。', '申請してからでは遅いので先に確認します。']) expect(judgeTool('mcp__hearthbot__post_message', { text }, [cond])).toBeNull();
  });
  it('英語の「I will submit」を止める', () => {
    expect(judgeTool('mcp__hearthbot__post_message', { text: 'I will submit the build now.' }, [cond])).not.toBeNull();
  });
  it('AskUserQuestion の questions 形式も見る', () => {
    const inp = { questions: [{ question: 'どうしますか', header: '次', options: [{ label: '申請を進めます', description: '' }] }] };
    expect(judgeTool('AskUserQuestion', inp, [cond])).not.toBeNull();
  });
  it('別件の条件を add しても通さない・本人の言葉の add は通す・PowerShell の script も数える', () => {
    const other = use('Bash', { command: 'node lib/task-conditions.mjs add --text "ロゴを直してから公開" --blocks "公開"' });
    expect(judgeStop([user('拡張を完全にしてから申請して'), other, res('条件を記録しました: c2')]).block).toBe(true);
    const ps = use('PowerShell', { script: 'node lib/task-conditions.mjs add --text "拡張を完全にしてから申請" --blocks "申請"' });
    expect(judgeStop([user('拡張を完全にしてから申請して'), ps, res('条件を記録しました: c3')]).block).toBe(false);
  });
  it('「〜てから」でない条件は、エラーの話があっても不具合の報告扱いしない', () => {
    expect(judgeStop([user('まだ公開しないで、エラーを直して'), said('直します')]).block).toBe(true);
  });
  it('空の選択肢のある blocks（"|申請"）でも「申請」を止める', async () => {
    const { blocksRegex } = await import('./lib/task-conditions.mjs');
    expect(blocksRegex('|申請').test('申請')).toBe(true);
    expect(blocksRegex('|申請').test('ほか')).toBe(false);
  });
});
