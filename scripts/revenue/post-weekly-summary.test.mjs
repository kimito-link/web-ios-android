// 週1の成績表を人に届ける文の試験(2026-12-22)。判断が要る所(売上0・支払い画面で落ちた所・止まりかけ・ずれ)が必ず出ること。
import { describe, expect, it } from 'vitest';
import { buildWeeklySummary } from './post-weekly-summary.mjs';

const base = {
  generatedAt: '2026-12-28T00:00:00.000Z',
  window: { days: 30 },
  sources: { stripe: { ok: true }, asc: { ok: false, notConfigured: true }, play: { ok: false, notConfigured: true } },
  stripeByService: {},
  checkoutFunnel: { tsuioku: { started: 8, paid: 1, expired: 7, open: 0, test: 2, overseas: 0 }, kimitotalk: { started: 12, paid: 0, expired: 12, open: 0, test: 0, overseas: 12 }, 'unassigned:prod_new': { started: 1, paid: 0, expired: 1, open: 0 } },
  atRisk: [],
  unassignedStripe: [],
  reconcile: { ok: true, outOfFunnelGross30d: 1000, expectedNet30d: 950, stripeNet30d: 950 },
};

describe('buildWeeklySummary', () => {
  it('売上0・支払い画面の CVR・落ちた所・数えていない列を出す', () => {
    const t = buildWeeklySummary(base);
    expect(t).toContain('外部の有料のお客さま 0');
    expect(t).toContain('開いた 21 回 → 払った 1 回（5%）。うち海外から 12 回（人か機械か不明）・ほかに試し 2 回は数えていない');
    expect(t).toContain('kimitotalk 12/12（期限切れ 12・開いたまま 0）');
    expect(t).toContain('払っていない回が多い所');
    expect(t).toContain('数えられていない列: asc・play');
    expect(t).toContain('台帳に無い商品の支払い画面: prod_new');
    expect(t).toContain('入金との突合: OK');
  });
  it('止まりかけの請求とずれは赤で出す', () => {
    const t = buildWeeklySummary({ ...base, atRisk: [{ amount: 5000 }], reconcile: { ...base.reconcile, ok: false } });
    expect(t).toContain('🔴 カードが通らず止まりかけの請求: 1 件');
    expect(t).toContain('🔴 ずれ');
  });
});

describe('buildWeeklySummary の来てもらう段', () => {
  it('表示回数と検索を出す', () => {
    const t = buildWeeklySummary({
      ...base,
      traffic: {
        cloudflare: { days: 7, byHost: { 'best-trust.biz': 900, 'partner.reverse-re-birth-hack.com': 300 } },
        searchConsole: { days: 28, byProperty: { 'https://partner.reverse-re-birth-hack.com/': { clicks: 2, impressions: 2000 } }, noAccess: ['sc-domain:kimito.link'] },
      },
    });
    expect(t).toContain('来てもらう（日本・ブラウザの表示、7日）: best-trust.biz 900・partner.reverse-re-birth-hack.com 300');
    expect(t).toContain('検索（28日）: クリック 2・表示の多い所 partner.reverse-re-birth-hack.com 2000表示/2クリック');
    expect(t).toContain('読めない検索のプロパティ: 1 件');
  });
});
