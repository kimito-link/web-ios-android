#!/usr/bin/env node
// 役割: Google Play の「事業者／非事業者」申告に要るものがそろっているかを見る。
// なぜ要るか: 2027/2/1 までに申告しないとアップデート停止・全世界でのアプリ削除がありうる。事業者はアプリごとに利用規約の URL を出す。
//   りんくの指示(2026-12-01)。ルール本文: docs/ai-rules/18_PLAY_TRADER_STATUS.md  公式: lib/play-trader.mjs の PLAY_TRADER_HELP_URL
// 使い方:
//   node scripts/check-play-trader.mjs                         # アプリのリポ: app.config.json に利用規約の URL があるか(lint CHECK 39 と同じ判定)
//   node templates/scripts/check-play-trader.mjs --registry    # このキット: play-trader.json の決定と app-links.json の全アプリを突き合わせる
//   node templates/scripts/check-play-trader.mjs --registry --online  # 上に加えて、各 termsUrl が本番で開けるか(200・SPA の受け皿でトップが出ているだけでないか)も見る
// 終了コード: 0 = ok / warn / skip、1 = fail

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkPlayTraderApp, checkPlayTraderRegistry, judgeTermsPage } from './lib/play-trader.mjs';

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
  const services = JSON.parse(fs.readFileSync(path.join(HERE, 'lib', 'app-links.json'), 'utf8')).services ?? [];
  const bad = [];
  for (const s of services) {
    if (!s.termsUrl) continue;
    try {
      const get = (u) => fetch(u, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
      const res = await get(s.termsUrl);
      const body = await res.text();
      // 同じサイトの「絶対に無いパス」と中身を比べ、SPA の受け皿でトップが出ているだけの URL を見分ける
      let fallbackBody = null;
      try {
        const miss = await get(new URL(`/__play-trader-missing-${Date.now()}`, s.termsUrl).href);
        if (miss.status === 200) fallbackBody = await miss.text();
      } catch { /* 比べられなければ 200 の判定だけ */ }
      const j = judgeTermsPage({ url: s.termsUrl, status: res.status, body, fallbackBody });
      if (!j.ok) bad.push(j.reason);
    } catch (e) {
      bad.push(`${s.termsUrl} が開けない(${e.message})`);
    }
  }
  return bad;
}

async function main() {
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
