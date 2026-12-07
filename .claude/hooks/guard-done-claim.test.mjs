import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { judgeDoneClaim, isRealToolUse, scanEvidence } from './guard-done-claim.mjs';

const HOOK = fileURLToPath(new URL('./guard-done-claim.mjs', import.meta.url));
const use = (name, input = {}) => ({ message: { content: [{ type: 'tool_use', name, input }] } });
const result = (text) => ({ message: { content: [{ type: 'tool_result', content: text }] } });
const chrome = use('mcp__claude-in-chrome__navigate', { url: 'https://shop.example.com/a' });
const vitest = use('Bash', { command: 'npx vitest run .claude/hooks' });
const edit = use('Edit', { file_path: '/r/src/billing.mjs' });
const S = (...entries) => scanEvidence(entries);

describe('guard-done-claim', () => {
  it('完了の言い回しが無ければ見ない', () => {
    expect(judgeDoneClaim('PR を作りました。チェックを待っています。', S())).toBeNull();
  });

  it('#405 の形（テストが緑だけで完了）は止める', () => {
    expect(judgeDoneClaim('窓を合わせる hook を入れました。テスト 313 件緑です。', S(edit, vitest))).toMatch(/どこで動かして/);
  });

  it('「確かめた」と書いても実地の道具を使っていなければ止める', () => {
    expect(judgeDoneClaim('マージしました。会社PCで確かめて動きました。', S(edit, vitest))).toMatch(/形跡が無い/);
  });

  it('実地で確かめた記述＋道具の形跡があれば通す', () => {
    expect(judgeDoneClaim('マージしました。本番の画面 https://shop.example.com を Chrome で開いて確かめ、ボタンが出ました。', S(edit, vitest, chrome))).toBeNull();
  });

  it('未確認を正直に書けば通す', () => {
    expect(judgeDoneClaim('入れました。未確認: PCアプリの最大化（#410 で確かめる）', S(edit, vitest))).toBeNull();
  });

  it('会話ログが読めないときは記述だけで判定する（fail-open）', () => {
    expect(judgeDoneClaim('直しました。本番の URL を curl で叩いて 200 を確かめました。', null)).toBeNull();
  });

  it('直す前に一度見ただけでは通さない（実地が最後のコード編集より前）', () => {
    expect(judgeDoneClaim('直しました。本番の画面を Chrome で開いて確かめました。', S(chrome, edit))).toMatch(/最後のコード編集より前/);
  });

  it('md だけの編集は「コード編集」に数えない', () => {
    expect(judgeDoneClaim('直しました。本番の画面を Chrome で開いて確かめました。', S(chrome, use('Edit', { file_path: '/r/docs/a.md' })))).toBeNull();
  });

  it('子エージェントが返した実地の行も形跡に数える', () => {
    expect(judgeDoneClaim('直しました。会社PCで子に走らせて確かめました。', S(edit, result('実地: 会社PCで billing.mjs を走らせた → 3 件出た')))).toBeNull();
  });

  it('コード編集の後に PR の URL を渡すときも見る', () => {
    expect(judgeDoneClaim('PR です https://github.com/a/b/pull/12', S(edit))).toMatch(/どこで動かして/);
    expect(judgeDoneClaim('PR です https://github.com/a/b/pull/12', S())).toBeNull();
  });

  it('関係ない URL を1回叩いただけでは通さない（会社PCで見つけた抜け道）', () => {
    const curl = use('Bash', { command: 'curl -sI https://kimito-skill.link' });
    expect(judgeDoneClaim('直しました。会社PCで確かめて動きました。', S(edit, curl))).toMatch(/関係していない/);
  });

  it('変えたファイルを動かした実地なら通す', () => {
    const run = use('Bash', { command: 'node src/billing.mjs https://example.com/api' });
    expect(judgeDoneClaim('直しました。会社PCで billing を走らせて確かめました。', S(edit, run))).toBeNull();
  });

  it('変えたスクリプトそのものを走らせたのは実地に数える（URL が無くても）', () => {
    expect(judgeDoneClaim('直しました。会社PCで billing を走らせて確かめました。', S(edit, use('Bash', { command: 'node src/billing.mjs --dry-run' })))).toBeNull();
  });

  it('変えたファイルのテストを回しただけは実地に数えない', () => {
    expect(judgeDoneClaim('直しました。会社PCで billing を確かめました。', S(edit, use('Bash', { command: 'npx vitest run src/billing.test.mjs' })))).toMatch(/形跡が無い/);
  });

  it('報告に書いた URL と同じホストを開いた実地なら通す', () => {
    const nav = use('mcp__claude-in-chrome__navigate', { url: 'https://partner.example.com/lp' });
    expect(judgeDoneClaim('直しました。https://partner.example.com を Chrome で開いて確かめました。', S(edit, nav))).toBeNull();
  });

  it('実地の道具の見分け', () => {
    expect(isRealToolUse({ name: 'mcp__hearthbot__start_remote_control', input: {} })).toBe(true);
    expect(isRealToolUse({ name: 'mcp__remote-devices__computer_screenshot', input: {} })).toBe(true);
    expect(isRealToolUse({ name: 'Bash', input: { command: 'curl -sI https://kimito-skill.link' } })).toBe(true);
    expect(isRealToolUse({ name: 'Bash', input: { command: 'gh api repos/a/b/pulls/1' } })).toBe(false);
    expect(isRealToolUse({ name: 'Bash', input: { command: 'npx vitest run' } })).toBe(false);
  });

  it('hook として走らせると拒否を返す', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gdc-'));
    const tp = join(dir, 't.jsonl');
    writeFileSync(tp, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npx vitest run' } }] } }) + '\n');
    const r = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({ tool_name: 'mcp__hearthbot__post_message', tool_input: { text: 'マージしました。会社PCで確かめました。' }, transcript_path: tp }),
      encoding: 'utf8',
    });
    expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe('deny');
  });
});
