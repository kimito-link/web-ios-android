// delegation-audit.mjs - 「Claude が自分で手を動かした量」と「ほかの頭脳へ流れた量」を同じ期間で並べる。読むだけ。
//
// なぜ(2026-12-16 りんく「claudeが司令塔でgrokやほかのAIに割り振りがうまく自動化されてないきがする」):
//   dispatch / job-runner の回数だけ見ても、Claude がそれより何倍の手作業を自分でしたかが分からない。
//   この道具は同じ期間の3つを1枚の JSON にする。
//     1. dispatch の実行ログ (%LOCALAPPDATA%\llm-proxy\runs\<stamp>-<brain>.log) の頭脳別・日別の回数
//     2. job-runner の結果 (<root>\_jobs\done|failed\*.result.md) の件数
//     3. Claude の会話記録 (~/.claude/projects/**.jsonl) の道具呼び出し: 編集(Edit/Write)・コマンド・
//        そのうち dispatch.py を呼んだ回数・検査コマンド(test/vitest/pytest/lint/check-*)を走らせた回数
//   「検査コマンドを走らせながら自分で編集した」会話は、機械で合否が出せたのに委譲しなかった手作業の目安。
//
// 使い方(会社PC): node delegation-audit.mjs --since 2026-12-01 [--job-root <dir> ...] > audit.json
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import { EDIT_TOOLS as EDIT, classifyBash } from '../../../.claude/hooks/lib/delegation-signals.mjs';

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log([
    '使い方: node delegation-audit.mjs [--since YYYY-MM-DD] [--job-root <dir> ...] [--runs <dir>] [--projects <dir>] > audit.json',
    '  --since     集計を始める日付（既定: 14日前）',
    '  --job-root  job-runner の作業ルート（<root>\\_jobs\\done|failed の結果を数える。複数指定可）',
    '  --runs      dispatch の実行ログのフォルダ（既定: %LOCALAPPDATA%\\llm-proxy\\runs）',
    '  --projects  Claude の会話記録のフォルダ（既定: ~/.claude/projects）',
    '  -h, --help  この説明を出して終わる',
  ].join('\n'));
  process.exit(0);
}
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const since = opt('--since', new Date(Date.now() - 14 * 864e5).toISOString().slice(0, 10));
const sinceMs = Date.parse(since);
const jobRoots = args.flatMap((a, i) => (a === '--job-root' ? [args[i + 1]] : []));
const runsDir = opt('--runs', join(process.env.LOCALAPPDATA || homedir(), 'llm-proxy', 'runs'));
const projectsDir = opt('--projects', join(homedir(), '.claude', 'projects'));

const add = (o, k, v = 1) => { o[k] = (o[k] || 0) + v; };
const safeList = (d) => { try { return readdirSync(d); } catch { return []; } };

// 1. dispatch
export function dispatchRuns(dir, fromMs) {
  const out = { attempts: 0, byBrain: {}, byDay: {}, timeouts: 0 };
  for (const n of safeList(dir)) {
    const m = n.match(/^(\d{8})-(\d{6})-([a-z0-9-]+)\.log$/);
    if (!m) continue;
    const t = Date.parse(`${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6)}T${m[2].slice(0, 2)}:${m[2].slice(2, 4)}:00+09:00`);
    if (!(t >= fromMs)) continue;
    out.attempts++; add(out.byBrain, m[3]); add(out.byDay, m[1].slice(4));
    try { if (readFileSync(join(dir, n), 'utf8').includes('# TIMEOUT')) out.timeouts++; } catch {}
  }
  return out;
}

// 2. job-runner
export function jobResults(roots, fromMs) {
  const out = { done: 0, failed: 0, byBrain: {}, inbox: 0 };
  for (const r of roots) {
    for (const st of ['done', 'failed']) {
      const d = join(r, '_jobs', st);
      for (const n of safeList(d)) {
        if (!n.endsWith('.result.md')) continue;
        const p = join(d, n);
        if (statSync(p).mtimeMs < fromMs) continue;
        out[st]++;
        const b = (readFileSync(p, 'utf8').match(/brain[=:]\s*([a-z0-9-]+)/i) || [])[1];
        if (b) add(out.byBrain, b.toLowerCase());
      }
    }
    out.inbox += safeList(join(r, '_jobs', 'inbox')).filter((n) => n.endsWith('.md')).length;
  }
  return out;
}

// 3. Claude の会話
export function sessionStats(lines, fromMs) {
  const s = { turns: 0, edits: 0, bash: 0, dispatch: 0, job: 0, checks: 0, agents: 0, rc: 0, first: null, entry: '' };
  const seen = new Set();
  for (const line of lines) {
    if (!line.includes('"tool_use"') && !line.includes('"usage"')) continue;
    let j; try { j = JSON.parse(line); } catch { continue; }
    const t = Date.parse(j.timestamp || ''); if (!(t >= fromMs)) continue;
    const m = j.message; if (!m || m.role !== 'assistant') continue;
    const id = m.id || j.uuid;
    if (!seen.has(id)) { seen.add(id); s.turns++; }
    s.first ??= j.timestamp; s.entry ||= j.entrypoint || '';
    for (const c of Array.isArray(m.content) ? m.content : []) {
      if (c.type !== 'tool_use') continue;
      if (EDIT.has(c.name)) s.edits++;
      else if (c.name === 'Bash' || c.name === 'PowerShell') {
        s.bash++;
        const k = classifyBash(String(c.input?.command || ''));
        if (k === 'dispatch') s.dispatch++; else if (k === 'job') s.job++; else if (k === 'check') s.checks++;
      } else if (c.name === 'Agent' || c.name === 'Task') s.agents++;
      else if (/start_remote_control/.test(c.name)) s.rc++;
    }
  }
  return s;
}

function claudeSessions(dir, fromMs) {
  const tot = { sessions: 0, turns: 0, edits: 0, bash: 0, dispatchCalls: 0, jobCalls: 0, checkRuns: 0, agentCalls: 0,
    verifiableHandSessions: 0, verifiableHandEdits: 0, byProject: {}, byEntry: {}, top: [] };
  const all = [];
  for (const proj of safeList(dir)) {
    const pdir = join(dir, proj);
    const files = [];
    const walk = (d) => { for (const n of safeList(d)) { const p = join(d, n); let st; try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) walk(p); else if (n.endsWith('.jsonl') && st.mtimeMs >= fromMs) files.push(p); } };
    walk(pdir);
    for (const f of files) {
      let txt; try { txt = readFileSync(f, 'utf8'); } catch { continue; }
      const s = sessionStats(txt.split('\n'), fromMs);
      if (!s.turns) continue;
      const sub = /[\\/]subagents[\\/]/.test(f);
      all.push({ proj, f: basename(f).slice(0, 8) + (sub ? ' (sub)' : ''), ...s });
    }
  }
  for (const s of all) {
    tot.sessions++; tot.turns += s.turns; tot.edits += s.edits; tot.bash += s.bash;
    tot.dispatchCalls += s.dispatch; tot.jobCalls += s.job; tot.checkRuns += s.checks; tot.agentCalls += s.agents;
    // 検査を走らせながら自分で3回以上編集し、dispatch を1回も呼んでいない会話 = 委譲できた手作業の目安
    if (s.edits >= 3 && s.checks >= 1 && s.dispatch === 0 && s.job === 0) { tot.verifiableHandSessions++; tot.verifiableHandEdits += s.edits; }
    const p = (tot.byProject[s.proj] ??= { sessions: 0, edits: 0, dispatch: 0 });
    p.sessions++; p.edits += s.edits; p.dispatch += s.dispatch;
    const e = (tot.byEntry[s.entry || '?'] ??= { sessions: 0, edits: 0, dispatch: 0 });
    e.sessions++; e.edits += s.edits; e.dispatch += s.dispatch;
  }
  tot.top = all.sort((a, b) => b.edits - a.edits).slice(0, 15)
    .map(({ proj, f, turns, edits, checks, dispatch, entry }) => ({ proj: proj.slice(-40), f, turns, edits, checks, dispatch, entry }));
  return tot;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('delegation-audit.mjs')) {
  const report = {
    since, runsDir, projectsDir, jobRoots,
    dispatch: dispatchRuns(runsDir, sinceMs),
    jobs: jobResults(jobRoots, sinceMs),
    claude: claudeSessions(projectsDir, sinceMs),
  };
  report.ratio = {
    claudeEditsPerDispatchAttempt: +(report.claude.edits / Math.max(1, report.dispatch.attempts)).toFixed(1),
    claudeSessionsCallingDispatch: report.claude.dispatchCalls,
  };
  process.stdout.write(JSON.stringify(report, null, 1));
}
