// collectStripeRevenue を偽の Stripe 応答で最後まで通す試験。
// ★2026-12-06: 振り分けの作り替え(PR #395)で toRegistryId の定義だけが消え、実物の鍵で走らせて初めて
// 「toRegistryId is not defined」で全体が失敗した。collectStripeRevenue は例外を ok:false に包むので、
// mapStripeProducts だけの試験では気づけない。本体を通しで走らせて ok:true になることを確かめる。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectStripeRevenue } from './stripe-revenue.mjs';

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
    expect(r.reconcile).toEqual({ stripeNet: 450, refunds: 0, fees: 50 });
  });
});
