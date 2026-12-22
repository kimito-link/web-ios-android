// update-core.test.mjs — 更新の案内の判定（決まり8: 古い版では出る・最新版では出ない、を出す前に確かめる）。
// ★各アプリへ写すときは import 先を写した場所に直し、アプリの試験の列に足す（lint CHECK 41 がこの試験の有無も見る）。
import { describe, expect, it } from 'vitest';
import {
  compareVersions, decideUpdatePrompt, FALLBACK_NOTE, lookupAppStore, noteFor, readDismissed, rememberDismissed, storePageUrl,
} from './update-core.mjs';
import { onUpdateAvailable, readPendingUpdate, applyUpdate, dismissPendingUpdate, watchExtensionUpdate } from './extension-update.mjs';

const release = { notes: { '1.3.0': '検索が2倍速くなりました' } };

describe('compareVersions', () => {
  it('数字として比べる（1.10 は 1.9 より新しい）', () => {
    expect(compareVersions('1.9.0', '1.10.0')).toBe(-1);
    expect(compareVersions('1.2', '1.2.0')).toBe(0);
    expect(compareVersions('2.0.0', '1.99.99')).toBe(1);
  });
});

describe('decideUpdatePrompt（決まり8）', () => {
  it('古い版では案内が出て、一言が添わる', () => {
    const d = decideUpdatePrompt({ platform: 'ios', currentVersion: '1.2.0', storeVersion: '1.3.0', release });
    expect(d).toMatchObject({ kind: 'optional', version: '1.3.0', note: '検索が2倍速くなりました' });
  });
  it('最新版では出ない', () => {
    expect(decideUpdatePrompt({ platform: 'ios', currentVersion: '1.3.0', storeVersion: '1.3.0', release }).kind).toBe('none');
  });
  it('ストアより新しい版（審査中に手元で動かしている版）でも出ない', () => {
    expect(decideUpdatePrompt({ platform: 'android', currentVersion: '1.4.0', storeVersion: '1.3.0', release }).kind).toBe('none');
  });
});

describe('決まり2: ストアで入手できる版だけ', () => {
  it('notes に新しい版を書いただけ（審査中）では出ない', () => {
    const r = { notes: { '1.4.0': '審査中の版' } };
    expect(decideUpdatePrompt({ platform: 'ios', currentVersion: '1.3.0', storeVersion: '1.3.0', release: r }).kind).toBe('none');
    expect(decideUpdatePrompt({ platform: 'android', currentVersion: '1.3.0', storeVersion: null, release: r }).kind).toBe('none');
  });
  it('公開を確かめて書いた live は使う（TWA のように、ストアに直接きけないとき）', () => {
    const d = decideUpdatePrompt({ platform: 'android', currentVersion: '1.2.0', release: { ...release, live: { android: '1.3.0' } } });
    expect(d).toMatchObject({ kind: 'optional', version: '1.3.0' });
  });
});

describe('決まり3: 一言', () => {
  it('notes が無ければストアの更新内容の1行目', () => {
    expect(noteFor('1.3.0', { release: {}, storeNotes: '・通知が届かない不具合を直しました\n・その他' })).toBe('通知が届かない不具合を直しました');
  });
  it('どちらも無ければ決まった文（lint が notes の書き忘れを止める）', () => {
    expect(decideUpdatePrompt({ platform: 'ios', currentVersion: '1.0.0', storeVersion: '1.1.0' }).note).toBe(FALLBACK_NOTE);
  });
  it('ストアのページ', () => {
    expect(storePageUrl('ios', { ascAppId: '123' })).toBe('https://apps.apple.com/jp/app/id123');
    expect(storePageUrl('android', { playPackageName: 'com.example.app' })).toBe('https://play.google.com/store/apps/details?id=com.example.app');
  });
});

describe('決まり4: 「あとで」', () => {
  it('閉じた版は二度と出さず、次の版が出たらまた出す', () => {
    const base = { platform: 'ios', currentVersion: '1.2.0', release };
    expect(decideUpdatePrompt({ ...base, storeVersion: '1.3.0', dismissedVersion: '1.3.0' }).kind).toBe('none');
    expect(decideUpdatePrompt({ ...base, storeVersion: '1.4.0', dismissedVersion: '1.3.0' }).kind).toBe('optional');
  });
  it('閉じた版を覚えて読み戻せる', async () => {
    const m = new Map();
    const s = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
    await rememberDismissed(s, '1.3.0');
    expect(await readDismissed(s)).toBe('1.3.0');
    expect(await readDismissed({ getItem: () => { throw new Error('壊れた'); } })).toBeNull();
  });
});

describe('決まり5: 必須は、動かない・安全でないときだけ', () => {
  const r = { ...release, minSupported: { ios: '1.3.0' }, requiredReason: '古い版はログインできなくなりました。' };
  it('最低限の版より古く、ストアにその版があり、理由があるときだけ必須（「あとで」で閉じた版でも出す）', () => {
    const d = decideUpdatePrompt({ platform: 'ios', currentVersion: '1.2.0', storeVersion: '1.3.0', release: r, dismissedVersion: '1.3.0' });
    expect(d).toMatchObject({ kind: 'required', reason: '古い版はログインできなくなりました。' });
  });
  it('理由が無ければ必須にしない', () => {
    const d = decideUpdatePrompt({ platform: 'ios', currentVersion: '1.2.0', storeVersion: '1.3.0', release: { ...r, requiredReason: '' } });
    expect(d.kind).toBe('optional');
  });
  it('最低限の版がまだストアに無ければ（審査中）必須にしない＝更新できない人を閉じ込めない', () => {
    const d = decideUpdatePrompt({ platform: 'ios', currentVersion: '1.2.0', storeVersion: '1.2.5', release: r });
    expect(d.kind).toBe('optional');
  });
});

describe('決まり6: 確認に失敗してもアプリは使える', () => {
  it('入力が壊れていても例外を出さず none', () => {
    expect(decideUpdatePrompt(undefined).kind).toBe('none');
    expect(decideUpdatePrompt({ platform: 'ios', currentVersion: 'abc', storeVersion: '1.0.0' }).kind).toBe('none');
    expect(decideUpdatePrompt({ platform: 'ios', currentVersion: '1.0.0', storeVersion: '1.1.0', release: { get notes() { throw new Error('x'); } } }).kind).toBe('none');
  });
  it('iTunes Lookup が落ちていても null', async () => {
    expect(await lookupAppStore('1', { fetchImpl: async () => { throw new Error('offline'); } })).toBeNull();
    expect(await lookupAppStore('1', { fetchImpl: async () => ({ ok: false }) })).toBeNull();
  });
  it('iTunes Lookup の公開中の版と更新内容を読む', async () => {
    const fetchImpl = async () => ({ ok: true, json: async () => ({ resultCount: 1, results: [{ version: '1.3.0', releaseNotes: '直しました', trackViewUrl: 'https://apps.apple.com/x' }] }) });
    expect(await lookupAppStore('1', { fetchImpl })).toEqual({ version: '1.3.0', notes: '直しました', url: 'https://apps.apple.com/x' });
  });
});

describe('Chrome 拡張', () => {
  const fakeChrome = (manifest) => {
    const store = {};
    let badge = '';
    let reloaded = 0;
    const listeners = [];
    globalThis.chrome = {
      runtime: { getManifest: () => manifest, reload: () => { reloaded += 1; }, onUpdateAvailable: { addListener: (f) => listeners.push(f) } },
      storage: { local: { get: async (k) => ({ [k]: store[k] }), set: async (o) => Object.assign(store, o) } },
      action: { setBadgeText: async ({ text }) => { badge = text; }, setBadgeBackgroundColor: async () => {} },
    };
    return { store, badge: () => badge, reloaded: () => reloaded, listeners };
  };

  it('ストア版で新しい版が届くと覚えて印を付け、画面で読める。ボタンで再読み込み', async () => {
    const c = fakeChrome({ version: '1.2.0', update_url: 'https://clients2.google.com/service/update2/crx' });
    expect(watchExtensionUpdate({})).toBe(true);
    expect(c.listeners).toHaveLength(1);
    const fetchImpl = async () => ({ ok: true, json: async () => release });
    const d = await onUpdateAvailable({ version: '1.3.0' }, { releaseUrl: 'https://example.com/app-release.json', fetchImpl });
    expect(d).toMatchObject({ kind: 'optional', note: '検索が2倍速くなりました' });
    expect(c.badge()).toBe('↑');
    expect(await readPendingUpdate()).toMatchObject({ kind: 'optional', version: '1.3.0' });
    await applyUpdate();
    expect(c.reloaded()).toBe(1);
    expect(c.badge()).toBe('');
  });
  it('「あとで」の版はもう出さない', async () => {
    fakeChrome({ version: '1.2.0', update_url: 'x' });
    await onUpdateAvailable({ version: '1.3.0' }, {});
    await dismissPendingUpdate('1.3.0');
    expect((await readPendingUpdate()).kind).toBe('none');
  });
  it('展開して読み込んだ開発版では何もしない（extension-self-update の担当）', () => {
    fakeChrome({ version: '1.2.0' });
    expect(watchExtensionUpdate({})).toBe(false);
  });
});
