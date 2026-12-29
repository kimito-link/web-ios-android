import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { judgeRootCause, extract, lastPrompt, stringsOf } from './guard-root-cause.mjs';

const BUG = 'ログイン画面がまた真っ白。直して';

process.env.HOOK_OUTCOME_LEDGER_OFF = '1';

describe('guard-root-cause（2026-12-24 りんく「すぐに表面的解決ににげて根本解決しないほうこうにもっていくののやめてほしい」）', () => {
  it('★応急の案を人に選ばせると止める（会社PC 10/30 の実例の形）', () => {
    const q = { question: 'G5 の不一致をどうしますか', options: [{ label: '検査の数え方を合わせる', consequence: '2回の Off を数えないように検査を変える' }, { label: '製品を直す', consequence: '数が合うように直す' }] };
    expect(judgeRootCause(stringsOf(q).join('\n'), 'choice')).toMatch(/選択肢/);
    // 否定の語が隣の選択肢にあっても止める（別AIレビュー grok）
    expect(judgeRootCause(stringsOf({ question: 'どうしますか？', options: [{ label: '検査の数え方を合わせる' }, { label: '変更しない' }] }).join('\n'), 'choice')).toMatch(/選択肢/);
    expect(judgeRootCause(stringsOf({ options: [{ label: '根本不要: x' }, { label: 'とりあえず再起動すれば止まる' }] }).join('\n'), 'choice')).toMatch(/選択肢/);
  });
  it('★応急の直しで終える返事を止め、原因・一時対応・Issue があれば通す', () => {
    expect(judgeRootCause('タイムアウトを延ばして通るようにしました。', 'report', BUG)).toMatch(/応急/);
    expect(judgeRootCause('とりあえずキャッシュを消せば直ります。', 'report', BUG)).toMatch(/応急/);
    expect(judgeRootCause('原因: DB の接続が枯れる。本番が止まっているので一時対応として再起動の間隔を短くし、根本は #540 で直します。', 'report', BUG)).toBeNull();
  });
  it('★「直しました」には原因と再発防止の行が要る', () => {
    expect(judgeRootCause('ログイン画面を直しました。', 'report', BUG)).toMatch(/原因/);
    expect(judgeRootCause('ログイン画面を直しました。\n原因: Cookie で判定していた。\n再発防止: サーバーの「自分は誰？」1本にし、CHECK 45 で止める。\n直す前は赤: CHECK 45 が「Cookie で判定」で落ちた。', 'report', BUG)).toBeNull();
  });
  it('★左へシフト（2026-12-28）: 「直しました」には「直す前は赤:」が要り、「検出不要: 理由」なら通す', () => {
    const fixed = 'ログイン画面を直しました。\n原因: Cookie で判定していた。\n再発防止: CHECK 45 で止める。';
    expect(judgeRootCause(fixed, 'report', BUG)).toMatch(/直す前は赤/);
    expect(judgeRootCause(fixed + '\n直す前は赤: 直しを外すと auth-state.test.mjs が expected guest で落ちた。', 'report', BUG)).toBeNull();
    expect(judgeRootCause(fixed + '\n検出不要: 外のサービスだけの障害で手元の検査が成り立たない。', 'report', BUG)).toBeNull();

    // 2026-12-29 別AIレビュー（codex）: 空の「直す前は赤:」は次の行で通さない
    expect(judgeRootCause(fixed + '\n直す前は赤:\n（あとで書く）', 'report', BUG)).toMatch(/直す前は赤/);
  });
  it('★原因が分からないまま終えると止め、Issue があれば通す（会社PC 10/30 の実例の形）', () => {
    expect(judgeRootCause("I haven't found the cause; it happens on main too.", 'report', BUG)).toMatch(/原因が分からない/);
    expect(judgeRootCause('原因はまだ分かっていません。', 'report', BUG)).toMatch(/原因が分からない/);
    expect(judgeRootCause('原因はまだ分かっていません。#541 で再現から追います。', 'report', BUG)).toBeNull();
  });
  it('規則の説明・否定の文・コードブロック・引用は数えない', () => {
    expect(judgeRootCause('応急処置は出さない決まりです。', 'report', BUG)).toBeNull();
    expect(judgeRootCause('タイムアウトを延ばすのではなく、詰まる原因の待ちを外す方向で調べています。', 'report', BUG)).toBeNull();
    expect(judgeRootCause('```\n// とりあえず\n```\nPR を出しました。', 'report', BUG)).toBeNull();
    expect(judgeRootCause('> 一時対応で回避しました\nという前の報告は誤りでした。', 'report', BUG)).toBeNull();
  });
  it('直す原因の無い変更は「根本不要:」で通す・関係ない返事は通す', () => {
    expect(judgeRootCause('誤字を直しました。根本不要: 文言の誤字だけ', 'report', BUG)).toBeNull();
    expect(judgeRootCause('調べた結果、決まりの台帳に件がありませんでした。', 'report', BUG)).toBeNull();
  });
  it('★本人の発言が不具合の話でないターンは (b)〜(d) を見ない（選ばせる案だけは常に見る）', () => {
    expect(judgeRootCause('PR の文言を直しました。', 'report', 'PR の説明を短くして')).toBeNull();
    expect(judgeRootCause('先ほど無効化したタスクはもう対象外です。', 'report', '定期タスクを整理して')).toBeNull();
    expect(judgeRootCause('直しました。', 'report', '')).toBeNull();
    expect(judgeRootCause('再起動すれば止まる', 'choice', '')).toMatch(/選択肢/);
  });
  it('再生の誤検知: 貼り付けの中の不具合語・毒の試験の「無効化すると落ちる」では止めない', () => {
    expect(judgeRootCause('直しました。', 'report', '<pasted_content id="a">エラーが出る</pasted_content id="a">\nこれ要約して')).toBeNull();
    expect(judgeRootCause('直しました。', 'report', '文字起こしです。' + 'あ'.repeat(700) + 'エラー')).toBeNull();
    expect(judgeRootCause('型チェック0エラー。ブロック除外を無効化すると3件落ちることも確かめました。', 'report', BUG)).toBeNull();
  });
  it('別AIレビュー（grok）の指摘: 文の中の別の否定・コードブロックの宣言・見直して・because:・#1 ではすり抜けない／止めない', () => {
    expect(judgeRootCause('監視を止めてタイムアウトを延ばして回避しました。', 'report', BUG)).toMatch(/応急/);
    expect(judgeRootCause('直しました。\n```\n原因: x\n再発防止: y\n```', 'report', BUG)).toMatch(/原因/);
    expect(judgeRootCause('直しました。because: x。再発防止: y', 'report', BUG)).toMatch(/原因/);
    expect(judgeRootCause('原因は分かっていません。&#39; #1', 'report', BUG)).toMatch(/原因が分からない/);
    expect(judgeRootCause('別に調べる必要はありません。', 'report', BUG)).toBeNull();
    expect(judgeRootCause('直しました。', 'report', '文章を見直して')).toBeNull();
    expect(judgeRootCause('ログイン画面を直した。', 'report', BUG)).toMatch(/原因/);
  });
  it('会話ログから最後の本人の発言（本人の言葉だけ）を取る', () => {
    const u = (content) => ({ type: 'user', message: { role: 'user', content } });
    expect(lastPrompt([u('前'), u([{ type: 'tool_result', content: 'x' }])])).toBe('前');
    expect(lastPrompt([u('<wake reason="mention"><message from="human" trust="principal">なおってない</message></wake>')])).toBe('なおってない');
    expect(lastPrompt([u('直して'), u('<task-notification>x</task-notification>')])).toBe('直して');
    expect(lastPrompt([])).toBe('');
  });
  it('Stop と道具の入力から文を取り出す・一度止めた後は通す', () => {
    expect(extract({ hook_event_name: 'Stop', last_assistant_message: 'x' })).toEqual({ text: 'x', kind: 'report' });
    expect(extract({ hook_event_name: 'Stop', stop_hook_active: true, last_assistant_message: 'x' })).toBeNull();
    expect(extract({ tool_name: 'mcp__hearthbot__post_message', tool_input: { text: 'y' } })).toEqual({ text: 'y', kind: 'report' });
    expect(extract({ tool_name: 'Bash', tool_input: { command: 'ls' } })).toBeNull();
  });
  it('実行: PreToolUse は deny を出し、Stop は exit 2', () => {
    const hook = fileURLToPath(new URL('./guard-root-cause.mjs', import.meta.url));
    const env = { ...process.env, HOOK_OUTCOME_LEDGER_OFF: '1' };
    const dir = mkdtempSync(join(tmpdir(), 'grc-'));
    const tp = join(dir, 't.jsonl');
    writeFileSync(tp, JSON.stringify({ type: 'user', message: { role: 'user', content: BUG } }) + '\n');
    const pre = spawnSync('node', [hook], { input: JSON.stringify({ transcript_path: tp, tool_name: 'mcp__hearthbot__post_message', tool_input: { text: 'リトライ回数を増やして回避しました。' } }), env, encoding: 'utf8' });
    expect(pre.status).toBe(0);
    expect(JSON.parse(pre.stdout).hookSpecificOutput.permissionDecision).toBe('deny');
    const stop = spawnSync('node', [hook], { input: JSON.stringify({ transcript_path: tp, hook_event_name: 'Stop', last_assistant_message: '直しました。' }), env, encoding: 'utf8' });
    expect(stop.status).toBe(2);
    const ok = spawnSync('node', [hook], { input: JSON.stringify({ hook_event_name: 'Stop', last_assistant_message: '調べました。' }), env, encoding: 'utf8' });
    expect(ok.status).toBe(0);
  });
});
