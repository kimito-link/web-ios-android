// 役割: Google Play の「事業者(trader)／非事業者」申告がそろっているかを点検する純関数(check-play-trader.mjs と lint-pre-submission の CHECK 39)。
// なぜ要るか: Google Play は全デベロッパーに 2027/2/1 までの申告を求め、しないとアップデート停止・全世界でのアプリ削除がありうる。
//   事業者のアプリは 2027/3/1 から連絡先(個人アカウントなら電話と住所)が全世界のストアに出て、アプリごとに利用規約の URL を出す。
//   組織アカウント(D-U-N-S あり)や広告・課金ありのアプリは事業者の目安に当たり、うそで非事業者にすると規約違反(DDA 11.4)で
//   アカウント停止もありうる。りんくの指示(2026-12-01、X の告知を受けて)。ルール本文: docs/ai-rules/18_PLAY_TRADER_STATUS.md
// 公式: https://support.google.com/googleplay/android-developer/answer/17594752
// fs に触らない。読み込みと出力は呼び出し側がする。

export const PLAY_TRADER_DEADLINE = '2027-02-01';
export const PLAY_TRADER_DISPLAY_FROM = '2027-03-01';
export const PLAY_TRADER_HELP_URL = 'https://support.google.com/googleplay/android-developer/answer/17594752?hl=ja';
export const PLAY_TRADER_RECORD = 'templates/scripts/lib/play-trader.json';
/** 期限のこの日数前を切ったら、未申告を warn から fail に上げる。 */
export const FAIL_WITHIN_DAYS = 30;

const STATUSES = Object.freeze(['trader', 'non-trader']);
const isPlaceholder = (v) => v == null || String(v).trim() === '' || /^<.*>$/.test(String(v).trim());

function daysBetween(a, b) {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return null;
  return Math.floor((tb - ta) / 86400000);
}

/**
 * アプリのリポ(app.config.json)向け。Google Play に出すアプリなら、利用規約の URL があるか。
 * 事業者のアプリはアプリごとに「利用規約へのリンク」を Play Console で出す(17594752)。無いと申告を終えられない。
 * @param {{ config: object|null }} p
 * @returns {{ status: 'ok'|'fail'|'skip', name: string, guideline: string, detail: string }}
 */
export function checkPlayTraderApp({ config }) {
  const base = { name: 'play-trader', guideline: 'Google Play trader status' };
  const pkg = config?.stores?.playPackageName;
  if (isPlaceholder(pkg)) return { ...base, status: 'skip', detail: 'Google Play に出すアプリではない(stores.playPackageName が空)' };
  const terms = config?.contact?.termsUrl;
  if (isPlaceholder(terms)) {
    return {
      ...base,
      status: 'fail',
      detail: `${pkg}: 利用規約の URL(contact.termsUrl)が無い。Google Play の事業者のアプリはアプリごとに利用規約の URL を出す(${PLAY_TRADER_DEADLINE} 期限・docs/ai-rules/18_PLAY_TRADER_STATUS.md)`,
    };
  }
  if (!/^https:\/\//.test(String(terms))) return { ...base, status: 'fail', detail: `${pkg}: contact.termsUrl が https の URL でない(${terms})` };
  return { ...base, status: 'ok', detail: `${pkg}: 利用規約 ${terms}` };
}

/**
 * このキット(web-ios-android)向け。アカウントの決定(play-trader.json)と app-links.json の全アプリを突き合わせる。
 * @param {{ record: object|null, services: Array<object>, today?: string }} p
 * @returns {{ status: 'ok'|'warn'|'fail', name: string, guideline: string, detail: string, problems: string[], missingTerms: string[], unconfirmed: string[] }}
 */
export function checkPlayTraderRegistry({ record, services, today = new Date().toISOString().slice(0, 10) }) {
  const base = { name: 'play-trader', guideline: 'Google Play trader status' };
  const problems = [];
  const warns = [];
  if (!record) {
    return { ...base, status: 'fail', detail: `${PLAY_TRADER_RECORD} が無い`, problems: ['記録が無い'], missingTerms: [], unconfirmed: [] };
  }
  const status = record.status;
  if (!STATUSES.includes(status)) problems.push(`status は ${STATUSES.join(' / ')} のどちらか(いま: ${status ?? 'なし'})`);
  if (status === 'non-trader') {
    if (record.account?.type === 'organization') {
      problems.push('組織アカウント(D-U-N-S あり)は「法的な地位」で事業者の目安に当たる。非事業者の申告は規約違反(DDA 11.4)の恐れ');
    }
    if (record.distributesInEeaUk !== false) {
      problems.push('非事業者にするなら、全アプリの配信国から EEA・英国を外し distributesInEeaUk: false と書く');
    }
  }
  const playApps = (services ?? []).filter((s) => !isPlaceholder(s.playPackageName));
  const missingTerms = status === 'trader' ? playApps.filter((s) => isPlaceholder(s.termsUrl)).map((s) => s.playPackageName) : [];
  if (missingTerms.length) problems.push(`利用規約の URL(termsUrl)が無いアプリ: ${missingTerms.join(', ')}`);

  const left = daysBetween(today, PLAY_TRADER_DEADLINE);
  const confirmed = record.appsConfirmed ?? {};
  const unconfirmed = status === 'trader' ? playApps.map((s) => s.playPackageName).filter((p) => !confirmed[p]) : [];
  const late = left !== null && left <= FAIL_WITHIN_DAYS;
  const todo = [];
  if (!record.declaredAt) todo.push('アカウントの申告(Play Console「アカウントの詳細 > 自己紹介」)が未了');
  if (unconfirmed.length) todo.push(`アプリごとの確認(「アプリのコンテンツ」)が未了: ${unconfirmed.join(', ')}`);
  if (todo.length) {
    const msg = `${todo.join(' ／ ')}(期限 ${PLAY_TRADER_DEADLINE}・あと ${left} 日)`;
    (late ? problems : warns).push(msg);
  }

  const summary = `${record.account?.name ?? '?'}(${record.account?.type ?? '?'}) = ${status ?? '?'}`;
  if (problems.length) return { ...base, status: 'fail', detail: `${summary}: ${problems.join(' ／ ')}`, problems, missingTerms, unconfirmed };
  if (warns.length) return { ...base, status: 'warn', detail: `${summary}: ${warns.join(' ／ ')}`, problems: warns, missingTerms, unconfirmed };
  return { ...base, status: 'ok', detail: `${summary}・申告 ${record.declaredAt}・${playApps.length} アプリ確認済み`, problems: [], missingTerms, unconfirmed };
}

// 利用規約の URL が「本当に利用規約のページか」を、取ってきた HTML で判定する(純関数・通信しない)。
// なぜ要るか: SPA の受け皿(どのパスでもトップの HTML を返す)だと、無いパス(/tos など)も 200 になり、
//   「200 だから通る」ではトップが出ているだけの URL を Play に出してしまう(2026-12-01 リバースハックで実際に起きた・Issue #253)。
// 判定: 200 でない → fail。存在しないはずのパスと同じ中身で、HTML に「利用規約／terms」の文字も無い → fail(受け皿)。
//   利用規約ページは JS なしでも中身が出る形(事前生成・個別の HTML)にする。審査の人やクローラーが JS を待たない場合に備える。
const TERMS_WORDS = /利用規約|terms of (service|use)|\bterms\b/i;
export function judgeTermsPage({ url, status, body, fallbackBody }) {
  if (status !== 200) return { ok: false, reason: `${url} が ${status}` };
  const sameAsMissing = typeof fallbackBody === 'string' && fallbackBody.length > 0 && body === fallbackBody;
  if (sameAsMissing && !TERMS_WORDS.test(body ?? '')) {
    return { ok: false, reason: `${url} は存在しないパスと同じ画面(SPA の受け皿でトップが出ているだけ)。利用規約のページを直リンクで出す(事前生成か個別の HTML)` };
  }
  return { ok: true, reason: '' };
}
