import { describe, expect, it } from 'vitest';
import { judge, collect } from './guard-unsourced-claim.mjs';

const user = (text) => ({ type: 'user', message: { role: 'user', content: text } });
const use = (name, input) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'x', name, input }] } });
const result = (text) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: text }] } });

describe('guard-unsourced-claim（2026-12-29 AIHubMix「1日100〜500回」・「残りはこれ1つ」）', () => {
  it('(N) 資料に無い上限の数字を言い切るのを止める', () => {
    const ctx = collect([user('AIHubMix 使える？'), use('Bash', { command: 'ls' }), result('file1 100 500')]);
    expect(judge('無料枠は1日100〜500回まで使えます。', ctx)).toMatch(/^\(N\)/);
  });
  it('(N) 開いた資料に単位つきで出ていれば通す', () => {
    const ctx = collect([user('AIHubMix 使える？'), use('WebFetch', { url: 'https://example.com/pricing' }), result('Free tier: 10 requests total without top-up')]);
    expect(judge('無料枠は入金なしだと合計10回までです。', ctx)).toBeNull();
  });
  it('(N) 「未確認:」「出典: 画像」で通す', () => {
    const ctx = collect([user('x'), result([{ type: 'image', source: {} }])]);
    expect(judge('無料枠は1日500回です。未確認: 公式の料金ページ（読めなかった）', ctx)).toBeNull();
    expect(judge('週の枠は61%です。\n出典: 画像', ctx)).toBeNull();
  });
  it('(R) 数えずに「残りはこれ1つ」と言うのを止め、調べて根拠を書けば通す', () => {
    expect(judge('承認は残りはこれ1つです。', collect([user('あと何？')]))).toMatch(/^\(R\)/);
    const ctx = collect([user('あと何？'), use('Bash', { command: 'gh api repos/x/y/pulls' }), result('[]')]);
    expect(judge('承認は残りはこれ1つです。根拠: 開いているPRと必要な権限を一覧で数えた', ctx)).toBeNull();
  });
  it('数字の話でなければ見ない', () => {
    expect(judge('画面の色を変えました。', collect([user('x')]))).toBeNull();
  });
  it('別AIレビューの穴: 全角チルダ・全角数字・2件・12月1日・小数・未確認の範囲', () => {
    const ctx = collect([user('x'), use('Bash', { command: 'ls' }), result('line 100 in a/b.js 10.5% helper')]);
    expect(judge('無料枠は1日100～500回です。', ctx)).toMatch(/^\(N\)/);
    expect(judge('上限は10%です。', ctx)).toMatch(/^\(N\)/);
    expect(judge('12月1日に3件直しました。', ctx)).toBeNull();
    expect(judge('入力枠を100%にしました。', ctx)).toBeNull();
    expect(judge('あと2件で終わりです。', collect([user('x')]))).toMatch(/^\(R\)/);
    expect(judge('残りはこれ１つです。', collect([user('x')]))).toMatch(/^\(R\)/);
    expect(judge('残りはこれ1つです。\n\n別件。\n\n未確認: 本番の表示（PC が切れていた）', collect([user('x')]))).toMatch(/^\(R\)/);
  });
  it('Markdown のリンクの出典・コードの例は主張に数えない', () => {
    const ctx = collect([user('x'), use('WebFetch', { url: 'https://example.com/p' }), result('ok')]);
    expect(judge('無料枠は1日50回です。\n出典: [公式](https://example.com/p)', ctx)).toBeNull();
    expect(judge('```\nrate limit: 1日500回\n```\n上の設定例です。', ctx)).toBeNull();
  });
});
