// muse-review.mjs の回帰テスト（ネットにつながない）。何を守るか: 返事を読み違えて「指摘なし＝合格」にしない・無料版（学習に使われる）へ送らない。
import { describe, expect, it } from 'vitest';
import { buildPrompt, parseReview, refuseModel, costLine } from './muse-review.mjs';

describe('parseReview', () => {
  it('```json で囲まれた返事も読む・秒の順に並べる', () => {
    const t = '確認しました。\n```json\n{"scenes":[{"t":0,"seen":"a"},{"t":10,"seen":"b"},{"t":20,"seen":"c"}],"issues":[{"start":64,"end":66,"kind":"黒・空白","what":"黒地","fix":"改札の写真を入れる"},{"start":9,"end":11,"kind":"読み取れる情報","what":"QR","fix":"ぼかす"}]}\n```';
    const r = parseReview(t);
    expect(r.map((x) => x.start)).toEqual([9, 64]);
    expect(r[1].kind).toBe('黒・空白');
  });
  it('知らない種類は「その他」に寄せる', () =>
    expect(parseReview('{"scenes":[{"t":0,"seen":"a"},{"t":10,"seen":"b"},{"t":20,"seen":"c"}],"issues":[{"start":1,"end":2,"kind":"謎","what":"a","fix":"b"}]}')[0].kind).toBe('その他'));
  it('指摘なしは空の配列', () => expect(parseReview('{"scenes":[{"t":0,"seen":"a"},{"t":10,"seen":"b"},{"t":20,"seen":"c"}],"issues":[]}')).toEqual([]));
  it('読めない返事は null（合格にしない）', () => {
    expect(parseReview('問題ありません')).toBeNull();
    expect(parseReview('{"ok":true}')).toBeNull();
    expect(parseReview('{壊れた')).toBeNull();
  });
  it('見た証拠（scenes）が無い・少ない「指摘0件」は null（見ずに [] だけ返したのを合格にしない）', () => {
    expect(parseReview('{"issues":[]}')).toBeNull();
    expect(parseReview('{"scenes":[{"t":0,"seen":"a"}],"issues":[]}')).toBeNull();
  });
});

describe('refuseModel', () => {
  it('無料版は断る', () => expect(refuseModel('meta/muse-ember-1.1:free')).toMatch(/学習/));
  it('Muse 以外は断る', () => expect(refuseModel('google/gemma-4-31b-it')).toMatch(/Muse 以外/));
  it('有料の Muse は通す', () => expect(refuseModel('meta/muse-ember-1.1')).toBeNull());
  it('--public は無料の経路だけ通す（公開してよい動画）', () => {
    expect(refuseModel('google/gemma-4-31b-it:free', { isPublic: true })).toBeNull();
    expect(refuseModel('gemini:gemini-3.8-flash', { isPublic: true })).toBeNull();
    expect(refuseModel('gemini:gemini-3.8-flash')).toMatch(/Muse 以外/);
    expect(refuseModel('meta/muse-ember-1.1', { isPublic: true })).toMatch(/有料/);
  });
});

describe('buildPrompt', () => {
  it('機械で測る項目は返させない・タイトルを渡す', () => {
    const p = buildPrompt({ title: '海鮮丼 #shorts' });
    expect(p).toMatch(/別の機械検査/);
    expect(p).toMatch(/海鮮丼 #shorts/);
  });
});

describe('costLine', () => {
  it('ドルと円を出す', () => expect(costLine({ cost: 0.002, prompt_tokens: 20000, completion_tokens: 500 })).toMatch(/約0\.31円/));
  it('cost が無ければそう言う', () => expect(costLine({})).toMatch(/usage\.cost が無かった/));
});
