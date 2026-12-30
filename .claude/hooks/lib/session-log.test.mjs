import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readResultText, toolUseEntries, promptEntries, recordSessionLog, withSessionLog, sessionLogPath, safeSessionId } from './session-log.mjs';
import { substituteSessionLog } from './transcript-reads.mjs';

describe('session-log', () => {
  it('Read の結果を会話ログと同じ「N\\t本文」にする（offset つきは開始行から）', () => {
    expect(readResultText({ file: { content: 'a\nb\n', startLine: 5 } })).toBe('     5\ta\n     6\tb');
    expect(readResultText({ stdout: 'x' })).toBeNull();
  });
  it('道具の行と本人の発言の行を作る', () => {
    const e = toolUseEntries({ tool_name: 'Grep', tool_use_id: 'g', tool_input: { pattern: 'x' } });
    expect(e[0].message.content[0]).toEqual({ type: 'tool_use', id: 'g', name: 'Grep', input: { pattern: 'x' } });
    expect(e[1].message.content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'g', content: '' });
    expect(promptEntries({ prompt: 'やって' })).toEqual([{ type: 'user', message: { role: 'user', content: 'やって' } }]);
  });
  it('session_id はファイル名に使える形にする', () => expect(safeSessionId('a/b:c')).toBe('a_b_c'));
  it('会話ログが渡されないときだけ記録し、空の transcript_path を記録へ差し替える', () => {
    process.env.WIA_SESSION_LOG_DIR = mkdtempSync(join(tmpdir(), 'wia-sl-'));
    const input = { session_id: 's1', transcript_path: '', hook_event_name: 'PostToolUse', tool_name: 'Grep', tool_use_id: 'g1', tool_input: {} };
    expect(withSessionLog(input)).toBe(input); // まだ記録が無い
    expect(recordSessionLog(input)).toBe(2);
    const p = sessionLogPath('s1');
    expect(existsSync(p)).toBe(true);
    expect(withSessionLog(input).transcript_path).toBe(p);
    expect(JSON.parse(substituteSessionLog(JSON.stringify(input))).transcript_path).toBe(p);
    expect(readFileSync(p, 'utf8').trim().split('\n')).toHaveLength(2);
    // 会話ログがある普段の環境では記録しない・差し替えない
    const withTp = { ...input, session_id: 's2', transcript_path: p };
    expect(recordSessionLog(withTp)).toBe(0);
    expect(withSessionLog(withTp)).toBe(withTp);
    delete process.env.WIA_SESSION_LOG_DIR;
  });
});
