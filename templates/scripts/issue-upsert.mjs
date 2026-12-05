#!/usr/bin/env node
// 自動で立てる Issue を「同じ鍵なら1件」にする CLI（#352）。判定は lib/issue-upsert.mjs。GH_TOKEN と gh が要る。
//
//   起きている:   node templates/scripts/issue-upsert.mjs upsert  --key "ci:build.yml" --title "..." --body-file body.md [--label x]...
//   直った:       node templates/scripts/issue-upsert.mjs resolve --key "ci:build.yml" [--comment "..."]
//   山を数える:   node templates/scripts/issue-upsert.mjs pile [--max 30]   （超えたら終了コード 1）
//   どれも --repo owner/name で別のリポを指せる（既定は GITHUB_REPOSITORY か今のリポ）。--dry-run で書かずに表示だけ。
//
// 例（CI が赤になったら1件・緑に戻ったら閉じる）:
//   if: failure()  → upsert --key "ci:${{ github.workflow }}" ...
//   if: success()  → resolve --key "ci:${{ github.workflow }}"

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AUTO_LABEL, PILE_LIMIT, countAutoOpen, planResolve, planUpsert } from './lib/issue-upsert.mjs';

function parseArgs(argv) {
  const o = { cmd: argv[0], labels: [] };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--label') o.labels.push(argv[++i]);
    else if (a === '--dry-run') o.dry = true;
    else if (a.startsWith('--')) o[a.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = argv[++i];
  }
  return o;
}

function repoOf(o) {
  if (o.repo) return o.repo;
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  return execFileSync('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], { encoding: 'utf8' }).trim();
}

function api(args, input, dry) {
  if (dry && args.some((a) => /^(POST|PATCH)$/.test(a))) {
    console.log('[dry-run] gh api', args.join(' '));
    return '{}';
  }
  return execFileSync('gh', ['api', ...args], { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 });
}

/** 1ページずつ全部読む（--paginate は途中で黙って止まることがあるので使わない）。 */
function listAll(repo, query) {
  const out = [];
  for (let page = 1; page <= 50; page++) {
    const raw = api(['-X', 'GET', `repos/${repo}/issues?${query}&per_page=100&page=${page}`]);
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) throw new Error('Issue 一覧が配列ではありません（0件と誤認して重複起票しないよう止めます）');
    out.push(...arr.filter((x) => !x.pull_request));
    if (arr.length < 100) return out;
  }
  throw new Error('Issue が 5000 件を超えました。山の見張りが先に赤になっているはずです');
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  const repo = repoOf(o);
  if (o.cmd === 'pile') {
    const n = countAutoOpen(listAll(repo, 'state=open'));
    const max = Number(o.max ?? PILE_LIMIT);
    console.log(`${n > max ? '✗' : '✓'} ${repo}: 開いている自動起票の Issue ${n} 件（上限 ${max}）`);
    if (n > max) console.log('  → 立てる側に「まとめる・直ったら閉じる」が無い見張りがあります。templates/scripts/issue-upsert.mjs を通してください（#352）');
    process.exit(n > max ? 1 : 0);
  }
  if (!o.key) throw new Error('--key が要ります');
  const issues = listAll(repo, `state=all&labels=${encodeURIComponent(AUTO_LABEL)}`);
  if (o.cmd === 'upsert') {
    if (!o.title || !o.bodyFile) throw new Error('upsert には --title と --body-file が要ります');
    const plan = planUpsert({ issues, key: o.key, title: o.title, body: readFileSync(o.bodyFile, 'utf8') });
    const labels = [AUTO_LABEL, ...o.labels];
    if (plan.op === 'create') {
      const r = JSON.parse(api(['-X', 'POST', `repos/${repo}/issues`, '--input', '-'], JSON.stringify({ title: plan.title, body: plan.body, labels }), o.dry));
      console.log(`起票: #${r.number ?? '?'} ${plan.title}`);
    } else {
      api(['-X', 'PATCH', `repos/${repo}/issues/${plan.number}`, '--input', '-'], JSON.stringify({ title: plan.title, body: plan.body, state: 'open' }), o.dry);
      api(['-X', 'POST', `repos/${repo}/issues/${plan.number}/labels`, '--input', '-'], JSON.stringify({ labels }), o.dry);
      console.log(`${plan.op === 'reopen' ? '開け直し' : '更新'}: #${plan.number}`);
    }
    return;
  }
  if (o.cmd === 'resolve') {
    const plan = planResolve({ issues, key: o.key });
    if (!plan) return console.log('閉じる物なし');
    for (const n of plan.numbers) {
      api(['-X', 'POST', `repos/${repo}/issues/${n}/comments`, '--input', '-'], JSON.stringify({ body: o.comment ?? '直ったのを見張りが確かめたので、自動で閉じます。' }), o.dry);
      api(['-X', 'PATCH', `repos/${repo}/issues/${n}`, '--input', '-'], JSON.stringify({ state: 'closed', state_reason: 'completed' }), o.dry);
      console.log(`閉じた: #${n}`);
    }
    return;
  }
  throw new Error(`知らない命令: ${o.cmd}（upsert / resolve / pile）`);
}

if (process.argv[1] && resolvePath(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}
