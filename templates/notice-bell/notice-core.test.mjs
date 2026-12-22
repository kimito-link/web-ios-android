// notice-core.test.mjs — お知らせの入口の決まり（docs/ai-rules/23_NOTICE_ENTRY.md）の試験。
// アプリへ写すときは import 先だけ直す。実行: npx vitest run templates/notice-bell/notice-core.test.mjs
import { describe, expect, it } from 'vitest';
import {
  MIN_TAP_SIZE, NOTICE_LABEL, badgeText, bellState, decideSwitchAction, normalizePermission, onNoticeSwitch, settingsGuide, todoState,
} from './notice-core.mjs';

describe('ベル（決まり1・2・5・7）', () => {
  it('未読があるときだけ赤い印', () => {
    expect(bellState({ unread: 3 }).showDot).toBe(true);
    expect(bellState({ unread: 0 }).showDot).toBe(false);
    expect(bellState({}).showDot).toBe(false);
    expect(bellState({ unread: Number.NaN }).showDot).toBe(false);
  });
  it('読み上げの名前は「お知らせ、未読N件」', () => {
    expect(bellState({ unread: 3 }).label).toBe('お知らせ、未読3件');
    expect(bellState({ unread: 0 }).label).toBe('お知らせ、未読なし');
  });
  it('呼び名は「お知らせ」で「通知」を混ぜない', () => {
    expect(NOTICE_LABEL).toBe('お知らせ');
    expect(bellState({ unread: 1 }).label).not.toMatch(/通知/);
    expect(settingsGuide({ platform: 'ios', canOpenSettings: false })).toMatch(/^お知らせ/);
  });
  it('押す場所は 48 以上', () => {
    expect(MIN_TAP_SIZE).toBeGreaterThanOrEqual(48);
  });
});

describe('やること（決まり4）', () => {
  it('対応が要るものが無いアプリには付けない', () => {
    expect(todoState({ applicable: false, remaining: 5 })).toBeNull();
  });
  it('残りの件数を数字で出す。0件なら数字を出さない', () => {
    expect(todoState({ applicable: true, remaining: 2 })).toMatchObject({ showCount: true, text: '2', label: 'やること、残り2件' });
    expect(todoState({ applicable: true, remaining: 0 })).toMatchObject({ showCount: false, text: '', label: 'やること、残りなし' });
  });
  it('大きい数は 99+、読み上げは正しい数', () => {
    expect(badgeText(120)).toBe('99+');
    expect(todoState({ applicable: true, remaining: 120 }).label).toBe('やること、残り120件');
  });
});

describe('通知の許可（決まり6）', () => {
  it('各部品の言い方を3つにそろえる', () => {
    expect(normalizePermission('granted')).toBe('granted');
    expect(normalizePermission('undetermined')).toBe('ask'); // Expo
    expect(normalizePermission('prompt')).toBe('ask'); // Capacitor
    expect(normalizePermission('prompt-with-rationale')).toBe('ask');
    expect(normalizePermission('default')).toBe('ask'); // Web
    expect(normalizePermission('denied')).toBe('denied');
    expect(normalizePermission('denied', { canAskAgain: true })).toBe('ask'); // Android はもう一度聞ける
  });
  it('オンにしたとき: 未確認なら確認を出す・断られていたら設定へ・許可済みなら何もしない', () => {
    expect(decideSwitchAction({ turnedOn: true, permission: 'ask' })).toBe('request');
    expect(decideSwitchAction({ turnedOn: true, permission: 'denied' })).toBe('open-settings');
    expect(decideSwitchAction({ turnedOn: true, permission: 'granted' })).toBe('none');
    expect(decideSwitchAction({ turnedOn: false, permission: 'denied' })).toBe('none');
  });
  it('流れ: 未確認→その場で確認を出し、許可ならオンのまま', async () => {
    let asked = 0;
    const r = await onNoticeSwitch({
      turnedOn: true,
      check: async () => ({ status: 'undetermined' }),
      request: async () => { asked += 1; return { status: 'granted' }; },
    });
    expect(asked).toBe(1);
    expect(r).toEqual({ value: true, action: 'request' });
  });
  it('流れ: その場で断られたらオフに戻して案内', async () => {
    const r = await onNoticeSwitch({ turnedOn: true, check: async () => ({ status: 'prompt' }), request: async () => ({ status: 'denied' }) });
    expect(r.value).toBe(false);
    expect(r.action).toBe('request-refused');
    expect(r.guide).toMatch(/設定/);
  });
  it('流れ: 前に断られていたら確認を出さず、本体の設定画面を開く', async () => {
    let asked = 0;
    let opened = 0;
    const r = await onNoticeSwitch({
      turnedOn: true,
      check: async () => ({ status: 'denied', canAskAgain: false }),
      request: async () => { asked += 1; return { status: 'denied' }; },
      openSettings: async () => { opened += 1; },
    });
    expect(asked).toBe(0);
    expect(opened).toBe(1);
    expect(r).toMatchObject({ value: false, action: 'open-settings' });
  });
  it('Web は設定を開けないので手順を書く', async () => {
    const r = await onNoticeSwitch({ turnedOn: true, platform: 'web', check: async () => ({ status: 'denied' }), request: async () => ({ status: 'denied' }) });
    expect(r.guide).toMatch(/鍵のマーク/);
  });
  it('失敗してもアプリを止めない（例外を外へ出さない）', async () => {
    const r = await onNoticeSwitch({ turnedOn: true, check: async () => { throw new Error('x'); }, request: async () => ({}) });
    expect(r).toMatchObject({ value: false, action: 'error' });
  });
});
