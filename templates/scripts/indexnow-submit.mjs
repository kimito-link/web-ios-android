#!/usr/bin/env node
// 更新したページを IndexNow（Bing・Yandex・Naver・Seznam・Yep など）へ知らせる共通の道具。
// Yahoo! JAPAN と Google には届かない（Yahoo! JAPAN の検索は Google の技術。README-indexnow.md）。
// 使い方・考え方: templates/scripts/README-indexnow.md
//
//   node templates/scripts/indexnow-submit.mjs --base https://reviewcheck.jp --key <鍵> [--days 8] [--dry-run]
//
// 手順: <base>/sitemap.xml（sitemap index なら中の各 sitemap も）から lastmod が直近 --days 日のページを選ぶ
//       → <base>/<鍵>.txt の中身が鍵と同じか確かめる → api.indexnow.org へ POST。
// 鍵は --key か環境変数 INDEXNOW_KEY。鍵は「サイトに公開する前提の値」なので秘密ではない（GitHub の vars でよい）。
// 終了コード: 0=送った／送るものが無かった / 1=送ったがはねられた / 2=前提が欠けている（sitemap・鍵ファイルが読めない等）
//   前提が欠けたまま「0件でした」と見せないため、読めないものは 2 で止める。

import { buildPayloads, ENDPOINT, interpretStatus, isValidKey, parseSitemap, pickRecent } from "./lib/indexnow-core.mjs";

const argv = process.argv.slice(2);
const get = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const base = (get("--base") ?? "").replace(/\/$/, "");
const key = get("--key") ?? process.env.INDEXNOW_KEY ?? "";
const days = Number(get("--days") ?? 8);
const sitemapUrl = get("--sitemap") ?? `${base}/sitemap.xml`;
const keyLocation = get("--key-location");
const dryRun = argv.includes("--dry-run");

function fail(msg) {
  console.error(`indexnow: ${msg}`);
  process.exit(2);
}

if (!/^https:\/\//.test(base)) fail("--base に https:// から始まるサイトのURLを渡す");
if (!isValidKey(key)) fail("鍵（--key か INDEXNOW_KEY）は 8〜128 文字の英数字とダッシュ");
if (!Number.isFinite(days) || days <= 0) fail("--days は正の数");

const UA = "web-ios-android-indexnow/1.0";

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
  // HTML や壊れた XML を「0件」として成功にしない（同 codex）
  if (kind === "unknown") throw new Error(`${url} は sitemap の XML でない（urlset も sitemapindex も無い）`);
  if (kind === "urlset") return entries;
  if (depth >= 1) throw new Error(`${url}: sitemap index が入れ子になっている`);
  const all = [];
  for (const child of entries) all.push(...(await collectEntries(child.loc, depth + 1)));
  return all;
}

let entries;
try {
  entries = await collectEntries(sitemapUrl);
} catch (e) {
  fail(`sitemap が読めない: ${e.message}`);
}
if (entries.length === 0) fail(`${sitemapUrl} にページが1件も無い`);

const { picked, noDate } = pickRecent(entries, { days, now: new Date() });
const { payloads, foreign } = buildPayloads({ base, key, keyLocation, urls: picked });
console.log(
  `indexnow: sitemap ${entries.length}件 / 直近${days}日の更新 ${picked.length}件` +
    (noDate ? ` / 更新日なし ${noDate}件（送らない）` : "") +
    (foreign ? ` / 別ホスト ${foreign}件（外した）` : ""),
);
if (noDate && noDate === entries.length) {
  fail("sitemap のどのページにも lastmod が無い。先に sitemap に更新日を入れる（README-indexnow.md）");
}

const location = payloads[0]?.keyLocation ?? keyLocation ?? `${new URL(base).origin}/${key}.txt`;
try {
  const body = (await fetchText(location, "鍵ファイル")).trim();
  if (body !== key) fail(`鍵ファイル ${location} の中身が鍵と違う`);
} catch (e) {
  fail(`鍵ファイルが読めない: ${e.message}`);
}

if (payloads.length === 0 && picked.length > 0) {
  // 選んだのに全部別ホストで外れた＝ --base の取り違え（www 付き・旧ドメイン）。0件のまま成功にしない（同 codex）
  fail(`直近の更新 ${picked.length}件が全部 ${ownHost} と別ホスト。--base を sitemap の <loc> と同じホストにする`);
}
if (payloads.length === 0) {
  console.log("indexnow: 送るページなし（直近に更新したページが無い）");
  process.exit(0);
}

if (dryRun) {
  for (const p of payloads) for (const u of p.urlList) console.log(`  (dry-run) ${u}`);
  process.exit(0);
}

let failed = false;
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
  if (!r.ok) failed = true;
  if (res.status === 429) {
    // 送りすぎと言われたら残りは送らない（続けるとスパム扱いの元。同 codex）
    console.log("indexnow: 429 のため残りは次回に回す");
    break;
  }
}
process.exit(failed ? 1 : 0);
