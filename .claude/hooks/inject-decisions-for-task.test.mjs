import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const dir = mkdtempSync(join(tmpdir(), 'inject-decisions-'));
process.env.NOTICE_ONCE_DIR = join(dir, 'once');
const ledger = join(dir, 'decisions.json');
writeFileSync(ledger, JSON.stringify({ decisions: [
  { id: 'person', date: '2026-12-23', quote: '押すと、その人の kimito.link のプロフィールページを開く', rule: '人の札は4点セット・押すと kimito.link', triggers: { prompt: ['フォロワー'], path: ['(person|profile)'] } },
  { id: 'push', date: '2026-12-23', rule: 'PR は下書きで', triggers: { command: ['git\\s+push'] } },
  { id: 'reply', date: '2026-11-16', rule: '確認を求めない', triggersNone: '返事の形' },
] }));
process.env.DECISIONS_LEDGER_PATH = ledger;
const { main, noticeFor, contextOf } = await import('./inject-decisions-for-task.mjs');
const { loadDecisions, matchDecisions } = await import('./lib/decision-triggers.mjs');

describe('inject-decisions-for-task（2026-12-24 書いてあったのに出てこなかった13件）', () => {
  it('本人の発言・触るファイル・コマンドで関係する件だけを選ぶ', () => {
    const d = loadDecisions();
    expect(matchDecisions(d, { prompt: 'フォロワー数を出して' }).map((x) => x.id)).toEqual(['person']);
    expect(matchDecisions(d, { path: 'src\\components\\PersonChip.tsx' }).map((x) => x.id)).toEqual(['person']);
    expect(matchDecisions(d, { command: 'git push -u origin x' }).map((x) => x.id)).toEqual(['push']);
    expect(matchDecisions(d, { prompt: '天気は？' })).toEqual([]);
  });
  it('差し込む文は id・決まり・本人の言葉を1行で', () => {
    const n = noticeFor({ hook_event_name: 'UserPromptSubmit', prompt: 'フォロワー' }, loadDecisions());
    expect(n.text).toContain('[person] 人の札は4点セット');
    expect(n.text).toContain('本人 2026-12-23');
  });
  it('★同じセッションで同じ件は1回だけ。要約（compact）の後はもう一度出す', () => {
    const up = (sid) => JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: 'フォロワー数' });
    expect(main(up('s1')).hookSpecificOutput.additionalContext).toContain('[person]');
    expect(main(up('s1'))).toBeNull();
    expect(main(up('s2'))).not.toBeNull();
    main(JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's1', source: 'compact' }));
    expect(main(up('s1'))).not.toBeNull();
  });
  it('PreToolUse では許可を勝手に出さない（additionalContext だけ）', () => {
    const o = main(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's3', tool_name: 'Edit', tool_input: { file_path: '/r/src/profile.tsx' } }));
    expect(o.hookSpecificOutput.additionalContext).toContain('[person]');
    expect(o.hookSpecificOutput.permissionDecision).toBeUndefined();
  });
  it('関係の無い道具・壊れた入力・無効化では何もしない', () => {
    expect(contextOf({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: 'profile.tsx' } })).toBeNull();
    expect(main('{壊れ')).toBeNull();
    expect(main(JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's4', prompt: 'フォロワー' }), { DECISION_INJECT_OFF: '1' })).toBeNull();
  });
  it('本物の台帳: 全件が triggers か triggersNone を持ち、人の表示の件は「フォロワー」で出る', async () => {
    const real = loadDecisions(new URL('../../decisions.json', import.meta.url).pathname);
    expect(real.length).toBeGreaterThan(30);
    expect(real.every((x) => x.triggers || x.triggersNone)).toBe(true);
    expect(matchDecisions(real, { prompt: 'ランキングにフォロワー数を出して' }).map((x) => x.id)).toContain('person-display-x-link');
  });
});
