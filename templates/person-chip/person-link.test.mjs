// person-link.test.mjs — 人の表示の部品（docs/ai-rules/25_PERSON_DISPLAY.md）の試験。
// アプリへ写すときは import 先だけ直す。実行: npx vitest run templates/person-chip/person-link.test.mjs
import { expect, test } from 'vitest';
import { detectShell, formatFollowers, normalizeXUsername, personCard, xProfileHref } from './person-link.mjs';

test('ユーザー名は @ を外し、正しい形だけ通す', () => {
  expect(normalizeXUsername('@Kimito_Link')).toBe('Kimito_Link');
  expect(normalizeXUsername('a b')).toBe(null);
  expect(normalizeXUsername('x'.repeat(16))).toBe(null);
  expect(normalizeXUsername(undefined)).toBe(null);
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

test('フォロワー数は分からなければ出さない（0人・「—」にしない）', () => {
  expect(formatFollowers(1234)).toBe('フォロワー 1,234人');
  expect(formatFollowers(12345)).toBe('フォロワー 1.2万人');
  expect(formatFollowers(undefined)).toBe(null);
  expect(formatFollowers(-1)).toBe(null);
});

test('札に足りないものを返す', () => {
  const full = personCard({ iconUrl: 'https://pbs.twimg.com/a.jpg', name: 'りんく', username: 'Kimito_Link', followers: 100 });
  expect(full.missing).toEqual([]);
  expect(full.href).toBe('https://x.com/Kimito_Link');
  expect(full.ariaLabel).toBe('りんく（@Kimito_Link）を X で開く');
  const thin = personCard({ username: 'abc' });
  expect(thin.missing).toEqual(['iconUrl', 'followersLabel']);
  expect(thin.name).toBe('@abc');
});
