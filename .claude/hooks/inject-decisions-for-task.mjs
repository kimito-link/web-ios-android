#!/usr/bin/env node
// UserPromptSubmit / PreToolUse / SessionStart(compact) hook。非ブロッキング（常に exit 0・fail-open）。
//
// 役割: 本人の決定（decisions.json）のうち、いまの作業に関係する件の1行だけを、その作業の直前に差し込む。
//   - UserPromptSubmit: 本人の発言が件の triggers.prompt に当たったとき
//   - PreToolUse: 触ろうとしているファイル（Edit/Write 等の file_path）が triggers.path、Bash のコマンドが triggers.command に当たったとき
//   - SessionStart（source=compact）: 会話が要約されたら「出した記録」を忘れ、次に当たったときもう一度出す
//     （要約で前半の差し込みが薄まるため。compact 直後の忘れ 3件の実測に対応）
// なぜ要るか: 忘れの指摘24件のうち13件は「書いてあったのに、その作業のときに目の前に無かった」（2026-12-24 実測。
//   詳しくは lib/decision-triggers.mjs の冒頭）。核をその都度読み直させるより、関係する1〜3行だけを出す方が安く確実。
// トークン節約: 同じセッションで同じ件は1回（lib/notice-once.mjs）。1回に出すのは最大 MAX_LINES 件。
// 無効化: 環境変数 DECISION_INJECT_OFF=1。
// 標準入力(JSON): hook_event_name / session_id / prompt / tool_name / tool_input / source

import { pathToFileURL } from 'node:url';
import { readStdin } from './lib/transcript-reads.mjs';
import { loadDecisions, matchDecisions, decisionLine, ownWords } from './lib/decision-triggers.mjs';
import { firstTime, forgetSession } from './lib/notice-once.mjs';

export const HOOK = 'inject-decisions-for-task';
export const MAX_LINES = 3;
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/** 入力から当てる材料を取り出す（純関数）。 */
export function contextOf(input) {
  const ev = input?.hook_event_name;
  if (ev === 'UserPromptSubmit') return { prompt: ownWords(typeof input.prompt === 'string' ? input.prompt : '') }; // relay の外側の文では当てない
  if (ev === 'PreToolUse') {
    const ti = input.tool_input || {};
    if (EDIT_TOOLS.has(input.tool_name)) return { path: ti.file_path || ti.notebook_path || '' };
    if (input.tool_name === 'Bash') return { command: typeof ti.command === 'string' ? ti.command : '' };
  }
  return null;
}

/**
 * 差し込む文（無ければ null）。seen(id) が true の件は出さない。純関数（seen だけ外から渡す）。
 */
export function noticeFor(input, decisions, seen = () => false) {
  const ctx = contextOf(input);
  if (!ctx) return null;
  const hits = matchDecisions(decisions, ctx).filter((d) => !seen(d.id)).slice(0, MAX_LINES);
  if (hits.length === 0) return null;
  return {
    ids: hits.map((d) => d.id),
    text: ['【この作業に関係する本人の決まり（decisions.json）。守れないなら理由を書いて報告する】', ...hits.map(decisionLine)].join('\n'),
  };
}

export function main(raw = readStdin(), env = process.env) {
  if (env.DECISION_INJECT_OFF === '1') return null;
  let input;
  try {
    input = JSON.parse(raw || '{}');
  } catch {
    return null;
  }
  const sid = input.session_id;
  if (input.hook_event_name === 'SessionStart') {
    if (input.source === 'compact') forgetSession(HOOK, sid);
    return null;
  }
  // 「まだ出していない件」を上から MAX_LINES 件まで。firstTime は呼んだ時点で出したと記録するので、出す件にだけ呼ぶ。
  const ctx = contextOf(input);
  if (!ctx) return null;
  const fresh = new Set();
  for (const d of matchDecisions(loadDecisions(), ctx)) {
    if (fresh.size >= MAX_LINES) break;
    if (firstTime(HOOK, sid, d.id)) fresh.add(d.id);
  }
  if (fresh.size === 0) return null;
  const n = noticeFor(input, loadDecisions().filter((d) => fresh.has(d.id)));
  if (!n) return null;
  return { hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: n.text } };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try {
    const out = main();
    if (out) process.stdout.write(JSON.stringify(out));
  } catch {
    // fail-open
  }
  process.exit(0);
}
