// 役割: 「アプリがある Web サービスに、アプリ(App Store・Google Play)への導線があるか」を判定する純関数。
//   使う側: check-app-link.mjs(リポの中を見る・本番のページを見る)と lint-pre-submission の CHECK 37。
// なぜ要るか: りんくの指示(2026-11-22「web系のもので、アプリがあるものは必ずアプリへの導線を入れて欲しい」)。
//   調べたら、ストアに出ているアプリ12件のうち、Web のトップに自分のアプリへのリンクがあったのは3件だけだった。
//   Web に来た人をアプリに送れないと、アプリの入手単価(CPA)が上がり、通知・ホーム画面のアイコンで続く LTV も取りこぼす。
//   ルール本文: docs/ai-rules/15_APP_LINK_FROM_WEB.md
// 見るのは「自分のアプリの App Store / Google Play へのリンクがあるか」「iPhone の Safari 用のバナー(apple-itunes-app)があるか」
//   「ストアへのリンクに出所の印(App Store は ct=、Google Play は referrer=)が付いているか」「ページを開いただけでストアへ飛ばしていないか」まで。
//   後ろ2つは 2026-12-23 りんく「webからアプリをインストールしてもらう導線もニコニコを見習って」「まずはユーザーにとっての使いやすさ」
//   「cvr LTV最大化 cpaの最小化」。ニコ生の視聴ページは Web で見られるまま、操作の並びに小さく「アプリで開く」を置き、
//   リンクに utm を付けて Web 発の入手を数えている(15番 §2.5)。
//   置き場所・文言・見た目の良し悪しは判定しない(金型 templates/web/ と KB _docs/web-to-app-install-best-practices.md)。
// fs・ネットワークに触らない。読み込みと取得は呼び出し側がする。

export const RULE_DOC = 'docs/ai-rules/15_APP_LINK_FROM_WEB.md';
export const TEMPLATE_DIR = 'templates/web/';

const IOS_LINK = /(?:apps|itunes)\.apple\.com\/(?:[a-z]{2}\/)?app\/(?:[^/"'\s<>()\\]*\/)?id(\d{6,12})/g;
const PLAY_LINK = /play\.google\.com\/store\/apps\/details\?(?:[^"'\s<>]*?&(?:amp;)?)?id=([A-Za-z0-9_.]+)/g;
const BANNER_META = /apple-itunes-app[^>]*?app-id=(\d{6,12})/g; // <meta name="apple-itunes-app" content="app-id=...">
const BANNER_NEXT = /itunes\s*:\s*\{[^}]*?appId\s*:\s*['"`](\d{6,12})/g; // Next.js の metadata.itunes.appId

// ストアへのリンク全体(印が付いているかを見るため、URL を引用符・空白まで取る)
const STORE_URL = /https?:\/\/(?:apps|itunes)\.apple\.com\/[^"'\s<>\\]+|https?:\/\/play\.google\.com\/store\/apps\/details\?[^"'\s<>\\]+/g;
// ページを開いただけでストアへ飛ばす書き方(Web を見る邪魔。ニコニコも視聴ページでは飛ばさない)。
//   押したときの location.href = … は普通の導線なので見ない。見るのは自動の転送に使う meta refresh と location.replace だけ。
const FORCED_REDIRECT = /(?:location\.replace\s*\(|http-equiv=["']?refresh["']?[^>]*?url=)[^;\n>]{0,200}?(?:(?:apps|itunes)\.apple\.com|play\.google\.com)/i;

/** ストアの URL に出所の印があるか(App Store は ct=、Google Play は referrer=)。 */
export function isTaggedStoreUrl(url) {
  const u = String(url ?? '').replace(/&amp;/g, '&');
  if (/play\.google\.com/.test(u)) return /[?&]referrer=/.test(u);
  return /[?&]ct=/.test(u);
}

const all = (re, text) => [...String(text ?? '').matchAll(re)].map((m) => m[1]);

/**
 * 出来上がったページ(HTML)から、ストアへのリンクとバナーを拾う。
 * @param {string} html
 * @returns {{ iosIds: string[], playPackages: string[], bannerIds: string[], untagged: string[], forcedRedirect: boolean }}
 */
export function extractStoreLinks(html) {
  const uniq = (a) => [...new Set(a)];
  const t = String(html ?? '');
  const storeUrls = uniq([...t.matchAll(STORE_URL)].map((m) => m[0]).filter((u) => /\/app\/|details\?/.test(u)));
  return {
    iosIds: uniq(all(IOS_LINK, t)),
    playPackages: uniq(all(PLAY_LINK, t)),
    bannerIds: uniq([...all(BANNER_META, t), ...all(BANNER_NEXT, t)]),
    untagged: storeUrls.filter((u) => !isTaggedStoreUrl(u)),
    forcedRedirect: FORCED_REDIRECT.test(t),
  };
}

/**
 * リポのソース(書きかけの JSX・テンプレート文字列を含む)に、自分のアプリへの導線があるかを見る。
 * `https://apps.apple.com/jp/app/id${ASC_ID}` のように組み立てる書き方も拾うため、
 * 「同じファイルにストアのドメインと自分の ID の両方がある」も見つかった扱いにする。
 * @param {{ path: string, text: string }[]} files
 * @param {{ ascAppId?: string|null, playPackageName?: string|null }} app
 * 出所の印は「導線のあるファイルに ct= / referrer= がある」で見る(組み立てる書き方を拾うため)。
 * @returns {{ ios: string|null, play: string|null, banner: string|null, untagged: string[], forced: string|null }}
 *   見つかったファイルのパス(無ければ null)。untagged = 導線はあるが印の無いファイル、forced = 開いただけでストアへ飛ばすファイル
 */
export function findAppLinksInSources(files, { ascAppId, playPackageName }) {
  const out = { ios: null, play: null, banner: null, untagged: [], forced: null };
  for (const { path, text } of files) {
    const t = String(text ?? '');
    const found = extractStoreLinks(t);
    if (ascAppId && !out.ios && (found.iosIds.includes(ascAppId) || (/(?:apps|itunes)\.apple\.com/.test(t) && t.includes(ascAppId)))) out.ios = path;
    if (playPackageName && !out.play && (found.playPackages.includes(playPackageName) || (t.includes('play.google.com') && t.includes(playPackageName)))) out.play = path;
    if (ascAppId && !out.banner && (found.bannerIds.includes(ascAppId) || (/apple-itunes-app|itunes\s*:/.test(t) && t.includes(ascAppId)))) out.banner = path;
    const linksIos = ascAppId && /(?:apps|itunes)\.apple\.com/.test(t) && t.includes(ascAppId);
    const linksPlay = playPackageName && t.includes('play.google.com') && t.includes(playPackageName);
    if ((linksIos && !/[?&]ct=/.test(t)) || (linksPlay && !/referrer=/.test(t))) out.untagged.push(path);
    if (!out.forced && found.forcedRedirect) out.forced = path;
  }
  return out;
}

/** app.config.json の stores から、導線の判定に使う ID を取り出す(プレースホルダ・空は null)。 */
export function storeIdsFromConfig(config) {
  const s = config?.stores ?? {};
  const asc = String(s.ascAppId ?? '').trim();
  const pkg = String(s.playPackageName ?? '').trim();
  return {
    ascAppId: /^\d{6,12}$/.test(asc) ? asc : null,
    playPackageName: /^[A-Za-z][\w]*(\.[A-Za-z_][\w]*)+$/.test(pkg) ? pkg : null,
  };
}

/**
 * 判定。live は「そのストアで公開中か」(true / false / null=分からない)。
 * - 公開中なのに導線が無い → fail
 * - 公開中か分からない(ネットに出られない等)のに導線が無い → warn
 * - まだ公開前 → そのストアは問わない(公開前のリンクは 404 になる)
 * - ページを開いただけでストアへ飛ばす → fail(Web を見る邪魔。使いやすさが先)
 * - iPhone 版が公開中なのに Safari 用のバナーが無い → warn
 * - ストアへのリンクに出所の印(ct= / referrer=)が無い → warn(Web 発の入手が数えられず、CVR・CPA が測れない)
 * @param {{
 *   label?: string,
 *   app: { ascAppId?: string|null, playPackageName?: string|null },
 *   live: { ios?: boolean|null, play?: boolean|null },
 *   found: { ios: boolean, play: boolean, banner?: boolean, tagged?: boolean, forced?: boolean },
 *   hasWeb?: boolean,
 * }} p
 * @returns {{ status: 'ok'|'warn'|'fail'|'skip', name: string, guideline: string, detail: string, missing: string[] }}
 */
export function checkAppLinks({ label = 'このサービス', app, live = {}, found, hasWeb = true }) {
  const base = { name: 'app-link', guideline: 'app-link-from-web', missing: [] };
  const how = `金型 ${TEMPLATE_DIR}(公式バッジ・端末で出し分け・Smart App Banner)で入れる。決まり: ${RULE_DOC}`;
  if (!app?.ascAppId && !app?.playPackageName) return { ...base, status: 'skip', detail: `${label}: アプリの ID が無い(アプリが無い・まだ作っていない)` };
  if (!hasWeb) return { ...base, status: 'skip', detail: `${label}: Web のページが無い(アプリだけのリポ)` };

  const stores = [
    { key: 'ios', has: !!app.ascAppId, live: live.ios, found: found.ios, name: `App Store(id${app.ascAppId})` },
    { key: 'play', has: !!app.playPackageName, live: live.play, found: found.play, name: `Google Play(${app.playPackageName})` },
  ].filter((s) => s.has);

  const fails = stores.filter((s) => s.live === true && !s.found).map((s) => s.name);
  const unknown = stores.filter((s) => (s.live === null || s.live === undefined) && !s.found).map((s) => s.name);
  const notYet = stores.filter((s) => s.live === false && !s.found).map((s) => s.name);
  const bannerMissing = app.ascAppId && live.ios === true && found.banner === false;

  if (found.forced) {
    return { ...base, status: 'fail', missing: ['no-forced-redirect'], detail: `${label}: ページを開いただけでストアへ飛ばしている。Web はそのまま使えるようにし、ストアへは押したときだけ送る(${RULE_DOC} §2.5)` };
  }
  if (fails.length) {
    return { ...base, status: 'fail', missing: fails, detail: `${label}: アプリが公開中なのに Web から ${fails.join('・')} への導線が無い。${how}` };
  }
  if (unknown.length) {
    return { ...base, status: 'warn', missing: unknown, detail: `${label}: ${unknown.join('・')} への導線が見つからない(公開中かは確かめられなかった)。公開中なら入れる。${how}` };
  }
  const okStores = stores.filter((s) => s.found).map((s) => s.name);
  const tail = notYet.length ? `(${notYet.join('・')} は公開前なので、公開したら入れる)` : '';
  if (bannerMissing) {
    return { ...base, status: 'warn', missing: ['apple-itunes-app'], detail: `${label}: ${okStores.join('・') || 'ストア'}への導線はあるが、iPhone の Safari 用バナー <meta name="apple-itunes-app" content="app-id=${app.ascAppId}"> が無い${tail}` };
  }
  if (!okStores.length) return { ...base, status: 'skip', detail: `${label}: どのストアもまだ公開前${tail}` };
  if (found.tagged === false) {
    return { ...base, status: 'warn', missing: ['store-link-tag'], detail: `${label}: ${okStores.join('・')}への導線はあるが、リンクに出所の印(App Store は ct=、Google Play は referrer=utm_…)が無い。Web から何人入れたかが数えられない(${RULE_DOC} §2.5)${tail}` };
  }
  return { ...base, status: 'ok', detail: `${label}: ${okStores.join('・')} への導線あり${tail}` };
}

/**
 * Web とアプリを行き来できるか(15番 §2.5、2026-12-23 ニコ生に倣う)。本番の .well-known と Safari バナーを見て warn だけ返す
 * (直すにはアプリ側の版も要るので赤にしない)。
 * @param {{ app: { ascAppId?: string|null, playPackageName?: string|null },
 *   aasa?: { status: number, text: string }, assetlinks?: { status: number, text: string }, bannerContent?: string|null }} p
 * @returns {string[]} 足りないことの説明(無ければ空)
 */
export function checkSwitchReadiness({ app, aasa, assetlinks, bannerContent }) {
  const out = [];
  const json = (r) => { try { return r && r.status === 200 ? JSON.parse(r.text) : null; } catch { return null; } };
  if (app?.ascAppId && aasa) {
    const j = json(aasa);
    const details = j?.applinks?.details ?? [];
    if (!details.length) out.push(aasa.status === 200 && !j ? 'apple-app-site-association が JSON でない(Web の画面が返っている＝置いていないのと同じ)' : 'apple-app-site-association が無い(共有された URL を押してもアプリが開かない)');
  }
  if (app?.playPackageName && assetlinks) {
    const j = json(assetlinks);
    const pkgs = Array.isArray(j) ? j.map((x) => x?.target?.package_name) : [];
    if (!pkgs.includes(app.playPackageName)) out.push(Array.isArray(j) ? `assetlinks.json に ${app.playPackageName} が無い` : (assetlinks.status === 200 ? 'assetlinks.json が JSON でない(Web の画面が返っている)' : 'assetlinks.json が無い(Android でリンクからアプリが開かない)'));
  }
  if (app?.ascAppId && bannerContent && !/app-argument=/.test(bannerContent)) out.push('Safari のバナーに app-argument が無い(「開く」で見ていた中身に着かない)');
  return out;
}

/**
 * 開いてすぐ、アプリの案内や窓が画面をふさいでいないか(15番 §2 の8)。
 * ニコ動のスマホ Web は動画ページを開くと中央に「アプリを利用する」の窓を出すが、Google は
 * アプリの案内も「中身を隠す窓」として避けるよう言っている(小さな帯を使う)。だから出し方は真似しない。
 * @param {{ area: number, dialog?: boolean, app?: boolean, text?: string }[]} items 開いて少し待った時点で見えている、画面に固定された要素
 *   area = 画面に見えている面積、dialog = <dialog open>・role=dialog・aria-modal、app = 中にストアへのリンクか「アプリ」の文字
 * @param {number} viewportArea 画面の面積
 * @param {number} [limit=0.3] これ以上の割合をふさいだら赤
 * @returns {null | { ratio: number, text: string }} ふさいでいなければ null
 */
export function judgeCoverOnLoad(items, viewportArea, limit = 0.3) {
  if (!(viewportArea > 0)) return null;
  let worst = null;
  for (const it of items ?? []) {
    if (!(it?.dialog || it?.app)) continue; // ヘッダー・アプリの外枠など、窓でもアプリの案内でもない固定要素は見ない
    const ratio = Math.min(1, (it.area ?? 0) / viewportArea);
    if (ratio >= limit && (!worst || ratio > worst.ratio)) worst = { ratio: Math.round(ratio * 100) / 100, text: String(it.text ?? '').slice(0, 60) };
  }
  return worst;
}
