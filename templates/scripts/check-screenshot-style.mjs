#!/usr/bin/env node
// 役割: このアプリのリポで、ストアのスクショ計画(store-assets/screenshot-plan.json)が「明るい背景・短い見出し」になっているかを見る。
// なぜ要るか: 背景が濃く説明文の多いスクショは、明るい背景＋短い見出しより転換率が低かった公開事例がある(16.66%→21.97%、1件の事例)。
//   キットの金型が濃い背景を既定にしていたので、作るたびに同じ見た目に戻っていた。りんくの指示(2026-11-25「全体設計にいれて」)。
//   ルール本文: docs/ai-rules/10_STORE_FIELDS.md §4、判定の部品: lib/screenshot-style.mjs
// 使い方:
//   node scripts/check-screenshot-style.mjs   # 点検(lint-pre-submission の CHECK 38 と同じ判定)
//   node scripts/check-screenshot-style.mjs --selftest  # 一時フォルダの計画で、明るく短いものが通り、暗く長いものが赤になるかを確かめる
// 終了コード: 0 = ok / warn / skip、1 = fail
// ★見ているのは計画(文字数・色)まで。出来た画像そのものの見た目は、作った後に AI が画像を開いて確かめる(10 §1-4)。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { SCREENSHOT_PLAN_PATH, checkScreenshotStyle } from './lib/screenshot-style.mjs';

export function screenshotStyleReport(root) {
  let brandPrimary;
  try {
    brandPrimary = JSON.parse(fs.readFileSync(path.join(root, 'app.config.json'), 'utf8'))?.brand?.primaryColor;
  } catch { /* 無くてもよい */ }
  const file = process.env.SCREENSHOT_PLAN || path.join(root, SCREENSHOT_PLAN_PATH);
  let plan = null;
  let planError;
  if (fs.existsSync(file)) {
    try { plan = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { planError = e.message; }
  }
  return checkScreenshotStyle({ plan, planError, brandPrimary });
}

/** --selftest: 一時フォルダに計画を置き、screenshotStyleReport が正常で ok・異常で fail・計画なしで skip になるか。 */
function selftest() {
  delete process.env.SCREENSHOT_PLAN; // 外の指定で別のファイルを読まない
  const good = { framedCaptions: { 1: { headline: '記録が届く' } } };
  const cases = [
    ['明るい背景・短い見出しは ok', good, 'ok'],
    ['暗い背景は fail', { ...good, framedStyle: { bgTop: '#101010', bgBottom: '#000000' } }, 'fail'],
    ['長い見出しは fail', { framedCaptions: { 1: { headline: 'とても長い見出しをここに書いて一行に収まらない形にする' } } }, 'fail'],
    ['計画が無いリポは skip', null, 'skip'],
  ];
  const fails = [];
  for (const [label, plan, want] of cases) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'screenshot-style-selftest-'));
    try {
      if (plan) {
        fs.mkdirSync(path.join(root, path.dirname(SCREENSHOT_PLAN_PATH)), { recursive: true });
        fs.writeFileSync(path.join(root, SCREENSHOT_PLAN_PATH), JSON.stringify(plan));
      }
      const got = screenshotStyleReport(root).status;
      if (got !== want) fails.push(`${label}: 期待 ${want} / 実際 ${got}`);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  if (fails.length) {
    console.error(`[check-screenshot-style] selftest 失敗:\n  ${fails.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`[check-screenshot-style] selftest OK (${cases.length}/${cases.length})`);
  process.exit(0);
}

function main() {
  if (process.argv.includes('--selftest')) selftest();
  const r = screenshotStyleReport(process.cwd());
  const mark = { ok: '✓', warn: '!', skip: '-', fail: '✗' }[r.status] ?? '?';
  console.log(`${mark} ${r.name}: ${r.status === 'ok' || r.status === 'skip' ? r.detail : ''}`);
  for (const p of r.problems) console.log(`   - ${p}`);
  if (r.status === 'fail') {
    console.log('\n直し方: 見出しを短くする(1行13字・2行まで、補足は無しか20字まで)／背景を明るい色にする(framedStyle を消せば既定の明るい色)。');
    console.log('自分のアプリの A/B で別の見た目が勝ったなら、framedStyle.abTestEvidence に結果(URL か 数字と日付)を書く。');
  }
  process.exit(r.status === 'fail' ? 1 : 0);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
