// extension-update.mjs — Chrome 拡張（ストア配布）の「新しい版の準備ができました」を知らせ、ボタンで再読み込みして反映する。
//
// 決まりの正本: docs/ai-rules/22_APP_UPDATE_PROMPT.md（3: 自動更新が基本。準備ができたら知らせ、ボタンで再読み込み）。
// 判定は update-core.mjs（同じフォルダに一緒に写す）。
//
// しくみ:
//   Chrome はストアの新しい版を数時間おきに自分で取りに行き、拡張が動いている間は入れずに runtime.onUpdateAvailable を出す。
//   ＝ストアで公開済みの版だけが届く（決まり2）。何もしなくても、service worker が止まったときに入る。
//   ここでは届いた版を chrome.storage.local に覚えて、アイコンに「↑」を付ける。ポップアップ・サイドパネルが
//   readPendingUpdate() で読んで案内を出し、「今すぐ更新」で applyUpdate()（= chrome.runtime.reload()）。
//   ★展開して読み込んだ開発版（manifest に update_url が無い）は templates/extension-self-update/ の担当。ここでは何もしない。
//
// service worker 側（3行）:
//   import { watchExtensionUpdate } from './extension-update.mjs';
//   watchExtensionUpdate({ releaseUrl: 'https://example.com/app-release.json' });
// 画面側（ポップアップ・サイドパネル）:
//   import { readPendingUpdate, applyUpdate, dismissPendingUpdate } from './extension-update.mjs';
//   const d = await readPendingUpdate();   // { kind: 'optional'|'required', version, note } か { kind: 'none' }

import { decideUpdatePrompt, fetchRelease } from './update-core.mjs';

export const PENDING_KEY = 'appUpdate.pending';
export const DISMISSED_KEY = 'appUpdate.dismissedVersion';

const chromeApi = () => globalThis.chrome;

async function storageGet(key) {
  try { return (await chromeApi()?.storage?.local?.get(key))?.[key] ?? null; } catch { return null; }
}
async function storageSet(obj) {
  try { await chromeApi()?.storage?.local?.set(obj); } catch { /* 覚えられなくても使える（決まり6） */ }
}

function isStoreInstall() {
  try { return Boolean(chromeApi()?.runtime?.getManifest?.().update_url); } catch { return false; }
}

/** onUpdateAvailable の版を覚えて、アイコンに印を付ける。テストから直接呼べるように分けてある。 */
export async function onUpdateAvailable(details, { releaseUrl, fetchImpl } = {}) {
  try {
    const version = details?.version;
    if (!version) return { kind: 'none', why: '版が来なかった' };
    const currentVersion = chromeApi()?.runtime?.getManifest?.().version;
    const release = await fetchRelease(releaseUrl, { fetchImpl });
    const dismissedVersion = await storageGet(DISMISSED_KEY);
    const d = decideUpdatePrompt({ platform: 'extension', currentVersion, storeVersion: version, release, dismissedVersion });
    if (d.kind === 'none') return d;
    await storageSet({ [PENDING_KEY]: { version: d.version, note: d.note, kind: d.kind, reason: d.reason ?? '', at: Date.now() } });
    try {
      await chromeApi()?.action?.setBadgeText?.({ text: '↑' });
      await chromeApi()?.action?.setBadgeBackgroundColor?.({ color: '#1a7f37' });
    } catch { /* action が無い拡張でもよい */ }
    return d;
  } catch {
    return { kind: 'none', why: '判定中に失敗した' };
  }
}

/** service worker の最初に1回呼ぶ。 */
export function watchExtensionUpdate({ releaseUrl } = {}) {
  try {
    if (!isStoreInstall()) return false;
    chromeApi().runtime.onUpdateAvailable.addListener((details) => { void onUpdateAvailable(details, { releaseUrl }); });
    return true;
  } catch {
    return false;
  }
}

/** 画面側: 待っている更新を読む。もう入った版・閉じた版なら none。 */
export async function readPendingUpdate() {
  try {
    const pending = await storageGet(PENDING_KEY);
    const currentVersion = chromeApi()?.runtime?.getManifest?.().version;
    if (!pending?.version) return { kind: 'none', why: '待っている更新なし' };
    const dismissedVersion = pending.kind === 'required' ? null : await storageGet(DISMISSED_KEY);
    const d = decideUpdatePrompt({
      platform: 'extension', currentVersion, storeVersion: pending.version, dismissedVersion,
      release: { notes: { [pending.version]: pending.note }, ...(pending.kind === 'required' ? { minSupported: { extension: pending.version }, requiredReason: pending.reason } : {}) },
    });
    return d;
  } catch {
    return { kind: 'none', why: '読めなかった' };
  }
}

/** 画面側:「今すぐ更新」。再読み込みで新しい版が入る（開いている拡張の画面は閉じる）。 */
export async function applyUpdate() {
  await storageSet({ [PENDING_KEY]: null });
  try { await chromeApi()?.action?.setBadgeText?.({ text: '' }); } catch { /* なくてよい */ }
  chromeApi()?.runtime?.reload?.();
}

/** 画面側:「あとで」。同じ版はもう出さない（決まり4）。 */
export async function dismissPendingUpdate(version) {
  await storageSet({ [DISMISSED_KEY]: String(version) });
  try { await chromeApi()?.action?.setBadgeText?.({ text: '' }); } catch { /* なくてよい */ }
}
