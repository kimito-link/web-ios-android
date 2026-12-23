// person-link.test.mjs — 人の表示の部品（docs/ai-rules/25_PERSON_DISPLAY.md）の試験。
// アプリへ写すときは import 先だけ直す。実行: npx vitest run templates/person-chip/person-link.test.mjs
import { expect, test } from 'vitest';
import {
  DEMO_PEOPLE, FOLLOWERS_UNKNOWN_LABEL, KIMITO_CREATE_PAGE_HREF, demoPersonCard, detectShell, fetchKimitoPages,
  formatFollowers, kimitoProfileHref, normalizeXUsername, personCard, personHref, xProfileHref,
} from './person-link.mjs';

test('ユーザー名は @ を外し、正しい形だけ通す', () => {
  expect(normalizeXUsername('@Kimito_Link')).toBe('Kimito_Link');
  expect(normalizeXUsername('a b')).toBe(null);
  expect(normalizeXUsername('x'.repeat(16))).toBe(null);
  expect(normalizeXUsername(undefined)).toBe(null);
});

test('kimito.link の公開ページは小文字・末尾 / （本体の buildPublicProfileUrl と同じ形）', () => {
  expect(kimitoProfileHref('@Kimito_Link')).toBe('https://kimito.link/kimito_link/');
  expect(kimitoProfileHref('../evil')).toBe(null);
});

test('X のリンクは場所ごとに決まる（Capacitor の Android だけ twitter://）', () => {
  expect(xProfileHref('@abc')).toBe('https://x.com/abc');
  expect(xProfileHref('abc', 'capacitor-ios')).toBe('https://x.com/abc');
  expect(xProfileHref('abc', 'capacitor-android')).toBe('twitter://user?screen_name=abc');
  expect(xProfileHref('../evil')).toBe(null);
});

test('Capacitor の殻を見分ける', () => {
  expect(detectShell({ Capacitor: { getPlatform: () => 'android' } })).toBe('capacitor-android');
  expect(detectShell({ Capacitor: { getPlatform: () => 'ios' } })).toBe('capacitor-ios');
  expect(detectShell({})).toBe('web');
  expect(detectShell(undefined)).toBe('web');
});

test('フォロワー数は取れていなければ「フォロワー未取得」（0人・「—」・欄を消す、にしない）', () => {
  expect(formatFollowers(1234)).toBe('フォロワー 1,234人');
  expect(formatFollowers(12345)).toBe('フォロワー 1.2万人');
  expect(formatFollowers(0)).toBe('フォロワー 0人');
  expect(formatFollowers(undefined)).toBe(FOLLOWERS_UNKNOWN_LABEL);
  expect(formatFollowers(null)).toBe('フォロワー未取得');
  expect(formatFollowers(-1)).toBe('フォロワー未取得');
});

test('札の行き先: ページがあれば kimito.link、無い・分からなければアプリの中のプロフィール。X へは行かない', () => {
  expect(personHref({ username: 'Abc', hasKimitoPage: true, inAppProfileHref: '/u/abc' }))
    .toEqual({ href: 'https://kimito.link/abc/', target: 'kimito', external: true });
  expect(personHref({ username: 'abc', hasKimitoPage: false, inAppProfileHref: '/u/abc' }))
    .toEqual({ href: '/u/abc', target: 'in-app', external: false });
  expect(personHref({ username: 'abc', inAppProfileHref: '/u/abc' }).target).toBe('in-app');
  expect(personHref({ username: 'abc', hasKimitoPage: false }).href).toBe(null);
  for (const hasKimitoPage of [true, false, undefined]) {
    const { href } = personHref({ username: 'abc', hasKimitoPage, inAppProfileHref: '/u/abc' });
    expect(href).not.toMatch(/x\.com|twitter/);
  }
});

test('4つそろった札と、足りないもの', () => {
  const full = personCard({ iconUrl: 'https://pbs.twimg.com/a.jpg', name: 'りんく', username: 'Kimito_Link', followers: 100, hasKimitoPage: true });
  expect(full.missing).toEqual([]);
  expect(full.href).toBe('https://kimito.link/kimito_link/');
  expect(full.pressable).toBe(true);
  expect(full.ariaLabel).toBe('りんく（@Kimito_Link）の kimito.link のページを開く');
  const thin = personCard({ username: 'abc', inAppProfileHref: '/u/abc' });
  expect(thin.missing).toEqual(['iconUrl']);
  expect(thin.name).toBe('@abc');
  expect(thin.followersLabel).toBe('フォロワー未取得');
  expect(thin.followersKnown).toBe(false);
});

test('「kimito.link でページを作る」は、ページが無いと分かった本人にだけ', () => {
  expect(personCard({ username: 'me', isSelf: true, hasKimitoPage: false }).createPageHref).toBe(KIMITO_CREATE_PAGE_HREF);
  expect(personCard({ username: 'me', isSelf: true, hasKimitoPage: true }).showCreatePage).toBe(false);
  expect(personCard({ username: 'me', isSelf: true }).showCreatePage).toBe(false); // まだ分からない
  expect(personCard({ username: 'other', hasKimitoPage: false }).showCreatePage).toBe(false);
});

test('ゲスト・退会した人は押せない。@ID・画像・数を出さない', () => {
  for (const status of ['guest', 'deleted']) {
    const c = personCard({ status, username: 'abc', iconUrl: 'https://pbs.twimg.com/a.jpg', followers: 10, hasKimitoPage: true });
    expect(c.pressable).toBe(false);
    expect(c.href).toBe(null);
    expect(c.handleLabel).toBe(null);
    expect(c.iconUrl).toBe(null);
    expect(c.followersLabel).toBe(null);
  }
  expect(personCard({ status: 'deleted' }).name).toBe('退会したユーザー');
});

test('見本はゆっくり3人だけ。【デモ】を付ける', () => {
  expect(Object.keys(DEMO_PEOPLE)).toEqual(['rinku', 'konta', 'tanunee']);
  const d = demoPersonCard('konta');
  expect(d.name).toBe('【デモ】こん太');
  expect(d.demo).toBe(true);
  expect(d.href).toBe('https://kimito.link/yukkurikonta/');
  expect(d.followersLabel).toBe('フォロワー未取得');
  expect(() => demoPersonCard('taro')).toThrow();
});

test('公開ページの有無をまとめて聞く。聞けなかった名前は分からないまま', async () => {
  const calls = [];
  const fake = async (url) => {
    calls.push(url);
    return { ok: true, json: async () => ({ pages: { abc: true, def: false } }) };
  };
  const m = await fetchKimitoPages(['@ABC', 'def', 'ghi', 'bad name'], fake);
  expect(calls).toEqual(['https://kimito.link/api/public-page/exists?u=abc,def,ghi']);
  expect(m.get('abc')).toBe(true);
  expect(m.get('def')).toBe(false);
  expect(m.has('ghi')).toBe(false);
  const down = await fetchKimitoPages(['abc'], async () => { throw new Error('offline'); });
  expect(down.size).toBe(0);
});
