#!/usr/bin/env node
/**
 * no-regression-plan.mjs — 動きの写し（probe。features.json の behavior から呼ぶ）。
 * 必須チェック no-regression が、イベントごとにどの検査を走らせるかを JSON で出す。
 * 引数の木（直す前・後）の no-regression-all.mjs を読み込むので、表から検査が黙って抜けたら前後の差で赤になる
 * （check-behavior-kept.mjs。わざとなら PR 本文に「変えてよい: 機能名（理由）」）。
 */
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(process.argv[2] || '.');
const { plan } = await import(pathToFileURL(join(root, 'templates/diagnostics/no-regression-all.mjs')).href);
const out = {};
for (const event of ['pull_request', 'workflow_dispatch', 'schedule', 'deployment_status']) {
  out[event] = plan({ event, root: '.', base: 'origin/main', declareEnv: 'PR_BODY', smoke: 'https://example.com' })
    .map((s) => `${s.file} ${s.args.join(' ')}`);
}
console.log(JSON.stringify(out, null, 1));
