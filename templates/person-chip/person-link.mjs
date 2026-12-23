// 人の表示（アイコン・名前・@ID・フォロワー数）と、押すとその人の X へ直接飛ぶリンクの決まった作り方。
// ルール本文: docs/ai-rules/25_PERSON_DISPLAY.md（りんく 2026-12-23「人を出すところは全部、アイコン・アカウント名・@ID・
//   フォロワー数をセットで出す。押すと、その人のアカウントに直接飛べるようにする」）。
// ★各リポはこのファイルをコピーして1か所だけに置き、先頭に `person-link: canonical` の印を残す。
//   X のプロフィールの URL はこのファイルの中だけで組む（check-person-display.mjs が、ほかの場所で組むと赤にする）。
// person-link: canonical

/** X のユーザー名として正しい形（英数字と _、1〜15文字）。先頭の @ は外して見る。 */
export function normalizeXUsername(raw) {
  const s = String(raw ?? '').trim().replace(/^@+/, '');
  return /^[A-Za-z0-9_]{1,15}$/.test(s) ? s : null;
}

/**
 * その人の X のプロフィールへのリンク先。
 * shell:
 *   'web'              … ふつうのブラウザ・React Native の Linking（X アプリが入っていればそちらが開く）
 *   'capacitor-ios'    … Capacitor の iOS。target="_blank" で開く（Capacitor が UIApplication.open に渡す）
 *   'capacitor-android'… Capacitor の Android。x.com を allowNavigation に入れているとアプリの中で X の Web が開き、
 *                        戻る道が無い。twitter:// で X アプリへ渡す（許可外の scheme は Bridge が ACTION_VIEW で外へ出す）
 * 名前が正しくなければ null（リンクにしない）。
 */
export function xProfileHref(rawUsername, shell = 'web') {
  const u = normalizeXUsername(rawUsername);
  if (!u) return null;
  if (shell === 'capacitor-android') return `twitter://user?screen_name=${encodeURIComponent(u)}`;
  return `https://x.com/${encodeURIComponent(u)}`;
}

/** Capacitor の殻の中かどうかから shell を決める（ブラウザで呼ぶ）。 */
export function detectShell(win = globalThis.window) {
  try {
    const p = win?.Capacitor?.getPlatform?.();
    if (p === 'android') return 'capacitor-android';
    if (p === 'ios') return 'capacitor-ios';
  } catch { /* 読めなければ Web 扱い */ }
  return 'web';
}

/** フォロワー数の見せ方。数が分からないときは null（「0人」と出さない）。 */
export function formatFollowers(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return null;
  if (n >= 10000) {
    const man = Math.floor(n / 1000) / 10;
    return `フォロワー ${man.toLocaleString('ja-JP')}万人`;
  }
  return `フォロワー ${Math.floor(n).toLocaleString('ja-JP')}人`;
}

/**
 * 1人分の札に出すもの。足りないものを missing に返す（試験と画面の確認で使う）。
 * ★フォロワー数が分からない人は followersLabel が null。そのときは数の欄を空けたまま「—」にしない。
 */
export function personCard({ iconUrl, name, username, followers } = {}, shell = 'web') {
  const handle = normalizeXUsername(username);
  const card = {
    iconUrl: typeof iconUrl === 'string' && iconUrl ? iconUrl : null,
    name: typeof name === 'string' && name.trim() ? name.trim() : (handle ? `@${handle}` : null),
    handleLabel: handle ? `@${handle}` : null,
    followersLabel: formatFollowers(followers),
    href: xProfileHref(handle, shell),
    external: true,
  };
  card.ariaLabel = card.name ? `${card.name}（${card.handleLabel ?? 'X'}）を X で開く` : null;
  card.missing = ['iconUrl', 'name', 'handleLabel', 'followersLabel', 'href'].filter((k) => card[k] == null);
  return card;
}
