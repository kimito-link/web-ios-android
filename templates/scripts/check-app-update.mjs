#!/usr/bin/env node
// 役割: アプリ（iOS・Android）と Chrome 拡張に「新しい版が出たら更新を案内する」仕組みが入っているかを見る。
// なぜ要るか: りんくの指示（2026-12-22「新しい版が出たら更新を促す」対象: iOS・Android・Chrome 拡張のすべて）。
//   2026-12-22 に org を検索したら、案内があったのはゆっくりエクソソームと Voice（どちらも自前）だけだった。
//   ルール本文: docs/ai-rules/22_APP_UPDATE_PROMPT.md、金型: templates/app-update/
// 使い方:
//   node scripts/check-app-update.mjs            # このリポ（lint CHECK 41 と同じ判定）
//   node scripts/check-app-update.mjs <dir>      # ほかのフォルダ
//   node scripts/check-app-update.mjs --selftest # 一時フォルダで、入っているリポが通り・無いリポが赤になるか
// 終了コード: 0 = ok / warn / skip、1 = fail

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkAppUpdate } from './lib/app-update-check.mjs';

const SRC_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.vue', '.svelte', '.html', '.json', '.kt', '.java', '.gradle', '.kts', '.swift']);
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.next', '.nuxt', '.vercel', '.wrangler', '.turbo', '.cache', 'dist', 'build', 'out', 'coverage',
  'Pods', 'DerivedData', '.gradle', 'docs', '_docs', '.claude', '.agent', 'templates', 'store-assets', 'www',
]);
const TEST_DIRS = new Set(['test', 'tests', '__tests__', 'e2e']);
const isTestName = (n) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(n);

/** ソース・テスト・拡張の manifest・app-release.json を集める。 */
export function collect(root, { maxBytes = 1_500_000 } = {}) {
  const sources = [];
  const tests = [];
  const extensionManifests = [];
  let extensionVersion = null;
  let release = null;
  let releasePath = null;
  const walk = (dir, inTest) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(full, inTest || TEST_DIRS.has(e.name));
        continue;
      }
      if (!SRC_EXT.has(path.extname(e.name).toLowerCase()) && e.name !== 'build.gradle') continue;
      let text;
      try {
        if (fs.statSync(full).size > maxBytes) continue;
        text = fs.readFileSync(full, 'utf8');
      } catch { continue; }
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (e.name === 'manifest.json' && /"manifest_version"\s*:\s*3/.test(text)) {
        extensionManifests.push(rel);
        try { extensionVersion ??= JSON.parse(text).version ?? null; } catch { /* 読めなければ版は問わない */ }
      }
      if (e.name === 'app-release.json' && !release) {
        try { release = JSON.parse(text); releasePath = rel; } catch { releasePath = rel; }
      }
      if (e.name === 'package.json' || e.name === 'package-lock.json') {
        sources.push({ path: rel, text });
        continue;
      }
      if (inTest || isTestName(e.name)) tests.push({ path: rel, text });
      else sources.push({ path: rel, text });
    }
  };
  walk(root, false);
  return { sources, tests, extensionManifests, extensionVersion, release, releasePath };
}

export function appUpdateReport(root) {
  let config = null;
  try { config = JSON.parse(fs.readFileSync(path.join(root, 'app.config.json'), 'utf8')); } catch { /* 無ければ拡張だけを見る */ }
  return checkAppUpdate({ config, ...collect(root) });
}

/** --selftest: 一時フォルダで期待どおりの判定になるか。 */
function selftest() {
  const config = { stores: { ascAppId: '6775201794', playPackageName: 'com.example.app', marketingVersion: '1.3.0' } };
  const kitSrc = "import { decideUpdatePrompt } from './update-core.mjs';\n";
  const kitTest = "import { decideUpdatePrompt } from '../src/update-core.mjs';\n";
  const notes = { notes: { '1.3.0': '検索が速くなりました' } };
  const cases = [
    ['金型・一言・試験がそろえば ok', { 'app.config.json': config, 'src/update.mjs': kitSrc, 'test/update.test.mjs': kitTest, 'public/app-release.json': notes }, 'ok'],
    ['案内が無ければ fail（決まり7）', { 'app.config.json': config, 'src/main.mjs': 'console.log(1)\n' }, 'fail'],
    ['出す版の一言が無ければ fail（決まり3）', { 'app.config.json': config, 'src/update.mjs': kitSrc, 'test/update.test.mjs': kitTest, 'public/app-release.json': { notes: { '1.2.0': '前の版' } } }, 'fail'],
    ['試験が無ければ warn（決まり8）', { 'app.config.json': config, 'src/update.mjs': kitSrc, 'public/app-release.json': notes }, 'warn'],
    ['自前の案内は warn', { 'app.config.json': config, 'src/app-update.js': "fetch('/app-release.json')\n", 'test/a.test.mjs': 'app-update' }, 'warn'],
    ['拡張で知らせが無ければ fail', { 'extension/manifest.json': { manifest_version: 3, version: '2.0.0' }, 'extension/sw.js': 'chrome.runtime.onInstalled.addListener(()=>{})\n' }, 'fail'],
    ['拡張で onUpdateAvailable があれば ok', { 'extension/manifest.json': { manifest_version: 3, version: '2.0.0' }, 'extension/sw.js': 'chrome.runtime.onUpdateAvailable.addListener(()=>{})\n', 'test/sw.test.mjs': 'onUpdateAvailable' }, 'ok'],
    ['ストアに出すものが無ければ skip', { 'app.config.json': { stores: { ascAppId: '<まだ>', playPackageName: '<まだ>' } } }, 'skip'],
  ];
  const fails = [];
  for (const [label, files, want] of cases) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'app-update-selftest-'));
    try {
      for (const [rel, body] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), typeof body === 'string' ? body : JSON.stringify(body));
      }
      const r = appUpdateReport(root);
      if (r.status !== want) fails.push(`${label}: 期待 ${want} / 実際 ${r.status}（${r.detail}）`);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  if (fails.length) {
    console.error(`[check-app-update] selftest 失敗:\n  ${fails.join('\n  ')}`);
    return 1;
  }
  console.log(`[check-app-update] selftest OK (${cases.length}/${cases.length})`);
  return 0;
}

function main() {
  if (process.argv.includes('--selftest')) return selftest();
  const dir = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? process.cwd();
  const r = appUpdateReport(path.resolve(dir));
  const mark = { ok: '✓', warn: '!', fail: '✗', skip: '-' };
  console.log(`${mark[r.status]} ${r.name}: ${r.detail}`);
  return r.status === 'fail' ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(main());
