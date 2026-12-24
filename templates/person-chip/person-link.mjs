// 人の表示（アイコン・名前・@ID・フォロワー数）と、押した先の決まった作り方。
// ルール本文: docs/ai-rules/25_PERSON_DISPLAY.md（りんく 2026-12-24 更新版「全部その固有のプロフィールページを用意しておいて
//   その後に、そこから kimito.link に飛べるように」。押す → そのサービスの人のページ → kimito.link のプロフィール → X）。
// ★各リポはこのファイルをコピーして1か所だけに置き、先頭に `person-link: canonical` の印を残す。
//   X のプロフィールの URL はこのファイルの中だけで組む（check-person-display.mjs が、ほかの場所で組むと赤にする）。
//   xProfileHref はプロフィールページ（`person-link: profile-page` の印の画面）だけで使う。
// person-link: canonical

export const KIMITO_LINK_ORIGIN = 'https://kimito.link';

/** X のユーザー名として正しい形（英数字と _、1〜15文字）。先頭の @ は外して見る。 */
export function normalizeXUsername(raw) {
  const s = String(raw ?? '').trim().replace(/^@+/, '');
  return /^[A-Za-z0-9_]{1,15}$/.test(s) ? s : null;
}

/** その人の kimito.link のプロフィールページ（https://kimito.link/<名前>）。名前が正しくなければ null。 */
export function kimitoProfileHref(rawSlug) {
  const u = normalizeXUsername(rawSlug);
  return u ? `${KIMITO_LINK_ORIGIN}/${encodeURIComponent(u.toLowerCase())}` : null;
}

/**
 * その人の kimito.link のプロフィール（https://kimito.link/x-user/<名前>/）。名前が正しくなければ null。
 * 公開ページがある人はそこへ回り、無い人は kimito.link の中のプロフィール（X の保存だけ読む）が出る。
 * ページがあるか聞かなくても使える。サービスの人のページの「kimito.link のプロフィール」はこれ。
 */
export function kimitoPersonHref(rawUsername) {
  const u = normalizeXUsername(rawUsername);
  return u ? `${KIMITO_LINK_ORIGIN}/x-user/${encodeURIComponent(u.toLowerCase())}/` : null;
}

/**
 * その人の X のプロフィール。★人の札からは使わない（kimito.link のプロフィールページの「X で見る」だけ）。
 * shell:
 *   'web'              … ふつうのブラウザ・React Native の Linking（X アプリが入っていればそちらが開く）
 *   'capacitor-ios'    … Capacitor の iOS。target="_blank" で開く（Capacitor が UIApplication.open に渡す）
 *   'capacitor-android'… Capacitor の Android。x.com を allowNavigation に入れているとアプリの中で X の Web が開き、
 *                        戻る道が無い。twitter:// で X アプリへ渡す（許可外の scheme は Bridge が ACTION_VIEW で外へ出す）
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

export const FOLLOWERS_UNKNOWN = 'フォロワー未取得';

/** フォロワー数の見せ方。取れていないときは「フォロワー未取得」（0人・「—」・作った数を出さない）。 */
export function formatFollowers(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return FOLLOWERS_UNKNOWN;
  if (n >= 10000) {
    const man = Math.floor(n / 1000) / 10;
    return `フォロワー ${man.toLocaleString('ja-JP')}万人`;
  }
  return `フォロワー ${Math.floor(n).toLocaleString('ja-JP')}人`;
}

export const DEMO_BADGE = '【デモ】';

/**
 * 見本（デモ）に出してよい人。ゆっくり3人だけ（実在の X アカウント・kimito.link のページがある。2026-12-23 確認）。
 * 存在しない人・架空の @ID は出さない。見本には DEMO_BADGE を付け、本物の人数や順位に混ぜない。
 * フォロワー数は書かない（作った数を出さない）。画面は本物の数を取れたときだけ入れ、無ければ「フォロワー未取得」。
 */
export const DEMO_PEOPLE = Object.freeze([
  Object.freeze({ key: 'rinku', name: 'ゆっくりりんく', username: 'yukkurilink', hasKimitoPage: true }),
  Object.freeze({ key: 'konta', name: 'ゆっくりこん太', username: 'yukkurikonta', hasKimitoPage: true }),
  Object.freeze({ key: 'tanunee', name: 'ゆっくりたぬ姉', username: 'yukkuritanunee', hasKimitoPage: true }),
]);

/** 見本に出してよい @ID か（ゆっくり3人のどれか）。 */
export function isDemoUsername(raw) {
  const u = normalizeXUsername(raw);
  return !!u && DEMO_PEOPLE.some((p) => p.username === u.toLowerCase());
}

/** 本人にだけ出す「kimito.link でページを作る」の行き先（押したら作る画面へ行くだけ。ページは作らない・公開しない）。 */
export const KIMITO_CREATE_PAGE_HREF = `${KIMITO_LINK_ORIGIN}/dashboard/`;
export const KIMITO_CREATE_PAGE_LABEL = 'kimito.link でページを作る';

/**
 * 公開ページがまだ無い本人にだけ、アプリの中のプロフィールに出す案内（作るメリット。2026-12-23 りんく「使うメリットもちゃんと入れて」）。
 * 他の人のプロフィールには出さない。
 */
export const KIMITO_PAGE_PITCH = Object.freeze({
  heading: '詳しい内容は kimito.link のページで',
  points: Object.freeze([
    'X でログインするだけで、ページが作れます',
    'リンクと X の投稿が1ページに並びます',
    'ページが見られた数がわかります',
    'X のプロフィールに貼ると、見に来た人があなたのページへ来られます',
  ]),
});

/**
 * 1人分の札に出すもの。
 * status: 'member'（ふつう）・'guest'（ログインしていない人）・'deleted'（退会した人）。
 *   guest・deleted は押せない形（href なし）で、@ID と画像を出さない。
 * 押した先（href）: まず inAppProfileHref（そのサービスの中のその人のページ。すれ違ひなら足あとのページ）。
 *   サービスにその人のページが無い人（利用者でない・X の @ID だけ分かる）は kimito.link のプロフィール（kimitoPersonHref）。
 *   kimito.link 自身では inAppProfileHref に kimito.link のページを渡す。
 * kimitoHref: サービスの人のページに置く「kimito.link のプロフィール」の行き先（公開ページがあればそこ、無ければ /x-user/）。
 * createPage: 本人（isSelf）で kimito.link のページがまだ無いときだけ true。画面は「kimito.link でページを作る」を出す
 *   （押したら作る画面へ。本人の操作なしにページを作らない・公開しない）。
 * bio: X の自己紹介（取れたときだけ。アプリの中のプロフィール画面に出す。作らない）。
 * demo: 見本の人。ゆっくり3人以外は missing に 'demoPerson' を入れる。
 */
export function personCard({
  iconUrl, name, username, followers, bio, hasKimitoPage = false, inAppProfileHref = null,
  status = 'member', isSelf = false, demo = false,
} = {}) {
  if (status === 'guest' || status === 'deleted') {
    const label = status === 'guest' ? 'ゲスト' : '退会したユーザー';
    return {
      iconUrl: null, name: label, handleLabel: null, followersLabel: null, bio: null, href: null, kimitoHref: null,
      clickable: false, createPage: false, demoBadge: null, ariaLabel: label, missing: [],
    };
  }
  const handle = normalizeXUsername(username);
  const kimito = hasKimitoPage ? kimitoProfileHref(handle) : null;
  const inApp = typeof inAppProfileHref === 'string' && inAppProfileHref ? inAppProfileHref : null;
  const card = {
    iconUrl: typeof iconUrl === 'string' && iconUrl ? iconUrl : null,
    name: typeof name === 'string' && name.trim() ? name.trim() : (handle ? `@${handle}` : null),
    handleLabel: handle ? `@${handle}` : null,
    followersLabel: formatFollowers(followers),
    bio: typeof bio === 'string' && bio.trim() ? bio.trim() : null,
    href: inApp ?? kimitoPersonHref(handle),
    clickable: !!(inApp ?? kimitoPersonHref(handle)),
    kimitoHref: kimito ?? kimitoPersonHref(handle),
    createPage: !!isSelf && !kimito,
    demoBadge: demo ? DEMO_BADGE : null,
  };
  card.ariaLabel = card.name ? `${card.demoBadge ?? ''}${card.name}（${card.handleLabel ?? '@ID なし'}）のプロフィールを開く` : null;
  card.missing = ['iconUrl', 'name', 'handleLabel', 'href'].filter((k) => card[k] == null);
  if (demo && !isDemoUsername(handle)) card.missing.push('demoPerson');
  return card;
}

/** 公開ページがあるかを聞く口（kimito.link。GET ?u=a,b,c → { pages: { a: true, b: false } }。名前は小文字・50人まで・CORS は *）。 */
export const KIMITO_PAGE_LOOKUP_URL = `${KIMITO_LINK_ORIGIN}/api/public-page/exists`;

/**
 * kimito.link の公開ページがあるかをまとめて聞く（一覧なら出す人の名前で1回だけ呼ぶ）。答え: Map<小文字の名前, boolean>。
 * 聞けなかった名前は Map に入らない（＝分からない。personCard には hasKimitoPage: false として渡し、アプリの中のプロフィールへ）。
 * ★X は呼ばない（kimito.link 側は Clerk の登録と公開設定だけを見る）。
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
