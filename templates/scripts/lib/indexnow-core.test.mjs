import { describe, expect, it } from "vitest";
import { buildPayloads, interpretStatus, isValidKey, nextPending, parseSitemap, pickRecent, sitemapsFromRobots } from "./indexnow-core.mjs";

describe("isValidKey", () => {
  it("8〜128文字の英数字とダッシュだけ通す", () => {
    expect(isValidKey("abcd1234")).toBe(true);
    expect(isValidKey("a".repeat(128))).toBe(true);
    expect(isValidKey("abc123")).toBe(false);
    expect(isValidKey("a".repeat(129))).toBe(false);
    expect(isValidKey("abcd_1234")).toBe(false);
  });
});

describe("parseSitemap", () => {
  it("urlset の loc と lastmod を取る", () => {
    const xml = `<urlset><url><loc>https://x.jp/a/</loc><lastmod>2026-12-25</lastmod></url>
      <url><loc>https://x.jp/b?p=1&amp;q=2</loc></url></urlset>`;
    expect(parseSitemap(xml)).toEqual({
      kind: "urlset",
      entries: [
        { loc: "https://x.jp/a/", lastmod: "2026-12-25" },
        { loc: "https://x.jp/b?p=1&q=2", lastmod: null },
      ],
    });
  });

  it("sitemap index を見分ける", () => {
    const xml = `<sitemapindex><sitemap><loc>https://x.jp/s1.xml</loc></sitemap></sitemapindex>`;
    expect(parseSitemap(xml).kind).toBe("index");
    expect(parseSitemap(xml).entries[0].loc).toBe("https://x.jp/s1.xml");
  });
});

describe("parseSitemap（2026-12-29 別AIレビュー codex の指摘）", () => {
  it("HTML や壊れた XML は unknown（0件の成功にしない）", () => {
    expect(parseSitemap("<html><body>404</body></html>").kind).toBe("unknown");
  });
  it("<loc> の CDATA と実体参照を戻す", () => {
    const xml = '<urlset><url><loc><![CDATA[https://a.example/x?p=1&q=2]]></loc></url><url><loc>https://a.example/y?p=1&amp;q=&#50;</loc></url></urlset>';
    expect(parseSitemap(xml).entries.map((e) => e.loc)).toEqual(["https://a.example/x?p=1&q=2", "https://a.example/y?p=1&q=2"]);
  });
  it("コメントの中の <url> は拾わない", () => {
    const xml = '<urlset><!-- <url><loc>https://a.example/old</loc></url> --><url><loc>https://a.example/new</loc></url></urlset>';
    expect(parseSitemap(xml).entries.map((e) => e.loc)).toEqual(["https://a.example/new"]);
  });
});

describe("pickRecent", () => {
  const now = new Date("2026-12-28T00:00:00Z");
  it("直近 days 日の更新だけ・日付なしは数えて外す・重複は1回", () => {
    const r = pickRecent(
      [
        { loc: "https://x.jp/new/", lastmod: "2026-12-24" },
        { loc: "https://x.jp/new/", lastmod: "2026-12-24" },
        { loc: "https://x.jp/old/", lastmod: "2026-12-01" },
        { loc: "https://x.jp/nodate/", lastmod: null },
      ],
      { days: 8, now },
    );
    expect(r).toEqual({ picked: ["https://x.jp/new/"], noDate: 1 });
  });

  it("未来すぎる日付（書き間違い）は送らない", () => {
    expect(pickRecent([{ loc: "https://x.jp/f/", lastmod: "2027-06-01" }], { days: 8, now }).picked).toEqual([]);
  });
});

describe("buildPayloads", () => {
  it("別ホストを外し、鍵ファイルの場所を既定で埋める", () => {
    const r = buildPayloads({
      base: "https://x.jp",
      key: "abcd1234",
      urls: ["https://x.jp/a/", "https://other.jp/b/", "not a url"],
    });
    expect(r.foreign).toBe(2);
    expect(r.payloads).toEqual([
      { host: "x.jp", key: "abcd1234", keyLocation: "https://x.jp/abcd1234.txt", urlList: ["https://x.jp/a/"] },
    ]);
  });

  it("10,000件ごとに分ける", () => {
    const urls = Array.from({ length: 10_001 }, (_, i) => `https://x.jp/p${i}`);
    const r = buildPayloads({ base: "https://x.jp", key: "abcd1234", urls });
    expect(r.payloads.map((p) => p.urlList.length)).toEqual([10_000, 1]);
  });

  it("URLが0件なら送るものも0", () => {
    expect(buildPayloads({ base: "https://x.jp", key: "abcd1234", urls: [] }).payloads).toEqual([]);
  });
});

describe("interpretStatus", () => {
  it("200/202 だけ成功", () => {
    expect(interpretStatus(200).ok).toBe(true);
    expect(interpretStatus(202).ok).toBe(true);
    for (const s of [400, 403, 422, 429, 500]) expect(interpretStatus(s).ok).toBe(false);
  });
});

describe("nextPending（送れなかった週を次の回へ残す。#575）", () => {
  const now = new Date("2026-12-28T00:00:00.000Z");
  const days = (n) => new Date(now.getTime() - n * 24 * 60 * 60 * 1000).toISOString();

  it("受け付けた URL は落とし、送れなかった fresh を now で足す。残りは先", () => {
    const r = nextPending({
      pending: [
        { url: "https://x.jp/old-fail/", since: days(10) },
        { url: "https://x.jp/sent/", since: days(10) },
      ],
      fresh: ["https://x.jp/sent/", "https://x.jp/new-fail/"],
      accepted: ["https://x.jp/sent/"],
      now,
    });
    expect(r.dropped).toBe(0);
    expect(r.urls).toEqual([
      { url: "https://x.jp/old-fail/", since: days(10) },
      { url: "https://x.jp/new-fail/", since: now.toISOString() },
    ]);
  });

  it("28日を超えた残りは捨てる。同じ URL が fresh なら窓の中なので残す", () => {
    const r = nextPending({
      pending: [
        { url: "https://x.jp/stale/", since: days(29) },
        { url: "https://x.jp/still/", since: days(29) },
      ],
      fresh: ["https://x.jp/still/"],
      accepted: [],
      now,
    });
    expect(r.dropped).toBe(1);
    expect(r.urls).toEqual([{ url: "https://x.jp/still/", since: now.toISOString() }]);
  });

  it("ちょうど28日は残す", () => {
    const r = nextPending({
      pending: [{ url: "https://x.jp/edge/", since: days(28) }],
      fresh: [],
      accepted: [],
      now,
    });
    expect(r).toEqual({ urls: [{ url: "https://x.jp/edge/", since: days(28) }], dropped: 0 });
  });
});

describe("sitemapsFromRobots", () => {
  it("robots.txt の Sitemap: を全部取る（sitemap.xml の外の sitemap を読み落とさない。#575）", () => {
    const robots = [
      "User-agent: *",
      "Disallow: /api/",
      "Sitemap: https://doin.kimito.link/sitemap.xml",
      "sitemap:https://doin.kimito.link/sitemap-events.xml  # チャレンジ",
      "# Sitemap: https://doin.kimito.link/old.xml",
      "SITEMAP: https://doin.kimito.link/sitemap.xml",
    ].join("\r\n");
    expect(sitemapsFromRobots(robots)).toEqual([
      "https://doin.kimito.link/sitemap.xml",
      "https://doin.kimito.link/sitemap-events.xml",
    ]);
  });

  it("Sitemap: が無ければ空", () => {
    expect(sitemapsFromRobots("User-agent: *\nAllow: /")).toEqual([]);
  });
});
