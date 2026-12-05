#!/usr/bin/env node
// 役割: このアプリのリポで、ストアの入力欄のうち「素材がまだ無い欄」を一覧にする。
//   対応表は lib/store-fields.json（App Store・Google Play・Chrome ウェブストアの全部の欄。必須も任意も）。
// なぜ要るか: 任意の欄（ヘッダと検索結果・iPhone Duo のスクショ・Play の動画・CWS のプロモーション タイル）は無くても提出が通るので、
//   言われるまで空のまま公開されていた。りんくの指示（2026-11-09）「必要な画像は入れてほしい。入力項目が増えたら言わなくても入れて。CVR に効く」。
//   ⟹ AI は提出の前にこれを走らせ、空いている欄を自分で埋めてから提出する（docs/ai-rules/10_STORE_FIELDS.md）。
// 使い方:
//   node scripts/check-store-fields.mjs                 # 表で出す
//   node scripts/check-store-fields.mjs --strict        # 必須に加え、CVR の欄が空でも exit 1（提出前の門に使う）
//   STORE_TARGETS=appstore,play node scripts/check-store-fields.mjs   # 出すストアを指定（無ければ app.config 等から推定）
//   node scripts/check-store-fields.mjs --selftest      # 一時フォルダで、全部ある・必須が欠ける・CVR が欠ける(--strict)・ストア不明 の終了コードを確かめる
// 終了コード: 0 = 必須は全部ある（--strict では CVR の欄も全部ある） / 1 = 足りない / 2 = 出すストアが分からない
// ★見るのは「素材がリポにあるか」まで。ストアの画面に上がっているかは、提出後に画面で確かめる。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { detectStoreTargets, evaluateStoreFields } from './lib/store-fields.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export function loadInventory() {
  return JSON.parse(fs.readFileSync(path.join(HERE, 'lib', 'store-fields.json'), 'utf8'));
}

export function makeIo(root) {
  return {
    fileNonEmpty: (rel) => {
      try { return fs.statSync(path.join(root, rel)).size > 0; } catch { return false; }
    },
    listDir: (rel) => {
      try { return fs.readdirSync(path.join(root, rel)); } catch { return null; }
    },
  };
}

export function storeFieldsReport(root, { envTargets = process.env.STORE_TARGETS } = {}) {
  let config = {};
  try { config = JSON.parse(fs.readFileSync(path.join(root, 'app.config.json'), 'utf8')); } catch { /* 無くてもよい */ }
  const targets = detectStoreTargets({ config, envTargets, hasPath: (p) => fs.existsSync(path.join(root, p)) });
  const rows = evaluateStoreFields(loadInventory(), { targets, config, io: makeIo(root) });
  return { targets, rows };
}

const LEVEL = { required: '必須', cvr: 'CVR', when: '条件つき' };

/**
 * --selftest: Chrome ウェブストアの欄を対応表どおりに全部置いた一時フォルダを作り、この CLI 自身を子プロセスで走らせる。
 * 置くファイルは対応表(store-fields.json)から取るので、欄が増えても selftest を直さなくてよい。
 */
function selftest() {
  const fields = loadInventory().stores.cws.fields;
  const fill = (root, skip = () => false) => {
    for (const f of fields) {
      if (skip(f)) continue;
      const file = f.has?.files?.[0];
      const dir = f.has?.dirs?.[0];
      const p = file ? path.join(root, file) : dir ? path.join(root, dir, '1.png') : null;
      if (!p) continue;
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, 'x');
    }
  };
  const run = (root, targets, ...args) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, STORE_TARGETS: targets },
  }).status;
  const firstReq = fields.find((f) => f.level === 'required');
  const firstCvr = fields.find((f) => f.level === 'cvr');
  const roots = [];
  const mk = (skip) => { const r = fs.mkdtempSync(path.join(os.tmpdir(), 'store-fields-selftest-')); roots.push(r); if (skip !== null) fill(r, skip); return r; };
  const fails = [];
  try {
    const full = mk(() => false);
    const noReq = mk((f) => f === firstReq);
    const noCvr = mk((f) => f === firstCvr);
    const empty = mk(null);
    const cases = [
      ['全部ある(--strict)は 0', run(full, 'cws', '--strict'), 0],
      [`必須「${firstReq.label}」が無いのは 1`, run(noReq, 'cws'), 1],
      [`CVR「${firstCvr.label}」が無いのは --strict で 1`, run(noCvr, 'cws', '--strict'), 1],
      ['CVR だけ無いのは --strict なしなら 0', run(noCvr, 'cws'), 0],
      ['出すストアが分からないのは 2', run(empty, ''), 2],
    ];
    for (const [label, got, want] of cases) if (got !== want) fails.push(`${label}: 実際 ${got}`);
  } finally {
    for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
  }
  if (fails.length) {
    console.error(`[check-store-fields] selftest 失敗:\n  ${fails.join('\n  ')}`);
    return 1;
  }
  console.log('[check-store-fields] selftest OK (5/5)');
  return 0;
}

function main() {
  if (process.argv.includes('--selftest')) return selftest();
  const root = process.cwd();
  const strict = process.argv.includes('--strict');
  const { targets, rows } = storeFieldsReport(root);
  if (!targets.length) {
    console.log('出すストアが分からない（app.config.json の stores.ascAppId / playPackageName、ios/・android/・manifest.json が無い）。STORE_TARGETS=appstore,play,cws で指定する');
    return 2;
  }
  let store = '';
  for (const r of rows) {
    if (r.store !== store) { store = r.store; console.log(`\n■ ${r.storeLabel}`); }
    const mark = r.filled ? '✓' : r.level === 'when' ? '·' : r.level === 'required' ? '✗' : '!';
    const extra = r.filled ? '' : [r.make && `作り方: ${r.make}`, r.when && `条件: ${r.when}`, r.note].filter(Boolean).join(' ／ ');
    console.log(`${mark} [${LEVEL[r.level] || r.level}] ${r.label}${r.fill === 'screen' ? '（画面で上げる）' : ''}${extra ? `\n    ${extra}` : ''}`);
  }
  const missReq = rows.filter((r) => !r.filled && r.level === 'required');
  const missCvr = rows.filter((r) => !r.filled && r.level === 'cvr');
  console.log(`\n必須の空き ${missReq.length} ／ CVR の空き ${missCvr.length}（CVR の欄は任意でも、言われなくても埋める: docs/ai-rules/10_STORE_FIELDS.md）`);
  return missReq.length || (strict && missCvr.length) ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) process.exit(main());
