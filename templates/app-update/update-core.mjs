// update-core.mjs — 新しい版が出たときに「更新の案内」を出すかを決める（iOS・Android・Chrome 拡張で共通）。
//
// 決まりの正本: docs/ai-rules/22_APP_UPDATE_PROMPT.md（2026-12-22 りんく指定）
// ★各アプリへは、このファイルをそのまま写す（アプリは自分のフォルダの外を import できない）。直すときはキット側を先に直す。
//
// 守ること（決まりの番号）:
//   2. ストアで実際に入手できる版だけを「新しい版」とみなす。ストアが教える版（iTunes Lookup・Play のアプリ内更新・
//      Chrome の onUpdateAvailable）か、公開を確かめてから書いた app-release.json の live だけを使う。審査中の版は出さない。
//   3. 「何が良くなったか」を一言添える（app-release.json の notes → ストアの更新内容の1行目）。
//   4. ふだんの更新は「あとで」で閉じられる。閉じた版は二度と出さない（次の版が出たらまた出す）。
//   5. 「更新が必須」は、古い版では動かない・安全でないとき（minSupported と requiredReason の両方がある）だけ。
//   6. 何かが読めない・壊れているときは何も出さない（例外を外へ投げない）。
//
// 依存なし・ブラウザでも Node でも動く。

/** "1.2.3" どうしを比べる。a < b なら -1、同じなら 0、a > b なら 1。数字でない部分・欠けは 0 とみなす。 */
export function compareVersions(a, b) {
  const pa = String(a ?? '').trim().split(/[.+-]/);
  const pb = String(b ?? '').trim().split(/[.+-]/);
  const n = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < n; i += 1) {
    const da = Number.parseInt(pa[i], 10) || 0;
    const db = Number.parseInt(pb[i], 10) || 0;
    if (da !== db) return da < db ? -1 : 1;
  }
  return 0;
}

const isVersion = (v) => typeof v === 'string' && /^\d+(\.\d+)*$/.test(v.trim());
const firstLine = (s) => (typeof s === 'string' ? s.split(/\r?\n/).map((l) => l.replace(/^[\s・*\-•]+/, '').trim()).find(Boolean) ?? '' : '');

/** 案内に添える一言（決まり3）。app-release.json の notes を先に、無ければストアの更新内容の1行目。どちらも無ければ空。 */
export function noteFor(version, { release, storeNotes } = {}) {
  const fromRelease = release && typeof release.notes === 'object' && release.notes ? release.notes[version] : undefined;
  const text = firstLine(fromRelease) || firstLine(storeNotes);
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

/** 案内に一言が無いときの文。決まり3は一言を求めるので、出す前の検査（lint CHECK 41）が notes の書き忘れを止める。 */
export const FALLBACK_NOTE = '使いやすさと安定性をよくしました';

/**
 * 案内を出すかを決める。
 * @param {object} p
 * @param {'ios'|'android'|'extension'} p.platform
 * @param {string} p.currentVersion       いま動いている版
 * @param {string|null} [p.storeVersion]  ストアで入手できる版（ストアが教えた版、または release.live[platform]）。分からなければ null
 * @param {string} [p.storeNotes]         ストアの更新内容（iTunes Lookup の releaseNotes など）
 * @param {object|null} [p.release]       app-release.json の中身（読めなければ null）
 * @param {string|null} [p.dismissedVersion] 「あとで」を押した版
 * @returns {{ kind: 'none'|'optional'|'required', version?: string, note?: string, reason?: string, why: string }}
 */
export function decideUpdatePrompt(p) {
  try {
    const { platform, currentVersion, release = null, dismissedVersion = null, storeNotes = '' } = p ?? {};
    if (!isVersion(currentVersion)) return { kind: 'none', why: 'いまの版が分からない' };
    const live = release && release.live && typeof release.live === 'object' ? release.live[platform] : undefined;
    const storeVersion = isVersion(p?.storeVersion) ? p.storeVersion : isVersion(live) ? live : null;
    if (!storeVersion) return { kind: 'none', why: 'ストアで入手できる版が分からない' };
    if (compareVersions(currentVersion, storeVersion) >= 0) return { kind: 'none', why: '最新版' };

    const note = noteFor(storeVersion, { release, storeNotes }) || FALLBACK_NOTE;
    const min = release && release.minSupported && typeof release.minSupported === 'object' ? release.minSupported[platform] : undefined;
    const reason = typeof release?.requiredReason === 'string' ? release.requiredReason.trim() : '';
    // 決まり5: 必須は「いまの版が最低限の版より古い」かつ「ストアにその版以上がある」かつ「理由が書いてある」ときだけ。
    if (isVersion(min) && reason && compareVersions(currentVersion, min) < 0 && compareVersions(storeVersion, min) >= 0) {
      return { kind: 'required', version: storeVersion, note, reason, why: `いまの版 ${currentVersion} は最低限の版 ${min} より古い` };
    }
    if (dismissedVersion && compareVersions(dismissedVersion, storeVersion) >= 0) {
      return { kind: 'none', why: `${storeVersion} は「あとで」で閉じた` };
    }
    return { kind: 'optional', version: storeVersion, note, why: `${currentVersion} → ${storeVersion}` };
  } catch {
    return { kind: 'none', why: '判定中に失敗した' };
  }
}

/**
 * iPhone: App Store で公開中の版と更新内容を iTunes Lookup で読む（審査中の版は返らない＝決まり2）。
 * 失敗したら null（決まり6）。fetchImpl はテスト用。
 */
export async function lookupAppStore(ascAppId, { country = 'jp', fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
  try {
    if (!ascAppId || typeof fetchImpl !== 'function') return null;
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined;
    const res = await fetchImpl(`https://itunes.apple.com/lookup?id=${encodeURIComponent(ascAppId)}&country=${country}&_=${Date.now()}`, { cache: 'no-store', signal });
    if (!res || !res.ok) return null;
    const body = await res.json();
    const app = body && body.resultCount > 0 ? body.results[0] : null;
    if (!app || !isVersion(app.version)) return null;
    return { version: app.version, notes: app.releaseNotes ?? '', url: app.trackViewUrl || `https://apps.apple.com/jp/app/id${ascAppId}` };
  } catch {
    return null;
  }
}

/** app-release.json を読む。失敗したら null（決まり6）。 */
export async function fetchRelease(url, { fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
  try {
    if (!url || typeof fetchImpl !== 'function') return null;
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined;
    const res = await fetchImpl(url, { cache: 'no-store', credentials: 'omit', signal });
    if (!res || !res.ok) return null;
    const body = await res.json();
    return body && typeof body === 'object' ? body : null;
  } catch {
    return null;
  }
}

/** ストアのページ（決まり3: iOS は App Store のアプリページ、Android はアプリ内更新が使えないとき Play のページ）。 */
export function storePageUrl(platform, { ascAppId, playPackageName } = {}) {
  if (platform === 'ios' && ascAppId) return `https://apps.apple.com/jp/app/id${encodeURIComponent(ascAppId)}`;
  if (platform === 'android' && playPackageName) return `https://play.google.com/store/apps/details?id=${encodeURIComponent(playPackageName)}`;
  return '';
}

/** 「あとで」を押した版を覚える箱。storage は localStorage・chrome.storage.local の包み・AsyncStorage の包みなど（get/set が文字列を扱う）。 */
export const DISMISS_KEY = 'appUpdate.dismissedVersion';
export async function readDismissed(storage) {
  try { return (await storage?.getItem?.(DISMISS_KEY)) ?? null; } catch { return null; }
}
export async function rememberDismissed(storage, version) {
  try { await storage?.setItem?.(DISMISS_KEY, String(version)); } catch { /* 覚えられなくても使える（決まり6） */ }
}
