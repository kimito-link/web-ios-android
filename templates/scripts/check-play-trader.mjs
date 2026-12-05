#!/usr/bin/env node
// 役割: Google Play の「事業者／非事業者」申告に要るものがそろっているかを見る。
// なぜ要るか: 2027/2/1 までに申告しないとアップデート停止・全世界でのアプリ削除がありうる。事業者はアプリごとに利用規約の URL を出す。
//   りんくの指示(2026-12-01)。ルール本文: docs/ai-rules/18_PLAY_TRADER_STATUS.md  公式: lib/play-trader.mjs の PLAY_TRADER_HELP_URL
// 使い方:
//   node scripts/check-play-trader.mjs                         # アプリのリポ: app.config.json に利用規約の URL があるか(lint CHECK 39 と同じ判定)
//   node templates/scripts/check-play-trader.mjs --registry    # このキット: play-trader.json の決定と app-links.json の全アプリを突き合わせる
//   node templates/scripts/check-play-trader.mjs --registry --online  # 上に加えて、各 termsUrl が本番で開けるか(200)も見る
//   node templates/scripts/check-play-trader.mjs --selftest    # 一時フォルダの app.config.json で、規約ありが通り・規約なしが赤になるかを確かめる
// 終了コード: 0 = ok / warn / skip、1 = fail

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkPlayTraderApp, checkPlayTraderRegistry, termsPageProblem } from './lib/play-trader.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export function playTraderReport(root) {
  let config = null;
  try { config = JSON.parse(fs.readFileSync(path.join(root, 'app.config.json'), 'utf8')); } catch { /* 無ければ skip */ }
  return checkPlayTraderApp({ config });
}

export function playTraderRegistryReport() {
  const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(HERE, 'lib', f), 'utf8')); } catch { return null; } };
  return checkPlayTraderRegistry({ record: read('play-trader.json'), services: read('app-links.json')?.services ?? [] });
}

async function onlineProblems() {
  const read = (f) => JSON.parse(fs.readFileSync(path.join(HERE, 'lib', f), 'utf8'));
  const services = [...(read('app-links.json').services ?? []), ...(read('play-trader.json').otherPlayApps ?? [])];
  const get = async (u) => {
    const res = await fetch(u, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
    return { status: res.status, body: await res.text() };
  };
  const bad = [];
  for (const s of services) {
    if (!s.termsUrl) continue;
    try {
      const origin = new URL(s.termsUrl).origin;
      const page = await get(s.termsUrl);
      const bogus = await get(`${origin}/__no-such-page-${Date.now()}`).catch(() => ({ status: 0, body: '' }));
      const sitemap = await get(`${origin}/sitemap.xml`).then((r) => (r.status === 200 ? r.body : '')).catch(() => '');
      const p = termsPageProblem({ url: s.termsUrl, status: page.status, body: page.body, bogusStatus: bogus.status, bogusBody: bogus.body, sitemap });
      if (p) bad.push(p);
    } catch (e) {
      bad.push(`${s.termsUrl} が開けない(${e.message})`);
    }
  }
  return bad;
}

/** --selftest: 一時フォルダの app.config.json で playTraderReport が正常で ok・異常で fail・Play なしで skip になるか。 */
function selftest() {
  const pkg = { playPackageName: 'com.example.neko' };
  const cases = [
    ['利用規約の https URL があれば ok', { stores: pkg, contact: { termsUrl: 'https://example.com/terms' } }, 'ok'],
    ['利用規約の URL が無ければ fail', { stores: pkg, contact: {} }, 'fail'],
    ['https でない URL は fail', { stores: pkg, contact: { termsUrl: 'http://example.com/terms' } }, 'fail'],
    ['Play に出さないアプリは skip', { stores: {} }, 'skip'],
  ];
  const fails = [];
  for (const [label, config, want] of cases) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'play-trader-selftest-'));
    try {
      fs.writeFileSync(path.join(root, 'app.config.json'), JSON.stringify(config));
      const got = playTraderReport(root).status;
      if (got !== want) fails.push(`${label}: 期待 ${want} / 実際 ${got}`);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  if (fails.length) {
    console.error(`[check-play-trader] selftest 失敗:\n  ${fails.join('\n  ')}`);
    return 1;
  }
  console.log(`[check-play-trader] selftest OK (${cases.length}/${cases.length})`);
  return 0;
}

async function main() {
  if (process.argv.includes('--selftest')) return selftest();
  const mark = { ok: '✓', warn: '!', fail: '✗', skip: '-' };
  if (process.argv.includes('--registry')) {
    const r = playTraderRegistryReport();
    let status = r.status;
    console.log(`${mark[r.status]} Google Play 事業者申告: ${r.detail}`);
    if (process.argv.includes('--online')) {
      const bad = await onlineProblems();
      for (const b of bad) console.log(`✗ 利用規約: ${b}`);
      if (bad.length) status = 'fail';
    }
    return status === 'fail' ? 1 : 0;
  }
  const r = playTraderReport(process.cwd());
  console.log(`${mark[r.status]} Google Play 事業者申告: ${r.detail}`);
  return r.status === 'fail' ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(await main());
