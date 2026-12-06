// growth-funnel.test.mjs — 成長の段の台帳の点検・Stripe の振り分け・一番弱い段の選び方を確かめる。
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolveStripeProduct, validateGrowthRegistry, weakestStage } from './growth-funnel.mjs';
import { mapStripeProducts } from '../../../scripts/revenue/lib/stripe-revenue.mjs';

const registry = JSON.parse(readFileSync(new URL('./growth-funnel.json', import.meta.url), 'utf8'));
const appLinks = JSON.parse(readFileSync(new URL('./app-links.json', import.meta.url), 'utf8'));

describe('growth-funnel.json（本物の台帳）', () => {
  it('抜け・矛盾が無く、app-links.json の全サービスが載っている', () => {
    const { errors } = validateGrowthRegistry(registry, { appLinkIds: appLinks.services.map((s) => s.id) });
    expect(errors).toEqual([]);
  });
});

describe('resolveStripeProduct', () => {
  it('metadata.product_id があれば最優先（設計 B-1 の約束を壊さない）', () => {
    expect(resolveStripeProduct(registry, { id: 'prod_A', metadata: { product_id: 'x', app: 'kimitotalk' } }).id).toBe('x');
  });
  it('metadata.app でサービスへ当たる', () => {
    expect(resolveStripeProduct(registry, { id: 'prod_A', metadata: { app: 'kimitotalk' } })).toMatchObject({ id: 'kimitotalk', by: 'metadata.app' });
  });
  it('台帳の productIds で当たる。受託は outOfFunnel', () => {
    const consulting = registry.services.find((s) => s.id === 'consulting');
    const r = resolveStripeProduct(registry, { id: consulting.stripe.productIds[0], metadata: {} });
    expect(r.outOfFunnel).toBe(true);
  });
});

describe('mapStripeProducts', () => {
  it('受託は成績にも未割当にも入らず、当たらない商品だけが未割当になる', () => {
    const consultingId = registry.services.find((s) => s.id === 'consulting').stripe.productIds[0];
    const r = mapStripeProducts(registry, [
      { id: 'prod_A', name: 'a', metadata: { app: 'kimitotalk' } },
      { id: consultingId, name: 'c', metadata: {} },
      { id: 'prod_Z', name: 'z', metadata: {} },
    ]);
    expect(r.mapping.get('prod_A')).toBe('kimitotalk');
    expect(r.outOfFunnel.has(consultingId)).toBe(true);
    expect(r.unassigned.map((u) => u.id)).toEqual(['prod_Z']);
  });
});

describe('weakestStage', () => {
  const svc = registry.services.find((s) => s.id === 'web-health-check');
  it('来てもらう段が0ならそこを選ぶ', () => {
    expect(weakestStage(svc, { acquire: 0, convert: 3 }).stage).toBe('acquire');
  });
  it('測れていない段は「まず数える口を作る」を選ぶ', () => {
    expect(weakestStage(svc, { acquire: 10 }).stage).toBe('activate');
  });
  it('notApplicable の段は飛ばす', () => {
    const mc = registry.services.find((s) => s.id === 'malwarecheck');
    const counts = { acquire: 1, activate: 1, convert: 1, refer: 1 };
    const r = weakestStage({ ...mc, funnel: { ...mc.funnel, activate: { source: 'app-event', status: 'measured' }, refer: { source: 'partner-ref', status: 'measured' } } }, counts);
    expect(r.stage).toBe('none');
  });
});
