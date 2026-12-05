#!/usr/bin/env node
// @ts-check
/**
 * report-hook-outcomes.mjs — 結末台帳(.loop/hook-outcomes.jsonl)を hook ごとに数える道具（hook ではない）。
 *
 * なぜ要るか(2026-12-05): 注意だけの hook(5本)が効いているのか、出しっぱなしで読まれていないのかを
 *   測る足場が無かった。台帳へ decision:'warn' で残すようにしたので、ここで「出した回数」を数える。
 *   ★settings.json には配線しない(hook ではない)。lib/ に置くのは、check-hooks-wired が .claude/hooks/ 直下だけを
 *   hook として数えるため(直下に置くと孤児 hook 扱いになる)。
 *
 * 数えるもの(hook ごと):
 *   回数 … deny / warn ほかの件数
 *   セッション数 … その hook が1回以上出たセッションの数
 *   1回で済んだセッション … そのセッションで1回だけ出た数。★「従われた」の代わりの目安にすぎない
 *     (2回目が出なかった＝同じことを繰り返さなかった、とは言えるが、注意を読んで直したかは台帳からは分からない)。
 *   理由の内訳 … reasonCategory ごとの件数
 *
 * 使い方:
 *   node .claude/hooks/lib/report-hook-outcomes.mjs                 # cwd のリポの台帳
 *   node .claude/hooks/lib/report-hook-outcomes.mjs <台帳 or リポ>… # 複数のリポをまとめて
 *   node .claude/hooks/lib/report-hook-outcomes.mjs --days 7 --json
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseLedger, validateRecord } from './outcome-ledger-core.mjs';

/**
 * 台帳の行を hook ごとに集計する(純関数)。形の壊れた行は数えない。
 * @param {Array<Record<string, any>>} entries
 * @param {{ sinceMs?: number }} [opt]
 */
export function summarize(entries, opt = {}) {
  /** @type {Record<string, { total: number, decisions: Record<string, number>, reasons: Record<string, number>, perSession: Record<string, number>, last: string }>} */
  const by = {};
  for (const e of entries) {
    if (!validateRecord(e).ok) continue;
    if (opt.sinceMs && Date.parse(e.at) < opt.sinceMs) continue;
    const h = (by[e.hook] ||= { total: 0, decisions: {}, reasons: {}, perSession: {}, last: '' });
    h.total++;
    h.decisions[e.decision] = (h.decisions[e.decision] || 0) + 1;
    h.reasons[e.reasonCategory] = (h.reasons[e.reasonCategory] || 0) + 1;
    h.perSession[e.sessionId] = (h.perSession[e.sessionId] || 0) + 1;
    if (e.at > h.last) h.last = e.at;
  }
  return Object.entries(by)
    .map(([hook, h]) => {
      const counts = Object.values(h.perSession);
      return {
        hook,
        total: h.total,
        decisions: h.decisions,
        sessions: counts.length,
        onceOnlySessions: counts.filter((n) => n === 1).length,
        reasons: h.reasons,
        last: h.last,
      };
    })
    .sort((a, b) => b.total - a.total || a.hook.localeCompare(b.hook));
}

/** 表にする(人とAIが1回読めば分かる形)。 */
export function formatTable(rows) {
  if (rows.length === 0) return '台帳に記録がありません。';
  const lines = ['hook | 回数(内訳) | セッション | 1回で済んだ | 理由 | 最後'];
  for (const r of rows) {
    const dec = Object.entries(r.decisions).map(([k, v]) => `${k} ${v}`).join(' / ');
    const rea = Object.entries(r.reasons).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ');
    lines.push(`${r.hook} | ${r.total}(${dec}) | ${r.sessions} | ${r.onceOnlySessions} | ${rea} | ${r.last.slice(0, 16)}`);
  }
  return lines.join('\n');
}

function ledgerPathOf(p) {
  const abs = resolve(p);
  try {
    if (statSync(abs).isDirectory()) return join(abs, '.loop', 'hook-outcomes.jsonl');
  } catch {
    return abs;
  }
  return abs;
}

function main(argv) {
  const json = argv.includes('--json');
  const di = argv.indexOf('--days');
  const days = di >= 0 ? Number(argv[di + 1]) : 0;
  const targets = argv.filter((a, i) => !a.startsWith('--') && !(di >= 0 && i === di + 1));
  const paths = (targets.length ? targets : [process.cwd()]).map(ledgerPathOf);
  const entries = [];
  const missing = [];
  for (const p of paths) {
    if (!existsSync(p)) {
      missing.push(p);
      continue;
    }
    entries.push(...parseLedger(readFileSync(p, 'utf8')));
  }
  const rows = summarize(entries, days > 0 ? { sinceMs: Date.now() - days * 86400000 } : {});
  if (json) process.stdout.write(JSON.stringify({ ledgers: paths, missing, rows }, null, 2) + '\n');
  else {
    if (missing.length) process.stdout.write(`(台帳が無い: ${missing.join(', ')})\n`);
    process.stdout.write(formatTable(rows) + '\n');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
