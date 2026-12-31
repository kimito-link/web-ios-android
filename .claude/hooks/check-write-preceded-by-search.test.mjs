import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const HOOK = join(dirname(fileURLToPath(import.meta.url)), 'check-write-preceded-by-search.mjs');

// 会話ログに tool_use を並べ、新しい関数を書く Edit を渡して、拒否されたかを返す。
function denied(uses) {
  const dir = mkdtempSync(join(tmpdir(), 'cwps-'));
  const transcript = join(dir, 't.jsonl');
  writeFileSync(transcript, uses.map((u) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: u.name, input: u.input || {} }] } })).join('\n') + '\n');
  const input = { tool_name: 'Edit', transcript_path: transcript, cwd: dir, tool_input: { file_path: join(dir, 'a.mjs'), old_string: 'x', new_string: 'export function newThing(a) {\n  return a;\n}' } };
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, HOOK_OUTCOME_LEDGER_OFF: '1' } });
  return /"permissionDecision":"deny"/.test(r.stdout);
}

describe('check-write-preceded-by-search', () => {
  it('検索が無ければ止める', () => {
    expect(denied([{ name: 'Bash', input: { command: 'ls -la' } }, { name: 'Read', input: { file_path: '/x' } }])).toBe(true);
  });
  it('Grep・Glob ツールがあれば通す', () => {
    expect(denied([{ name: 'Grep', input: { pattern: 'x' } }])).toBe(false);
    expect(denied([{ name: 'Glob', input: { pattern: '*.mjs' } }])).toBe(false);
  });
  // 2026-12-31 #613: クラウドのスレッドには Grep・Glob ツールが無く、Bash の grep で探しても必ず断られていた
  it.each([
    'grep -rn "copiesIntoScratch" .claude/hooks',
    'cd repo; rg newThing',
    'git grep -n newThing',
    'find . -name "*.mjs" | head',
    "gh api -X GET search/code -f q='newThing org:kimito-link'",
  ])('Bash の検索も数える: %s', (command) => {
    expect(denied([{ name: 'Bash', input: { command } }])).toBe(false);
  });
  it('grep を含む別の語は数えない', () => {
    expect(denied([{ name: 'Bash', input: { command: 'echo grepper; node build.mjs' } }])).toBe(true);
  });
});
