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

describe('2回目の別AIレビュー（2026-12-30）の指摘', () => {
  const looked = (txt) => collect([user('x'), use('Bash', { command: 'cat a' }), result(txt)]);
  it('「1日500回使えます」（上限の語なし）も見る', () => {
    expect(judge('1日500回使えます。', looked('nothing'))).toMatch(/^\(N\)/);
  });
  it('空白なしの単位（10GB・60RPM・100req）が資料にあれば通す', () => {
    expect(judge('上限は月10GBです。', looked('quota: 10GB per month'))).toBeNull();
    expect(judge('レート制限は60RPMです。', looked('limit 60RPM'))).toBeNull();
    expect(judge('上限は100reqです。', looked('max 100req'))).toBeNull();
  });
  it('全角の円記号（￥200）が資料にあれば通す', () => {
    expect(judge('クレジットは￥200です。', looked('残高 ￥200'))).toBeNull();
  });
  it('途中の内訳・言い切らない形は(R)にしない', () => {
    const ctx = collect([user('x')]);
    for (const t of ['残りは3件が未解明です。', '残りは5件あります。', 'これが全部の原因です。', 'これで終わりにしません。']) expect(judge(t, ctx)).toBeNull();
    expect(judge('残りは1つです。', ctx)).toMatch(/^\(R\)/);
  });
  it('句点の後で改行して書いた「未確認:」も効く', () => {
    const ctx = collect([user('x')]);
    expect(judge('残りはこれ1つです。\n未確認: 残りの件数（一覧が読めなかった）', ctx)).toBeNull();
    expect(judge('無料枠は1日500回です。\n未確認: 公式ページ（読めなかった）', ctx)).toBeNull();
  });
  it('ラベルに空白のある Markdown リンクの出典を読む', () => {
    const ctx = collect([user('x'), use('WebFetch', { url: 'https://example.com/p' }), result('ok')]);
    expect(judge('無料枠は1日500回です。出典: [API Docs](https://example.com/p)', ctx)).toBeNull();
  });
});
