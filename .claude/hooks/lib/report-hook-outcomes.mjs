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
 *   node .claude/hooks/lib/report-hook-outcomes.mjs --days 14 --decide  # 注意だけの hook 5本の判定(Issue #320)
 *
 * --decide の判定(2026-12-05・Issue #320。人に聞かずに決めるための決まり。数字を変えるならここと test を一緒に):
 *   defer   … その hook の出たセッションが MIN_SESSIONS 未満、またはどの注意 hook も MIN_SESSIONS に届いていない(台帳が育っていない)。判断を先送りする
 *   promote … 出たセッションのうち REPEAT_RATE 以上で同じセッションに2回以上出た＝読まれていない → 拒否へ格上げか CI へ移す
 *   retire  … 他の注意 hook は MIN_SESSIONS 以上出ているのに、この hook は期間中0件 → 守るべき場面が来ていない。廃止候補
 *   keep    … 出てはいるが大半が1回で済んでいる → そのまま
 *   ★「1回で済んだ」は従われた証拠ではない(上の注)。だから keep は「今のままでよい」までで、効いている証明ではない。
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

/** Issue #320 の対象: 注意だけの hook 5本(PR #319 で warn を台帳へ残すようにしたもの)。 */
export const WARN_ONLY_HOOKS = [
  'check-write-preceded-by-search',
  'check-target-file-reachability',
  'check-commit-preceded-by-verification',
  'check-new-rule-has-machine-check',
  'warn-large-tool-output',
];
export const MIN_SESSIONS = 5;
export const REPEAT_RATE = 0.5;

/**
 * 注意だけの hook を「格上げ / そのまま / 廃止候補 / 先送り」に振り分ける(純関数)。
 * @param {ReturnType<typeof summarize>} rows summarize の結果(期間で絞った後)
 * @param {{ hooks?: string[], minSessions?: number, repeatRate?: number }} [opt]
 */
export function decide(rows, opt = {}) {
  const hooks = opt.hooks || WARN_ONLY_HOOKS;
  const minSessions = opt.minSessions ?? MIN_SESSIONS;
  const repeatRate = opt.repeatRate ?? REPEAT_RATE;
  const byHook = Object.fromEntries(rows.map((r) => [r.hook, r]));
  // 0件を「廃止」と読んでよいのは、他の注意 hook が十分なセッション数で出ている(＝記録の仕組みが動いている)ときだけ。
  const enough = hooks.some((h) => (byHook[h]?.sessions || 0) >= minSessions && (byHook[h]?.decisions?.warn || 0) > 0);
  return hooks.map((hook) => {
    const r = byHook[hook];
    const warns = r?.decisions?.warn || 0;
    const sessions = r?.sessions || 0;
    const repeated = sessions - (r?.onceOnlySessions || 0);
    const rate = sessions ? repeated / sessions : 0;
    const base = { hook, warns, sessions, repeatedSessions: repeated, repeatRate: Math.round(rate * 100) / 100 };
    if (!enough) return { ...base, verdict: 'defer', why: `どの注意 hook も出たセッションが ${minSessions} 未満(記録が始まったばかり・台帳が別の PC にある)。先送り` };
    if (warns === 0) return { ...base, verdict: 'retire', why: '他の注意 hook は出ているのに期間中0件。廃止候補' };
    if (sessions < minSessions) return { ...base, verdict: 'defer', why: `出たセッションが ${sessions}（${minSessions} 未満）。件数が少なすぎるので先送り` };
    if (rate >= repeatRate) return { ...base, verdict: 'promote', why: `出たセッションの ${Math.round(rate * 100)}% で2回以上＝読まれていない。拒否へ格上げか CI へ移す` };
    return { ...base, verdict: 'keep', why: `大半(${Math.round((1 - rate) * 100)}%)のセッションで1回で済んでいる。そのまま` };
  });
}

/** decide の結果を表にする。 */
export function formatVerdicts(verdicts) {
  const lines = ['hook | 判定 | 注意 | セッション | 2回以上出たセッション | 理由'];
  for (const v of verdicts) lines.push(`${v.hook} | ${v.verdict} | ${v.warns} | ${v.sessions} | ${v.repeatedSessions} | ${v.why}`);
  return lines.join('\n');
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
  const wantDecide = argv.includes('--decide');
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
  const verdicts = wantDecide ? decide(rows) : undefined;
  if (json) process.stdout.write(JSON.stringify({ ledgers: paths, missing, rows, ...(verdicts ? { verdicts } : {}) }, null, 2) + '\n');
  else {
    if (missing.length) process.stdout.write(`(台帳が無い: ${missing.join(', ')})\n`);
    process.stdout.write((verdicts ? formatVerdicts(verdicts) : formatTable(rows)) + '\n');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
