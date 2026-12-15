#!/usr/bin/env node
// nudge-delegate-verifiable.mjs — 検査で合否が出る手作業を Claude が自分で続けていたら、その場でほかの頭脳へ回させる。
//
// なぜ（2026-12-16 会社PC実測、docs/ai-workflows/tools/delegation-audit.mjs）:
//   12/01〜16 の Claude セッション 519本・編集 1,019回に対し、dispatch の実行は 230回（日に0〜15回、12/05だけ102回）。
//   検査（vitest・pytest・check-*.mjs など）を走らせながら自分で3回以上編集し、dispatch を1回も呼ばなかった会話が
//   33本・編集281回あった。委譲は CLAUDE.md の文章と UserPromptSubmit の残り枠案内（1回だけ）頼みで、
//   手を動かし始めた瞬間に「これは回せる仕事だ」と知らせる仕組みが無かった。
//
// すること（1セッションごと。状態は tmpdir の小さな JSON）:
//   PostToolUse(Bash|PowerShell): 検査コマンド・dispatch・job への投入を数える。
//   PostToolUse(編集): 検査を1回以上走らせ・委譲0回・編集が NOTE_AT 回目 → 回し方を1回だけ足す（additionalContext）。
//   PreToolUse(編集):  同じ条件で編集が STOP_AT 回目 → 1回だけ止める。判断の仕事として続けるなら同じ編集を出し直せば通る。
//   一度でも dispatch / job 投入をしたセッションでは何もしない。
// 対象外: dispatch から起動された Claude（DISPATCH_CHILD=1）・無効化 NUDGE_DELEGATE_DISABLE=1。fail-open。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readStdin } from './lib/transcript-reads.mjs';
import { EDIT_TOOLS, classifyBash, verifyHint } from './lib/delegation-signals.mjs';

export const NOTE_AT = 3;
export const STOP_AT = 10;
// 枠が苦しいとき（inject-ai-budget-mode の段階が 節約・強い節約・ほぼ空）。2026-12-16 りんく「ようりょうきびしいので
// いちいち外部に振ってと伝えて指示してます」: 毎回言われなくても、最初の編集で回し方を出し、3回目で止める。
export const TIGHT_NOTE_AT = 1;
export const TIGHT_STOP_AT = 3;
const TIGHT_LEVELS = new Set(['save', 'strict', 'empty']);
const LEVEL_MAX_AGE_MS = 6 * 3600e3;

/** inject-ai-budget-mode が書いた段階から「枠が苦しいか」（純関数）。古い・読めない段階は苦しくない扱い。 */
export function isTight(levelInfo, now = Date.now()) {
  return !!levelInfo && !levelInfo.stale && TIGHT_LEVELS.has(levelInfo.level) && now - (levelInfo.at || 0) < LEVEL_MAX_AGE_MS;
}

export function routeText({ cloud, cwd, verify }) {
  const v = verify || '<合否を決めるコマンド>';
  const issue =
    `待たずに次へ進む道: Issue の本文に \`verify: ${v}\` の行を書き、ラベル ai-task を付ける。` +
    `verify: 行がある Issue は Claude ではなく会社PCの job-runner が拾い、grok → 無料の頭脳…の順（dispatch の AUTO_CHAIN）で下書きPRにする。`;
  if (cloud) return issue;
  return (
    `PC の道: python docs/ai-workflows/tools/dispatch.py --brain auto --cwd "${cwd || '.'}" --verify "${v}" "<やること>"（結果はログの要点だけ読んで検品）。\n` +
    issue
  );
}

/** 状態を進め、出す結果を返す（純関数）。 */
export function judge(input, state = {}, env = {}, tight = false) {
  const noteAt = tight ? TIGHT_NOTE_AT : NOTE_AT;
  const stopAt = tight ? TIGHT_STOP_AT : STOP_AT;
  const st = { edits: state.edits || 0, checks: state.checks || 0, delegated: state.delegated || 0,
    lastCheck: state.lastCheck || '', noted: !!state.noted, stopped: !!state.stopped };
  if (!input || typeof input !== 'object' || env.DISPATCH_CHILD === '1') return { out: null, state: st };
  const ev = String(input.hook_event_name || 'PostToolUse');
  const tool = String(input.tool_name || '');
  const cloud = env.CLAUDE_CODE_REMOTE === 'true';
  if (/^(Bash|PowerShell)$/.test(tool)) {
    if (ev !== 'PostToolUse') return { out: null, state: st };
    const k = classifyBash(input.tool_input?.command);
    if (k === 'dispatch' || k === 'job') st.delegated++;
    else if (k === 'check') { st.checks++; st.lastCheck = verifyHint(input.tool_input?.command); }
    return { out: null, state: st };
  }
  // 検査をまだ走らせていない編集: ふだんは黙る。枠が苦しいときは「合否を決めるコマンドを1つ決めて回す」案内だけ出す（止めはしない）
  if (!EDIT_TOOLS.has(tool) || st.delegated > 0 || (st.checks === 0 && !tight)) return { out: null, state: st };
  const route = routeText({ cloud, cwd: input.cwd, verify: st.lastCheck });
  if (ev === 'PreToolUse') {
    if (st.stopped || st.checks === 0 || st.edits + 1 < stopAt) return { out: null, state: st };
    st.stopped = true;
    return {
      state: st,
      out: { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason:
        `[手を動かす仕事はほかの頭脳へ] 検査（${st.lastCheck}）で合否が出る作業を、委譲0回のまま自分で${stopAt}回目の編集に入ろうとしています。` +
        `残りが機械判定できる直し・テスト足し・置き換えなら、ここで渡してください。\n${route}\n` +
        `判断・設計・見た目・文言の仕事で自分で続けるべきなら、同じ編集をもう一度出してください（このセッションでは2度と止めません）。` } },
    };
  }
  st.edits++;
  if (st.noted || st.edits < noteAt) return { out: null, state: st };
  st.noted = true;
  return {
    state: st,
    out: { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext:
      `[手を動かす仕事はほかの頭脳へ] ${st.checks ? `検査（${st.lastCheck}）を走らせながら` : ''}自分で${st.edits}回編集しました。${tight ? 'いま Claude の週の枠が苦しい段階です。' : ''}合否が検査で決まる仕事は Claude の枠を使わずに回せます。\n${route}\n` +
      `判断・設計・見た目の仕事ならこのまま続けてよい（正本: docs/ai-workflows/MULTI-BRAIN-HOWTO.md §1h）。` } },
  };
}

function stateFile(sid) {
  return join(tmpdir(), 'claude-nudge-delegate', `${String(sid || 'unknown').replace(/[^\w-]/g, '_').slice(0, 80)}.json`);
}

async function main() {
  if (process.env.NUDGE_DELEGATE_DISABLE === '1') return;
  let input;
  try { input = JSON.parse(readStdin()); } catch { return; }
  const file = stateFile(input?.session_id);
  let saved = {};
  try { saved = JSON.parse(readFileSync(file, 'utf8')) || {}; } catch {}
  let level = null;
  try { level = JSON.parse(readFileSync(join(tmpdir(), 'ai-budget-mode', 'level.json'), 'utf8')); } catch {}
  const { out, state } = judge(input, saved, process.env, isTight(level));
  try { mkdirSync(join(tmpdir(), 'claude-nudge-delegate'), { recursive: true }); writeFileSync(file, JSON.stringify(state)); } catch {}
  if (!out) return;
  const deny = out.hookSpecificOutput.permissionDecision === 'deny';
  await import('./lib/record-outcome.mjs')
    .then((m) => m.recordOutcome(input, { hook: 'nudge-delegate-verifiable', decision: deny ? 'deny' : 'warn', reasonCategory: 'verifiable-hand-work' }))
    .catch(() => {});
  process.stdout.write(JSON.stringify(out));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(() => {}).finally(() => process.exit(0));
}
