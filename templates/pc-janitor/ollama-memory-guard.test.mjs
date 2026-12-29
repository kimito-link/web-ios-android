// ollama-memory-guard.test.mjs — runs the PowerShell guard's -SelfTest from node so CI (and check-shift-left) can see it.
// Covers: the unload decision (5 cases inside -SelfTest) and that runaway-guard.ps1 actually calls the guard every run.
// Run: npx vitest run templates/pc-janitor/ollama-memory-guard.test.mjs
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const guard = join(here, 'ollama-memory-guard.ps1');
const runaway = join(here, 'runaway-guard.ps1');

test('ollama-memory-guard -SelfTest passes (unload only spilled models, only when memory is short)', () => {
  assert.ok(existsSync(guard), `missing ${guard}`);
  const r = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', guard, '-SelfTest'], { encoding: 'utf8', timeout: 120000 });
  assert.equal(r.error, undefined, `pwsh could not start: ${r.error && r.error.message}`);
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  assert.equal(r.status, 0, out);
  assert.match(out, /selftest: 5\/5 ok/, out);
}, 130000); // pwsh の起動は CI で5秒を超えることがある（vitest の既定 5000ms で落ちていた）。spawnSync の timeout（120秒）より少し長く待ち、pwsh の時間切れを先に診断として出す

test('runaway-guard.ps1 calls ollama-memory-guard and reports it apart from stopped processes', () => {
  const src = readFileSync(runaway, 'utf8');
  assert.match(src, /ollama-memory-guard\.ps1/, 'runaway-guard does not call ollama-memory-guard');
  assert.match(src, /local llm:/, 'unload results must not be mixed into "stopped"');
});
