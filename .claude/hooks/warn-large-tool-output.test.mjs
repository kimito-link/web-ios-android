// warn-large-tool-output.mjs の回帰テスト。
// 何を守るか: 大きな出力だけ注意する／小さい出力・サブエージェントの報告は黙る／回数の上限／壊れた入力でも落ちない(fail-open)。
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { judge, outputSize, LIMIT, MAX_WARN, judgeRepeat, commandShape, IMG_REPEAT, CMD_REPEAT, MAX_REPEAT_WARN } from './warn-large-tool-output.mjs';

const HOOK = fileURLToPath(new URL('./warn-large-tool-output.mjs', import.meta.url));
const big = 'x'.repeat(LIMIT + 1);

describe('judge', () => {
  it('大きな出力には注意を出す', () => {
    const msg = judge({ tool_name: 'Bash', tool_response: { stdout: big } });
    expect(msg).toMatch(/コードで絞ってから読む/);
    expect(msg).toMatch(/Bash/);
  });
  it('小さい出力は黙る', () => {
    expect(judge({ tool_name: 'Bash', tool_response: { stdout: 'ok' } })).toBeNull();
  });
  it('サブエージェントの報告は対象外', () => {
    expect(judge({ tool_name: 'Agent', tool_response: big })).toBeNull();
  });
  it('1セッション MAX_WARN 回まで', () => {
    expect(judge({ tool_name: 'Read', tool_response: big }, MAX_WARN)).toBeNull();
    expect(judge({ tool_name: 'Read', tool_response: big }, MAX_WARN - 1)).not.toBeNull();
  });
  it('壊れた入力でも落ちない', () => {
    expect(judge(null)).toBeNull();
    expect(outputSize(undefined)).toBe(0);
  });
});

describe('hook として起動', () => {
  it('大きな出力で additionalContext を返し、壊れた入力は exit 0 で黙る', () => {
    const sid = `test-${process.pid}-${Date.now()}`;
    const r = spawnSync('node', [HOOK], {
      input: JSON.stringify({ session_id: sid, tool_name: 'mcp__x__get', tool_response: big }),
      encoding: 'utf8',
    });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).hookSpecificOutput.additionalContext).toMatch(/mcp__x__get/);
    const bad = spawnSync('node', [HOOK], { input: 'not json', encoding: 'utf8' });
    expect(bad.status).toBe(0);
    expect(bad.stdout).toBe('');
  });
});

describe('judgeRepeat（決まった処理はプログラムへ）', () => {
  const run = (inputs) => {
    let state = {};
    const msgs = [];
    for (const i of inputs) {
      const r = judgeRepeat(i, state);
      state = r.state;
      msgs.push(r.msg);
    }
    return msgs;
  };
  it('同じ画像を IMG_REPEAT 回目に見たときだけ注意する', () => {
    const read = { tool_name: 'Read', tool_input: { file_path: 'C:\\x\\out\\v.png' } };
    const msgs = run(Array(IMG_REPEAT + 1).fill(read));
    expect(msgs.filter(Boolean)).toHaveLength(1);
    expect(msgs[IMG_REPEAT - 1]).toMatch(/v\.png.*検査スクリプト/s);
  });
  it('画像でないファイルや別の画像は数えない', () => {
    const msgs = run([
      { tool_name: 'Read', tool_input: { file_path: '/a/b.js' } },
      { tool_name: 'Read', tool_input: { file_path: '/a/b.js' } },
      { tool_name: 'Read', tool_input: { file_path: '/a/b.js' } },
      { tool_name: 'Read', tool_input: { file_path: '/a/1.png' } },
      { tool_name: 'Read', tool_input: { file_path: '/a/2.png' } },
    ]);
    expect(msgs.filter(Boolean)).toHaveLength(0);
  });
  it('数字やパスだけ違う同じ形のコマンドを CMD_REPEAT 回目に注意する', () => {
    const ins = Array.from({ length: CMD_REPEAT }, (_, i) => ({
      tool_name: 'Bash',
      tool_input: { command: `cd "C:/rec" && adb shell input tap ${i * 10} 200 && python /tmp/s${i}.py` },
    }));
    const msgs = run(ins);
    expect(msgs[CMD_REPEAT - 1]).toMatch(/スクリプト/);
    expect(msgs.filter(Boolean)).toHaveLength(1);
    expect(commandShape('ls /a/1 && ls /b/22')).toBe(commandShape('ls /c/3 && ls /d/4'));
  });
  it('1セッション MAX_REPEAT_WARN 回まで', () => {
    const ins = [];
    for (let k = 0; k < MAX_REPEAT_WARN + 2; k++)
      for (let i = 0; i < IMG_REPEAT; i++) ins.push({ tool_name: 'Read', tool_input: { file_path: `/x/${k}.png` } });
    expect(run(ins).filter(Boolean)).toHaveLength(MAX_REPEAT_WARN);
  });
  it('壊れた入力でも落ちない', () => {
    expect(judgeRepeat(null).msg).toBeNull();
    expect(judgeRepeat({ tool_name: 'Bash', tool_input: {} }).msg).toBeNull();
  });
});

describe('結末台帳（2026-12-05: 注意を出したら warn で残す）', () => {
  it('注意を出したときだけ、台帳に warn で1行残す', async () => {
    const { mkdtempSync, readFileSync, existsSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'wlto-'));
    spawnSync('git', ['init', '-q'], { cwd: dir });
    const sid = `ledger-${Math.random().toString(36).slice(2)}`;
    const base = { session_id: sid, cwd: dir, tool_name: 'Bash', tool_input: { command: 'ls' } };
    spawnSync('node', [HOOK], { input: JSON.stringify({ ...base, tool_use_id: 'toolu_small', tool_response: 'ok' }), encoding: 'utf8' });
    const ledger = join(dir, '.loop', 'hook-outcomes.jsonl');
    expect(existsSync(ledger)).toBe(false);
    spawnSync('node', [HOOK], { input: JSON.stringify({ ...base, tool_use_id: 'toolu_big', tool_response: big }), encoding: 'utf8' });
    const rows = readFileSync(ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows).toEqual([expect.objectContaining({ hook: 'warn-large-tool-output', decision: 'warn', reasonCategory: 'large-output', toolUseId: 'toolu_big' })]);
  });
});
