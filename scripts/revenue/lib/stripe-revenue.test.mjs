// collectStripeRevenue を偽の Stripe 応答で最後まで通す試験。
// ★2026-12-06: 振り分けの作り替え(PR #395)で toRegistryId の定義だけが消え、実物の鍵で走らせて初めて
// 「toRegistryId is not defined」で全体が失敗した。collectStripeRevenue は例外を ok:false に包むので、
// mapStripeProducts だけの試験では気づけない。本体を通しで走らせて ok:true になることを確かめる。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { classifyCheckoutVisitor, collectStripeRevenue, countCheckoutFunnel, splitInvoicePaid, summarizeBalance } from './stripe-revenue.mjs';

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
      { id: 'in_retry', amount_paid: 300, currency: 'jpy', customer_email: 'c@example.com', created: now - 40 * 86400, status_transitions: { paid_at: now - 5 * 86400 }, lines: { data: [{ amount: 300, pricing: { price_details: { product: 'prod_unknown' } } }] } },
      { id: 'in_old', amount_paid: 700, currency: 'jpy', customer_email: 'c@example.com', created: now - 50 * 86400, status_transitions: { paid_at: now - 45 * 86400 }, lines: { data: [{ amount: 700, pricing: { price_details: { product: 'prod_unknown' } } }] } },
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

// ★2026-12-22: 12/21 の週1で受託の月額の税の分だけ突合がずれた。明細の amount は税抜きなので、入金と同じ amount_paid で配る。
describe('splitInvoicePaid', () => {
  it('税を別に取る請求でも、配った合計が amount_paid に一致する', () => {
    const inv = { amount_paid: 1100, lines: { data: [{ amount: 1000, pricing: { price_details: { product: 'prod_a' } } }] } };
    expect(splitInvoicePaid(inv)).toEqual([{ productId: 'prod_a', amount: 1100 }]);
  });
  it('明細が複数でも比で配り、端数を落とさない', () => {
    const inv = { amount_paid: 1001, lines: { data: [
      { amount: 300, pricing: { price_details: { product: 'prod_a' } } },
      { amount: 700, pricing: { price_details: { product: 'prod_b' } } },
    ] } };
    const out = splitInvoicePaid(inv);
    expect(out.reduce((s, l) => s + l.amount, 0)).toBe(1001);
    expect(out.map((l) => l.productId)).toEqual(['prod_a', 'prod_b']);
  });
  it('商品の無い明細は (商品なし) として残す・未払いは空', () => {
    expect(splitInvoicePaid({ amount_paid: 500, lines: { data: [{ amount: 500 }] } })).toEqual([{ productId: '(商品なし)', amount: 500 }]);
    expect(splitInvoicePaid({ amount_paid: 0, lines: { data: [{ amount: 500 }] } })).toEqual([]);
  });
});

// ★2026-12-22: 支払い画面を開いて払わずに閉じた回が直近7週で30回あった。売上だけでは見えない「支払い画面の CVR」を数える。
describe('countCheckoutFunnel', () => {
  const item = (product) => ({ line_items: { data: [{ price: { product } }] } });
  const sessions = [
    { status: 'complete', payment_status: 'paid', customer_details: { email: 'a@example.com' }, ...item('prod_t') },
    { status: 'expired', payment_status: 'unpaid', ...item('prod_t') },
    { status: 'open', payment_status: 'unpaid', ...item('prod_t') },
    { status: 'complete', payment_status: 'paid', customer_details: { email: 'me@example.com' }, ...item('prod_t') },
    { status: 'expired', payment_status: 'unpaid', ...item('prod_x') },
    { status: 'expired', payment_status: 'unpaid', ...item('prod_consult') },
  ];
  it('開いた・払った・期限切れ・開いたままを台帳の id ごとに数え、試し払いと受託を外す', () => {
    const out = countCheckoutFunnel(sessions, (id) => (id === 'prod_t' ? 'tsuioku' : null), {
      isSelf: (e) => e === 'me@example.com',
      outOfFunnel: new Set(['prod_consult']),
    });
    expect(out).toEqual({
      tsuioku: { started: 3, paid: 1, expired: 1, open: 1, test: 0, overseas: 0 },
      'unassigned:prod_x': { started: 1, paid: 0, expired: 1, open: 0, test: 0, overseas: 0 },
    });
  });
});

// ★2026-12-22: 「開いた27回・払った0回」の中身は、試しと海外からの通信が大半だった(実物の Stripe の形で)。
describe('classifyCheckoutVisitor', () => {
  it('metadata や client_reference_id に試しと書いてある回は test', () => {
    expect(classifyCheckoutVisitor({ metadata: { app: 'kimitotalk', kind: 'referral_e2e_test' } })).toBe('test');
    expect(classifyCheckoutVisitor({ metadata: { note: 'PR615 display check, not used' } })).toBe('test');
    expect(classifyCheckoutVisitor({ client_reference_id: 'U00000000000000000000000000000000', metadata: { kind: 'monthly_patrol' } })).toBe('test');
    expect(classifyCheckoutVisitor({ client_reference_id: 'ai-pricing-check' })).toBe('test');
  });
  it('円以外で値段を見せた回は overseas、ほかは domestic', () => {
    expect(classifyCheckoutVisitor({ currency: 'jpy', presentment_details: { presentment_currency: 'usd' }, metadata: { app: 'kimitotalk', plan: 'pro' } })).toBe('overseas');
    expect(classifyCheckoutVisitor({ currency: 'jpy', presentment_details: null, metadata: {} })).toBe('domestic');
    expect(classifyCheckoutVisitor({ currency: 'jpy', metadata: { kind: 'monthly_patrol', addon: 'email_address' } })).toBe('domestic');
  });
  it('試しは開いた回に数えず test に残す', () => {
    const out = countCheckoutFunnel(
      [{ status: 'expired', metadata: { kind: 'e2e_test' }, line_items: { data: [{ price: { product: 'p' } }] } },
       { status: 'expired', currency: 'jpy', presentment_details: { presentment_currency: 'usd' }, line_items: { data: [{ price: { product: 'p' } }] } }],
      () => 'svc',
    );
    expect(out.svc).toEqual({ started: 1, paid: 0, expired: 1, open: 0, test: 1, overseas: 1 });
  });
});
