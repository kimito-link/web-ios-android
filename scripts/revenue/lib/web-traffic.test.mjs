// 来てもらう段の集計(2026-12-22)。Cloudflare と Search Console の答えの形で、まとめ方を確かめる。
import { describe, expect, it } from 'vitest';
import { cloudflareQuery, collectCloudflareViews, summarizeCloudflare, summarizeGscRows } from './web-traffic.mjs';

describe('summarizeCloudflare', () => {
  it('www. を同じサイトにまとめ、ゾーンをまたいで足す', () => {
    const answers = [
      { zone: 'best-trust.biz', data: { viewer: { zones: [{ hosts: [
        { count: 500, dimensions: { clientRequestHTTPHost: 'best-trust.biz' } },
        { count: 400, dimensions: { clientRequestHTTPHost: 'www.best-trust.biz' } },
      ], paths: [{ count: 70, dimensions: { clientRequestHTTPHost: 'best-trust.biz', clientRequestPath: '/' } }] }] } } },
      { zone: 'x', data: { viewer: { zones: [] } } },
    ];
    const out = summarizeCloudflare(answers);
    expect(out.byHost).toEqual({ 'best-trust.biz': 900 });
    expect(out.topPaths).toEqual([{ url: 'best-trust.biz/', views: 70 }]);
  });
  it('問い合わせは日本・HTML 200・ボット除外で絞る', () => {
    const q = cloudflareQuery();
    expect(q).toContain('clientCountryName:"JP"');
    expect(q).toContain('edgeResponseStatus:200');
    expect(q).toContain('userAgent_notlike:"%bot%"');
  });
  it('鍵が無ければ未設定として返す(失敗にしない)', async () => {
    expect(await collectCloudflareViews(undefined)).toMatchObject({ ok: false, notConfigured: true });
  });
});

describe('summarizeGscRows', () => {
  it('合計と表示の多いページを出す', () => {
    const out = summarizeGscRows([
      { keys: ['https://a/x'], clicks: 0, impressions: 485, position: 18.84 },
      { keys: ['https://a/y'], clicks: 1, impressions: 797, position: 58.9 },
    ]);
    expect(out).toMatchObject({ clicks: 1, impressions: 1282 });
    expect(out.topPages[0]).toEqual({ page: 'https://a/y', clicks: 1, impressions: 797, position: 58.9 });
  });
});
