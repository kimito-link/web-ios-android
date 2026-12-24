// person-link.test.mjs — 人の表示の部品（docs/ai-rules/25_PERSON_DISPLAY.md）の試験。
// アプリへ写すときは import 先だけ直す。実行: npx vitest run templates/person-chip/person-link.test.mjs
import { expect, test } from 'vitest';
import {
  DEMO_PEOPLE, FOLLOWERS_UNKNOWN, detectShell, formatFollowers, isDemoUsername, kimitoProfileHref, kimitoPersonHref,
  normalizeXUsername, personCard, xProfileHref, fetchKimitoPages, KIMITO_CREATE_PAGE_HREF, KIMITO_PAGE_PITCH,
} from './person-link.mjs';

test('ユーザー名は @ を外し、正しい形だけ通す', () => {
  expect(normalizeXUsername('@Kimito_Link')).toBe('Kimito_Link');
  expect(normalizeXUsername('a b')).toBe(null);
  expect(normalizeXUsername('x'.repeat(16))).toBe(null);
  expect(normalizeXUsername(undefined)).toBe(null);
});

test('kimito.link のプロフィールは小文字の https://kimito.link/<名前>', () => {
  expect(kimitoProfileHref('@YukkuriLink')).toBe('https://kimito.link/yukkurilink');
  expect(kimitoProfileHref('../evil')).toBe(null);
});

test('X のリンクは場所ごとに決まる（プロフィールページの「X で見る」用）', () => {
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

test('フォロワー数は取れていなければ「フォロワー未取得」（0人・「—」にしない）', () => {
  expect(formatFollowers(1234)).toBe('フォロワー 1,234人');
  expect(formatFollowers(12345)).toBe('フォロワー 1.2万人');
  expect(formatFollowers(0)).toBe('フォロワー 0人');
  expect(formatFollowers(undefined)).toBe(FOLLOWERS_UNKNOWN);
  expect(formatFollowers(-1)).toBe(FOLLOWERS_UNKNOWN);
});

test('kimito.link のプロフィールは /x-user/<小文字>/（ページの有無を聞かなくても使える）', () => {
  expect(kimitoPersonHref('@YukkuriLink')).toBe('https://kimito.link/x-user/yukkurilink/');
  expect(kimitoPersonHref('../evil')).toBe(null);
});

test('押すとまずサービスの人のページ。そこに置く kimito.link の行き先は kimitoHref（12-24 りんく）', () => {
  const c = personCard({ name: 'A', username: 'Abc', inAppProfileHref: '/u/abc', hasKimitoPage: true });
  expect(c.href).toBe('/u/abc');
  expect(c.kimitoHref).toBe('https://kimito.link/abc');
  const noPage = personCard({ name: 'A', username: 'Abc', inAppProfileHref: '/u/abc' });
  expect(noPage.kimitoHref).toBe('https://kimito.link/x-user/abc/');
});

test('サービスにページが無い人は kimito.link のプロフィール。X へは直接飛ばない', () => {
  const c = personCard({ iconUrl: 'https://pbs.twimg.com/a.jpg', name: 'りんく', username: 'Kimito_Link', followers: 100, hasKimitoPage: true });
  expect(c.href).toBe('https://kimito.link/x-user/kimito_link/');
  expect(c.href).not.toMatch(/x\.com|twitter/);
  expect(c.clickable).toBe(true);
  expect(c.missing).toEqual([]);
  expect(c.ariaLabel).toBe('りんく（@Kimito_Link）のプロフィールを開く');
});

test('kimito.link のページが無い人はアプリの中のプロフィール。本人にだけ「ページを作る」', () => {
  const other = personCard({ name: 'A', username: 'abc', inAppProfileHref: '/u/abc' });
  expect(other.href).toBe('/u/abc');
  expect(other.createPage).toBe(false);
  expect(other.followersLabel).toBe(FOLLOWERS_UNKNOWN);
  const self = personCard({ name: 'B', username: 'bcd', inAppProfileHref: '/me', isSelf: true });
  expect(self.createPage).toBe(true);
  const selfWithPage = personCard({ name: 'B', username: 'bcd', hasKimitoPage: true, isSelf: true });
  expect(selfWithPage.createPage).toBe(false);
});

test('ゲスト・退会した人は押せず、@ID と画像を出さない', () => {
  for (const status of ['guest', 'deleted']) {
    const c = personCard({ iconUrl: 'https://pbs.twimg.com/a.jpg', name: 'X', username: 'abc', status, hasKimitoPage: true });
    expect(c.clickable).toBe(false);
    expect(c.href).toBe(null);
    expect(c.kimitoHref).toBe(null);
    expect(c.handleLabel).toBe(null);
    expect(c.iconUrl).toBe(null);
  }
});

test('見本はゆっくり3人だけ。【デモ】を付け、ほかの人は missing に demoPerson', () => {
  expect(DEMO_PEOPLE.map((p) => p.username)).toEqual(['yukkurilink', 'yukkurikonta', 'yukkuritanunee']);
  expect(isDemoUsername('@YukkuriKonta')).toBe(true);
  expect(isDemoUsername('taro_demo')).toBe(false);
  const ok = personCard({ ...DEMO_PEOPLE[0], iconUrl: '/img/rinku.png', demo: true });
  expect(ok.demoBadge).toBe('【デモ】');
  expect(ok.href).toBe('https://kimito.link/x-user/yukkurilink/');
  expect(ok.missing).toEqual([]);
  const fake = personCard({ name: '山田', username: 'yamada_demo', iconUrl: '/a.png', inAppProfileHref: '/u/y', demo: true });
  expect(fake.missing).toContain('demoPerson');
});

test('公開ページの有無はまとめて1回聞く。聞けなかった名前は分からないまま', async () => {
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

test('ページが無い本人には作る案内（メリット付き）を出し、bio は取れたときだけ', () => {
  const me = personCard({ name: 'こん太', username: 'yukkurikonta', bio: ' ゆっくりしていってね ', inAppProfileHref: '/me/', isSelf: true });
  expect(me.createPage).toBe(true);
  expect(me.bio).toBe('ゆっくりしていってね');
  expect(KIMITO_CREATE_PAGE_HREF).toBe('https://kimito.link/dashboard/');
  expect(KIMITO_PAGE_PITCH.points.length).toBe(4);
  expect(personCard({ name: 'a', username: 'abc', inAppProfileHref: '/u/a' }).bio).toBeNull();
  expect(personCard({ status: 'guest', bio: 'x' }).bio).toBeNull();
});
