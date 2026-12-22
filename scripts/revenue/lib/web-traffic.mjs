/**
 * web-traffic.mjs — 「来てもらう」段を週1の成績表に載せる(2026-12-22)。
 *
 * ★なぜ: 売上の成績表は払う段しか見ておらず、集客の数は Windsor(お試しで切れる)と人の目にしか無かった。
 * 無料で続けられる2つの口から直接読む。
 *   1. Cloudflare の GraphQL Analytics(無料プラン)… サイトごとの、日本・ブラウザ・HTML 200 の表示回数(7日)。
 *      ボットは User-Agent で分かる分だけ外す(完全ではない)。無料プランは参照元(どこから来たか)を読めない。
 *      鍵: CLOUDFLARE_ANALYTICS_TOKEN(Zone > Analytics > Read だけの読み取り専用)。
 *   2. Google Search Console API(無料)… 台帳の gscProperty ごとのクリック・表示と、表示の多いページ。
 *      鍵: Play と同じサービスアカウント(GOOGLE_PLAY_SA_JSON_PATH 等)を Search Console の各プロパティに
 *      「制限付き」ユーザーとして足したもの。足していないプロパティは「権限なし」として数えずに残す。
 * どちらも鍵が無ければ { ok:false, notConfigured:true } を返し、成績表は「未設定」と1行出すだけにする。
 */
import { getAccessToken, loadServiceAccount } from '../../../templates/scripts/lib/play-api.mjs';

export const GSC_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';

const BOT_UA = ['%bot%', '%Bot%', '%spider%', '%crawl%', '%Headless%', '%python%', '%curl%', '%Go-http%'];

/** Cloudflare GraphQL の問い合わせ文(1ゾーン分)。日本・ブラウザ・HTML 200 だけを数える。 */
export function cloudflareQuery() {
  const notBot = BOT_UA.map((p) => `{userAgent_notlike:"${p}"}`).join(',');
  const f = `datetime_geq:$s,datetime_lt:$e,edgeResponseContentTypeName:"html",edgeResponseStatus:200,clientCountryName:"JP",AND:[${notBot},{userAgent_like:"Mozilla%"}]`;
  return `query($z:String!,$s:Time!,$e:Time!){viewer{zones(filter:{zoneTag:$z}){
    hosts: httpRequestsAdaptiveGroups(limit:20, orderBy:[count_DESC], filter:{${f}}){count dimensions{clientRequestHTTPHost}}
    paths: httpRequestsAdaptiveGroups(limit:5, orderBy:[count_DESC], filter:{${f}}){count dimensions{clientRequestHTTPHost clientRequestPath}}
  }}}`;
}

/**
 * ゾーンごとの GraphQL の答えを、サイト(ホスト)ごとの表示回数にまとめる。www. は外して同じサイトにする。
 * @param {Array<{ zone: string, data: any }>} answers
 * @returns {{ byHost: Record<string, number>, topPaths: Array<{ url: string, views: number }> }}
 */
export function summarizeCloudflare(answers) {
  const byHost = {};
  const topPaths = [];
  for (const { data } of answers) {
    const z = data?.viewer?.zones?.[0];
    if (!z) continue;
    for (const g of z.hosts ?? []) {
      const host = String(g.dimensions.clientRequestHTTPHost).replace(/^www\./, '');
      byHost[host] = (byHost[host] ?? 0) + g.count;
    }
    for (const g of z.paths ?? []) {
      topPaths.push({ url: `${String(g.dimensions.clientRequestHTTPHost).replace(/^www\./, '')}${g.dimensions.clientRequestPath}`, views: g.count });
    }
  }
  topPaths.sort((a, b) => b.views - a.views);
  return { byHost, topPaths: topPaths.slice(0, 10) };
}

async function cfRequest(token, path, init = {}) {
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Cloudflare ${path} -> ${res.status} ${JSON.stringify(json.errors ?? json).slice(0, 200)}`);
  return json;
}

/**
 * @param {string|undefined} token
 * @param {{ days?: number, now?: Date }} [opts]
 */
export async function collectCloudflareViews(token, opts = {}) {
  if (!token) return { ok: false, notConfigured: true, error: 'CLOUDFLARE_ANALYTICS_TOKEN 未設定' };
  try {
    const days = Math.min(opts.days ?? 7, 7); // 無料プランの細かい集計は直近7日まで
    const end = opts.now ?? new Date();
    const start = new Date(end.getTime() - days * 86400_000);
    const zones = (await cfRequest(token, '/zones?per_page=50')).result ?? [];
    const answers = [];
    const failed = [];
    for (const zone of zones) {
      const r = await cfRequest(token, '/graphql', {
        method: 'POST',
        body: JSON.stringify({ query: cloudflareQuery(), variables: { z: zone.id, s: start.toISOString(), e: end.toISOString() } }),
      });
      if (r.errors?.length) failed.push(zone.name);
      else answers.push({ zone: zone.name, data: r.data });
    }
    return { ok: true, days, zones: zones.length, failedZones: failed, ...summarizeCloudflare(answers) };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}

/**
 * Search Console の行(dimensions: ['page'])を、プロパティの合計と表示の多いページにまとめる。
 * @param {Array<{ keys: string[], clicks: number, impressions: number, position: number }>} rows
 */
export function summarizeGscRows(rows) {
  const clicks = rows.reduce((s, r) => s + (r.clicks ?? 0), 0);
  const impressions = rows.reduce((s, r) => s + (r.impressions ?? 0), 0);
  const topPages = [...rows]
    .sort((a, b) => b.impressions - a.impressions)
    .slice(0, 5)
    .map((r) => ({ page: r.keys[0], clicks: r.clicks, impressions: r.impressions, position: Math.round(r.position * 10) / 10 }));
  return { clicks, impressions, topPages };
}

/**
 * @param {string[]} properties 台帳の gscProperty(重複可)
 * @param {{ days?: number, now?: Date, sa?: object }} [opts]
 */
export async function collectSearchConsole(properties, opts = {}) {
  let sa = opts.sa;
  if (!sa) {
    try {
      sa = loadServiceAccount();
    } catch {
      return { ok: false, notConfigured: true, error: 'サービスアカウント(GOOGLE_PLAY_SA_JSON_PATH 等)未設定' };
    }
  }
  try {
    const token = await getAccessToken(sa, GSC_SCOPE);
    const days = opts.days ?? 28;
    const end = new Date((opts.now ?? new Date()).getTime() - 3 * 86400_000); // Search Console は2〜3日遅れ
    const start = new Date(end.getTime() - (days - 1) * 86400_000);
    const ymd = (d) => d.toISOString().slice(0, 10);
    const byProperty = {};
    const noAccess = [];
    for (const prop of [...new Set(properties.filter(Boolean))]) {
      const res = await fetch(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(prop)}/searchAnalytics/query`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ startDate: ymd(start), endDate: ymd(end), dimensions: ['page'], rowLimit: 250 }),
      });
      if (res.status === 403 || res.status === 404) { noAccess.push(prop); continue; }
      if (!res.ok) throw new Error(`Search Console ${prop} -> ${res.status}`);
      byProperty[prop] = summarizeGscRows((await res.json()).rows ?? []);
    }
    return {
      ok: Object.keys(byProperty).length > 0,
      days,
      byProperty,
      noAccess,
      serviceAccount: sa.client_email,
      ...(Object.keys(byProperty).length ? {} : { error: `どのプロパティも読めない(サービスアカウント ${sa.client_email} を Search Console の各プロパティに制限付きユーザーで足す)` }),
    };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}
