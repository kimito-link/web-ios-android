#!/usr/bin/env node
// 役割: 成長の段の台帳(templates/scripts/lib/growth-funnel.json)に、全サービスの「来る→使い始める→払う→続ける→勧める」を
//   どこで数えるか(または、まだ測れていないこと)が書いてあるかを確かめ、測れていない段の数を正直に出す。
// なぜ要るか: 2026-12-06 りんく「100年後安心できる設計でCVR LTV CPA最大化」。数えていない段は改善できない。
//   新しいサービスを足したときに台帳から漏れると、成績表から黙って消える → 漏れを赤にする。決まり: docs/ai-rules/07_GROWTH_METRICS.md §7
// 使い方:
//   node templates/scripts/check-growth-funnel.mjs                 # 台帳の点検（app-links.json の全サービスが載っているかも見る）
//   node templates/scripts/check-growth-funnel.mjs --stripe <products.json>  # Stripe の商品一覧(GET /v1/products の data)を振り分け、どこにも当たらない商品を出す
//   node templates/scripts/check-growth-funnel.mjs --selftest     # 毒を入れた台帳で赤になるか
// 終了コード: 0 = 台帳に抜けなし / 1 = 抜け・矛盾がある / 2 = 台帳が読めない（測れない）
// ★判定しないこと: 段の数が良いか悪いか（それは成績表 scripts/revenue の仕事）。measured と書いた段で実際に数が取れているか
//   （鍵の有無は npm run revenue:check が見る）。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT } from './lib/instrument-core.mjs';
import { STAGE_LABEL, resolveStripeProduct, validateGrowthRegistry } from './lib/growth-funnel.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REGISTRY = path.join(HERE, 'lib', 'growth-funnel.json');
const APP_LINKS = path.join(HERE, 'lib', 'app-links.json');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function selftest() {
  const base = () => ({
    sources: ['gsc', 'stripe', 'app-event', 'partner-ref', 'none'],
    services: [{
      id: 'a',
      gscProperty: 'sc-domain:a.example',
      stripe: { apps: ['a'] },
      funnel: {
        acquire: { source: 'gsc', status: 'measured' },
        activate: { source: 'app-event', status: 'unmeasured' },
        convert: { source: 'stripe', status: 'measured' },
        retain: { source: 'stripe', status: 'measured' },
        refer: { source: 'partner-ref', status: 'unmeasured' },
      },
    }],
  });
  const errs = (reg, opts) => validateGrowthRegistry(reg, opts).errors.length;
  const cases = [
    { name: '正しい台帳は抜けなし', fn: () => errs(base()) === 0 },
    { name: 'app-links のサービスが台帳に無いと赤', fn: () => errs(base(), { appLinkIds: ['a', 'b'] }) === 1 },
    { name: '段が書かれていないと赤', fn: () => { const r = base(); delete r.services[0].funnel.refer; return errs(r) === 1; } },
    { name: 'measured なのに source が none だと赤', fn: () => { const r = base(); r.services[0].funnel.activate = { source: 'none', status: 'measured' }; return errs(r) === 1; } },
    { name: 'Stripe で数えるのに商品が無いと赤', fn: () => { const r = base(); delete r.services[0].stripe; return errs(r) >= 1; } },
    { name: '同じ Stripe の鍵が2サービスに当たると赤', fn: () => { const r = base(); r.services.push({ id: 'b', outOfFunnel: true, stripe: { apps: ['a'] } }); return errs(r) === 1; } },
    { name: 'metadata.product_id が最優先', fn: () => resolveStripeProduct(base(), { id: 'prod_X', metadata: { product_id: 'zz', app: 'a' } }).id === 'zz' },
    { name: 'metadata.app で振り分ける', fn: () => resolveStripeProduct(base(), { id: 'prod_X', metadata: { app: 'a' } }).id === 'a' },
    { name: '当たらない商品は null', fn: () => resolveStripeProduct(base(), { id: 'prod_X', metadata: {} }).id === null },
  ];
  const fails = cases.filter((c) => { try { return !c.fn(); } catch { return true; } }).map((c) => c.name);
  if (fails.length) {
    console.error(`[check-growth-funnel] selftest 失敗:\n  ${fails.join('\n  ')}`);
    return EXIT.FAIL;
  }
  console.log(`[check-growth-funnel] selftest OK (${cases.length}/${cases.length})`);
  return EXIT.PASS;
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--selftest')) return selftest();

  let registry;
  let appLinkIds = [];
  try {
    registry = readJson(REGISTRY);
    appLinkIds = (readJson(APP_LINKS).services ?? []).map((s) => s.id);
  } catch (e) {
    console.error(`[check-growth-funnel] 台帳が読めない: ${e.message}`);
    return EXIT.INCONCLUSIVE;
  }

  const stripeIdx = argv.indexOf('--stripe');
  if (stripeIdx >= 0) {
    let products;
    try {
      const raw = readJson(argv[stripeIdx + 1]);
      products = Array.isArray(raw) ? raw : raw.data;
    } catch (e) {
      console.error(`[check-growth-funnel] 商品一覧が読めない: ${e.message}`);
      return EXIT.INCONCLUSIVE;
    }
    const miss = products.filter((p) => p.active !== false && !resolveStripeProduct(registry, p).id);
    for (const p of products) {
      const r = resolveStripeProduct(registry, p);
      console.log(`${r.id ? '✓' : '✗'} ${p.id} → ${r.id ?? '未割当'}${r.by ? `（${r.by}）` : ''}`);
    }
    console.log(`evidence: 商品 ${products.length} 件中、未割当 ${miss.length} 件`);
    if (miss.length) console.log('直し方: Stripe の商品に metadata.app を入れる（MCP の stripe_api_write）か、growth-funnel.json の stripe.productIds に足す');
    return miss.length ? EXIT.FAIL : EXIT.PASS;
  }

  const { errors, coverage } = validateGrowthRegistry(registry, { appLinkIds });
  const total = coverage.reduce((a, r) => ({ m: a.m + r.measured, u: a.u + r.unmeasured }), { m: 0, u: 0 });
  for (const r of coverage) {
    const miss = r.unmeasuredStages.map((s) => STAGE_LABEL[s]).join('・') || 'なし';
    console.log(`${r.id}: 数える場所あり ${r.measured} / まだ測れていない ${r.unmeasured}（${miss}）`);
  }
  console.log(`evidence: サービス ${coverage.length} 件・段 ${total.m + total.u} 件のうち、まだ測れていない段 ${total.u} 件（台帳 ${path.relative(process.cwd(), REGISTRY)}）`);
  if (errors.length) {
    console.error(`[check-growth-funnel] 台帳の抜け・矛盾 ${errors.length} 件:\n  ${errors.join('\n  ')}`);
    return EXIT.FAIL;
  }
  return EXIT.PASS;
}

process.exitCode = main();
