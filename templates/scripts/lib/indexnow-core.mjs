// IndexNow（Bing・Yandex・Naver など）へ「更新したページ」を知らせるときの、純粋な判定だけを置く。
// 通信は templates/scripts/indexnow-submit.mjs が行う。仕様の出典: https://www.indexnow.org/documentation
//   - 鍵は 8〜128 文字の英数字とダッシュ
//   - サイトの <keyLocation> に、中身が鍵そのものの .txt を置く（持ち主の証明）
//   - 1回の POST で 10,000 件まで
//   - 200=受付 / 202=受付・鍵の確認待ち / 400=形式 / 403=鍵が違う / 422=別ホストのURL / 429=送りすぎ

export const MAX_URLS_PER_POST = 10_000;
export const ENDPOINT = "https://api.indexnow.org/IndexNow";

/** @param {string} key */
export function isValidKey(key) {
  return typeof key === "string" && /^[A-Za-z0-9-]{8,128}$/.test(key);
}

/**
 * sitemap.xml（urlset）と sitemap index（sitemapindex）の両方から <loc> と <lastmod> を取る。
 * @param {string} xml
 * @returns {{ kind: "urlset" | "index", entries: { loc: string, lastmod: string | null }[] }}
 */
export function parseSitemap(xml) {
  // コメントの中の <url> は拾わない・<loc> の CDATA と実体参照は戻す（2026-12-29 別AIレビュー codex）
  const text = String(xml).replace(/<!--[\s\S]*?-->/g, "");
  const kind = /<sitemapindex[\s>]/i.test(text) ? "index" : /<urlset[\s>]/i.test(text) ? "urlset" : "unknown";
  if (kind === "unknown") return { kind, entries: [] };
  const tag = kind === "index" ? "sitemap" : "url";
  const blocks = text.match(new RegExp(`<${tag}[\\s>][\\s\\S]*?</${tag}>`, "gi")) ?? [];
  const entries = blocks
    .map((b) => ({
      loc: decodeXml(b.match(/<loc>\s*([\s\S]*?)\s*<\/loc>/i)?.[1] ?? ""),
      lastmod: decodeXml(b.match(/<lastmod>\s*([\s\S]*?)\s*<\/lastmod>/i)?.[1] ?? "") || null,
    }))
    .filter((e) => e.loc);
  return { kind, entries };
}

/**
 * robots.txt の「Sitemap: <URL>」を全部取る（大文字小文字は問わない・# 以降は読まない）。
 * サイトは sitemap.xml の外にも sitemap を持つことがある（doin の sitemap-events.xml。web-ios-android#575）。
 * @param {string} text
 * @returns {string[]}
 */
export function sitemapsFromRobots(text) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = line.match(/^sitemap\s*:\s*(\S+)$/i);
    if (m && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

/** <![CDATA[…]]> を外し、XML の実体参照を戻す。 */
export function decodeXml(v) {
  const m = String(v).trim().match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
  if (m) return m[1].trim();
  return String(v)
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&").trim();
}

/**
 * 更新日が直近 days 日以内のページだけ選ぶ。lastmod が無い・読めないページは選ばない
 * （「いつ変わったか分からないもの」を毎週送り続けると、送りすぎ＝429 やスパム扱いの元になる）。
 * @param {{ loc: string, lastmod: string | null }[]} entries
 * @param {{ days: number, now: Date }} opts
 */
export function pickRecent(entries, { days, now }) {
  const since = now.getTime() - days * 24 * 60 * 60 * 1000;
  const seen = new Set();
  const picked = [];
  let noDate = 0;
  for (const e of entries) {
    const t = e.lastmod ? Date.parse(e.lastmod) : NaN;
    if (Number.isNaN(t)) {
      noDate += 1;
      continue;
    }
    if (t >= since && t <= now.getTime() + 24 * 60 * 60 * 1000 && !seen.has(e.loc)) {
      seen.add(e.loc);
      picked.push(e.loc);
    }
  }
  return { picked, noDate };
}

/**
 * 送る中身を作る。base と別のホストの URL は外す（混ぜると 422 で全部はねられる）。
 * @param {{ base: string, key: string, keyLocation?: string, urls: string[] }} p
 */
export function buildPayloads({ base, key, keyLocation, urls }) {
  const host = new URL(base).host;
  const own = urls.filter((u) => {
    try {
      return new URL(u).host === host;
    } catch {
      return false;
    }
  });
  const location = keyLocation ?? `${new URL(base).origin}/${key}.txt`;
  const payloads = [];
  for (let i = 0; i < own.length; i += MAX_URLS_PER_POST) {
    payloads.push({ host, key, keyLocation: location, urlList: own.slice(i, i + MAX_URLS_PER_POST) });
  }
  return { payloads, foreign: urls.length - own.length };
}

/** @param {number} status */
export function interpretStatus(status) {
  switch (status) {
    case 200:
      return { ok: true, message: "受け付けられた" };
    case 202:
      return { ok: true, message: "受け付けられた（鍵の確認はこれから）" };
    case 400:
      return { ok: false, message: "形式が違う（400）" };
    case 403:
      return { ok: false, message: "鍵がサイトの鍵ファイルと合わない（403）" };
    case 422:
      return { ok: false, message: "別ホストのURLが混ざっている／鍵の形式が違う（422）" };
    case 429:
      return { ok: false, message: "送りすぎ（429）。次の回まで待つ" };
    default:
      return { ok: false, message: `想定外の応答（${status}）` };
  }
}

/** 送れなかった URL を残す上限。毎週失敗し続ける URL を、窓の外で送り続けない（#575）。 */
export const PENDING_MAX_AGE_DAYS = 28;

/**
 * 次回へ残す URL。accepted は落とす。pending の since は残し、fresh で初めて残すものは now。
 * since が maxAgeDays より古いものは、fresh に無いときだけ落とす（fresh はまだ窓の中なので残す）。
 * @param {{ pending?: { url: string, since: string }[], fresh?: string[], accepted?: string[], now: Date, maxAgeDays?: number }} p
 * @returns {{ urls: { url: string, since: string }[], dropped: number }}
 */
export function nextPending({ pending = [], fresh = [], accepted = [], now, maxAgeDays = PENDING_MAX_AGE_DAYS }) {
  const ok = new Set(accepted);
  const freshSet = new Set(fresh);
  const maxMs = maxAgeDays * 24 * 60 * 60 * 1000;
  const seen = new Set();
  const urls = [];
  let dropped = 0;
  for (const item of pending) {
    const url = item?.url;
    const since = item?.since;
    if (typeof url !== "string" || !url || seen.has(url)) continue;
    if (ok.has(url)) {
      seen.add(url);
      continue;
    }
    const t = Date.parse(since);
    const tooOld = Number.isNaN(t) || now.getTime() - t > maxMs;
    if (tooOld) {
      if (!freshSet.has(url)) {
        dropped += 1;
        seen.add(url);
      }
      continue;
    }
    seen.add(url);
    urls.push({ url, since: new Date(t).toISOString() });
  }
  const sinceNow = now.toISOString();
  for (const url of fresh) {
    if (typeof url !== "string" || !url || seen.has(url) || ok.has(url)) continue;
    seen.add(url);
    urls.push({ url, since: sinceNow });
  }
  return { urls, dropped };
}
