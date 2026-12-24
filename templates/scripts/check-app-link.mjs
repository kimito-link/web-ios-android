#!/usr/bin/env node
// 役割: アプリがある Web サービスに、アプリ(App Store・Google Play)への導線があるかを見る。
// なぜ要るか: りんくの指示(2026-11-22「web系のもので、アプリがあるものは必ずアプリへの導線を入れて欲しい」)。
//   ストアに出ているアプリ12件のうち、Web のトップに自分のアプリへのリンクがあったのは3件だけだった(2026-11-22 本番で実測)。
//   ルール本文: docs/ai-rules/15_APP_LINK_FROM_WEB.md
// 使い方:
//   node scripts/check-app-link.mjs              # このリポ(app.config.json の stores)の Web のソースに導線があるか(lint CHECK 37 と同じ判定)
//   node scripts/check-app-link.mjs --offline    # ストアに公開中かを調べない(分からない扱い=無ければ warn)
//   node templates/scripts/check-app-link.mjs --registry [--json out.json]
//                                                # lib/app-links.json の全サービスの本番ページを開いて見る(週1の app-link-watch.yml)
// 終了コード: 0 = ok / warn / skip、1 = fail(公開中のアプリへの導線が無い)、2 = 一覧が読めない
// ★本番ページは JavaScript で描く画面が多いので、Playwright があればブラウザで描いてから見る(無ければ HTML をそのまま見る)。

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkAppLinks, checkSwitchReadiness, extractStoreLinks, findAppLinksInSources, judgeCoverOnLoad, storeIdsFromConfig } from './lib/app-link-check.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REGISTRY_PATH = path.join(__dirname, 'lib', 'app-links.json');

const WEB_EXT = new Set(['.html', '.htm', '.astro', '.tsx', '.jsx', '.ts', '.js', '.mjs', '.vue', '.svelte', '.ejs', '.njk', '.hbs', '.php']);
const PAGE_EXT = new Set(['.html', '.htm', '.astro', '.tsx', '.jsx', '.vue', '.svelte', '.ejs', '.njk', '.hbs', '.php']);
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.next', '.nuxt', '.vercel', '.wrangler', '.turbo', '.cache', 'dist', 'build', 'out', 'coverage',
  'android', 'ios', 'Pods', 'DerivedData', 'test', 'tests', '__tests__', 'fixtures', 'e2e', 'docs', '_docs', '.claude', '.agent',
  'templates', 'store-assets', 'scripts',
]);
const isTestFile = (name) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(name);

/** リポの中の Web のソースを集める(テスト・ネイティブ・書き出し先は除く)。 */
export function collectWebSources(root, { maxBytes = 2_000_000 } = {}) {
  const files = [];
  let hasPage = false;
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(path.join(dir, e.name));
        continue;
      }
      const ext = path.extname(e.name).toLowerCase();
      if (!WEB_EXT.has(ext) || isTestFile(e.name) || e.name.endsWith('.d.ts')) continue;
      const full = path.join(dir, e.name);
      let text;
      try {
        if (fs.statSync(full).size > maxBytes) continue;
        text = fs.readFileSync(full, 'utf8');
      } catch { continue; }
      if (PAGE_EXT.has(ext)) hasPage = true;
      files.push({ path: path.relative(root, full).split(path.sep).join('/'), text });
    }
  };
  walk(root);
  return { files, hasPage };
}

/** そのストアで公開中か(true / false / null=分からない)。Play は「無いアプリ」の返事と比べて、ネットの不調と見分ける。 */
export async function lookupLive({ ascAppId, playPackageName }, { offline = false } = {}) {
  if (offline) return { ios: ascAppId ? null : undefined, play: playPackageName ? null : undefined };
  const t = () => AbortSignal.timeout(15000);
  let ios;
  if (ascAppId) {
    try {
      const r = await fetch(`https://itunes.apple.com/lookup?id=${ascAppId}&country=jp`, { signal: t() });
      ios = r.ok ? (await r.json()).resultCount > 0 : null;
    } catch { ios = null; }
  }
  let play;
  if (playPackageName) {
    try {
      const st = async (id) => (await fetch(`https://play.google.com/store/apps/details?id=${encodeURIComponent(id)}&hl=ja`, { redirect: 'follow', signal: t() })).status;
      const [mine, control] = await Promise.all([st(playPackageName), st('com.kimito.link.notexist999')]);
      play = control === 404 ? mine === 200 : null;
    } catch { play = null; }
  }
  return { ios, play };
}

/** lint-pre-submission の CHECK 37 と CLI の既定モード。 */
export async function appLinkReport(root, { offline = false, configPath } = {}) {
  let config = null;
  const cfgFile = configPath ?? path.join(root, 'app.config.json');
  try { config = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch { /* 無くてもよい */ }
  const app = storeIdsFromConfig(config);
  const label = config?.identity?.displayName && !/^<.*>$/.test(config.identity.displayName) ? config.identity.displayName : 'このリポ';
  if (!app.ascAppId && !app.playPackageName) return checkAppLinks({ label, app, found: { ios: false, play: false } });
  const { files, hasPage } = collectWebSources(root);
  const where = findAppLinksInSources(files, app);
  const live = await lookupLive(app, { offline });
  const r = checkAppLinks({
    label,
    app,
    live,
    hasWeb: hasPage,
    found: { ios: !!where.ios, play: !!where.play, banner: app.ascAppId ? !!where.banner : undefined, tagged: where.untagged.length === 0, forced: !!where.forced },
  });
  return { ...r, where };
}

/** ページの中で走らせる: 画面に固定された要素のうち、見えている面積が大きいものを集める。 */
const COVER_PROBE = () => {
  const vw = innerWidth, vh = innerHeight, out = [];
  for (const el of document.querySelectorAll('body *')) {
    const cs = getComputedStyle(el);
    if (cs.position !== 'fixed' && !(el.tagName === 'DIALOG' && el.open)) continue;
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
    const r = el.getBoundingClientRect();
    const w = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0)), h = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
    if (w * h < vw * vh * 0.1) continue;
    const dialog = (el.tagName === 'DIALOG' && el.open) || /^(dialog|alertdialog)$/.test(el.getAttribute('role') || '') || el.getAttribute('aria-modal') === 'true'
      || !!el.querySelector('dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true]');
    const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
    const app = !!el.querySelector('a[href*="apps.apple.com"],a[href*="play.google.com"]') || (/アプリ/.test(text) && text.length < 400);
    out.push({ area: w * h, dialog, app, text });
  }
  return { viewportArea: vw * vh, items: out };
};

/** 本番ページの HTML を取る。Playwright があれば描いてから。 */
async function makeRenderer() {
  let chromium = null, devices = {};
  try { ({ chromium, devices } = await import('playwright')); } catch {
    // ESM の import は NODE_PATH を見ない。CommonJS の探し方(NODE_PATH・全体に入れたもの)でもう一度探す
    try { ({ chromium, devices } = createRequire(import.meta.url)('playwright')); } catch { /* 無ければ素の HTML */ }
  }
  if (!chromium) {
    return {
      kind: 'fetch',
      get: async (url) => (await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30000), headers: { 'user-agent': 'Mozilla/5.0 app-link-check' } })).text(),
      close: async () => {},
    };
  }
  const browser = await chromium.launch();
  const ctx = await browser.newContext();
  const mobile = await browser.newContext({ ...(devices?.['iPhone 13'] ?? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }) });
  return {
    kind: 'playwright',
    get: async (url) => {
      const page = await ctx.newPage();
      try {
        await page.goto(url, { waitUntil: 'load', timeout: 45000 });
        await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
        return await page.content();
      } finally { await page.close(); }
    },
    // スマホの画面で開き、2秒待った時点で窓やアプリの案内が画面をふさいでいないかを測る(15番 §2 の8)
    cover: async (url) => {
      const page = await mobile.newPage();
      try {
        await page.goto(url, { waitUntil: 'load', timeout: 45000 });
        await page.waitForTimeout(2000);
        return await page.evaluate(COVER_PROBE);
      } finally { await page.close(); }
    },
    close: () => browser.close(),
  };
}

export async function registryReport({ registry, offline = false, getHtml, getWellKnown, getCover }) {
  const results = [];
  const bannerOf = {};
  for (const s of registry.services ?? []) {
    const app = { ascAppId: s.ascAppId ?? null, playPackageName: s.playPackageName ?? null };
    const live = await lookupLive(app, { offline });
    for (const url of s.web ?? []) {
      let html = '';
      let error;
      try { html = await getHtml(url); } catch (e) { error = e.message; }
      if (error) {
        results.push({ service: s.id, url, repo: s.repo, status: 'warn', detail: `${s.name} ${url}: ページを開けなかった(${error.slice(0, 120)})`, missing: [] });
        continue;
      }
      const f = extractStoreLinks(html);
      bannerOf[url] = (String(html).match(/name=["']apple-itunes-app["'][^>]*content=["']([^"']+)["']/) || String(html).match(/content=["']([^"']*app-id=[^"']+)["'][^>]*name=["']apple-itunes-app["']/) || [])[1] ?? null;
      const r = checkAppLinks({
        label: `${s.name} ${url}`,
        app,
        live,
        found: {
          ios: !!app.ascAppId && f.iosIds.includes(app.ascAppId),
          play: !!app.playPackageName && f.playPackages.includes(app.playPackageName),
          banner: app.ascAppId ? f.bannerIds.includes(app.ascAppId) : undefined,
          tagged: !f.untagged.some((u) => (app.ascAppId && u.includes(app.ascAppId)) || (app.playPackageName && u.includes(app.playPackageName))),
          forced: f.forcedRedirect,
        },
      });
      results.push({ service: s.id, url, repo: s.repo, ...r });
      if (getCover) {
        const probe = await getCover(url).catch(() => null);
        const hit = probe && judgeCoverOnLoad(probe.items, probe.viewportArea);
        if (hit) results.push({ service: s.id, url, repo: s.repo, status: 'fail', name: 'no-cover-on-load', missing: ['no-cover-on-load'],
          detail: `${s.name} ${url}: 開いてすぐ画面の${Math.round(hit.ratio * 100)}%をふさぐ窓がある「${hit.text}」(15番 §2 の8。下から出る小さな案内か上の帯にする)` });
      }
    }
    // Web とアプリを行き来できるか(15番 §2.5)。サービスの最初の Web の住所で .well-known を見る
    if (getWellKnown && s.web?.[0]) {
      const origin = new URL(s.web[0]).origin;
      const [aasa, assetlinks] = await Promise.all([
        getWellKnown(`${origin}/.well-known/apple-app-site-association`),
        getWellKnown(`${origin}/.well-known/assetlinks.json`),
      ]);
      const html0 = bannerOf[s.web[0]] ?? null;
      const gaps = checkSwitchReadiness({ app, aasa, assetlinks, bannerContent: html0 });
      if (gaps.length) results.push({ service: s.id, url: origin, repo: s.repo, status: 'warn', name: 'app-switch', missing: gaps, detail: `${s.name} ${origin}: Web とアプリの行き来 — ${gaps.join('／')}(15番 §2.5)` });
    }
  }
  return results;
}

const MARK = { ok: '✓', warn: '!', fail: '✗', skip: '-' };

async function main() {
  const args = process.argv.slice(2);
  const offline = args.includes('--offline');
  const jsonAt = args.indexOf('--json');
  const jsonOut = jsonAt >= 0 ? args[jsonAt + 1] : null;

  if (args.includes('--registry')) {
    let registry;
    try { registry = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8')); } catch (e) { console.error(`一覧が読めない: ${e.message}`); return 2; }
    const renderer = await makeRenderer();
    let results;
    const getWellKnown = offline ? null : async (u) => {
      try { const r = await fetch(u, { redirect: 'follow', signal: AbortSignal.timeout(15000) }); return { status: r.status, text: await r.text() }; } catch { return { status: 0, text: '' }; }
    };
    try { results = await registryReport({ registry, offline, getHtml: renderer.get, getWellKnown, getCover: renderer.cover }); } finally { await renderer.close(); }
    console.log(`(ページの読み方: ${renderer.kind})`);
    for (const r of results) console.log(`${MARK[r.status]} ${r.detail}${r.status === 'fail' ? `  [直す場所: ${r.repo}]` : ''}`);
    if (jsonOut) fs.writeFileSync(jsonOut, `${JSON.stringify(results, null, 2)}\n`);
    return results.some((r) => r.status === 'fail') ? 1 : 0;
  }

  const r = await appLinkReport(process.env.LINT_ROOT ? path.resolve(process.env.LINT_ROOT) : process.cwd(), { offline });
  console.log(`${MARK[r.status]} アプリへの導線: ${r.detail}`);
  if (r.where) {
    console.log(`  見つかった場所: App Store=${r.where.ios ?? 'なし'} / Google Play=${r.where.play ?? 'なし'} / Safari バナー=${r.where.banner ?? 'なし'}`);
    if (r.where.untagged.length) console.log(`  出所の印が無いファイル: ${r.where.untagged.join(', ')}`);
    if (r.where.forced) console.log(`  開いただけでストアへ飛ばすファイル: ${r.where.forced}`);
  }
  return r.status === 'fail' ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(await main());
