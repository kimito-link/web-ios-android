import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  gitHistoryProblem,
  hashFiles,
  jstDate,
  resolveDates,
  rewriteSitemap,
  sitemapPaths,
  sourcesFor,
  updateTable,
} from "./sitemap-lastmod.mjs";

const SCRIPT = new URL("./sitemap-lastmod.mjs", import.meta.url).pathname;

let root;
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
const commitAt = (iso, msg) => {
  git("add", "-A");
  execFileSync("git", ["commit", "-q", "-m", msg], {
    cwd: root,
    env: { ...process.env, GIT_AUTHOR_DATE: iso, GIT_COMMITTER_DATE: iso },
  });
};
const write = (rel, body) => {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), body);
};
const run = (...args) => {
  try {
    return { code: 0, out: execFileSync("node", [SCRIPT, ...args], { cwd: root, encoding: "utf8", stdio: "pipe" }) };
  } catch (e) {
    return { code: e.status, out: String(e.stdout) + String(e.stderr) };
  }
};

const SITEMAP = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://x.jp/</loc><lastmod>2026-12-28</lastmod></url>
  <url><loc>https://x.jp/lp/</loc></url>
  <url><loc>https://x.jp/about/</loc></url>
</urlset>`;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sitemap-lastmod-"));
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  write("app/index.tsx", "top v1");
  write("public/lp/index.html", "lp v1");
  write("src/about/index.html", "about v1");
  commitAt("2026-11-01T10:00:00+09:00", "first");
  write("public/lp/index.html", "lp v2");
  commitAt("2026-12-20T23:30:00+09:00", "lp changed");
  write("app/shared-header.tsx", "header v2");
  commitAt("2026-12-27T12:00:00+09:00", "header only");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const CONFIG = {
  pages: {
    "/": { sources: ["app/index.tsx"] },
    "/lp/": { sources: ["public/lp"] },
  },
  rules: [{ match: "^/(.*)$", sources: ["src/$1index.html"] }],
};

describe("jstDate", () => {
  it("日本時間の日付にする（UTC では前の日でも）", () => {
    expect(jstDate("2026-12-20T23:30:00+09:00")).toBe("2026-12-20");
    expect(jstDate("2026-12-20T15:30:00Z")).toBe("2026-12-21");
  });
});

describe("sourcesFor", () => {
  it("pages を先に、無ければ rules を上から当てる", () => {
    expect(sourcesFor("/", CONFIG)).toEqual(["app/index.tsx"]);
    expect(sourcesFor("/about/", CONFIG)).toEqual(["src/about/index.html"]);
    expect(sourcesFor("/x", { pages: {} })).toBeNull();
  });
});

describe("git の方式", () => {
  it("ページごとに元ファイルを最後に変えた日を出す（共通部品だけの変更では動かない）", () => {
    const { dates, problems } = resolveDates(["/", "/lp/", "/about/"], CONFIG, { root, mode: "git" });
    expect(problems).toEqual([]);
    expect(Object.fromEntries(dates)).toEqual({ "/": "2026-11-01", "/lp/": "2026-12-20", "/about/": "2026-11-01" });
  });

  it("対応表に無いページ・元ファイルが無いページは止める（ビルド日に戻さない）", () => {
    const { dates, problems } = resolveDates(["/new/", "/gone/"], { pages: { "/gone/": { sources: ["nope.html"] } } }, {
      root,
      mode: "git",
    });
    expect(dates.size).toBe(0);
    expect(problems.join("\n")).toMatch(/\/new\/: 対応表に無い/);
    expect(problems.join("\n")).toMatch(/\/gone\/: 元ファイルが無い: nope.html/);
  });

  it("浅い clone は止める", () => {
    expect(gitHistoryProblem(root)).toBeNull();
    const shallow = mkdtempSync(join(tmpdir(), "sitemap-lastmod-shallow-"));
    try {
      execFileSync("git", ["clone", "-q", "--depth", "1", `file://${root}`, shallow]);
      expect(gitHistoryProblem(shallow)).toMatch(/浅い clone/);
    } finally {
      rmSync(shallow, { recursive: true, force: true });
    }
  });

  it("コマンドで sitemap を書き換える（既にあるビルド日の lastmod も直す）", () => {
    writeFileSync(join(root, "sitemap-sources.json"), JSON.stringify(CONFIG));
    write("dist/sitemap.xml", SITEMAP);
    const r = run("--sources", "sitemap-sources.json", "dist/sitemap.xml");
    expect(r.code).toBe(0);
    const xml = readFileSync(join(root, "dist/sitemap.xml"), "utf8");
    expect(xml).toContain("<loc>https://x.jp/</loc><lastmod>2026-11-01</lastmod>");
    expect(xml).toContain("<loc>https://x.jp/lp/</loc><lastmod>2026-12-20</lastmod>");
    expect(xml).toContain("<loc>https://x.jp/about/</loc><lastmod>2026-11-01</lastmod>");
    expect(xml).not.toContain("2026-12-28");
  });

  it("--check-map は履歴なしで漏れだけを見る", () => {
    writeFileSync(join(root, "sitemap-sources.json"), JSON.stringify(CONFIG));
    write("public/sitemap.xml", SITEMAP);
    expect(run("--sources", "sitemap-sources.json", "--check-map", "public/sitemap.xml").code).toBe(0);
    writeFileSync(join(root, "sitemap-sources.json"), JSON.stringify({ pages: CONFIG.pages }));
    const r = run("--sources", "sitemap-sources.json", "--check-map", "public/sitemap.xml");
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/\/about\/: 対応表に無い/);
    expect(readFileSync(join(root, "public/sitemap.xml"), "utf8")).toBe(SITEMAP);
  });

  it("コマンドは対応表の漏れで終了コード 1 にし、sitemap を書き換えない", () => {
    writeFileSync(join(root, "sitemap-sources.json"), JSON.stringify({ pages: CONFIG.pages }));
    write("dist/sitemap.xml", SITEMAP);
    const r = run("--sources", "sitemap-sources.json", "dist/sitemap.xml");
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/\/about\/: 対応表に無い/);
    expect(readFileSync(join(root, "dist/sitemap.xml"), "utf8")).toBe(SITEMAP);
  });
});

describe("table の方式（履歴の無いビルド向け）", () => {
  it("update で hash と日付が入り、中身が変わったページだけ日付が動く", () => {
    const table = { pages: { "/": { sources: ["app/index.tsx"] }, "/lp/": { sources: ["public/lp"] } } };
    expect(updateTable(table, { root, today: "2026-12-01" }).updated).toEqual(["/", "/lp/"]);
    write("public/lp/index.html", "lp v3");
    expect(updateTable(table, { root, today: "2026-12-29" }).updated).toEqual(["/lp/"]);
    expect(table.pages["/"].date).toBe("2026-12-01");
    expect(table.pages["/lp/"].date).toBe("2026-12-29");
  });

  it("中身が対応表と違えば止める（直し忘れ）", () => {
    const table = { pages: { "/": { sources: ["app/index.tsx"] } } };
    updateTable(table, { root, today: "2026-12-01" });
    expect(resolveDates(["/"], table, { root, mode: "table" }).problems).toEqual([]);
    write("app/index.tsx", "top v2");
    expect(resolveDates(["/"], table, { root, mode: "table" }).problems[0]).toMatch(/中身が対応表の hash と違う/);
  });

  it("改行が CRLF でも同じハッシュ（Windows で取り出しても CI と同じ値）", () => {
    write("app/a.txt", "a\nb\n");
    const lf = hashFiles(["app/a.txt"], root);
    write("app/a.txt", "a\r\nb\r\n");
    expect(hashFiles(["app/a.txt"], root)).toBe(lf);
    write("app/a.txt", "a\nc\n");
    expect(hashFiles(["app/a.txt"], root)).not.toBe(lf);
  });

  it("コマンド: --update-table → --check-table が通り、中身を変えると --check-table が赤", () => {
    writeFileSync(join(root, "t.json"), JSON.stringify({ pages: { "/": { sources: ["app/index.tsx"] } } }));
    expect(run("--sources", "t.json", "--update-table").code).toBe(0);
    expect(run("--sources", "t.json", "--check-table").code).toBe(0);
    write("app/index.tsx", "top v9");
    const r = run("--sources", "t.json", "--check-table");
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/--update-table/);
  });
});

describe("rewriteSitemap / sitemapPaths", () => {
  it("lastmod を置き換え、無ければ loc の後に足す", () => {
    const dates = { "/": "2026-01-02", "/lp/": "2026-03-04", "/about/": "2026-05-06" };
    const { xml, changed } = rewriteSitemap(SITEMAP, (p) => dates[p]);
    expect(changed).toBe(3);
    expect(xml).toContain("<loc>https://x.jp/</loc><lastmod>2026-01-02</lastmod>");
    expect(xml).toContain("<loc>https://x.jp/lp/</loc><lastmod>2026-03-04</lastmod>");
    expect(sitemapPaths(SITEMAP)).toEqual(["/", "/lp/", "/about/"]);
  });
});
