#!/usr/bin/env node
// 役割: EU の改正製造物責任指令(Directive (EU) 2024/2853)に備えて、アプリ・サービスがそろえておくものを見る。
// なぜ要るか: 2026-12-09 より後に EU で出すソフトウェアは無過失責任になり、データ消失も損害・規約の免責は効かない・
//   安全のための更新を出さないと免責されない。りんくの指示(2026-12-05)。ルール本文: docs/ai-rules/19_EU_PRODUCT_LIABILITY.md
// 使い方:
//   node scripts/check-eu-pld.mjs                          # アプリのリポ: 依存の自動更新・productLiability(lint CHECK 40 と同じ判定)
//   node templates/scripts/check-eu-pld.mjs --registry     # このキット: 決定の記録(eu-pld.json)
//   node templates/scripts/check-eu-pld.mjs --registry --online   # 上に加えて、全サービスの利用規約を本番で読み、アプリごとに丸ごと免責の合否を出す
//     --json <file>  結果を JSON でも書く(週1の app-link-watch.yml が、ok 以外の行を Issue にする)
//   node templates/scripts/check-eu-pld.mjs --selftest     # 一時フォルダで、そろったリポが通り・欠けたリポが赤になるか
// 終了コード: 0 = ok / warn / skip、1 = fail

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { checkEuPldApp, checkEuPldRecord, termsLiabilityProblems, termsTargets } from './lib/eu-pld.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UPDATE_CONFIGS = ['.github/dependabot.yml', '.github/dependabot.yaml', 'renovate.json', 'renovate.json5', '.github/renovate.json', '.renovaterc', '.renovaterc.json'];

export function euPldReport(root) {
  let config = null;
  try { config = JSON.parse(fs.readFileSync(path.join(root, 'app.config.json'), 'utf8')); } catch { /* 無ければ skip */ }
  const hasDependencyUpdates = UPDATE_CONFIGS.some((f) => fs.existsSync(path.join(root, f)));
  return checkEuPldApp({ config, hasDependencyUpdates });
}

function readLib(f) {
  try { return JSON.parse(fs.readFileSync(path.join(HERE, 'lib', f), 'utf8')); } catch { return null; }
}

/** 画面に出る文字を取る。SPA は HTML に本文が無いので、Playwright があれば描画してから読む。 */
async function pageText(url) {
  try {
    // ESM の import は NODE_PATH を見ないので、全体に入れた Playwright は require でも探す。
    const { chromium } = await import('playwright').catch(() => createRequire(import.meta.url)('playwright'));
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 }).catch(() => {});
      return await page.evaluate(() => document.body?.innerText ?? '');
    } finally {
      await browser.close();
    }
  } catch {
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
    const html = await res.text();
    return html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, '\n');
  }
}

async function onlineTerms() {
  const out = [];
  for (const { url, names, repo } of termsTargets({ appLinks: readLib('app-links.json'), playTrader: readLib('play-trader.json') })) {
    const row = (level, msg) => out.push({ url, names, repo, level, msg });
    try {
      const text = await pageText(url);
      if (text.trim().length < 200) { row('warn', `本文が読めない(${text.trim().length} 文字)`); continue; }
      const { problems, warnings } = termsLiabilityProblems(text);
      for (const p of problems) row('fail', p);
      for (const w of warnings) row('warn', w);
      if (!problems.length && !warnings.length) row('ok', '丸ごと免責なし');
    } catch (e) {
      row('warn', `開けない(${e.message})`);
    }
  }
  return out;
}

/** --selftest: 一時フォルダで euPldReport が期待どおりの判定を返すか。 */
function selftest() {
  const full = { userData: 'server', recovery: '毎日のDBバックアップ・設定から書き出し', injuryRisk: 'none' };
  const cases = [
    ['依存更新あり・記入ずみは ok', { productLiability: full }, true, 'ok'],
    ['依存更新が無ければ fail', { productLiability: full }, false, 'fail'],
    ['データを持つのに取り戻し方が空なら fail', { productLiability: { ...full, recovery: '' } }, true, 'fail'],
    ['けがの恐れありで注意表示が空なら fail', { productLiability: { ...full, injuryRisk: 'possible' } }, true, 'fail'],
    ['未記入は warn', {}, true, 'warn'],
    ['EU に出さないと記録したら skip', { productLiability: { distributesInEu: false } }, false, 'skip'],
  ];
  const fails = [];
  for (const [label, config, updates, want] of cases) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eu-pld-selftest-'));
    try {
      fs.writeFileSync(path.join(root, 'app.config.json'), JSON.stringify(config));
      if (updates) {
        fs.mkdirSync(path.join(root, '.github'));
        fs.writeFileSync(path.join(root, '.github', 'dependabot.yml'), 'version: 2\n');
      }
      const got = euPldReport(root).status;
      if (got !== want) fails.push(`${label}: 期待 ${want} / 実際 ${got}`);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  if (fails.length) {
    console.error(`[check-eu-pld] selftest 失敗:\n  ${fails.join('\n  ')}`);
    return 1;
  }
  console.log(`[check-eu-pld] selftest OK (${cases.length}/${cases.length})`);
  return 0;
}

async function main() {
  if (process.argv.includes('--selftest')) return selftest();
  const mark = { ok: '✓', warn: '!', fail: '✗', skip: '-' };
  if (process.argv.includes('--registry')) {
    const r = checkEuPldRecord({ record: readLib('eu-pld.json') });
    let status = r.status;
    console.log(`${mark[r.status]} EU 製造物責任の決定: ${r.detail}`);
    let terms = [];
    if (process.argv.includes('--online')) {
      terms = await onlineTerms();
      for (const t of terms) {
        console.log(`${mark[t.level]} 利用規約 ${t.names.join('・')} ${t.url}${t.level === 'ok' ? '' : `（直す場所: ${t.repo ?? '不明'}）`}: ${t.msg}`);
        if (t.level === 'fail') status = 'fail';
      }
      const count = (lv) => new Set(terms.filter((t) => t.level === lv).map((t) => t.url)).size;
      console.log(`  → 利用規約 ${new Set(terms.map((t) => t.url)).size} 件: 丸ごと免責 ${count('fail')} 件・要確認 ${count('warn')} 件`);
    }
    const jsonAt = process.argv.indexOf('--json');
    if (jsonAt !== -1 && process.argv[jsonAt + 1]) {
      fs.writeFileSync(process.argv[jsonAt + 1], `${JSON.stringify({ checkedAt: new Date().toISOString(), record: r, terms }, null, 2)}\n`);
    }
    return status === 'fail' ? 1 : 0;
  }
  const r = euPldReport(process.cwd());
  console.log(`${mark[r.status]} EU 製造物責任: ${r.detail}`);
  return r.status === 'fail' ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(await main());
