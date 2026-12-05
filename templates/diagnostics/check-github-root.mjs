#!/usr/bin/env node
// check-github-root.mjs — github 直下（リポが並ぶ親フォルダ）に決まりに無いものがあれば赤（exit 1）にする。
// なぜ: hook（guard-github-root.mjs）は AI が書く瞬間しか見えない。スクリプトの中で作られたフォルダや、
//   ほかのツール（Codex・dot 等）が置いたものは後からこれで拾う（2026-12-05、直下が 93 項目に散らかった件）。
// 使い方: node templates/diagnostics/check-github-root.mjs [--root <github直下>] [--json]
//   node templates/diagnostics/check-github-root.mjs --selftest   ← 毒の直下（決まりに無いフォルダ）で赤になるかを自分で試す
//   --root を省くと、このファイルから上へたどって github 直下を探す。見つからない（クラウドなど github 直下が無い）ときは skip で exit 0。
// 決まりの中身: .claude/hooks/lib/github-root-layout.mjs の ALLOWED（正本は1つ）。

import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { findGithubRoot, strayEntries, HOW_TO_PLACE } from '../../.claude/hooks/lib/github-root-layout.mjs';

const args = process.argv.slice(2);

// 毒の直下を作って、決まりに無いものを拾い・決まりどおりなら拾わないことを確かめる。
function selftest() {
  const base = mkdtempSync(join(tmpdir(), 'check-github-root-'));
  let bad = 0;
  try {
    mkdirSync(join(base, 'web-ios-android'), { recursive: true });
    writeFileSync(join(base, 'CLAUDE.md'), 'x');
    writeFileSync(join(base, 'web-ios-android', 'CLAUDE.md'), 'x');
    mkdirSync(join(base, 'web-ios-android', '.git'));
    writeFileSync(join(base, 'web-ios-android', '.git', 'HEAD'), 'ref: refs/heads/main');
    mkdirSync(join(base, '_outputs'));
    const found = findGithubRoot(join(base, 'web-ios-android'));
    if (found !== base) { bad++; console.log(`  ✗ 直下を見つけられない: ${found}`); }
    if (strayEntries(base).length !== 0) { bad++; console.log(`  ✗ 決まりどおりなのに赤: ${strayEntries(base)}`); }
    mkdirSync(join(base, '_council-outputs'));
    mkdirSync(join(base, 'fake-repo', '.git', 'info'), { recursive: true }); // 偽の .git はリポと数えない
    writeFileSync(join(base, 'run.log'), 'x');
    const s = strayEntries(base);
    for (const want of ['_council-outputs', 'fake-repo', 'run.log']) {
      if (!s.includes(want)) { bad++; console.log(`  ✗ ${want} を拾えない`); }
    }
    if (s.includes('web-ios-android') || s.includes('_outputs')) { bad++; console.log(`  ✗ 置いてよいものまで赤: ${s}`); }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
  console.log(bad ? `[check-github-root] ★selftest 失敗 ${bad}件` : '[check-github-root] selftest OK（6件）');
  process.exit(bad ? 1 : 0);
}
if (args.includes('--selftest')) selftest();

const at = args.indexOf('--root');
const root = at >= 0 ? resolve(args[at + 1]) : findGithubRoot(dirname(fileURLToPath(import.meta.url)));
const json = args.includes('--json');

if (!root) {
  const r = { status: 'skip', reason: 'github 直下が見つからない（この環境には無い）' };
  console.log(json ? JSON.stringify(r) : `[check-github-root] (skip) ${r.reason}`);
  process.exit(0);
}
const strays = strayEntries(root);
if (json) {
  console.log(JSON.stringify({ status: strays.length ? 'fail' : 'pass', root, strays }));
} else if (strays.length) {
  console.log(`[check-github-root] FAIL: ${root} に決まりに無いものが ${strays.length} 件`);
  for (const s of strays) console.log(`  - ${s}`);
  console.log(HOW_TO_PLACE);
} else {
  console.log(`[check-github-root] PASS: ${root} は決まりどおり`);
}
process.exit(strays.length ? 1 : 0);
