#!/usr/bin/env node
// 更新したページを IndexNow（Bing・Yandex・Naver・Seznam・Yep など）へ知らせる共通の道具。
// Yahoo! JAPAN と Google には届かない（Yahoo! JAPAN の検索は Google の技術。README-indexnow.md）。
// 使い方・考え方: templates/scripts/README-indexnow.md
//
//   node templates/scripts/indexnow-submit.mjs --base https://reviewcheck.jp --key <鍵> [--days 8] [--dry-run] [--pending <ファイル>]
//
// 手順: <base>/sitemap.xml と robots.txt の「Sitemap:」に書かれた sitemap（sitemap index なら中の各 sitemap も）から
//       lastmod が直近 --days 日のページを選ぶ（--sitemap を渡したときはその1本だけ）
//       → <base>/<鍵>.txt の中身が鍵と同じか確かめる → api.indexnow.org へ POST。
//       送れなかった URL は --pending に残し、次の回は直近 --days 日から外れていても先に送る（#575）。
// 鍵は --key か環境変数 INDEXNOW_KEY。鍵は「サイトに公開する前提の値」なので秘密ではない（GitHub の vars でよい）。
// 終了コード: 0=送った／送るものが無かった / 1=送ったがはねられた / 2=前提が欠けている（sitemap・鍵ファイルが読めない等）
//   前提が欠けたまま「0件でした」と見せないため、読めないものは 2 で止める。

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { buildPayloads, ENDPOINT, interpretStatus, isValidKey, nextPending, parseSitemap, pickRecent, sitemapsFromRobots } from "./lib/indexnow-core.mjs";

const argv = process.argv.slice(2);
const get = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const base = (get("--base") ?? "").replace(/\/$/, "");
const key = get("--key") ?? process.env.INDEXNOW_KEY ?? "";
const days = Number(get("--days") ?? 8);
const explicitSitemap = get("--sitemap");
const keyLocation = get("--key-location");
const dryRun = argv.includes("--dry-run");
const pendingPath = get("--pending");

function fail(msg) {
  console.error(`indexnow: ${msg}`);
  process.exit(2);
}

if (!/^https:\/\//.test(base)) fail("--base に https:// から始まるサイトのURLを渡す");
if (!isValidKey(key)) fail("鍵（--key か INDEXNOW_KEY）は 8〜128 文字の英数字とダッシュ");
if (!Number.isFinite(days) || days <= 0) fail("--days は正の数");

const UA = "web-ios-android-indexnow/1.0";

function readPending(path) {
  if (!existsSync(path)) return [];
  let data;
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    // 壊れたファイルを残すと、次の回も同じファイルを取り直して止まり続ける
    writeFileSync(path, `${JSON.stringify({ urls: [] })}\n`);
    fail(`残り URL のファイルが読めないので空にした: ${path}`);
  }
  if (!data || !Array.isArray(data.urls)) {
    writeFileSync(path, `${JSON.stringify({ urls: [] })}\n`);
    fail(`残り URL のファイルの形が違うので空にした: ${path}`);
  }
  return data.urls.flatMap((x) => (
    x && typeof x.url === "string" && typeof x.since === "string" ? [{ url: x.url, since: x.since }] : []
  ));
}

const loadedPending = pendingPath ? readPending(pendingPath) : [];

// sitemap と鍵ファイルは base と同じホストからだけ読む（子 sitemap の <loc> やリダイレクトで社内の住所などへ行かない。2026-12-29 別AIレビュー codex）
const ownHost = new URL(base).host;
function assertOwn(url, what) {
  let u;
  try { u = new URL(url); } catch { throw new Error(`${what} の URL が読めない: ${url}`); }
  if (u.protocol !== "https:" || u.host !== ownHost) throw new Error(`${what} ${url} は ${ownHost} の https でない（読まない）`);
}

async function fetchText(url, what = "sitemap") {
  assertOwn(url, what);
  // 30秒で打ち切る（止まったまま Actions の5分を使い切らない。2026-12-29 別AIレビュー）
  const res = await fetch(url, { headers: { "user-agent": UA }, redirect: "follow", signal: AbortSignal.timeout(30_000) });
  assertOwn(res.url || url, `${what}（リダイレクト先）`);
  if (!res.ok) throw new Error(`${url} が ${res.status}`);
  return res.text();
}

async function collectEntries(url, depth = 0) {
  const { kind, entries } = parseSitemap(await fetchText(url));
  // HTML や壊れた XML を「0件」として緑にしない（同 codex）
  if (kind === "unknown") throw new Error(`${url} は sitemap の XML でない（urlset も sitemapindex も無い）`);
  if (kind === "urlset") return entries;
  if (depth >= 1) throw new Error(`${url}: sitemap index が入れ子になっている`);
  const all = [];
  for (const child of entries) all.push(...(await collectEntries(child.loc, depth + 1)));
  return all;
}

// 読む sitemap の一覧。robots.txt に書いた sitemap を読み落とすと、そこのページは一度も送られない
// （2026-12-29 doin の sitemap-events.xml がそうだった。web-ios-android#575）
async function sitemapList() {
  if (explicitSitemap) return [explicitSitemap];
  const list = [`${base}/sitemap.xml`];
  const robotsUrl = `${base}/robots.txt`;
  assertOwn(robotsUrl, "robots.txt");
  const res = await fetch(robotsUrl, { headers: { "user-agent": UA }, redirect: "follow", signal: AbortSignal.timeout(30_000) });
  if (res.status === 404) return list; // robots.txt が無いサイトは sitemap.xml だけ
  assertOwn(res.url || robotsUrl, "robots.txt（リダイレクト先）");
  if (!res.ok) throw new Error(`${robotsUrl} が ${res.status}`);
  for (const u of sitemapsFromRobots(await res.text())) {
    try {
      assertOwn(u, "robots.txt の Sitemap");
    } catch (e) {
      console.log(`indexnow: ${e.message}`);
      continue;
    }
    if (!list.includes(u)) list.push(u);
  }
  return list;
}

let sitemaps;
let entries = [];
try {
  sitemaps = await sitemapList();
  for (const url of sitemaps) {
    const got = await collectEntries(url);
    // 1本まるごと lastmod が無い sitemap は、そこのページが一度も送られない。黙って飛ばさず止める
    if (got.length > 0 && got.every((e) => !e.lastmod)) {
      fail(`${url} のどのページにも lastmod が無い（${got.length}件が一度も送られない）。先に更新日を入れる（README-indexnow.md）`);
    }
    entries.push(...got);
  }
} catch (e) {
  fail(`sitemap が読めない: ${e.message}`);
}
if (entries.length === 0) fail(`${sitemaps.join(" / ")} にページが1件も無い`);

const now = new Date();
const { picked, noDate } = pickRecent(entries, { days, now });
const ownPending = loadedPending.filter((p) => {
  try {
    return new URL(p.url).host === ownHost;
  } catch {
    return false;
  }
});
// 前回送れなかった URL を先に。直近の窓から外れても、ここで残っていれば送る（#575）
const carry = nextPending({ pending: ownPending, fresh: [], accepted: [], now });
const ordered = [];
const seen = new Set();
for (const p of carry.urls) {
  if (!seen.has(p.url)) {
    seen.add(p.url);
    ordered.push(p.url);
  }
}
for (const u of picked) {
  if (!seen.has(u)) {
    seen.add(u);
    ordered.push(u);
  }
}
const { payloads, foreign } = buildPayloads({ base, key, keyLocation, urls: ordered });
const intended = payloads.flatMap((p) => p.urlList);
function save(accepted) {
  if (!pendingPath || dryRun) return;
  const next = nextPending({ pending: ownPending, fresh: intended, accepted, now });
  writeFileSync(pendingPath, `${JSON.stringify({ urls: next.urls }, null, 2)}\n`);
  if (next.urls.length || next.dropped) {
    console.log(`indexnow: 次回に回す ${next.urls.length}件` + (next.dropped ? ` / 古すぎて外した ${next.dropped}件` : ""));
  }
}
console.log(
  `indexnow: sitemap ${sitemaps.length}本 ${entries.length}件 / 直近${days}日の更新 ${picked.length}件` +
    (carry.urls.length ? ` / 前回の残り ${carry.urls.length}件` : "") +
    (noDate ? ` / 更新日なし ${noDate}件（送らない）` : "") +
    (foreign ? ` / 別ホスト ${foreign}件（外した）` : ""),
);
if (noDate && noDate === entries.length) {
  fail("sitemap のどのページにも lastmod が無い。先に sitemap に更新日を入れる（README-indexnow.md）");
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}
// --base が sitemap と違うときは、残りファイルをそのホストで空だと誤解して消さない（別AIレビュー neon）
if (entries.length > 0 && entries.every((e) => hostOf(e.loc) !== ownHost)) {
  fail(`sitemap の URL が全部 ${ownHost} と別ホスト。--base を sitemap の <loc> と同じホストにする`);
}
if (picked.length > 0 && picked.every((u) => hostOf(u) !== ownHost)) {
  fail(`直近の更新 ${picked.length}件が全部 ${ownHost} と別ホスト。--base を sitemap の <loc> と同じホストにする`);
}

const location = payloads[0]?.keyLocation ?? keyLocation ?? `${new URL(base).origin}/${key}.txt`;
try {
  const body = (await fetchText(location, "鍵ファイル")).trim();
  if (body !== key) {
    save([]);
    fail(`鍵ファイル ${location} の中身が鍵と違う`);
  }
} catch (e) {
  save([]);
  fail(`鍵ファイルが読めない: ${e.message}`);
}

if (payloads.length === 0) {
  save([]);
  console.log("indexnow: 送るページなし（直近に更新したページが無い）");
  process.exit(0);
}

if (dryRun) {
  for (const p of payloads) for (const u of p.urlList) console.log(`  (dry-run) ${u}`);
  process.exit(0);
}

let failed = false;
const accepted = [];
for (const p of payloads) {
  let res;
  try {
    res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8", "user-agent": UA },
      body: JSON.stringify(p),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    // 通信の失敗は「はねられた」と同じく赤にして、残りは次回へ（2026-12-29 別AIレビュー）
    console.log(`indexnow: ${p.urlList.length}件 → 送れなかった（${e.message}）`);
    failed = true;
    break;
  }
  const r = interpretStatus(res.status);
  const detail = r.ok ? "" : ` / 応答: ${(await res.text().catch(() => "")).slice(0, 200)}`;
  console.log(`indexnow: ${p.urlList.length}件 → ${r.message}${detail}`);
  if (r.ok) accepted.push(...p.urlList);
  else failed = true;
  if (res.status === 429) {
    // 送りすぎと言われたら残りは送らない（続けるとスパム扱いの元。同 codex）
    console.log("indexnow: 429 のため残りは次回に回す");
    break;
  }
}
save(accepted);
process.exit(failed ? 1 : 0);
