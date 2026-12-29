#!/usr/bin/env node
/**
 * no-regression-all.mjs — ★必須チェック no-regression の中身を1本にまとめた入口（配布用）。
 *
 * ■ なぜ要るか（2026-12-07）
 *   各リポの .github/workflows/no-regression.yml は写しで、検査を1段足すたびに36リポの写しを直す必要があった。
 *   実際、12/6〜12/7 に足した「AIスロップ」「試さず完了（実地:）」の段は、web-ios-android 以外の写しに1つも届いていなかった
 *   （返信サジェスト・linebot の写しを GitHub の API で読んで確かめた）。決まりを足しても他のリポでは止まらない＝ルールが破られる原因。
 *   ⟹ 写しは「この入口を呼ぶ1段」だけにし、何を走らせるかはここ（web-ios-android から毎回取ってくる正本）で決める。
 *     次に検査を足すときは、この表に1行足せば全リポに届く。
 *
 * ■ 使い方（写しの yml から）
 *   node .no-regression-kit/templates/diagnostics/no-regression-all.mjs . --base origin/main --declare-env PR_BODY [--smoke URL]
 *   イベントは GITHUB_EVENT_NAME（無ければ pull_request とみなす）。
 *
 * ■ 終了コード: 0 = 全部合格 / 1 = どれかが赤か測れなかった（必須チェックを通さない）
 */
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * イベントごとに走らせる検査の表（正本）。
 * @returns {{name:string, args:string[]}[]}
 */
export function plan({ event, root, base, declareEnv, smoke }) {
  const pr = event === 'pull_request' || event === 'workflow_dispatch';
  const diffArgs = [root, '--base', base, ...(declareEnv ? ['--declare-env', declareEnv] : [])];
  const steps = [];
  if (pr) {
    steps.push({ name: '頼まれていない削除', file: 'check-unrequested-removal.mjs', args: diffArgs });
    steps.push({ name: '検査・CI の定義を弱めていないか', file: 'check-gate-bypass.mjs', args: diffArgs });
    steps.push({ name: '試さず完了（PR 本文の「実地:」）', file: 'check-real-verification.mjs', args: diffArgs });
    steps.push({ name: 'AIスロップ', file: 'check-ai-slop.mjs', args: diffArgs });
    steps.push({ name: '直しを別の AI がレビューしたか', file: 'check-cross-review.mjs', args: diffArgs });
    steps.push({ name: '決めたこと台帳', file: 'check-decisions-enforced.mjs', args: diffArgs });
    steps.push({ name: '触った機能の動きが前と同じか', file: 'check-behavior-kept.mjs', args: diffArgs });
    steps.push({ name: '直した不具合を先に見つける検査が、直しを外すと赤になるか（左へシフト）', file: 'check-shift-left.mjs', args: diffArgs });
  }
  if (event === 'schedule') {
    steps.push({ name: '7日を超えた未確認', file: 'check-real-verification.mjs', args: ['--weekly'] });
    steps.push({ name: '全部の機能が動くか（週1）', file: 'check-behavior-kept.mjs', args: [root, '--all'] });
  }
  if (event !== 'deployment_status') steps.push({ name: '機能の一覧がそろっているか', file: 'check-features-alive.mjs', args: [root] });
  if (!pr && smoke) steps.push({ name: '本番で各ページが開けるか', file: 'check-features-alive.mjs', args: [root, '--smoke', smoke] });
  return steps;
}

const isMain = Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const argv = process.argv.slice(2);
  const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const valueFlags = new Set(['--base', '--declare-env', '--smoke', '--event']);
  const root = argv.filter((a, i) => !a.startsWith('--') && !valueFlags.has(argv[i - 1]))[0] || '.';
  const event = opt('--event') || process.env.GITHUB_EVENT_NAME || 'pull_request';
  const steps = plan({ event, root, base: opt('--base') || 'origin/main', declareEnv: opt('--declare-env'), smoke: opt('--smoke') || process.env.SMOKE_URL || '' });
  const results = [];
  for (const s of steps) {
    console.log(`\n::group::${s.name}（${s.file}）`);
    const r = spawnSync(process.execPath, [join(HERE, s.file), ...s.args], { stdio: 'inherit', env: process.env });
    console.log('::endgroup::');
    results.push({ ...s, code: r.status == null ? 1 : r.status });
  }
  console.log(`\n[no-regression-all] ${event} の結果:`);
  for (const r of results) console.log(`  ${r.code === 0 ? '✅' : '❌'} ${r.name}${r.code === 0 ? '' : `（終了コード ${r.code}）`}`);
  process.exit(results.some((r) => r.code !== 0) ? 1 : 0);
}
