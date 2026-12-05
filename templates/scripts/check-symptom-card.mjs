#!/usr/bin/env node
/**
 * check-symptom-card.mjs — 症状カード(JSON)が「AIに渡してよい形」かを検査する CLI（3値 exit）。
 *
 * 使い方: node scripts/check-symptom-card.mjs <カード.json | ディレクトリ> [...]
 *         node scripts/check-symptom-card.mjs --selftest   # 一時フォルダの正しいカードで 0・値の漏れたカードで 1・空で 2 になるかをこの CLI 自身で確かめる
 *   ディレクトリを渡すと直下の *.json を全部検査する。ループのランナーが、AIを呼ぶ前に必ず通す入口。
 * 終了コード: 0=全部合格 / 1=1件でも違反（読めない・JSONでない・許可外を含む） / 2=検査対象が1件も無い（測れていない＝緑ではない）
 * 判定の本体は lib/symptom-card-core.mjs。ここは読み込みと出力だけ。違反の出力にカードの**値は載せない**（パスと規則名だけ）。
 */
import { readdirSync, readFileSync, statSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EXIT } from './lib/instrument-core.mjs';
import { validateSymptomCard } from './lib/symptom-card-core.mjs';

/** @param {string} p */
function collect(p) {
  if (!existsSync(p)) return [];
  if (statSync(p).isDirectory()) return readdirSync(p).filter((f) => f.endsWith('.json')).map((f) => join(p, f));
  return [p];
}

/** --selftest: 一時フォルダにカードを書き、この CLI 自身を子プロセスで走らせて終了コードを見る（読み込み・判定・出力の全部を通す）。 */
function selftest() {
  const dir = mkdtempSync(join(tmpdir(), 'symptom-card-selftest-'));
  const good = { schema: 1, id: 'comment-lag', project: 'tsuioku', source: 'adapter', verdict: 'warn', version: '1.2.3', at: '2026-10-18T05:30:00Z', metrics: { commentCount: 120, p95Ms: 840 } };
  const run = (...a) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...a], { encoding: 'utf8' }).status;
  const fails = [];
  try {
    writeFileSync(join(dir, 'good.json'), JSON.stringify(good));
    writeFileSync(join(dir, 'leak.json'), JSON.stringify({ ...good, commentText: '本文がそのまま入っている' }));
    writeFileSync(join(dir, 'broken.json'), '{ not json');
    mkdirSync(join(dir, 'empty'));
    const cases = [
      ['正しいカードは 0', run(join(dir, 'good.json')), EXIT.PASS],
      ['許可外のキー（本文の漏れ）を含むカードは 1', run(join(dir, 'leak.json')), EXIT.FAIL],
      ['JSON でないカードは 1', run(join(dir, 'broken.json')), EXIT.FAIL],
      ['カードが1件も無いのは 2（緑にしない）', run(join(dir, 'empty')), EXIT.INCONCLUSIVE],
    ];
    for (const [label, got, want] of cases) if (got !== want) fails.push(`${label}: 実際 ${got}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (fails.length) {
    console.error(`[check-symptom-card] selftest 失敗:\n  ${fails.join('\n  ')}`);
    process.exit(EXIT.FAIL);
  }
  console.log('[check-symptom-card] selftest OK (4/4)');
  process.exit(EXIT.PASS);
}
if (process.argv.includes('--selftest')) selftest();

const targets = process.argv.slice(2).flatMap(collect);
if (targets.length === 0) {
  console.error('[check-symptom-card] 検査対象のカードが1件も無い（測れていない。緑ではない）');
  process.exit(EXIT.INCONCLUSIVE);
}

let red = 0;
for (const file of targets) {
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    console.error(`✗ ${file}: 読めない`);
    red++;
    continue;
  }
  let card;
  try {
    card = JSON.parse(raw);
  } catch {
    console.error(`✗ ${file}: JSONとして読めない`);
    red++;
    continue;
  }
  const { ok, violations } = validateSymptomCard(card, { byteLength: Buffer.byteLength(raw) });
  if (ok) {
    console.log(`✓ ${file}`);
  } else {
    red++;
    console.error(`✗ ${file}`);
    for (const x of violations) console.error(`    ${x.path}: ${x.rule}`);
  }
}
console.log(red === 0 ? `[check-symptom-card] ${targets.length}件すべて合格` : `[check-symptom-card] ${red}/${targets.length}件が違反（AIへ渡さない）`);
process.exit(red === 0 ? EXIT.PASS : EXIT.FAIL);
