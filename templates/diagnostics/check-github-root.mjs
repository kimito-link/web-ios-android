#!/usr/bin/env node
// check-github-root.mjs — github 直下（リポが並ぶ親フォルダ）に決まりに無いものがあれば赤（exit 1）にする。
// なぜ: hook（guard-github-root.mjs）は AI が書く瞬間しか見えない。スクリプトの中で作られたフォルダや、
//   ほかのツール（Codex・dot 等）が置いたものは後からこれで拾う（2026-12-05、直下が 93 項目に散らかった件）。
// 使い方: node templates/diagnostics/check-github-root.mjs [--root <github直下>] [--json]
//   --root を省くと、このファイルから上へたどって github 直下を探す。見つからない（クラウドなど github 直下が無い）ときは skip で exit 0。
// 決まりの中身: .claude/hooks/lib/github-root-layout.mjs の ALLOWED（正本は1つ）。

import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findGithubRoot, strayEntries, HOW_TO_PLACE } from '../../.claude/hooks/lib/github-root-layout.mjs';

const args = process.argv.slice(2);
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
