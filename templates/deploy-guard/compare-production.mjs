#!/usr/bin/env node
/**
 * compare-production.mjs — ★公開する前に「今の本番」と成果物を比べ、元から動いていたものが消える・空になる公開を止める。
 *
 * ■ なぜ要るか（2026-12-05 事故）
 *   worktree から `npm run deploy:site` したら gitignore のデータが無く、本番 kimito-skill.link の
 *   /hub/status/ と /hub/revenue/ が 1.6KB の「未収集」ページで上書きされた。
 *   「スナップショットが無ければ止まる」（#325）は生成側の1か所だけの守りで、古い・空・壊れた中身は通る。
 *   ⟹ 「元から動いていたもの」をリポの一覧（features.json）だけでなく**本番そのもの**から機械が知り、
 *     公開の直前に比べる。一覧に書き忘れた機能も、本番にあれば守られる。
 *
 * ■ 止める条件（exit 1。宣言で1件ずつ通せる）
 *   1. 本番にあるページ（本番の sitemap.xml と、本番ページ内の同じサイトへのリンクから辿れる範囲）が成果物に無い
 *   2. ページの本文の文字数・リンク数・表の行数が大きく減った（既定のしきい値は README・DEFAULTS の根拠を参照）
 *   3. 「未収集」「no data」など空を示す目印が、本番に無いのに新しい方に出た
 *   4. 本番に出ている要素の目印（id・data-testid・サイト内 href）が消えた
 *   本番が読めないページ（302/401/403 など）は「比べられなかった」と明示し、成果物だけの自己検査
 *   （空の目印が出ていない・本文が最低文字数ある）は必ず行う。
 *
 * ■ 通し方（意図した削除・縮小）
 *   --allow "<対象>（理由）"  を1件ずつ。`消してよい: <対象>（理由）` の形でもよい（check-unrequested-removal と同じ作法）。
 *   対象は「ページのパス」（そのページの指摘を全部通す）／「目印」（例 id=old-box、href=/old/、text、未収集）／
 *   「パス 目印」（例 /hub/ id=old-box）のどれか。完全一致で照らす（部分一致で広く通さない）。理由の無い宣言は受け付けない。
 *   設定ファイル（--config、既定 ./deploy-guard.json）の "allow" に同じ形で書いてもよい。
 *
 * ■ ★判定しないこと
 *   ・JS が描く中身（静的 HTML に無いもの）。見た目の崩れ。中身が「正しいか」（量と目印だけを見る）。
 *   ・リンクから辿れず sitemap にも無い本番ページ。
 *
 * ■ 使い方
 *   node templates/deploy-guard/compare-production.mjs --dir site --url https://kimito-skill.link [--json out.json]
 *   node templates/deploy-guard/compare-production.mjs ... --first-deploy   # 本番がまだ無い初回だけ（自己検査は行う）
 *
 * ■ 終了コード
 *   0 = 止める指摘なし / 1 = 止める指摘あり / 2 = ★測れなかった（本番が読めない・設定が壊れている。緑ではない）
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { parseDeclarations } from '../diagnostics/check-unrequested-removal.mjs';

export const EXIT = Object.freeze({ PASS: 0, FAIL: 1, INCONCLUSIVE: 2 });

/**
 * 既定値。★根拠（2026-12-05 実測。kimito-skill.link の本番 42 ページと、main の site/ の git 履歴 767 コミット）:
 *   ・何も変えていない成果物（main の site/ ＋本番の /hub/ 3枚）と本番の差は全 42 ページで 0（指摘 0 件）。
 *   ・履歴で site/**.html を変えた 207 コミットのうち、このしきい値で止まるのは 15 コミット（約 7%）。
 *     中身はすべて作り直し（ナビの JS 共通化・howto の分割・LP の再構成など）で、--allow で1件ずつ宣言して通すべきもの。
 *     本文が半分を超えて減った遷移は 511 件中 6 件、リンク数は 492 件中 23 件、表の行数は 258 件中 2 件。
 *   ・事故の「未収集」ページは本文 1,382 → 148 字（89% 減）・表の行 33 → 0。ratio 0.5 で確実に止まる。
 *   ・小さいページの揺れ（showcase 326 → 98 字など）で止めすぎないよう、減った量の下限（minDrop）を付ける。
 */
export const DEFAULTS = Object.freeze({
  thresholds: {
    text: { ratio: 0.5, minDrop: 200 },
    links: { ratio: 0.5, minDrop: 3 },
    rows: { ratio: 0.5, minDrop: 3 },
  },
  // 空を示す目印（見える文字と <title> だけで探す。大文字小文字は区別しない）。本番に無いのに新しい方に出たら止める。
  // ★「未計測」は本物の /hub/status/ に普通に出る語なので入れない（比べ方は「本番に無いのに出た」なので入れても誤検知はしないが、意味が違う）。
  emptyMarkers: ['未収集', 'まだ収集されていません', 'データがありません', 'no data', 'not collected', 'coming soon'],
  // 本番と比べられないページの自己検査: 本文がこれより短ければ止める（空のページを初めて出すのを防ぐ）
  minTextChars: 80,
  maxPages: 400,
  // リンクからも sitemap からも辿れない本番ページ（例 /hub/）を比べる相手に足す。features.json の smoke のパスも自動で足す。
  pages: [],
  ignore: [],
  allow: [],
});

// ── ページの一覧と、パスの正規化 ───────────────────────────────────────────

/** Cloudflare Pages / Vercel / Netlify と同じ見え方に揃える: /a/index.html → /a、/a/b.html → /a/b、/a/ → /a */
export function normalizePagePath(p) {
  let s = String(p || '/').split('#')[0].split('?')[0];
  try { s = decodeURI(s); } catch { /* そのまま */ }
  if (!s.startsWith('/')) s = `/${s}`;
  s = s.replace(/\/index\.html?$/i, '/').replace(/\.html?$/i, '');
  if (s.length > 1) s = s.replace(/\/+$/, '');
  return s || '/';
}

/** 公開フォルダの中の HTML ファイル → { key, file } */
export function listLocalPages(dir, ignore = []) {
  const out = [];
  const walk = (d) => {
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, ent.name);
      if (ent.isDirectory()) { if (ent.name !== 'node_modules' && ent.name !== '.git') walk(full); continue; }
      if (!/\.html?$/i.test(ent.name)) continue;
      const rel = relative(dir, full).split(sep).join('/');
      const key = normalizePagePath(`/${rel}`);
      if (ignore.some((g) => key === normalizePagePath(g) || key.startsWith(`${normalizePagePath(g)}/`))) continue;
      // 配信される URL（相対リンクを正しく解くため）: a/index.html → /a/、a/b.html → /a/b
      const served = /(^|\/)index\.html?$/i.test(rel) ? `/${rel.replace(/index\.html?$/i, '')}` : `/${rel.replace(/\.html?$/i, '')}`;
      out.push({ key, file: full, served });
    }
  };
  walk(dir);
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * カスタムドメインでだけ Cloudflare が書き換える部分（メールアドレスの難読化）をそろえる。
 * ★2026-12-05 実測: kimito-skill.link の /lp/ 等は、*.pages.dev と成果物はバイト一致、カスタムドメインだけ
 *   mailto: が /cdn-cgi/l/email-protection#… に、アドレスが [email protected] に書き換わり、email-decode.min.js が足される。
 *   公開後の「成果物と本番が一致するか」は、両方をこれに通してから比べる。
 */
export function normalizeEdgeRewrites(html) {
  return String(html || '')
    .replace(/<script\b[^>]*\/cdn-cgi\/scripts\/[^"']+\/email-decode\.min\.js["'][^>]*><\/script>/gi, '')
    .replace(/href\s*=\s*["']\/cdn-cgi\/l\/email-protection[^"']*["']/gi, 'href="mailto:"')
    .replace(/href\s*=\s*["']mailto:[^"']*["']/gi, 'href="mailto:"')
    .replace(/<(span|a)\b[^>]*class=["']__cf_email__["'][^>]*>[\s\S]*?<\/\1>/gi, 'EMAIL')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, 'EMAIL');
}

// ── HTML から量と目印を取る（依存なし・正規表現） ─────────────────────────

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function visibleText(html) {
  return String(html || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @param {string} html
 * @param {string} pageUrl そのページの URL（相対リンクを解くため）
 * @param {string[]} emptyMarkers
 */
export function extractMetrics(html, pageUrl, emptyMarkers = DEFAULTS.emptyMarkers) {
  const src = String(html || '');
  const noScript = src.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|template)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  const text = visibleText(src);
  const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(src) || [])[1] || '';
  const hay = `${title} ${text}`.toLowerCase();
  const origin = new URL(pageUrl).origin;
  const markers = new Set();
  const internal = new Set();
  for (const m of noScript.matchAll(/\sid\s*=\s*["']([^"'\s]+)["']/gi)) markers.add(`id=${m[1]}`);
  for (const m of noScript.matchAll(/\sdata-testid\s*=\s*["']([^"']+)["']/gi)) markers.add(`data-testid=${m[1]}`);
  let links = 0;
  for (const m of noScript.matchAll(/<a\b[^>]*?\shref\s*=\s*["']([^"']*)["']/gi)) {
    links++;
    const raw = m[1].trim();
    if (!raw || raw.startsWith('#') || /^(mailto|tel|javascript|data):/i.test(raw)) continue;
    let u;
    try { u = new URL(raw, pageUrl); } catch { continue; }
    if (u.origin !== origin) continue;
    // ★Cloudflare がカスタムドメインでだけ書き換える /cdn-cgi/（メール難読化など）は成果物に無いので比べない
    if (u.pathname.startsWith('/cdn-cgi/')) continue;
    const key = normalizePagePath(u.pathname);
    internal.add(key);
    markers.add(`href=${key}`);
  }
  return {
    textChars: [...text].length,
    links,
    rows: (noScript.match(/<tr\b/gi) || []).length,
    markers: [...markers].sort(),
    internalLinks: [...internal].sort(),
    emptyHits: emptyMarkers.filter((w) => w && hay.includes(String(w).toLowerCase())),
  };
}

// ── 比べる（純粋な判定） ──────────────────────────────────────────────────

/**
 * 1ページぶんを比べる。
 * @returns {Array<{page:string, kind:string, marker:string, detail:string}>}
 */
export function comparePage(page, prod, next, cfg = DEFAULTS) {
  const out = [];
  const th = { ...DEFAULTS.thresholds, ...(cfg.thresholds || {}) };
  const label = { text: '本文の文字数', links: 'リンク数', rows: '表の行数' };
  const value = { text: 'textChars', links: 'links', rows: 'rows' };
  for (const k of ['text', 'links', 'rows']) {
    const before = prod[value[k]];
    const after = next[value[k]];
    const drop = before - after;
    if (drop >= th[k].minDrop && after < before * (1 - th[k].ratio)) {
      out.push({ page, kind: 'shrink', marker: k, detail: `${label[k]}が ${before} → ${after}（${Math.round((drop / before) * 100)}% 減）` });
    }
  }
  for (const w of next.emptyHits) {
    if (!prod.emptyHits.includes(w)) out.push({ page, kind: 'empty-marker', marker: w, detail: `空を示す「${w}」が新しく出た（本番には無い）` });
  }
  const nextMarkers = new Set(next.markers);
  for (const m of prod.markers) {
    if (!nextMarkers.has(m)) out.push({ page, kind: 'lost-marker', marker: m, detail: `本番にある ${m} が消えた` });
  }
  return out;
}

/** 本番と比べられないページの自己検査（空の目印・最低文字数）。 */
export function selfCheckPage(page, next, cfg = DEFAULTS) {
  const out = [];
  for (const w of next.emptyHits) out.push({ page, kind: 'empty-marker', marker: w, detail: `空を示す「${w}」が出ている（本番と比べられないページ）` });
  const min = cfg.minTextChars ?? DEFAULTS.minTextChars;
  if (next.textChars < min) out.push({ page, kind: 'too-small', marker: 'text', detail: `本文が ${next.textChars} 字しかない（最低 ${min} 字。本番と比べられないページ）` });
  return out;
}

/** `--allow` / 設定の宣言を読む。理由の無いものは errors に入れる。 */
export function parseAllows(list) {
  const allows = [];
  const errors = [];
  for (const raw of list || []) {
    const s = String(raw).trim();
    if (!s) continue;
    const decl = parseDeclarations(s);
    const body = decl.length ? decl[0] : s;
    const m = /^(.*?)\s*(?:[（(](.+)[）)]|[:：]\s*理由\s*[:：]?\s*(.+))\s*$/.exec(body);
    const target = m ? m[1].trim() : '';
    const reason = m ? (m[2] || m[3] || '').replace(/^理由\s*[:：]\s*/, '').trim() : '';
    if (!target || !reason) { errors.push(`理由の無い宣言は受け付けません: ${s}（形: "<対象>（理由）"）`); continue; }
    allows.push({ target, reason });
  }
  return { allows, errors };
}

/** 指摘に、宣言で通すものの印を付ける（完全一致）。 */
export function applyAllows(findings, allows) {
  const norm = (t) => {
    const parts = t.split(/\s+/);
    if (parts[0].startsWith('/')) parts[0] = normalizePagePath(parts[0]);
    if (/^href=/.test(parts[parts.length - 1])) parts[parts.length - 1] = `href=${normalizePagePath(parts[parts.length - 1].slice(5))}`;
    return parts.join(' ');
  };
  const targets = allows.map((a) => ({ ...a, t: norm(a.target) }));
  return findings.map((f) => {
    const keys = [f.page, f.marker, `${f.page} ${f.marker}`];
    const hit = targets.find((a) => keys.includes(a.t));
    return hit ? { ...f, allowed: hit.reason } : f;
  });
}

// ── 本番を読む ─────────────────────────────────────────────────────────

async function defaultFetcher(url) {
  let lastErr;
  for (let i = 0; i < 2; i++) {
    try {
      const res = await fetch(url, { redirect: 'follow', cache: 'no-store', signal: AbortSignal.timeout(20000), headers: { 'user-agent': 'deploy-guard/1.0 (compare-production)' } });
      const type = res.headers.get('content-type') || '';
      const body = await res.text();
      return { status: res.status, url: res.url || url, type, body, redirected: res.redirected };
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

const NON_HTML_EXT = /\.(?:png|jpe?g|gif|webp|svg|ico|css|js|mjs|json|xml|txt|pdf|zip|mp4|webm|mov|woff2?|ttf|map|webmanifest|csv)$/i;

/**
 * 本番のページを集める（sitemap.xml ＋ 本番ページ内のサイト内リンク、HTML だけ、上限つき）。
 * ★ SPA の 200 フォールバック（存在しないパスにトップを返す）はページ扱いしない。
 * ★ 認証などで 2xx 以外（302→ログイン・401・403）になったものは unreadable に入れる。
 */
export async function crawlProduction(baseUrl, seeds, { fetcher = defaultFetcher, maxPages = DEFAULTS.maxPages, emptyMarkers = DEFAULTS.emptyMarkers, concurrency = 6 } = {}) {
  const base = new URL(baseUrl);
  const origin = base.origin;
  const pages = new Map(); // key -> { url, html, metrics }
  const unreadable = new Map(); // key -> reason
  const seen = new Set();
  const queue = [];
  const enqueue = (key) => { if (!seen.has(key) && seen.size < maxPages) { seen.add(key); queue.push(key); } };

  const root = await fetcher(`${origin}/`).catch((e) => ({ status: 0, error: e.message }));
  if (!(root.status >= 200 && root.status < 300)) {
    return { ok: false, reason: `本番のトップ ${origin}/ が読めません（${root.status || root.error}）`, pages, unreadable, sitemap: [] };
  }
  const rootHash = createHash('sha256').update(root.body).digest('hex');

  const sitemap = [];
  const sm = await fetcher(`${origin}/sitemap.xml`).catch(() => null);
  if (sm && sm.status === 200 && /<urlset|<sitemapindex/i.test(sm.body)) {
    for (const m of sm.body.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
      try { const u = new URL(m[1]); if (u.origin === origin) sitemap.push(normalizePagePath(u.pathname)); } catch { /* 無視 */ }
    }
  }
  enqueue('/');
  for (const k of sitemap) enqueue(k);
  for (const k of seeds || []) enqueue(k);

  const worker = async () => {
    while (queue.length) {
      const key = queue.shift();
      const url = `${origin}${key === '/' ? '/' : key}`;
      let r;
      try { r = key === '/' ? { ...root, url: `${origin}/` } : await fetcher(url); } catch (e) { unreadable.set(key, `繋がらない（${e.message}）`); continue; }
      if (r.status === 404 || r.status === 410) continue; // 本番に無い
      if (r.status < 200 || r.status >= 300) { unreadable.set(key, `HTTP ${r.status}`); continue; }
      if (r.type && !/html/i.test(r.type)) continue;
      const finalUrl = new URL(r.url || url);
      if (finalUrl.origin !== origin) { unreadable.set(key, `別のサイトへ転送（${finalUrl.origin}。認証で守られている可能性）`); continue; }
      const finalKey = normalizePagePath(finalUrl.pathname);
      if (finalKey !== '/' && createHash('sha256').update(r.body).digest('hex') === rootHash) continue; // SPA フォールバック
      if (pages.has(finalKey)) continue;
      const metrics = extractMetrics(r.body, finalUrl.href, emptyMarkers);
      pages.set(finalKey, { url: finalUrl.href, metrics });
      for (const l of metrics.internalLinks) if (!NON_HTML_EXT.test(l)) enqueue(l);
    }
  };
  // 取り出しながら増えるので、空になるまで回す
  while (queue.length) await Promise.all(Array.from({ length: concurrency }, worker));
  return { ok: true, pages, unreadable, sitemap };
}

// ── まとめ ──────────────────────────────────────────────────────────────

/**
 * @param {{dir:string, url:string, cfg?:any, allows?:Array, fetcher?:Function, firstDeploy?:boolean}} o
 */
export async function compareWithProduction({ dir, url, cfg = DEFAULTS, allows = [], fetcher, firstDeploy = false, extraSeeds = [] }) {
  const merged = { ...DEFAULTS, ...cfg, thresholds: { ...DEFAULTS.thresholds, ...(cfg.thresholds || {}) } };
  const local = listLocalPages(dir, merged.ignore);
  const origin = new URL(url).origin;
  const localMap = new Map(local.map((p) => [p.key, p]));
  const seeds = [...local.map((p) => p.key), ...[...(merged.pages || []), ...extraSeeds].map(normalizePagePath)];
  const crawl = await crawlProduction(url, seeds, { fetcher, maxPages: merged.maxPages, emptyMarkers: merged.emptyMarkers });

  const findings = [];
  const notCompared = [];
  const nextMetrics = new Map();
  for (const p of local) {
    nextMetrics.set(p.key, extractMetrics(readFileSync(p.file, 'utf8'), `${origin}${p.served}`, merged.emptyMarkers));
  }

  if (!crawl.ok && !firstDeploy) {
    return { exit: EXIT.INCONCLUSIVE, reason: crawl.reason, findings: [], blocking: [], notCompared: [], compared: 0, local: local.length, production: 0 };
  }
  for (const p of local) {
    const prod = crawl.pages.get(p.key);
    const next = nextMetrics.get(p.key);
    if (prod) findings.push(...comparePage(p.key, prod.metrics, next, merged));
    else {
      if (crawl.unreadable.has(p.key)) notCompared.push({ page: p.key, reason: crawl.unreadable.get(p.key) });
      findings.push(...selfCheckPage(p.key, next, merged));
    }
  }
  for (const [key] of crawl.pages) {
    if (!localMap.has(key)) findings.push({ page: key, kind: 'missing-page', marker: key, detail: '本番にあるページが成果物に無い' });
  }
  for (const [key, reason] of crawl.unreadable) {
    if (!localMap.has(key) && !notCompared.some((n) => n.page === key)) notCompared.push({ page: key, reason });
  }
  const judged = applyAllows(findings, allows);
  const blocking = judged.filter((f) => !f.allowed);
  return {
    exit: blocking.length ? EXIT.FAIL : EXIT.PASS,
    reason: crawl.ok ? undefined : `${crawl.reason}（--first-deploy のため自己検査だけ行った）`,
    findings: judged,
    blocking,
    notCompared,
    compared: local.filter((p) => crawl.pages.has(p.key)).length,
    local: local.length,
    production: crawl.pages.size,
  };
}

const KIND_LABEL = { 'missing-page': 'ページが無い', shrink: '大きく減った', 'empty-marker': '空の目印', 'lost-marker': '目印が消えた', 'too-small': '中身が少なすぎる' };

export function formatReport(r) {
  const L = [];
  const tag = '[compare-production]';
  if (r.exit === EXIT.INCONCLUSIVE) {
    L.push(`${tag} 🟡 測れませんでした: ${r.reason}`);
    L.push('  ★本番が読めないまま公開しない（fail-closed）。本番がまだ無い初回だけ --first-deploy を付ける。');
    return L.join('\n');
  }
  L.push(`${tag} 成果物 ${r.local} ページ／本番 ${r.production} ページ／比べた ${r.compared} ページ${r.reason ? `（${r.reason}）` : ''}`);
  if (r.findings.length) {
    L.push('');
    L.push('| 判定 | ページ | 種類 | 中身 |');
    L.push('|---|---|---|---|');
    for (const f of r.findings) L.push(`| ${f.allowed ? `通す（${f.allowed}）` : '止める'} | ${f.page} | ${KIND_LABEL[f.kind] || f.kind} | ${f.detail} |`);
  }
  if (r.notCompared.length) {
    L.push('');
    L.push(`比べられなかったページ ${r.notCompared.length} 件（成果物だけの自己検査は行った）:`);
    for (const n of r.notCompared) L.push(`  - ${n.page}: ${n.reason}`);
  }
  L.push('');
  if (r.exit === EXIT.PASS) L.push(`${tag} ✅ 本番から消える・空になるものはありません`);
  else {
    L.push(`${tag} ❌ 公開を止めます（止める指摘 ${r.blocking.length} 件）。`);
    L.push('  ★本番の中身を失う公開になっていないか確かめる（gitignore のデータが無い worktree から出していないか等）。');
    const b = r.blocking[0];
    L.push(`  意図した削除・縮小なら1件ずつ宣言して通す: --allow "${b.marker === b.page ? b.page : `${b.page} ${b.marker}`}（理由）"`);
  }
  return L.join('\n');
}

/** features.json（リポ直下）の smoke のパス。無ければ空。 */
export function featureSmokePaths(root) {
  const p = join(root, 'features.json');
  if (!existsSync(p)) return [];
  try {
    const reg = JSON.parse(readFileSync(p, 'utf8'));
    return (reg.features || []).flatMap((f) => (Array.isArray(f.smoke) ? f.smoke : []).map((s) => String(s.path || '/')));
  } catch { return []; }
}

export function loadConfig(p) {
  if (!p || !existsSync(p)) return { ...DEFAULTS };
  const raw = JSON.parse(readFileSync(p, 'utf8'));
  return {
    ...DEFAULTS,
    ...raw,
    thresholds: { ...DEFAULTS.thresholds, ...(raw.thresholds || {}) },
    emptyMarkers: [...new Set([...DEFAULTS.emptyMarkers, ...(raw.emptyMarkers || [])])],
  };
}

// ── 実行 ──────────────────────────────────────────────────────────────────

const isMain = Boolean(process.argv[1]) && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const { values } = parseArgs({
    options: {
      dir: { type: 'string' },
      url: { type: 'string' },
      config: { type: 'string' },
      allow: { type: 'string', multiple: true },
      json: { type: 'string' },
      'first-deploy': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
    strict: true,
  });
  if (values.help || !values.dir || !values.url) {
    console.log('使い方: node compare-production.mjs --dir <公開フォルダ> --url <本番URL> [--config deploy-guard.json] [--allow "<対象>（理由）"]... [--json <file|->] [--first-deploy]');
    process.exit(values.help ? 0 : EXIT.INCONCLUSIVE);
  }
  const dir = resolve(values.dir);
  if (!existsSync(dir)) { console.error(`[compare-production] 🟡 公開フォルダがありません: ${dir}`); process.exit(EXIT.INCONCLUSIVE); }
  let cfg;
  try { cfg = loadConfig(resolve(values.config || 'deploy-guard.json')); } catch (e) {
    console.error(`[compare-production] 🟡 設定ファイルが読めません: ${e.message}`); process.exit(EXIT.INCONCLUSIVE);
  }
  const { allows, errors } = parseAllows([...(cfg.allow || []), ...(values.allow || [])]);
  if (errors.length) { for (const e of errors) console.error(`[compare-production] 🟡 ${e}`); process.exit(EXIT.INCONCLUSIVE); }
  const r = await compareWithProduction({ dir, url: values.url, cfg, allows, firstDeploy: !!values['first-deploy'], extraSeeds: featureSmokePaths(process.cwd()) });
  console.log(formatReport(r));
  if (values.json) {
    const json = JSON.stringify({ ...r, generatedAt: new Date().toISOString(), url: values.url, dir }, null, 2);
    if (values.json === '-') console.log(json); else writeFileSync(values.json, json);
  }
  process.exit(r.exit);
}
