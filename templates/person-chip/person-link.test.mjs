import test from 'node:test';
import assert from 'node:assert/strict';
import { detectShell, formatFollowers, normalizeXUsername, personCard, xProfileHref } from './person-link.mjs';

test('ユーザー名は @ を外し、正しい形だけ通す', () => {
  assert.equal(normalizeXUsername('@Kimito_Link'), 'Kimito_Link');
  assert.equal(normalizeXUsername('a b'), null);
  assert.equal(normalizeXUsername('x'.repeat(16)), null);
  assert.equal(normalizeXUsername(undefined), null);
});

test('X のリンクは場所ごとに決まる（Capacitor の Android だけ twitter://）', () => {
  assert.equal(xProfileHref('@abc'), 'https://x.com/abc');
  assert.equal(xProfileHref('abc', 'capacitor-ios'), 'https://x.com/abc');
  assert.equal(xProfileHref('abc', 'capacitor-android'), 'twitter://user?screen_name=abc');
  assert.equal(xProfileHref('../evil'), null);
});

test('Capacitor の殻を見分ける', () => {
  assert.equal(detectShell({ Capacitor: { getPlatform: () => 'android' } }), 'capacitor-android');
  assert.equal(detectShell({ Capacitor: { getPlatform: () => 'ios' } }), 'capacitor-ios');
  assert.equal(detectShell({}), 'web');
  assert.equal(detectShell(undefined), 'web');
});

test('フォロワー数は分からなければ出さない（0人・「—」にしない）', () => {
  assert.equal(formatFollowers(1234), 'フォロワー 1,234人');
  assert.equal(formatFollowers(12345), 'フォロワー 1.2万人');
  assert.equal(formatFollowers(undefined), null);
  assert.equal(formatFollowers(-1), null);
});

test('札に足りないものを返す', () => {
  const full = personCard({ iconUrl: 'https://pbs.twimg.com/a.jpg', name: 'りんく', username: 'Kimito_Link', followers: 100 });
  assert.deepEqual(full.missing, []);
  assert.equal(full.href, 'https://x.com/Kimito_Link');
  assert.equal(full.ariaLabel, 'りんく（@Kimito_Link）を X で開く');
  const thin = personCard({ username: 'abc' });
  assert.deepEqual(thin.missing, ['iconUrl', 'followersLabel']);
  assert.equal(thin.name, '@abc');
});
