// update-banner.mjs — 画面（Web で描くアプリ: Capacitor・TWA・WebView）に更新の案内を出す。
//
// 決まりの正本: docs/ai-rules/22_APP_UPDATE_PROMPT.md。判定は update-core.mjs（同じフォルダに一緒に写す）。
// React Native / Expo のように Web で描かないアプリは、この部品を使わず update-core.mjs の decideUpdatePrompt の結果で自分の画面を出す。
//
// 使い方（例: Capacitor の iPhone 版）:
//   import { startUpdatePrompt } from './update-banner.mjs';
//   startUpdatePrompt({ platform: 'ios', currentVersion: (await App.getInfo()).version,
//                       releaseUrl: 'https://example.com/app-release.json', ascAppId: '6775201794' });
// Android（Play のアプリ内更新を使う）は getStoreInfo と openUpdate を渡す（README「Android」）。

import {
  decideUpdatePrompt, fetchRelease, lookupAppStore, readDismissed, rememberDismissed, storePageUrl,
} from './update-core.mjs';

const BANNER_ID = 'app-update-banner';

function localStore() {
  try {
    const s = globalThis.localStorage;
    return s ? { getItem: (k) => s.getItem(k), setItem: (k, v) => s.setItem(k, v) } : null;
  } catch {
    return null;
  }
}

/** 案内を1つ描く。required のときは画面を覆い「あとで」を出さない（決まり5）。 */
export function renderUpdatePrompt(doc, decision, { onUpdate, onLater }) {
  if (!doc?.body || doc.getElementById(BANNER_ID)) return null;
  const required = decision.kind === 'required';
  const box = doc.createElement('div');
  box.id = BANNER_ID;
  box.setAttribute('role', required ? 'alertdialog' : 'status');
  box.setAttribute('aria-live', 'polite');
  box.style.cssText = required
    ? 'position:fixed;inset:0;z-index:2147483647;display:flex;flex-direction:column;justify-content:center;gap:16px;padding:24px;background:#fff;color:#111;font:16px/1.6 system-ui,sans-serif'
    : 'position:fixed;left:8px;right:8px;bottom:calc(8px + env(safe-area-inset-bottom));z-index:2147483647;display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;padding:12px 14px;border:1px solid #d0d0d0;border-radius:10px;background:#fff;color:#111;box-shadow:0 2px 12px rgba(0,0,0,.12);font:15px/1.5 system-ui,sans-serif';

  const text = doc.createElement('p');
  text.style.cssText = required ? 'margin:0' : 'margin:0;flex:1 1 220px';
  const title = doc.createElement('strong');
  title.textContent = required ? `更新が必要です（${decision.version}）` : `新しい版 ${decision.version} があります`;
  text.appendChild(title);
  for (const line of required ? [decision.reason, decision.note] : [decision.note]) {
    const body = doc.createElement('span');
    body.style.display = 'block';
    body.textContent = line;
    text.appendChild(body);
  }
  box.appendChild(text);

  const go = doc.createElement('button');
  go.type = 'button';
  go.dataset.appUpdate = 'go';
  go.textContent = '更新する';
  go.style.cssText = 'min-height:44px;padding:0 18px;border:0;border-radius:8px;background:#111;color:#fff;font:inherit;font-weight:600';
  go.addEventListener('click', () => { void onUpdate?.(); });
  box.appendChild(go);

  if (!required) {
    const later = doc.createElement('button');
    later.type = 'button';
    later.dataset.appUpdate = 'later';
    later.textContent = 'あとで';
    later.style.cssText = 'min-height:44px;padding:0 12px;border:0;background:none;color:#444;font:inherit';
    later.addEventListener('click', () => { box.remove(); void onLater?.(); });
    box.appendChild(later);
  }
  doc.body.appendChild(box);
  return box;
}

/**
 * 版を調べて、要るときだけ案内を出す。何が失敗しても例外を外に出さず、アプリはそのまま使える（決まり6）。
 * @returns {Promise<object>} decideUpdatePrompt の結果（テストと記録用）
 */
export async function startUpdatePrompt(opts) {
  const {
    platform, currentVersion, releaseUrl, ascAppId, playPackageName,
    storage = localStore(), doc = globalThis.document, fetchImpl = globalThis.fetch,
    getStoreInfo, openUpdate, openUrl = (url) => { globalThis.open?.(url, '_blank', 'noopener') || (globalThis.location.href = url); },
  } = opts ?? {};
  try {
    const [release, store, dismissedVersion] = await Promise.all([
      fetchRelease(releaseUrl, { fetchImpl }),
      (async () => {
        try {
          if (getStoreInfo) return await getStoreInfo();
          return platform === 'ios' ? await lookupAppStore(ascAppId, { fetchImpl }) : null;
        } catch { return null; }
      })(),
      readDismissed(storage),
    ]);
    const decision = decideUpdatePrompt({
      platform, currentVersion, release, dismissedVersion,
      storeVersion: store?.version ?? null, storeNotes: store?.notes ?? '',
    });
    if (decision.kind === 'none') return decision;
    renderUpdatePrompt(doc, decision, {
      onUpdate: async () => {
        try {
          if (openUpdate) { await openUpdate(decision); return; }
        } catch { /* アプリ内更新が使えなければストアのページへ（決まり3） */ }
        const url = store?.url || storePageUrl(platform, { ascAppId, playPackageName });
        if (url) openUrl(url);
      },
      onLater: () => rememberDismissed(storage, decision.version),
    });
    return decision;
  } catch {
    return { kind: 'none', why: '案内の準備中に失敗した' };
  }
}
