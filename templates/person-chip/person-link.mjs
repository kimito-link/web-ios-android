// 人の表示（アイコン・名前・@ID・フォロワー数）と、押したときの行き先の決まった作り方。
// ルール本文: docs/ai-rules/25_PERSON_DISPLAY.md（りんく 2026-12-23 20:07 JST、kimito.link シリーズ共通）:
//   「人を出すところは全部、アイコン・アカウント名・@ID・フォロワー数をセットで出す。
//    押すと、その人の kimito.link のプロフィールページを開く。X などへは、そのページから飛ぶ。いきなり X へは飛ばさない。
//    kimito.link の公開ページがまだ無い人は、アプリの中のプロフィール画面を出す。本人にだけ『kimito.link でページを作る』を見せる。
//    取れていない数字は作らない。フォロワー数が無いときは『フォロワー未取得』と出す。
//    ゲストや退会した人は、押せない形にする。@ID や画像は出さない。」
//   見本（デモ）の人: 「存在しない人や、架空の @ID を出さない。見本には、ゆっくり3人（りんく・こん太・たぬ姉）を使う。
//    見本には【デモ】と付け、本物の人数や順位には混ぜない。」
// ★各リポはこのファイルをコピーして1か所だけに置き、先頭に `person-link: canonical` の印を残す。
//   X のプロフィールの URL はこのファイルの中だけで組む（check-person-display.mjs が、ほかの場所で組むと赤にする）。
//   X の URL を使ってよいのは、プロフィール画面（アプリの中の人のページ）の「X で見る」だけ。人の札からは使わない。
// person-link: canonical

export const KIMITO_ORIGIN = 'https://kimito.link';
/** 公開ページがあるかを聞く口（GET ?u=a,b,c → { pages: { a: true, b: false } }。名前は小文字で返る）。 */
export const KIMITO_PAGE_LOOKUP_URL = `${KIMITO_ORIGIN}/api/public-page/exists`;
/** 本人にだけ見せる「kimito.link でページを作る」の行き先（ログインしてマイページで作る。こちらから勝手に作らない）。 */
export const KIMITO_CREATE_PAGE_HREF = `${KIMITO_ORIGIN}/dashboard/`;
export const KIMITO_CREATE_PAGE_LABEL = 'kimito.link でページを作る';
export const FOLLOWERS_UNKNOWN_LABEL = 'フォロワー未取得';
export const DEMO_LABEL = '【デモ】';

/**
 * 見本（デモ）に出してよい人は、この3人だけ（実在する X アカウントで、kimito.link の公開ページもある）。
 * アイコンは kimito.link の公開ページと同じ画像。フォロワー数は作らない（取れていれば渡す、無ければ「フォロワー未取得」）。
 */
export const DEMO_PEOPLE = Object.freeze({
  rinku: Object.freeze({ name: 'ゆっくりりんく', username: 'yukkurilink', iconUrl: `${KIMITO_ORIGIN}/promo/yukkurilink.jpg` }),
  konta: Object.freeze({ name: 'こん太', username: 'yukkurikonta', iconUrl: `${KIMITO_ORIGIN}/promo/yukkurikonta.jpg` }),
  tanunee: Object.freeze({ name: 'たぬ姉', username: 'yukkuritanunee', iconUrl: `${KIMITO_ORIGIN}/promo/yukkuritanunee.jpg` }),
});

/** X のユーザー名として正しい形（英数字と _、1〜15文字）。先頭の @ は外して見る。 */
export function normalizeXUsername(raw) {
  const s = String(raw ?? '').trim().replace(/^@+/, '');
  return /^[A-Za-z0-9_]{1,15}$/.test(s) ? s : null;
}

/** その人の kimito.link の公開ページ（kimito.link 本体の buildPublicProfileUrl と同じ形: 小文字・末尾 /）。 */
export function kimitoProfileHref(rawUsername) {
  const u = normalizeXUsername(rawUsername);
  return u ? `${KIMITO_ORIGIN}/${encodeURIComponent(u.toLowerCase())}/` : null;
}

/**
 * その人の X のプロフィール。★人の札からは使わない（札は kimito.link のページかアプリの中のプロフィールへ）。
 * 使ってよいのは、アプリの中のプロフィール画面に置く「X で見る」だけ。
 * shell:
 *   'web'              … ふつうのブラウザ・React Native の Linking（X アプリが入っていればそちらが開く）
 *   'capacitor-ios'    … Capacitor の iOS。target="_blank" で開く
 *   'capacitor-android'… Capacitor の Android。x.com を allowNavigation に入れているとアプリの中で X の Web が開き
 *                        戻れないので twitter:// で X アプリへ渡す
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

/** フォロワー数が本当に取れているか（0 は取れている数。null・負・NaN は取れていない）。 */
export function hasFollowers(n) {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0;
}

/** フォロワー数の見せ方。取れていないときは「フォロワー未取得」（0人・「—」・欄を消す、にしない）。 */
export function formatFollowers(n) {
  if (!hasFollowers(n)) return FOLLOWERS_UNKNOWN_LABEL;
  if (n >= 10000) {
    const man = Math.floor(n / 1000) / 10;
    return `フォロワー ${man.toLocaleString('ja-JP')}万人`;
  }
  return `フォロワー ${Math.floor(n).toLocaleString('ja-JP')}人`;
}

/**
 * 札を押したときの行き先。
 *   公開ページがある（hasKimitoPage === true）→ kimito.link の公開ページ
 *   無い・まだ分からない → アプリの中のプロフィール画面（inAppProfileHref。アプリが渡す）
 *   どちらも無い → null（押せない形）
 * ★X へは返さない。
 */
export function personHref({ username, hasKimitoPage, inAppProfileHref } = {}) {
  if (hasKimitoPage === true) {
    const k = kimitoProfileHref(username);
    if (k) return { href: k, target: 'kimito', external: true };
  }
  if (typeof inAppProfileHref === 'string' && inAppProfileHref) {
    return { href: inAppProfileHref, target: 'in-app', external: false };
  }
  return { href: null, target: null, external: false };
}

const GONE_NAMES = { guest: 'ゲスト', deleted: '退会したユーザー' };

/**
 * 1人分の札に出すもの。足りないものを missing に返す（試験と画面の確認で使う）。
 * person:
 *   iconUrl, name, username, followers … 表示する値（取れていないものは null のまま渡す。作らない）
 *   hasKimitoPage                         … true / false / undefined（まだ分からない）。fetchKimitoPages の答え
 *   inAppProfileHref                      … アプリの中のその人のプロフィール画面（無いアプリは渡さない）
 *   status                                … 'active'（既定）/ 'guest' / 'deleted'
 *   isSelf                                … 自分の札か（「kimito.link でページを作る」は本人にだけ出す）
 */
export function personCard(person = {}) {
  const status = person.status === 'guest' || person.status === 'deleted' ? person.status : 'active';
  if (status !== 'active') {
    // ゲスト・退会した人: 押せない。@ID・画像・フォロワー数は出さない。
    return {
      status, name: GONE_NAMES[status], iconUrl: null, handleLabel: null, followersLabel: null, followersKnown: false,
      href: null, target: null, external: false, pressable: false, showCreatePage: false, createPageHref: null,
      ariaLabel: null, missing: [],
    };
  }
  const handle = normalizeXUsername(person.username);
  const link = personHref({ username: handle, hasKimitoPage: person.hasKimitoPage, inAppProfileHref: person.inAppProfileHref });
  const name = typeof person.name === 'string' && person.name.trim() ? person.name.trim() : (handle ? `@${handle}` : null);
  const showCreatePage = person.isSelf === true && person.hasKimitoPage === false;
  const card = {
    status,
    iconUrl: typeof person.iconUrl === 'string' && person.iconUrl ? person.iconUrl : null,
    name,
    handleLabel: handle ? `@${handle}` : null,
    followersLabel: formatFollowers(person.followers),
    followersKnown: hasFollowers(person.followers),
    ...link,
    pressable: link.href != null,
    showCreatePage,
    createPageHref: showCreatePage ? KIMITO_CREATE_PAGE_HREF : null,
  };
  card.ariaLabel = card.name && card.href
    ? `${card.name}（${card.handleLabel ?? ''}）の${link.target === 'kimito' ? ' kimito.link のページ' : 'プロフィール'}を開く`
    : null;
  card.missing = ['iconUrl', 'name', 'handleLabel', 'href'].filter((k) => card[k] == null);
  return card;
}

/**
 * 見本（デモ）の札。DEMO_PEOPLE の3人だけ。名前の頭に【デモ】を付け、demo: true を立てる
 * （本物の人数・順位・集計には数えない。数えるところで demo を見て外す）。
 */
export function demoPersonCard(key, extra = {}) {
  const p = DEMO_PEOPLE[key];
  if (!p) throw new Error(`見本に出してよいのはゆっくり3人（${Object.keys(DEMO_PEOPLE).join('・')}）だけ: ${key}`);
  const card = personCard({ ...p, followers: extra.followers, hasKimitoPage: true });
  return { ...card, name: `${DEMO_LABEL}${p.name}`, ariaLabel: `${DEMO_LABEL}${card.ariaLabel}`, demo: true };
}

/**
 * kimito.link の公開ページがあるかをまとめて聞く。答え: Map<小文字の名前, boolean>。
 * 聞けなかった名前は Map に入らない（＝まだ分からない。札はアプリの中のプロフィールへ）。
 */
export async function fetchKimitoPages(usernames, fetchImpl = globalThis.fetch) {
  const names = [...new Set((usernames ?? []).map(normalizeXUsername).filter(Boolean).map((u) => u.toLowerCase()))];
  const out = new Map();
  for (let i = 0; i < names.length; i += 50) {
    const chunk = names.slice(i, i + 50);
    try {
      const res = await fetchImpl(`${KIMITO_PAGE_LOOKUP_URL}?u=${chunk.map(encodeURIComponent).join(',')}`);
      if (!res?.ok) continue;
      const body = await res.json();
      const pages = body && typeof body.pages === 'object' ? body.pages : {};
      for (const n of chunk) if (typeof pages[n] === 'boolean') out.set(n, pages[n]);
    } catch { /* 聞けなければ分からないまま */ }
  }
  return out;
}
