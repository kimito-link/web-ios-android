/**
 * stripe-revenue.mjs — Stripe REST API を直叩きしてプロダクト単位の売上を集計する。
 *
 * 設計: _docs/DESIGN-revenue-bottleneck-dashboard-2026-09-08.md §B-4, D-3
 * ★依存を増やさない: 公式SDK(`stripe`パッケージ)を新規導入せず、既存の
 * asc-api.mjs/play-api.mjsと同じ「fetch直叩き」の流儀に合わせる。
 * apiVersionは templates/stripe-checkout-email と揃える(2025-08-27以降、
 * Invoice line itemの形が price → pricing.price_details に変わった。設計B-4)。
 *
 * ★1アカウント共有(設計F1)なので、振り分けキーは必ずProduct/Price。
 * webhook誤発火と同じ事故を再現しない(D-3)。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveStripeProduct } from '../../../templates/scripts/lib/growth-funnel.mjs';

const GROWTH_REGISTRY = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'templates', 'scripts', 'lib', 'growth-funnel.json');
const API_BASE = 'https://api.stripe.com/v1';
const API_VERSION = '2025-08-27.basil';

function authHeaders(secretKey) {
  return {
    Authorization: `Bearer ${secretKey}`,
    'Stripe-Version': API_VERSION,
  };
}

async function stripeGet(secretKey, path, params = {}) {
  const url = new URL(`${API_BASE}${path}`);
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    url.searchParams.set(k, String(v));
  }
  const res = await fetch(url, { headers: authHeaders(secretKey) });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`GET ${path} -> ${res.status}: ${text.slice(0, 400)}`);
  }
  return JSON.parse(text);
}

/** ページングしながら全件集める(最大100件/req、has_moreで継続)。 */
async function stripeListAll(secretKey, path, params = {}) {
  const items = [];
  let startingAfter;
  for (let guard = 0; guard < 200; guard++) {
    const page = await stripeGet(secretKey, path, {
      ...params,
      limit: 100,
      starting_after: startingAfter,
    });
    items.push(...(page.data || []));
    if (!page.has_more || (page.data || []).length === 0) break;
    startingAfter = page.data[page.data.length - 1].id;
  }
  return items;
}

/**
 * Stripe の商品 → サービス id の振り分け。
 * ★2026-12-06: 設計 B-1 は「metadata.product_id だけを見る」だったが、実物の商品に product_id は1件も無く
 * (各サービスは metadata.app を入れていた)、全部が未割当になる作りだった。振り分けの正本を成長の台帳
 * (templates/scripts/lib/growth-funnel.json)に移し、product_id → 台帳の productIds → metadata.app の順で見る
 * (resolveStripeProduct)。product_id は従来どおり最優先なので、入れてある商品の振り分けは変わらない。
 * 受託(outOfFunnel)の商品はサービスの成績にも未割当にも入れず、別の箱(outOfFunnel)に数える。
 */
export async function loadStripeProductMapping(secretKey) {
  const products = await stripeListAll(secretKey, '/products', { active: true });
  return mapStripeProducts(loadGrowthRegistry(), products);
}

/** I/O なしの本体(試験用に分けた)。 */
export function mapStripeProducts(registry, products) {
  const mapping = new Map(); // stripeProductId -> serviceId
  const outOfFunnel = new Set(); // 受託など、サービスの成績に入れない商品
  const unassigned = []; // どこにも当たらない商品
  for (const p of products) {
    const r = resolveStripeProduct(registry, p);
    if (r.outOfFunnel) outOfFunnel.add(p.id);
    else if (r.id) mapping.set(p.id, r.id);
    else unassigned.push({ id: p.id, name: p.name });
  }
  return { mapping, outOfFunnel, unassigned, allProducts: products };
}

/**
 * 売上から外す客(持ち主自身の試し払いなど)。メールは公開リポに書かず、環境変数で渡す。
 * REVENUE_EXCLUDE_EMAILS="a@example.com,b@example.com"
 */
export function excludedEmails(env = process.env) {
  return new Set(String(env.REVENUE_EXCLUDE_EMAILS || '').split(',').map((v) => v.trim().toLowerCase()).filter(Boolean));
}

/** 振り分け表から台帳の id を引く(当たらなければ null=未割当)。 */
function toRegistryId(mapping, stripeProductId) {
  return mapping.get(stripeProductId) || null;
}

function loadGrowthRegistry() {
  return JSON.parse(readFileSync(GROWTH_REGISTRY, 'utf8'));
}

/**
 * 買い切り(Payment Link/Checkout)の集計。
 * status=complete && payment_status=paid && mode=payment のセッションを対象に、
 * line_items[].price.product で振り分ける。
 */
async function collectCheckoutSessions(secretKey, sinceUnix) {
  return stripeListAll(secretKey, '/checkout/sessions', {
    created: undefined,
    'created[gte]': sinceUnix,
    'expand[]': 'data.line_items',
  });
}

/**
 * 払われた請求の金額(amount_paid)を明細の商品ごとに分ける。
 * ★2026-12-22: 以前は明細の amount(税抜き)を足していたので、税を別に取る請求(自動税計算)では税の分だけ
 * 入金と合わなくなった(12/21 の週1で受託の月額の税ちょうどの差)。入金と同じ amount_paid を明細の比で配る。
 * 商品の無い明細(手入力の請求)は '(商品なし)' として残す(黙って捨てると突合がずれる)。
 * @param {{ amount_paid?: number, lines?: { data?: Array<{ amount?: number, pricing?: any }> } }} inv
 * @returns {Array<{ productId: string, amount: number }>}
 */
export function splitInvoicePaid(inv) {
  const paid = inv.amount_paid ?? 0;
  const lines = (inv.lines?.data || []).map((l) => ({ productId: l.pricing?.price_details?.product || '(商品なし)', amount: l.amount ?? 0 }));
  if (!paid) return [];
  const base = lines.reduce((sum, l) => sum + Math.max(0, l.amount), 0);
  if (!lines.length || base <= 0) return [{ productId: lines[0]?.productId ?? '(商品なし)', amount: paid }];
  const out = lines.filter((l) => l.amount > 0).map((l) => ({ productId: l.productId, amount: Math.floor((paid * l.amount) / base) }));
  out[0].amount += paid - out.reduce((sum, l) => sum + l.amount, 0); // 端数は最初の明細へ(合計を amount_paid に必ず合わせる)
  return out;
}

/**
 * 支払い画面まで来た人のうち、払った人の割合(支払い画面の CVR)をサービスごとに数える。
 * ★2026-12-22: 12/22 実測で、支払い画面を開いて払わずに閉じた回が直近7週で30回あった。売上だけ見ていると
 * 「客がいない」のか「支払い画面で落ちている」のか分からない。開いた・払った・期限切れ・開いたままを数える。
 * 持ち主の試し払い(REVENUE_EXCLUDE_EMAILS)はメールが分かる回だけ外せる(期限切れの回はメールが無いことが多い)。
 * @param {Array<object>} sessions checkout.session(line_items 展開済み)
 * @param {(stripeProductId: string) => string|null} toService 台帳の id(無ければ null)
 * @param {{ isSelf?: (email: string|undefined) => boolean, outOfFunnel?: Set<string> }} [opts]
 */
/**
 * 支払い画面を開いたのが誰らしいかを、Stripe で読める事実だけで分ける。
 * ★2026-12-22: 「開いた27回・払った0回」の中身を読むと、半分以上が試し(metadata に e2e_test・display check、
 * 偽の LINE 利用者 U000…)と、海外の通信(Stripe が円以外で値段を見せた=日本の外から開いた。AI や自動の確認はクラウドから開くのでここに入る)だった。
 * 'test'=試しと書いてある / 'overseas'=日本の外から開いた(人か機械かは不明) / 'domestic'=国内から(本物のお客さまかは不明)。
 * AI・自動テストが本番の支払い画面を開くときは client_reference_id を ai-… / test-… にする(07_GROWTH_METRICS §7)。
 * @param {any} s checkout.session
 * @returns {'test'|'overseas'|'domestic'}
 */
export function classifyCheckoutVisitor(s) {
  const ref = String(s.client_reference_id ?? '');
  if (/^(ai|test|e2e|check)[-_]/i.test(ref) || /^U0{10,}$/.test(ref)) return 'test';
  const meta = Object.values(s.metadata ?? {}).map(String);
  if (meta.some((v) => /(^|[_\-\s])(test|e2e)($|[_\-\s])|not used|display check/i.test(v) || /^U0{10,}$/.test(v))) return 'test';
  const shown = s.presentment_details?.presentment_currency;
  if (shown && s.currency && shown.toLowerCase() !== s.currency.toLowerCase()) return 'overseas';
  return 'domestic';
}

export function countCheckoutFunnel(sessions, toService, opts = {}) {
  const isSelf = opts.isSelf ?? (() => false);
  const outOfFunnel = opts.outOfFunnel ?? new Set();
  const out = {};
  for (const s of sessions) {
    if (isSelf(s.customer_details?.email ?? s.customer_email)) continue;
    const products = (s.line_items?.data || [])
      .map((it) => (typeof it.price?.product === 'string' ? it.price.product : it.price?.product?.id))
      .filter(Boolean);
    if (products.length && products.every((id) => outOfFunnel.has(id))) continue;
    const service = products.map((id) => toService(id)).find(Boolean) ?? `unassigned:${products[0] ?? 'unknown'}`;
    const row = out[service] ?? (out[service] = { started: 0, paid: 0, expired: 0, open: 0, test: 0, overseas: 0 });
    const who = classifyCheckoutVisitor(s);
    if (who === 'test') { row.test += 1; continue; } // 試しは開いた回に数えない(数だけ残す)
    if (who === 'overseas') row.overseas += 1;
    row.started += 1;
    if (s.status === 'complete' && (s.payment_status === 'paid' || s.payment_status === 'no_payment_required')) row.paid += 1;
    else if (s.status === 'expired') row.expired += 1;
    else row.open += 1;
  }
  return out;
}

/**
 * サブスク(初回＋更新)の集計。paid invoiceを対象に、
 * lines.data[].pricing.price_details.product で振り分ける(2025-03以降のAPI形)。
 */
async function collectPaidInvoices(secretKey, sinceUnix) {
  // ★窓は「払われた日」で切る(2026-12-06)。カードが通らず再試行した請求は、作られた日が窓の外でも
  // 入金(balance_transaction)は窓の中に入る。作られた日で切ると入金側だけに出て突合がずれる。
  // 再試行は最長でおよそ1か月なので、作られた日は60日前まで広げて読み、paid_at で絞る。
  const invoices = await stripeListAll(secretKey, '/invoices', {
    status: 'paid',
    'created[gte]': sinceUnix - 60 * 86400,
  });
  return invoices.filter((inv) => (inv.status_transitions?.paid_at ?? inv.created ?? 0) >= sinceUnix);
}

async function collectActiveSubscriptions(secretKey) {
  return stripeListAll(secretKey, '/subscriptions', { status: 'active' });
}

async function collectBalanceTransactions(secretKey, sinceUnix) {
  return stripeListAll(secretKey, '/balance_transactions', { 'created[gte]': sinceUnix });
}

// 売上の入金として突合に使う種類と、返金の種類。
const SALE_TYPES = new Set(['charge', 'payment']);
const REFUND_TYPES = new Set(['refund', 'payment_refund', 'payment_failure_refund']);

/**
 * balance_transactions を「売上の入金」と「それ以外」に分ける。
 * ★2026-12-06: 以前は全種類の net を足して突合していた。振込(payout)・Stripe の月額や自動税計算の手数料
 * (stripe_fee)・税の端数調整(adjustment)まで混ざり、売上と関係なく毎回「ズレ」になっていた。
 * 突合は売上の入金と返金だけで行い、ほかは別の数として出す(黙って捨てない)。
 * @param {Array<{type?: string, amount?: number, fee?: number, net?: number}>} balanceTx
 */
export function summarizeBalance(balanceTx) {
  const out = { salesGross: 0, stripeNet: 0, refunds: 0, fees: 0, platformFees: 0, payouts: 0, other: 0, otherTypes: [] };
  const otherTypes = new Set();
  for (const tx of balanceTx) {
    const type = tx.type ?? '';
    if (SALE_TYPES.has(type)) {
      out.salesGross += tx.amount ?? 0;
      out.fees += tx.fee ?? 0;
      out.stripeNet += tx.net ?? 0;
    } else if (REFUND_TYPES.has(type)) {
      out.refunds += Math.abs(tx.amount ?? 0);
      out.fees += tx.fee ?? 0;
      out.stripeNet += tx.net ?? 0;
    } else if (type === 'payout') {
      out.payouts += Math.abs(tx.net ?? 0);
    } else if (type === 'stripe_fee' || type === 'adjustment') {
      out.platformFees += -(tx.net ?? 0);
    } else {
      out.other += tx.net ?? 0;
      otherTypes.add(type);
    }
  }
  out.otherTypes = Array.from(otherTypes).sort();
  return out;
}

/**
 * @param {string} secretKey
 * @param {{ days: number }} window
 * @returns {Promise<{
 *   ok: true,
 *   byProduct: Map<string, { gross: number, paidCount: number, activeSubs: number, mrr: number, currency: string }>,
 *   unassignedStripe: Array<{ productId: string, name: string, gross: number }>,
 *   reconcile: { stripeNet: number, salesGross: number, refunds: number, fees: number, platformFees: number, payouts: number, other: number, otherTypes: string[] },
 *   currencyMismatch: boolean
 * } | { ok: false, error: string }>}
 */
export async function collectStripeRevenue(secretKey, window) {
  try {
    const now = Math.floor(Date.now() / 1000);
    const sinceUnix = now - window.days * 86400;

    const { mapping, outOfFunnel, unassigned } = await loadStripeProductMapping(secretKey);
    const skipEmails = excludedEmails();
    const isSelf = (email) => !!email && skipEmails.has(String(email).toLowerCase());
    let outOfFunnelGross = 0;
    let excludedSelfGross = 0;

    const byProduct = new Map();
    const unassignedGross = new Map(); // stripeProductId -> gross
    let currencySeen = new Set();

    function addGross(registryIdOrNull, stripeProductId, amount, currency, kind) {
      currencySeen.add(currency);
      if (outOfFunnel.has(stripeProductId)) {
        outOfFunnelGross += amount;
        return;
      }
      if (registryIdOrNull) {
        if (!byProduct.has(registryIdOrNull)) {
          byProduct.set(registryIdOrNull, {
            gross: 0, paidCount: 0, activeSubs: 0, mrr: 0, currency,
          });
        }
        const entry = byProduct.get(registryIdOrNull);
        entry.gross += amount;
        if (kind === 'paidCount') entry.paidCount += 1;
      } else {
        unassignedGross.set(stripeProductId, (unassignedGross.get(stripeProductId) || 0) + amount);
      }
    }

    // 買い切り
    const allSessions = await collectCheckoutSessions(secretKey, sinceUnix);
    const checkoutFunnel = countCheckoutFunnel(allSessions, (id) => toRegistryId(mapping, id), { isSelf, outOfFunnel });
    const sessions = allSessions.filter((s) => s.status === 'complete' && s.payment_status === 'paid' && s.mode === 'payment');
    for (const s of sessions) {
      if (isSelf(s.customer_details?.email)) { excludedSelfGross += s.amount_total ?? 0; continue; }
      const items = s.line_items?.data || [];
      for (const item of items) {
        const stripeProductId = typeof item.price?.product === 'string' ? item.price.product : item.price?.product?.id;
        if (!stripeProductId) continue;
        const registryId = toRegistryId(mapping, stripeProductId);
        addGross(registryId, stripeProductId, item.amount_total ?? 0, s.currency, 'paidCount');
      }
    }

    // サブスク(初回+更新)
    const invoices = await collectPaidInvoices(secretKey, sinceUnix);
    for (const inv of invoices) {
      if (isSelf(inv.customer_email)) { excludedSelfGross += inv.amount_paid ?? 0; continue; }
      for (const { productId, amount } of splitInvoicePaid(inv)) {
        addGross(toRegistryId(mapping, productId), productId, amount, inv.currency, 'paidCount');
      }
    }

    // 継続本数・MRR目安
    const activeSubs = await collectActiveSubscriptions(secretKey);
    for (const sub of activeSubs) {
      if (outOfFunnel.size && (sub.items?.data || []).every((it) => outOfFunnel.has(typeof it.price?.product === 'string' ? it.price.product : it.price?.product?.id))) continue;
      const items = sub.items?.data || [];
      for (const item of items) {
        const stripeProductId = typeof item.price?.product === 'string' ? item.price.product : item.price?.product?.id;
        if (!stripeProductId) continue;
        const registryId = toRegistryId(mapping, stripeProductId);
        if (!registryId) continue;
        if (!byProduct.has(registryId)) {
          byProduct.set(registryId, { gross: 0, paidCount: 0, activeSubs: 0, mrr: 0, currency: item.price?.currency || 'jpy' });
        }
        const entry = byProduct.get(registryId);
        entry.activeSubs += 1;
        // MRR目安: 月額換算(interval=monthならそのまま、yearなら/12)
        const unitAmount = item.price?.unit_amount ?? 0;
        const interval = item.price?.recurring?.interval;
        entry.mrr += interval === 'year' ? Math.round(unitAmount / 12) : unitAmount;
      }
    }

    // ★止まりかけの継続課金(2026-12-06): カードが通らず再試行中の請求は、気づかないと解約と同じになる(LTV が黙って減る)。
    // 金額と件数だけを出す(誰の請求かは Stripe の画面で見る。公開リポ・ページに個人名を出さない)。
    const failing = await stripeListAll(secretKey, '/invoices', { status: 'open' });
    const atRisk = failing
      .filter((inv) => (inv.attempt_count ?? 0) > 0 && inv.amount_remaining > 0)
      .map((inv) => ({
        invoiceId: inv.id,
        amount: inv.amount_remaining,
        currency: inv.currency,
        attempts: inv.attempt_count,
        nextAttemptAt: inv.next_payment_attempt ? new Date(inv.next_payment_attempt * 1000).toISOString() : null,
        outOfFunnel: (inv.lines?.data || []).some((l) => outOfFunnel.has(l.pricing?.price_details?.product)),
      }));

    // 突合
    const balance = summarizeBalance(await collectBalanceTransactions(secretKey, sinceUnix));

    const unassignedStripe = Array.from(unassignedGross.entries()).map(([productId, gross]) => {
      const meta = unassigned.find((u) => u.id === productId);
      return { productId, name: meta?.name || productId, gross };
    });

    return {
      ok: true,
      byProduct,
      unassignedStripe,
      outOfFunnelGross,
      excludedSelfGross,
      atRisk,
      checkoutFunnel,
      reconcile: {
        stripeNet: balance.stripeNet,
        salesGross: balance.salesGross,
        refunds: balance.refunds,
        fees: balance.fees,
        platformFees: balance.platformFees,
        payouts: balance.payouts,
        other: balance.other,
        otherTypes: balance.otherTypes,
      },
      currencyMismatch: currencySeen.size > 1,
    };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}
