// collectStripeRevenue を偽の Stripe 応答で最後まで通す試験。
// ★2026-12-06: 振り分けの作り替え(PR #395)で toRegistryId の定義だけが消え、実物の鍵で走らせて初めて
// 「toRegistryId is not defined」で全体が失敗した。collectStripeRevenue は例外を ok:false に包むので、
// mapStripeProducts だけの試験では気づけない。本体を通しで走らせて ok:true になることを確かめる。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectStripeRevenue, summarizeBalance } from './stripe-revenue.mjs';

const pages = {
  '/v1/products': [{ id: 'prod_unknown', name: 'まだ台帳に無い商品', metadata: {} }],
  '/v1/checkout/sessions': [{
    id: 'cs_1', status: 'complete', payment_status: 'paid', mode: 'payment', currency: 'jpy', amount_total: 500,
    customer_details: { email: 'buyer@example.com' },
    line_items: { data: [{ amount_total: 500, price: { product: 'prod_unknown' } }] },
  }],
  '/v1/invoices': [],
  '/v1/subscriptions': [],
  '/v1/balance_transactions': [{ net: 450, fee: 50, type: 'charge', amount: 500 }],
};

afterEach(() => vi.unstubAllGlobals());

describe('collectStripeRevenue', () => {
  it('偽の応答で最後まで走り、台帳に無い商品は未割当に入る', async () => {
    vi.stubGlobal('fetch', async (url) => {
      const data = pages[new URL(url).pathname] ?? [];
      return { ok: true, status: 200, text: async () => JSON.stringify({ data, has_more: false }) };
    });
    const r = await collectStripeRevenue('rk_test_dummy', { days: 30 });
    expect(r.error).toBeUndefined();
    expect(r.ok).toBe(true);
    expect(r.unassignedStripe).toEqual([{ productId: 'prod_unknown', name: 'まだ台帳に無い商品', gross: 500 }]);
    expect(r.reconcile).toMatchObject({ stripeNet: 450, salesGross: 500, refunds: 0, fees: 50, payouts: 0 });
  });
});

// ★2026-12-06: 実物の Stripe で突合が毎回ずれていた原因。全種類の net を足していたので、振込・Stripe の月額手数料・
// 税の端数調整まで「売上の入金」に混ざっていた。実物と同じ形の行で、売上だけが突合に入ることを確かめる。
describe('summarizeBalance', () => {
  const rows = [
    { type: 'charge', amount: 1000, fee: 40, net: 960 },
    { type: 'refund', amount: -1000, fee: 0, net: -1000 },
    { type: 'charge', amount: 2000, fee: 80, net: 1920 },
    { type: 'payout', amount: -1880, fee: 0, net: -1880 },
    { type: 'stripe_fee', amount: -7, fee: 1, net: -8 },
    { type: 'adjustment', amount: 1, fee: 0, net: 1 },
    { type: 'transfer', amount: -5, fee: 0, net: -5 },
  ];
  it('売上と返金だけで入金を数え、振込・手数料・調整は別の数にする', () => {
    const b = summarizeBalance(rows);
    expect(b).toMatchObject({ salesGross: 3000, refunds: 1000, fees: 120, stripeNet: 1880, payouts: 1880, platformFees: 7, other: -5 });
    expect(b.otherTypes).toEqual(['transfer']);
    // 売上 − 返金 − 決済手数料 = Stripe の売上入金(以前の式はここが振込ぶん丸ごとずれた)
    expect(b.salesGross - b.refunds - b.fees).toBe(b.stripeNet);
  });
});

describe('collectStripeRevenue の請求の窓', () => {
  it('作られた日が窓の外でも、窓の中で払われた請求(再試行で通った分)は数える', async () => {
    const now = Math.floor(Date.now() / 1000);
    const invoices = [
      { id: 'in_retry', currency: 'jpy', customer_email: 'c@example.com', created: now - 40 * 86400, status_transitions: { paid_at: now - 5 * 86400 }, lines: { data: [{ amount: 300, pricing: { price_details: { product: 'prod_unknown' } } }] } },
      { id: 'in_old', currency: 'jpy', customer_email: 'c@example.com', created: now - 50 * 86400, status_transitions: { paid_at: now - 45 * 86400 }, lines: { data: [{ amount: 700, pricing: { price_details: { product: 'prod_unknown' } } }] } },
    ];
    vi.stubGlobal('fetch', async (url) => {
      const u = new URL(url);
      let data = u.pathname === '/v1/invoices' ? (u.searchParams.get('status') === 'paid' ? invoices : []) : (pages[u.pathname] ?? []);
      if (u.pathname === '/v1/checkout/sessions') data = [];
      return { ok: true, status: 200, text: async () => JSON.stringify({ data, has_more: false }) };
    });
    const r = await collectStripeRevenue('rk_test_dummy', { days: 30 });
    expect(r.ok).toBe(true);
    expect(r.unassignedStripe).toEqual([{ productId: 'prod_unknown', name: 'まだ台帳に無い商品', gross: 300 }]);
  });
});
