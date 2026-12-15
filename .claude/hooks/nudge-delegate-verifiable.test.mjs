// nudge-delegate-verifiable.mjs の回帰テスト。
// 守ること: 検査つきの手作業だけ知らせる／3回目に1回だけ知らせる／10回目に1回だけ止め、出し直せば通す／
//   一度でも委譲したセッション・dispatch の子・検査なしの編集では黙る／クラウドでは Issue の道だけ出す／壊れた入力で落ちない。
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { judge, NOTE_AT, STOP_AT } from './nudge-delegate-verifiable.mjs';
import { classifyBash } from './lib/delegation-signals.mjs';

const HOOK = fileURLToPath(new URL('./nudge-delegate-verifiable.mjs', import.meta.url));
const bash = (command) => ({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command } });
const edit = (ev = 'PostToolUse') => ({ hook_event_name: ev, tool_name: 'Edit', cwd: '/r', tool_input: {} });
function run(seq, env = {}) {
  let st = {}; const outs = [];
  for (const i of seq) { const r = judge(i, st, env); st = r.state; outs.push(r.out); }
  return { outs, st };
}
function edits(n) { const s = []; for (let i = 0; i < n; i++) s.push(edit('PreToolUse'), edit()); return s; }

describe('classifyBash', () => {
  it('検査・委譲・それ以外', () => {
    expect(classifyBash('npx vitest run a.test.mjs')).toBe('check');
    expect(classifyBash('python -m pytest -q')).toBe('check');
    expect(classifyBash('node templates/scripts/check-app-link.mjs')).toBe('check');
    expect(classifyBash('python docs/ai-workflows/tools/dispatch.py --brain auto --verify "npm test" "x"')).toBe('dispatch');
    expect(classifyBash('grep -n foo docs/ai-workflows/tools/dispatch.py')).toBe('other');
    expect(classifyBash('gh api -X POST repos/o/r/issues -f labels[]=agy')).toBe('job');
    expect(classifyBash('ls -la')).toBe('other');
  });
});

describe('judge', () => {
  it(`検査のあと ${NOTE_AT} 回目の編集で1回だけ知らせる`, () => {
    const { outs } = run([bash('npm test'), ...edits(NOTE_AT + 2)]);
    const notes = outs.filter((o) => o?.hookSpecificOutput?.additionalContext);
    expect(notes).toHaveLength(1);
    expect(notes[0].hookSpecificOutput.additionalContext).toMatch(/dispatch\.py --brain auto --cwd "\/r" --verify "npm test"/);
    expect(notes[0].hookSpecificOutput.additionalContext).toMatch(/verify: npm test/);
  });
  it(`${STOP_AT} 回目の編集の前で1回だけ止め、出し直しは通す`, () => {
    const { outs } = run([bash('npx vitest run'), ...edits(STOP_AT + 3)]);
    const denies = outs.filter((o) => o?.hookSpecificOutput?.permissionDecision === 'deny');
    expect(denies).toHaveLength(1);
    expect(denies[0].hookSpecificOutput.permissionDecisionReason).toMatch(/もう一度/);
  });
  it('検査なしの編集・委譲済み・dispatch の子では黙る', () => {
    expect(run(edits(STOP_AT + 1)).outs.every((o) => o === null)).toBe(true);
    expect(run([bash('npm test'), bash('python dispatch.py --brain auto --verify x y'), ...edits(STOP_AT + 1)]).outs.every((o) => o === null)).toBe(true);
    expect(run([bash('npm test'), ...edits(STOP_AT + 1)], { DISPATCH_CHILD: '1' }).outs.every((o) => o === null)).toBe(true);
  });
  it('クラウドでは PC の dispatch を出さず Issue の道だけ', () => {
    const { outs } = run([bash('npm test'), ...edits(NOTE_AT)], { CLAUDE_CODE_REMOTE: 'true' });
    const t = outs.find((o) => o)?.hookSpecificOutput.additionalContext;
    expect(t).toMatch(/ai-task/);
    expect(t).not.toMatch(/dispatch\.py --brain/);
  });
  it('壊れた入力でも落ちない', () => {
    expect(judge(null).out).toBeNull();
    expect(judge({ tool_name: 'Edit' }, undefined).out).toBeNull();
  });
});

describe('hook として起動', () => {
  it('壊れた入力は exit 0 で黙る', () => {
    const r = spawnSync('node', [HOOK], { input: 'not json', encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
  });
});

describe('verifyHint（会社PCの本物の会話に当てて見つけた形）', async () => {
  const { verifyHint } = await import('./lib/delegation-signals.mjs');
  it('つないだコマンドから検査の1本だけを取り、grep・ls・パイプの後ろは入れない', () => {
    const c = `grep -n '"zip"\\|"check:fast"' package.json && npm run zip 2>&1 | tail -8 && ls -la store-assets/x 2>&1; npm run check:fast 2>&1 | tail -20`;
    expect(verifyHint(c)).toBe('npm run check:fast');
    expect(classifyBash(`grep -n check:fast package.json`)).toBe('other');
    expect(verifyHint('cd /r && npx vitest run a.test.mjs 2>&1 | tail -5')).toBe('npx vitest run a.test.mjs');
  });
});

describe('枠が苦しいとき（2026-12-16 りんく「いちいち外部に振ってと伝えて指示してます」）', async () => {
  const { isTight, TIGHT_NOTE_AT, TIGHT_STOP_AT } = await import('./nudge-delegate-verifiable.mjs');
  const now = Date.now();
  it('節約以上・新しい段階だけを苦しいとみなす', () => {
    expect(isTight({ level: 'save', at: now }, now)).toBe(true);
    expect(isTight({ level: 'normal', at: now }, now)).toBe(false);
    expect(isTight({ level: 'strict', at: now, stale: true }, now)).toBe(false);
    expect(isTight({ level: 'empty', at: now - 7 * 3600e3 }, now)).toBe(false);
    expect(isTight(null, now)).toBe(false);
  });
  it(`最初の編集で案内し、${TIGHT_STOP_AT}回目の前で止める`, () => {
    let st = {}; const outs = [];
    for (const i of [bash('npm test'), ...edits(TIGHT_STOP_AT + 1)]) { const r = judge(i, st, {}, true); st = r.state; outs.push(r.out); }
    const firstNote = outs.findIndex((o) => o?.hookSpecificOutput?.additionalContext);
    expect(firstNote).toBe(1 + 2 * TIGHT_NOTE_AT - 1); // 1回目の編集の PostToolUse
    expect(outs.filter((o) => o?.hookSpecificOutput?.permissionDecision === 'deny')).toHaveLength(1);
    expect(outs[firstNote].hookSpecificOutput.additionalContext).toMatch(/枠が苦しい/);
  });
  it('検査が無くても案内は出すが、止めはしない', () => {
    let st = {}; const outs = [];
    for (const i of edits(TIGHT_STOP_AT + 2)) { const r = judge(i, st, {}, true); st = r.state; outs.push(r.out); }
    expect(outs.filter((o) => o?.hookSpecificOutput?.additionalContext)).toHaveLength(1);
    expect(outs.some((o) => o?.hookSpecificOutput?.permissionDecision === 'deny')).toBe(false);
  });
});
