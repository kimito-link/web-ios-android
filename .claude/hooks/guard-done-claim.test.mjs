import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { judgeDoneClaim, judgeUnverified, isRealToolUse, scanEvidence } from './guard-done-claim.mjs';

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

  // 2026-12-24 りんく「確かめていませんでしたとないようにする」: 会社PCの記録で拾った実例の形
  describe('確かめずに伝える（judgeUnverified）', () => {
    it('(A) 「確かめていません」で締めるのは止め、理由つきの未確認は通す', () => {
      expect(judgeUnverified('入れ替えました。新しい版で起動したかは確かめていません。', S(edit))).toMatch(/^\(A\)/);
      expect(judgeUnverified('未確認: 文字起こしの速さ（試せない理由: PC が切れている。#540 で AI が測る）', S(edit))).toBeNull();
      expect(judgeUnverified('Google に弾かれたので画面は確かめていません。', S(edit))).toBeNull();
      expect(judgeUnverified('試していないものを完了と言わない決まりです。', S(edit))).toBeNull();
    });
    it('(B) 確かめを人に回すのは止め、人に頼む理由があれば通す', () => {
      expect(judgeUnverified('マイページ → 設定 を試して、うまくいかない段階があれば教えてください。', S(edit))).toMatch(/^\(B\)/);
      expect(judgeUnverified('アイコンが動かなくなったかを見ていただけると確認になります。', S(edit))).toMatch(/^\(B\)/);
      expect(judgeUnverified('実機で確認されますか。', S(edit))).toMatch(/^\(B\)/);
      expect(judgeUnverified('X アカウントを2つ使って試してください。人に頼む理由: 2つ目の X アカウントは本人しか持っていない', S(edit))).toBeNull();
    });
    it('(C) 推量で状態を言うのは、直した後の実地が無ければ止める', () => {
      expect(judgeUnverified('常駐中のアプリは古い exe で動いたままのはずです。', S(edit))).toMatch(/^\(C\)/);
      expect(judgeUnverified('常駐中のアプリは古い exe で動いたままのはずです。', S(edit, use('mcp__claude-in-chrome__navigate', { url: 'https://x.example.com/billing' })))).toBeNull();
      expect(judgeUnverified('常駐中のアプリは古い exe で動いたままのはずです。', S(edit, chrome))).toMatch(/^\(C\)/); // 関係の無い所を触っただけ
      expect(judgeUnverified('常駐中のアプリは古い exe で動いたままのはずです。', null)).toBeNull();
    });
    it('「〜とは言いません」の中の完了語は数えない・「ブラウザで確認」は確かめた書き方に数える', () => {
      expect(judgeDoneClaim('「これで直りました」とは言いません。速報を取って比べます。', S(edit))).toBeNull();
      expect(judgeDoneClaim('直しました。両方をブラウザで確認、サーバーエラーなし。', S(edit, use('mcp__claude-in-chrome__navigate', { url: 'https://x.example.com/billing' })))).toBeNull();
    });
    it('変えた後に実際の場所を触っていれば・過去のお詫び・承認の確認は止めない', () => {
      expect(judgeUnverified('実際の拡張で結果が返ることを確かめました。試してみてください。', S(edit, use('mcp__claude-in-chrome__navigate', { url: 'https://x.example.com/billing' })))).toBeNull();
      expect(judgeUnverified('画面はわからないし確かめていません。', S(edit))).toMatch(/^\(A\)/);
      expect(judgeUnverified('その通りだと思います。', S(edit))).toBeNull();
      expect(judgeDoneClaim('本番に反映されました。', S(edit))).toMatch(/どこで動かして/);
      expect(judgeUnverified('本番を見ました。', S(edit, use('Bash', { command: 'curl -s https://x.example.com/billing' }), use('Write', { file_path: '/r/decisions.json' })))).toBeNull();
      expect(judgeUnverified('今日は何度も同じ確認をお願いしてしまいました。', S(edit))).toBeNull();
      expect(judgeUnverified('開いていないサービスは「未確認」と表示されます。', S(edit))).toBeNull();
    });
    it('理由つきの失敗の報告・案の説明は止めない（再生で誤りだった形）', () => {
      expect(judgeUnverified('管理者権限の PowerShell が要って止まったので、画面は確かめていません。', S(edit))).toBeNull();
      expect(judgeUnverified('向け先を変えるだけで原理的に通るはずです。', S(edit))).toBeNull();
    });
    it('コードブロック・引用の中は見ない', () => {
      expect(judgeUnverified('例:\n```\n確かめていません\n```\n> 試してください', S(edit))).toBeNull();
    });
    it('このターンにコードを変えていなければ (A)〜(C) は見ない（文面づくり・相談の返事を止めない）', () => {
      const human = { type: 'user', message: { content: [{ type: 'text', text: 'ココナラの出品文を作って' }] } };
      expect(judgeUnverified('仕様は確かめていません。ヘルプで確認してください。', S(edit, human))).toBeNull();
      expect(judgeUnverified('本番への反映はまだ確認していません。', S(human, edit))).toMatch(/^\(A\)/);
      expect(judgeUnverified('本番への反映はまだ確認していません。', S(human, use('Write', { file_path: '/r/_scratch/usage-now.json' })))).toBeNull();
      expect(judgeUnverified('1周（72秒）全体は見ていません。', S(human, edit))).toBeNull();
      expect(judgeUnverified('未確認: 実画面は見ていません', S(human, edit))).toBeNull();
      expect(judgeUnverified('仕様は確かめていません。', null)).toBeNull();
    });
  });

  it('Stop（会社PCの最後の返事）でも止める・一度止めた後は通す', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gdc-'));
    const tp = join(dir, 't.jsonl');
    writeFileSync(tp, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: '/r/a.mjs' } }] } }) + '\n');
    const run = (extra) => spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ hook_event_name: 'Stop', last_assistant_message: '直したので、反映されたはずです。', transcript_path: tp, ...extra }), encoding: 'utf8', env: { ...process.env, CLAUDE_HOOK_OUTCOMES_OFF: '1' } });
    const r = run({});
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/確かめずに/);
    expect(run({ stop_hook_active: true }).status).toBe(0);
  });
});
