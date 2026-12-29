#!/usr/bin/env node
// sitemap.xml の <lastmod> を「そのページの中身が最後に変わった日」（日本時間の日付）にする。
//
// なぜ要るか: IndexNow の週1送信（indexnow-submit.mjs --days 8）は lastmod で「最近変わったページ」を選ぶ。
//   ビルド日を入れると、デプロイした週は全ページを送ってしまう（送りすぎは 429・スパム扱いの元）。
//   lastmod が無いページは1件も送られない。どちらも「中身が変わった日」でないことが原因なので、
//   ページごとの元ファイルから日付を出す（Issue web-ios-android#574）。
//
// 正本: web-ios-android/templates/scripts/sitemap-lastmod.mjs。各リポの scripts/ はコピー
//   （_docs/instruments/check-drift.mjs の PAIRS で見張る）。サイトごとの違いは対応表 JSON に書き、このファイルは変えない。
//
// 日付の出し方は2つ。どちらも、分からないときはビルド日に黙って戻さず止める（終了コード 1）。
//   git:   元ファイルを最後に変えたコミットの日。git の履歴がすべてあるところ（GitHub Actions で fetch-depth: 0）で使う。
//          浅い clone（Vercel の Git 連携など）では履歴の途中までしか無く、古いページが新しく見えるので止める。
//   table: 対応表に「中身のハッシュ」と「そのハッシュになった日」を持たせてコミットしておく。ビルドではハッシュが
//          対応表と同じかだけ確かめる。履歴が無いビルド（Vercel の Git 連携）向け。中身を変えたら同じ PR で
//          --update-table を流して対応表を直す（CI と prebuild の --check-table が直し忘れを赤にする）。
//
// 対応表（例: sitemap-sources.json）:
//   {
//     "pages": {
//       "/":     { "sources": ["app/(tabs)/index.tsx", "components/post/post-guest-screen.tsx"] },
//       "/lp/":  { "sources": ["public/lp/index.html"] }
//     },
//     "rules": [ { "match": "^/(.*)$", "sources": ["src/$1index.html"] } ]
//   }
//   - キーは URL のパス（sitemap の <loc> のパス部分そのまま。末尾の / の有無も合わせる）。
//   - sources はリポ直下からのファイルかフォルダ。フォルダは中の全ファイル。共通の部品（ヘッダー等）は入れない
//     （入れると部品を直した日に全ページが「変わった」ことになる）。
//   - rules は pages に無いパスに上から順に当てる。match は正規表現、sources の $1 などは match の組。
//   - table の方式では pages の各項目に "hash" と "date" が入る（--update-table が書く。手で書かない）。
//
// 使い方（リポ直下で）:
//   node scripts/sitemap-lastmod.mjs --sources sitemap-sources.json dist/sitemap.xml          # git の日付で書き換える
//   node scripts/sitemap-lastmod.mjs --sources sitemap-lastmod.json --from-table dist/sitemap.xml  # 対応表の日付で書き換える
//   node scripts/sitemap-lastmod.mjs --sources sitemap-lastmod.json --check-table             # 対応表が今の中身と合うか
//   node scripts/sitemap-lastmod.mjs --sources sitemap-lastmod.json --update-table            # 変わったページを今日の日付にする
//   node scripts/sitemap-lastmod.mjs --sources sitemap-sources.json --print                   # git の日付を一覧で見る
//   node scripts/sitemap-lastmod.mjs --sources sitemap-sources.json --check-map public/sitemap.xml  # 全ページが対応表にあるかだけ（履歴不要。テスト・CI 用）
//   sitemap に載っているのに対応表に無いページ、元ファイルが無いページがあれば止める（新しいページの書き忘れに気づくため）。
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SKIP_DIRS = new Set([".git", "node_modules", ".next", ".expo", ".vercel", "dist"]);

/** 日時（ISO 文字列か Date）→ 日本時間の YYYY-MM-DD */
export function jstDate(when) {
  const t = when instanceof Date ? when.getTime() : Date.parse(when);
  if (!Number.isFinite(t)) throw new Error(`日付として読めない: ${when}`);
  return new Date(t + 9 * 3600e3).toISOString().slice(0, 10);
}

/** <loc> の URL → 対応表のキー（パス部分）。 */
export function locPath(loc) {
  return new URL(loc.replace(/&amp;/g, "&")).pathname;
}

/** パスに当たる sources を返す。無ければ null。 */
export function sourcesFor(path, config) {
  const page = config.pages?.[path];
  if (page) return page.sources;
  for (const rule of config.rules ?? []) {
    const m = new RegExp(rule.match).exec(path);
    if (m) return rule.sources.map((s) => s.replace(/\$(\d+)/g, (_, i) => m[Number(i)] ?? ""));
  }
  return null;
}

/** sources（ファイルかフォルダ）の中の全ファイル（リポ直下からの相対パス、/ 区切り、並べ替え済み）。無いものは missing に。 */
export function listFiles(sources, root) {
  const files = [];
  const missing = [];
  const walk = (abs) => {
    const st = statSync(abs);
    if (st.isDirectory()) {
      for (const name of readdirSync(abs)) if (!SKIP_DIRS.has(name)) walk(join(abs, name));
    } else if (st.isFile()) {
      files.push(relative(root, abs).split(sep).join("/"));
    }
  };
  for (const s of sources) {
    const abs = resolve(root, s);
    if (!existsSync(abs)) missing.push(s);
    else walk(abs);
  }
  return { files: [...new Set(files)].sort(), missing };
}

/** 中身のハッシュ。改行は LF にそろえる（Windows の CRLF 取り出しと CI で同じ値になるように）。 */
export function hashFiles(files, root) {
  const h = createHash("sha256");
  for (const f of files) {
    h.update(f + "\0");
    h.update(readFileSync(resolve(root, f), "utf8").replace(/\r\n/g, "\n"));
    h.update("\0");
  }
  return "sha256:" + h.digest("hex");
}

function git(args, root) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** git の履歴がすべてあるか。浅い clone・git でないところは理由の文字列を返す。 */
export function gitHistoryProblem(root) {
  let shallow;
  try {
    shallow = git(["rev-parse", "--is-shallow-repository"], root);
  } catch {
    return "git のリポジトリではない（履歴が無い）";
  }
  if (shallow === "true") {
    return "浅い clone で履歴が途中までしか無い（GitHub Actions なら actions/checkout に fetch-depth: 0 を付ける。Vercel の Git 連携なら table の方式にする）";
  }
  return null;
}

/** files を最後に変えたコミットの日（日本時間）。コミットされていなければ null。 */
export function gitLastDate(files, root) {
  const out = git(["log", "-1", "--format=%cI", "--", ...files], root);
  return out ? jstDate(out) : null;
}

/** sitemap の各 <url> の lastmod を dates（パス→日付）で書き換える（無ければ <loc> の後に足す）。 */
export function rewriteSitemap(xml, dateOf) {
  let changed = 0;
  const out = xml.replace(/<url>([\s\S]*?)<\/url>/g, (whole, inner) => {
    const loc = inner.match(/<loc>\s*([\s\S]*?)\s*<\/loc>/)?.[1];
    if (!loc) return whole;
    const date = dateOf(locPath(loc));
    changed++;
    if (/<lastmod>[\s\S]*?<\/lastmod>/.test(inner)) {
      return whole.replace(/<lastmod>[\s\S]*?<\/lastmod>/, `<lastmod>${date}</lastmod>`);
    }
    return whole.replace(/(<loc>[\s\S]*?<\/loc>)/, `$1<lastmod>${date}</lastmod>`);
  });
  return { xml: out, changed };
}

/** sitemap の <loc> のパス一覧 */
export function sitemapPaths(xml) {
  return [...xml.matchAll(/<url>[\s\S]*?<loc>\s*([\s\S]*?)\s*<\/loc>[\s\S]*?<\/url>/g)].map((m) => locPath(m[1]));
}

/**
 * パスごとの日付を出す。問題があれば problems に理由を入れ、日付は入れない。
 * mode: "git" | "table" | "map"（map は日付を出さず、対応表と元ファイルがそろっているかだけ見る）
 */
export function resolveDates(paths, config, { root, mode }) {
  const dates = new Map();
  const problems = [];
  for (const path of paths) {
    const sources = sourcesFor(path, config);
    if (!sources?.length) {
      problems.push(`${path}: 対応表に無い（sources を足す）`);
      continue;
    }
    const { files, missing } = listFiles(sources, root);
    if (missing.length) {
      problems.push(`${path}: 元ファイルが無い: ${missing.join(", ")}`);
      continue;
    }
    if (!files.length) {
      problems.push(`${path}: sources の中にファイルが1つも無い`);
      continue;
    }
    if (mode === "map") {
      dates.set(path, null);
    } else if (mode === "table") {
      const page = config.pages?.[path];
      if (!page?.hash || !page?.date) {
        problems.push(`${path}: 対応表に hash と date が無い（--update-table を流す）`);
        continue;
      }
      if (page.hash !== hashFiles(files, root)) {
        problems.push(`${path}: 中身が対応表の hash と違う（--update-table を流して対応表もコミットする）`);
        continue;
      }
      dates.set(path, page.date);
    } else {
      const d = gitLastDate(files, root);
      if (!d) {
        problems.push(`${path}: 元ファイルがまだコミットされていない: ${files.join(", ")}`);
        continue;
      }
      dates.set(path, d);
    }
  }
  return { dates, problems };
}

/** table の方式: 中身が変わったページ・新しいページの hash と date（today）を入れ直す。変えたパスの一覧を返す。 */
export function updateTable(config, { root, today }) {
  const updated = [];
  const problems = [];
  for (const [path, page] of Object.entries(config.pages ?? {})) {
    const { files, missing } = listFiles(page.sources ?? [], root);
    if (missing.length || !files.length) {
      problems.push(`${path}: 元ファイルが無い: ${missing.join(", ") || "(空)"}`);
      continue;
    }
    const hash = hashFiles(files, root);
    if (page.hash !== hash || !page.date) {
      page.hash = hash;
      page.date = today;
      updated.push(path);
    }
  }
  return { updated, problems };
}

function parseArgs(argv) {
  const opts = { sitemaps: [], mode: "git", action: "rewrite" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--sources") opts.sources = argv[++i];
    else if (a === "--root") opts.root = argv[++i];
    else if (a === "--from-table") opts.mode = "table";
    else if (a === "--check-table") Object.assign(opts, { mode: "table", action: "check" });
    else if (a === "--update-table") opts.action = "update";
    else if (a === "--check-map") Object.assign(opts, { mode: "map", action: "check" });
    else if (a === "--print") opts.action = "print";
    else if (a.startsWith("--")) throw new Error(`知らないオプション: ${a}`);
    else opts.sitemaps.push(a);
  }
  return opts;
}

function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(`sitemap-lastmod: ${e.message}`);
    return 2;
  }
  if (!opts.sources) {
    console.error("sitemap-lastmod: --sources <対応表.json> を渡してください（書き方はこのファイルの先頭）");
    return 2;
  }
  const root = resolve(opts.root ?? process.cwd());
  const sourcesPath = resolve(root, opts.sources);
  let config;
  try {
    config = JSON.parse(readFileSync(sourcesPath, "utf8"));
  } catch (e) {
    console.error(`sitemap-lastmod: 対応表 ${opts.sources} が読めない: ${e.message}`);
    return 2;
  }

  if (opts.action === "update") {
    const { updated, problems } = updateTable(config, { root, today: jstDate(new Date()) });
    if (problems.length) {
      console.error(`sitemap-lastmod: 対応表を直せない:\n  ${problems.join("\n  ")}`);
      return 1;
    }
    if (updated.length) writeFileSync(sourcesPath, JSON.stringify(config, null, 2) + "\n");
    console.log(`sitemap-lastmod: ${updated.length} ページの日付を入れ直した${updated.length ? `: ${updated.join(" ")}` : ""}`);
    return 0;
  }

  if (opts.mode === "git") {
    const why = gitHistoryProblem(root);
    if (why) {
      console.error(`sitemap-lastmod: git の日付が使えない: ${why}`);
      return 1;
    }
  }

  // 書き換え以外は、sitemap が無くても対応表の全ページを見る
  const xmls = opts.sitemaps.map((f) => {
    try {
      return { file: f, xml: readFileSync(resolve(root, f), "utf8") };
    } catch {
      return { file: f, xml: null };
    }
  });
  const unreadable = xmls.filter((x) => x.xml === null).map((x) => x.file);
  if (unreadable.length) {
    console.error(`sitemap-lastmod: sitemap が読めない（ビルド先の間違い？）: ${unreadable.join(", ")}`);
    return 1;
  }
  if (opts.action === "rewrite" && !xmls.length) {
    console.error("sitemap-lastmod: 書き換える sitemap.xml のパスを渡してください");
    return 2;
  }
  const paths = xmls.length
    ? [...new Set(xmls.flatMap((x) => sitemapPaths(x.xml)))]
    : Object.keys(config.pages ?? {});
  const { dates, problems } = resolveDates(paths, config, { root, mode: opts.mode });
  if (problems.length) {
    console.error(`sitemap-lastmod: 更新日を出せないページがある（ビルド日には戻さない）:\n  ${problems.join("\n  ")}`);
    return 1;
  }

  if (opts.action === "print") {
    console.log(JSON.stringify(Object.fromEntries([...dates].sort()), null, 2));
    return 0;
  }
  if (opts.action === "check") {
    console.log(
      opts.mode === "map"
        ? `sitemap-lastmod: ${dates.size} ページとも対応表にあり、元ファイルもある`
        : `sitemap-lastmod: 対応表の ${dates.size} ページとも、今の中身と合っている`,
    );
    return 0;
  }
  for (const { file, xml } of xmls) {
    const { xml: out, changed } = rewriteSitemap(xml, (p) => dates.get(p));
    writeFileSync(resolve(root, file), out);
    const newest = [...new Set(sitemapPaths(xml).map((p) => dates.get(p)))].sort().reverse().slice(0, 3);
    console.log(`sitemap-lastmod: ${file} の ${changed} ページに更新日を入れた（${opts.mode}。新しい順: ${newest.join(", ")}）`);
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
