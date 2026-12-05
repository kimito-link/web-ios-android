import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyAllows,
  compareWithProduction,
  EXIT,
  extractMetrics,
  normalizeEdgeRewrites,
  normalizePagePath,
  parseAllows,
} from "./compare-production.mjs";

const ORIGIN = "https://x.test";
const page = (body, title = "t") => `<!DOCTYPE html><html><head><title>${title}</title></head><body><div id="site-header"></div>${body}<div id="site-footer"></div></body></html>`;
const STATUS = page(`<h1>サービス稼働状態</h1><table>${Array.from({ length: 20 }, (_, i) => `<tr><td>repo-${i} 🟢 正常 直近5件すべて成功</td></tr>`).join("")}</table>`, "サービス稼働状態");
const EMPTY = page(`<h1>🔴 まだ収集されていません</h1><p>npm run status:collect</p>`, "サービス稼働状態（未収集）");
const TOP = page(`<h1>トップ</h1><p>${"説明文。".repeat(80)}</p><a href="/guide/">ガイド</a><a href="/hub/status/">状態</a>`);
const GUIDE = page(`<h1>ガイド</h1><p>${"手順。".repeat(60)}</p><a href="/">戻る</a>`);

/** 本番の代わり（パス → HTML）。無いパスはトップを 200 で返す（Cloudflare Pages の SPA フォールバックと同じ）。 */
function fakeProd(map, { status = {} } = {}) {
  return async (url) => {
    const u = new URL(url);
    let p = u.pathname;
    if (p !== "/" && !p.endsWith("/") && (map[`${p}/`] || status[`${p}/`])) p = `${p}/`; // 末尾スラッシュへ転送
    if (status[p]) return { status: status[p], url: `${ORIGIN}${p}`, type: "text/html", body: "" };
    if (p === "/sitemap.xml") return { status: 200, url, type: "application/xml", body: `<urlset><url><loc>${ORIGIN}/</loc></url><url><loc>${ORIGIN}/guide/</loc></url></urlset>` };
    const body = map[p] ?? map["/"];
    return { status: 200, url: `${ORIGIN}${p}`, type: "text/html; charset=utf-8", body };
  };
}

function makeSite(files) {
  const dir = mkdtempSync(join(tmpdir(), "deploy-guard-"));
  for (const [rel, body] of Object.entries(files)) {
    const f = join(dir, rel);
    mkdirSync(join(f, ".."), { recursive: true });
    writeFileSync(f, body);
  }
  return dir;
}

const PROD = { "/": TOP, "/guide/": GUIDE, "/hub/status/": STATUS };
const SAME = { "index.html": TOP, "guide/index.html": GUIDE, "hub/status/index.html": STATUS };

describe("normalizePagePath（配信のパスにそろえる）", () => {
  it("index.html・.html・末尾スラッシュを同じものにする", () => {
    expect(normalizePagePath("/a/index.html")).toBe("/a");
    expect(normalizePagePath("/a/")).toBe("/a");
    expect(normalizePagePath("/a/b.html")).toBe("/a/b");
    expect(normalizePagePath("/index.html")).toBe("/");
    expect(normalizePagePath("/a/?q=1#x")).toBe("/a");
  });
});

describe("compareWithProduction（公開前の本番比べ）", () => {
  it("何も変えていない成果物は止めない（誤検知しない）", async () => {
    const r = await compareWithProduction({ dir: makeSite(SAME), url: ORIGIN, fetcher: fakeProd(PROD) });
    expect(r.findings).toEqual([]);
    expect(r.exit).toBe(EXIT.PASS);
    expect(r.compared).toBe(3);
  });

  it("★本物のページが「未収集」の小さいページに置き換わったら止める（2026-12-05 事故の再現）", async () => {
    const r = await compareWithProduction({ dir: makeSite({ ...SAME, "hub/status/index.html": EMPTY }), url: ORIGIN, fetcher: fakeProd(PROD) });
    expect(r.exit).toBe(EXIT.FAIL);
    const kinds = r.blocking.map((f) => `${f.kind}:${f.marker}`);
    expect(kinds).toContain("shrink:text");
    expect(kinds).toContain("shrink:rows");
    expect(kinds).toContain("empty-marker:未収集");
  });

  it("★本番にあるページ（リンク・sitemap から辿れる）が成果物に無ければ止める", async () => {
    const { "hub/status/index.html": _gone, ...rest } = SAME;
    const r = await compareWithProduction({ dir: makeSite(rest), url: ORIGIN, fetcher: fakeProd(PROD) });
    expect(r.blocking.map((f) => `${f.kind}:${f.page}`)).toContain("missing-page:/hub/status");
  });

  it("★リンクから辿れないページも、設定の pages に書けば無くなったとき止める", async () => {
    const prod = { ...PROD, "/hub/": page(`<p>${"中身".repeat(100)}</p>`) };
    const off = await compareWithProduction({ dir: makeSite(SAME), url: ORIGIN, fetcher: fakeProd(prod) });
    expect(off.exit).toBe(EXIT.PASS);
    const on = await compareWithProduction({ dir: makeSite(SAME), url: ORIGIN, fetcher: fakeProd(prod), extraSeeds: ["/hub/"] });
    expect(on.blocking.map((f) => f.page)).toContain("/hub");
  });

  it("★本番に出ている id・サイト内リンクが消えたら止める", async () => {
    const r = await compareWithProduction({ dir: makeSite({ ...SAME, "index.html": TOP.replace('<a href="/guide/">ガイド</a>', "").replace('id="site-header"', "") }), url: ORIGIN, fetcher: fakeProd(PROD) });
    const markers = r.blocking.map((f) => f.marker);
    expect(markers).toContain("href=/guide");
    expect(markers).toContain("id=site-header");
  });

  it("宣言（対象＋理由）で1件ずつ通せる。理由の無い宣言は受け付けない", async () => {
    const { allows, errors } = parseAllows(["/hub/status/（ページを作り直したため）", "消してよい: href=/guide（ナビを JS に移したため）", "/hub/status/"]);
    expect(errors).toHaveLength(1);
    expect(allows.map((a) => a.target)).toEqual(["/hub/status/", "href=/guide"]);
    const r = await compareWithProduction({ dir: makeSite({ ...SAME, "hub/status/index.html": EMPTY }), url: ORIGIN, fetcher: fakeProd(PROD), allows });
    expect(r.exit).toBe(EXIT.PASS);
    expect(r.findings.every((f) => f.allowed)).toBe(true);
  });

  it("★部分一致では通さない（/hub の宣言で /hub/status の指摘は通らない）", () => {
    const f = [{ page: "/hub/status", kind: "shrink", marker: "text" }];
    expect(applyAllows(f, [{ target: "/hub", reason: "r" }])[0].allowed).toBeUndefined();
    expect(applyAllows(f, [{ target: "/hub/status text", reason: "r" }])[0].allowed).toBe("r");
  });

  it("★本番が読めなければ止める（測れなかった＝緑にしない）。初回は --first-deploy で自己検査だけ", async () => {
    const down = async () => { throw new Error("ECONNREFUSED"); };
    const r = await compareWithProduction({ dir: makeSite(SAME), url: ORIGIN, fetcher: down });
    expect(r.exit).toBe(EXIT.INCONCLUSIVE);
    const first = await compareWithProduction({ dir: makeSite({ ...SAME, "hub/status/index.html": EMPTY }), url: ORIGIN, fetcher: down, firstDeploy: true });
    expect(first.exit).toBe(EXIT.FAIL); // 自己検査で「未収集」を止める
  });

  it("★認証で読めないページは「比べられなかった」と出し、自己検査（空の目印・最低文字数）は行う", async () => {
    const r = await compareWithProduction({ dir: makeSite({ ...SAME, "hub/status/index.html": EMPTY }), url: ORIGIN, fetcher: fakeProd(PROD, { status: { "/hub/status/": 403 } }) });
    expect(r.notCompared.map((n) => n.page)).toContain("/hub/status");
    expect(r.blocking.map((f) => f.kind)).toEqual(expect.arrayContaining(["empty-marker"]));
    const ok = await compareWithProduction({ dir: makeSite(SAME), url: ORIGIN, fetcher: fakeProd(PROD, { status: { "/hub/status/": 403 } }) });
    expect(ok.exit).toBe(EXIT.PASS);
  });
});

describe("extractMetrics / normalizeEdgeRewrites", () => {
  it("script・style の中身は本文に数えず、/cdn-cgi/ のリンクは目印にしない", () => {
    const m = extractMetrics(`<p>abc</p><script>var x="未収集"</script><a href="/cdn-cgi/l/email-protection#ab">m</a>`, `${ORIGIN}/`);
    expect(m.textChars).toBe(5); // 「abc m」
    expect(m.emptyHits).toEqual([]);
    expect(m.markers).toEqual([]);
  });
  it("Cloudflare のメール難読化をそろえると、成果物とカスタムドメインの HTML が一致する", () => {
    const local = `<a href="mailto:info@example.com">info@example.com</a><script src="a.js"></script>`;
    const edge = `<a href="/cdn-cgi/l/email-protection#0269"><span class="__cf_email__" data-cfemail="c9a0">[email&#160;protected]</span></a><script data-cfasync="false" src="/cdn-cgi/scripts/5c5dd728/cloudflare-static/email-decode.min.js"></script><script src="a.js"></script>`;
    expect(normalizeEdgeRewrites(edge)).toBe(normalizeEdgeRewrites(local));
  });
});
