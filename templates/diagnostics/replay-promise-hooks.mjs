#!/usr/bin/env node
// replay-promise-hooks.mjs — guard-task-conditions（Stop）と guard-unsourced-claim を、過去の会話記録に当てて数える道具（hook ではない）。
// 何回止めるか・どれを止めるかを見て、誤検知で作業が止まりすぎないかを確かめる（2026-12-29 導入時と、1週後の見直しに使う）。
//
//   node templates/diagnostics/replay-promise-hooks.mjs [--days 14] [--dir ~/.claude/projects] [--out result.json]
// 出力: 件数の要約（標準出力）と、止めた例（--out の JSON。本人の発言の頭・返事の頭・理由）。
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { judgeStop, CONDITION_RE } from '../../.claude/hooks/guard-task-conditions.mjs';
import { humanText } from '../../.claude/hooks/guard-decision-recorded.mjs';
import { judge as judgeClaim, collect } from '../../.claude/hooks/guard-unsourced-claim.mjs';
import { ownWords } from '../../.claude/hooks/lib/decision-triggers.mjs';

const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i >= 0 ? process.argv[i + 1] : d;
};
const days = Number(arg('--days', '14'));
const root = arg('--dir', join(homedir(), '.claude', 'projects'));
const out = arg('--out', '');
const since = Date.now() - days * 86400000;

function* files(dir) {
  if (!existsSync(dir)) return;
  for (const n of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, n.name);
    if (n.isDirectory()) yield* files(p);
    else if (n.name.endsWith('.jsonl') && statSync(p).mtimeMs >= since) yield p;
  }
}

const lastText = (entries) => {
  for (let i = entries.length - 1; i >= 0; i--) {
    const c = entries[i]?.message?.content;
    if (entries[i]?.type !== 'assistant' || !Array.isArray(c)) continue;
    const t = c.filter((b) => b?.type === 'text').map((b) => b.text).join('\n');
    if (t) return t;
  }
  return '';
};

const stats = { files: 0, turns: 0, conditionSaid: 0, stopCondition: 0, claimStop: 0, claimR: 0, claimN: 0 };
const examples = [];
for (const f of files(root)) {
  stats.files++;
  const entries = [];
  for (const line of readFileSync(f, 'utf8').split('\n')) {
    try {
      if (line) entries.push(JSON.parse(line));
    } catch {}
  }
  const humanIdx = entries.map((e, i) => (humanText(e) !== null ? i : -1)).filter((i) => i >= 0);
  for (let k = 0; k < humanIdx.length; k++) {
    const end = k + 1 < humanIdx.length ? humanIdx[k + 1] : entries.length;
    const turn = entries.slice(0, end);
    stats.turns++;
    const said = ownWords(humanText(entries[humanIdx[k]])).slice(0, 600);
    if (CONDITION_RE.test(said)) stats.conditionSaid++;
    const reply = lastText(entries.slice(humanIdx[k], end));
    const s = judgeStop(turn, reply);
    if (s.block) {
      stats.stopCondition++;
      examples.push({ hook: 'task-conditions', file: f.split(/[\\/]/).slice(-2).join('/'), human: said.slice(0, 200), reply: reply.slice(0, 200) });
    }
    const why = reply ? judgeClaim(reply, collect(turn)) : null;
    if (why) {
      stats.claimStop++;
      if (why.startsWith('(R)')) stats.claimR++;
      else stats.claimN++;
      examples.push({ hook: 'unsourced-claim', file: f.split(/[\\/]/).slice(-2).join('/'), human: said.slice(0, 120), reply: reply.slice(0, 300), why: why.slice(0, 160) });
    }
  }
}
console.log(JSON.stringify(stats));
if (out) writeFileSync(out, JSON.stringify({ stats, examples }, null, 1));
