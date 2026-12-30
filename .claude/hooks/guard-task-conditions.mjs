#!/usr/bin/env node
// 作業の条件を守らせる hook（拒否・fail-open）。台帳と道具は lib/task-conditions.mjs。
//
// なぜ要るか（2026-12-29 りんく「いったことが守られないのが続出 調査して会議で」）:
//   返信サジェストで、本人の「完全にしてから申請」を守らず、確認が残ったまま申請の作業へ進んだ。
//   12/24 の guard-decision-recorded は「全体設定・今後は・忘れ」など全体の決まりの言い回しだけを見ていて、
//   「〜してから」「〜までは〜しない」という、この作業の条件・順番は拾わなかった。書いても照らし合わせる所が無かった。
//   会社PCの記録（12/24〜12/29）で、12/24 の hook が止めた回数は0回だった。
//
// 3つの場面で動く:
//   UserPromptSubmit: 開いている条件があれば、毎ターン先頭に差し込む（compact・長い会話・別スレッドでも消えない）。
//   PreToolUse: 条件の「止める操作」（blocks の正規表現）に当たる操作を拒否する。
//     - コマンド・ブラウザ・Remote Control などの操作は、入力に当たれば止める。
//     - 返事・別スレッドや司令塔への伝言は、当たった語の後ろに「進めます・始めます・提出します」など進む言葉があるときだけ止める
//       （「申請は止めます」「条件が済むまで申請しません」は止めない）。
//     - 済ませ方: `task-conditions.mjs done --id <id> --check "<検査コマンド>"`（成功したときだけ外れる）。本人が外したら drop。
//   Stop: 本人の発言に条件の言い回し（〜してから・完全にして・〜までは〜しない・まだ〜しないで…）があるのに、
//     そのターンで条件を台帳に書いていない（task-conditions.mjs add を呼んでいない）なら、返事を終わらせない。
//     書く必要が無いとき（一度きりの順番で、もう済んだ等）は返事に「条件不要: <理由>」か「条件記録済み: <id>」を1行。
// 無効化: 環境変数 TASK_CONDITIONS_CHECK_OFF=1。
import { pathToFileURL } from 'node:url';
import { readStdin, readTranscriptEntries, normalizeWindowsPath } from './lib/transcript-reads.mjs';
import { recordOutcome } from './lib/record-outcome.mjs';
import { ownWords } from './lib/decision-triggers.mjs';
import { humanText } from './guard-decision-recorded.mjs';
import { storePath, load, openConditions, blocksRegex } from './lib/task-conditions.mjs';

export const CONDITION_RE =
  /(してから|やってから|終わってから|おわってから|済んでから|すんでから|できてから|そろってから|揃ってから|通ってから|確かめてから|たしかめてから|確認してから|かくにんしてから|完全にして|完璧にして|かんぜんにして|かんぺきにして|(まで|までは)[^。\n]{0,6}(待って|まって|しない|やらない|出さない|ださない|触らない|さわらない|進めない|すすめない)|より先に|の前に[^。\n]{0,12}(確認|確かめ|たしかめ|終わらせ|済ませ)|まだ[^。\n]{0,12}(しないで|やらないで|出さないで|ださないで|申請しないで|マージしないで|公開しないで|出さない|申請しない))/;
export const DECLARED_RE = /(条件不要|条件記録済み)\s*[:：]\s*\S/;
export const ADD_RE = /task-conditions\.mjs["']?\s+add\b/;
// 道具だけを呼ぶコマンドだけを通す（2026-12-29 別AIレビュー: 「…list && 申請」で迂回できた）。
// 引用符の中の | && は引数（--blocks "申請|submit"）なので見ず、引用符の外のつなぎ（; & | 改行 < >）と、二重引用符の中でも動く ` $( だけを見る（2026-12-30 別AIレビュー）。
export const SELF_HEAD_RE = /^\s*node\s+("[^"\n]*|'[^'\n]*|[^\s;&|`$<>]*)task-conditions\.mjs["']?\s+(add|done|drop|list)\b/;
export function isSelfCall(cmd) {
  if (typeof cmd !== 'string' || !SELF_HEAD_RE.test(cmd)) return false;
  let out = '';
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (ch === "'") {
      const j = cmd.indexOf("'", i + 1);
      if (j < 0) return false;
      i = j;
    } else if (ch === '"') {
      let j = i + 1;
      for (; j < cmd.length && cmd[j] !== '"'; j++) if (cmd[j] === '\\') j++;
      if (j >= cmd.length) return false;
      if (/`|\$\(/.test(cmd.slice(i + 1, j))) return false;
      i = j;
    } else out += ch;
  }
  return !/[;&|`<>\n]|\$\(/.test(out);
}
const MESSAGE_TOOLS = new Set([
  'mcp__hearthbot__post_message',
  'mcp__hearthbot__edit_message',
  'mcp__hearthbot__request_decision',
  'mcp__hearthbot__message_thread',
  'mcp__hearthbot__message_coordinator',
  'mcp__claude-code-remote__send_message',
  'mcp__hearthbot__start_remote_control',
  'AskUserQuestion',
]);
const FORWARD_RE = /(進め|進み|すすめ|始め|はじめ|開始し|開始す|実行し|実行す|実施し|実施す|入り|入る|着手|提出し|送信し|送り(ます|まし)|行い|行います|やります|かけます|出します|出しました|移ります|取りかか|取り掛か|^(を|に|の作業を|へ)?(し|やり)?ます|^(を|に|の作業を|へ)?(し|やり)?ました|^\s*(submit|send|publish|upload))/i;
const HOLD_RE = /(止め|とめ|待ち|待って|待つ|しない|しません|やらない|あとで|後で|終わってから|済んでから|保留|見送)/;
// 「申請してから確認します」のように、条件の操作を先にやると言う形（2026-12-29 別AIレビュー）
const DO_FIRST_RE = /^(を|の作業を)?\s*(して|し|やって|出して)から(?!では|じゃ|だと|だと遅|だと間に合)/;
// 英語の「I will submit」のように、進む言葉が語の前に来る形（2026-12-30 別AIレビュー）
const EN_FORWARD_BEFORE_RE = /\b(i'?ll|i will|we'?ll|we will|going to|let me|let's|now|next,?)\s+(\w+\s+)?$/i;

/** 返事の文が、条件の操作へ「進む」と言っているか。 */
export function saysGoForward(text, re) {
  for (const s of String(text).split(/(?<=[。！？!?\n])/)) {
    const m = s.match(re);
    if (!m) continue;
    const rawAfter = s.slice(m.index + m[0].length, m.index + m[0].length + 24);
    if (DO_FIRST_RE.test(rawAfter)) return s.trim();
    // 進む言葉は同じ句の中だけを見る（「申請はまだなので、先に確認を進めます」を止めていた。2026-12-30 別AIレビュー）
    const after = rawAfter.split(/[、，,]|ので|けど|が、/)[0];
    const before = s.slice(Math.max(0, m.index - 24), m.index);
    if (/^[\x00-\x7f]+$/.test(m[0]) && EN_FORWARD_BEFORE_RE.test(before) && !HOLD_RE.test(s)) return s.trim();
    if (FORWARD_RE.test(after) && !HOLD_RE.test(s)) return s.trim();
  }
  return null;
}

/** PreToolUse の判定（純関数）。open=開いている条件。null=通す。 */
export function judgeTool(toolName, toolInput, open) {
  if (!open.length || !toolName) return null;
  const inp = toolInput || {};
  const cmd = inp.command ?? inp.script;
  if (isSelfCall(cmd)) return null;
  const isMessage = MESSAGE_TOOLS.has(toolName);
  // 説明の欄（description・statusMessage）は操作ではないので見ない（「申請前の動作確認」で止めていた。2026-12-29 別AIレビュー）
  const { description, statusMessage, ...rest } = inp;
  const opts = Array.isArray(inp.options) ? inp.options.map((o) => `${o?.label ?? ''} ${o?.consequence ?? ''}`).join('\n') : '';
  // AskUserQuestion は questions[].question・header・options[].label/description（2026-12-30 別AIレビュー: 素通りしていた）
  const qs = Array.isArray(inp.questions)
    ? inp.questions.map((q) => [q?.question, q?.header, ...(Array.isArray(q?.options) ? q.options.map((o) => `${o?.label ?? ''} ${o?.description ?? ''}`) : [])].filter(Boolean).join('\n')).join('\n')
    : '';
  const hay = isMessage
    ? [inp.text ?? inp.message ?? inp.instructions ?? inp.question ?? '', opts, qs].join('\n')
    : typeof cmd === 'string'
      ? cmd
      : JSON.stringify(rest);
  for (const c of open) {
    const re = blocksRegex(c.blocks);
    const hit = isMessage ? saysGoForward(hay, re) : re.test(hay) ? hay.match(re)[0] : null;
    if (!hit) continue;
    return {
      cond: c,
      reason:
        `【作業の条件が済んでいない】本人の条件「${c.text}」（${c.id}）が開いたままなのに、その条件が止める操作（/${c.blocks}/）へ進もうとしています。` +
        `当たった所: 「${String(hit).slice(0, 60)}」。先に条件を済ませる${c.until ? `（外れる条件: ${c.until}）` : ''}。` +
        `済んだら \`node <kit>/.claude/hooks/lib/task-conditions.mjs done --id ${c.id} --check "<済んだことを確かめるコマンド>"\`（成功したときだけ外れる）。` +
        '本人が条件を外したときだけ drop --reason "本人: <その言葉>"。',
    };
  }
  return null;
}

// add した条件が、今の本人の発言から取ったものか（別件の add で通さない。2026-12-30 別AIレビュー）。
// --text は「本人の言葉そのまま」なので、8文字（短ければ全部・4文字以上）が本人の発言に続けて出てくれば同じ条件とみなす。
const squash = (t) => String(t).replace(/[\s「」『』"'、。,.！!？?]/g, '');
export function addMatchesOwn(command, own) {
  const m = String(command).match(/--text\s+("([^"]*)"|'([^']*)'|(\S+))/);
  const t = squash(m ? (m[2] ?? m[3] ?? m[4] ?? '') : '');
  const o = squash(own);
  if (t.length < 4) return false;
  const w = Math.min(8, t.length);
  for (let i = 0; i + w <= t.length; i++) if (o.includes(t.slice(i, i + w))) return true;
  return false;
}

function addSucceeded(entries, id) {
  for (const e of entries) {
    const c = e?.message?.content;
    if (!Array.isArray(c)) continue;
    for (const b of c) {
      if (b?.type !== 'tool_result' || b.tool_use_id !== id) continue;
      const t = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x) => x?.text || '').join('\n') : '';
      return !b.is_error && /条件を記録しました/.test(t);
    }
  }
  return false;
}

/** Stop の判定（純関数）。entries=会話ログ（古い順）。 */
export function judgeStop(entries, lastAssistantMessage = '') {
  // 本人の言葉がある最後の行（通知・本人の言葉の無い伝言は飛ばす。2026-12-29 別AIレビュー）
  let i = entries.length - 1;
  for (; i >= 0; i--) if (humanText(entries[i]) !== null && ownWords(humanText(entries[i])).trim()) break;
  if (i < 0) return { block: false };
  const own = ownWords(humanText(entries[i])).trim();
  // 条件は短い指示の頭に出る。見出しで始まる貼り付け・他のAIの報告の転送は見ない（2026-12-29 会社PC 14日の再生で、誤りはほぼこの形だった）
  if (/^(#|<pasted_content|GrokBotより|grokbot 回答)/i.test(own)) return { block: false };
  const head = own.slice(0, 250);
  const m = head.match(CONDITION_RE);
  if (!m) return { block: false };
  // 「更新してから動かなくなった」のような、条件でなく不具合の報告は見ない（「〜てから」の形だけ。「まだ公開しないで、エラーを直して」は条件。2026-12-30 別AIレビュー）
  if (/から$/.test(m[0]) && /^[^。\n]{0,10}(動かな|真っ白|まっしろ|おかし|壊れ|こわれ|出な|でな|エラー|変わっ|かわっ|落ち|止まっ|とまっ)/.test(head.slice(m.index + m[0].length))) return { block: false };
  if (DECLARED_RE.test(lastAssistantMessage || '')) return { block: false };
  for (const e of entries.slice(i + 1)) {
    const c = e && e.message && e.message.content;
    if (!Array.isArray(c)) continue;
    for (const b of c) {
      if (!b) continue;
      if (b.type === 'text' && e.type === 'assistant' && DECLARED_RE.test(b.text || '')) return { block: false };
      if (b.type !== 'tool_use') continue;
      const inp = b.input || {};
      // 道具の add が成功した（結果に「条件を記録しました」が出た）ときだけ数える（失敗した add で通さない。2026-12-29 別AIレビュー）
      // Bash・PowerShell（script 欄）・会社PCの device_bash も数える（2026-12-30 別AIレビュー）
      const cmdText = String(inp.command ?? inp.script ?? '');
      if (ADD_RE.test(cmdText) && addMatchesOwn(cmdText, own) && addSucceeded(entries, b.id)) return { block: false };
      if (typeof inp.text === 'string' && DECLARED_RE.test(inp.text)) return { block: false };
    }
  }
  const at = Math.max(0, m.index - 30);
  return {
    block: true,
    reason: [
      `【作業の条件の記録漏れ】本人の発言「…${head.slice(at, m.index + m[0].length + 20)}…」に作業の条件・順番（「${m[0]}」）があるのに、このターンで条件を台帳に書いていません。`,
      '書かない条件は、別のスレッド・compact の後・次のターンで消え、外へ出す前に照らし合わせられません（2026-12-29 返信サジェストで「完全にしてから申請」が守られなかった）。',
      '- 書く: `node <kit>/.claude/hooks/lib/task-conditions.mjs add --text "<本人の言葉そのまま>" --blocks "<止める操作の正規表現。例: 申請|submit|審査|webstore|publish>" --until "<何が済めば外れるか>"`',
      '- 書く必要が無い（一度きりの順番で今のターンで済んだ・条件ではない）: 返事に「条件不要: <理由>」を1行書いて終える。',
    ].join('\n'),
  };
}

export function main(raw = readStdin(), env = process.env) {
  if (env.TASK_CONDITIONS_CHECK_OFF === '1') return null;
  let input;
  try {
    input = JSON.parse(raw || '{}');
  } catch {
    return null;
  }
  const ev = input.hook_event_name || (input.tool_name ? 'PreToolUse' : 'last_assistant_message' in input ? 'Stop' : 'UserPromptSubmit');
  const cwd = typeof input.cwd === 'string' ? normalizeWindowsPath(input.cwd) : process.cwd();
  if (ev === 'Stop') {
    if (input.stop_hook_active) return null;
    const entries = readTranscriptEntries(input.transcript_path);
    if (!entries.length) return null;
    const r = judgeStop(entries, input.last_assistant_message || '');
    if (!r.block) return null;
    recordOutcome({ ...input, tool_use_id: `stop-${entries.length}` }, { hook: 'guard-task-conditions', decision: 'deny', reasonCategory: 'condition-not-recorded' });
    return { kind: 'stop', reason: r.reason };
  }
  const open = openConditions(load(storePath(cwd, env)));
  if (!open.length) return null;
  if (ev === 'UserPromptSubmit') {
    const lines = open.slice(-5).map((c) => `- ${c.id}: 「${c.text}」→ 済むまで /${c.blocks}/ に当たる操作はしない${c.until ? `（外れる条件: ${c.until}）` : ''}`);
    return { kind: 'context', text: `【開いている作業の条件（本人の言葉）】\n${lines.join('\n')}\n済んだら task-conditions.mjs done --id <id> --check "<検査コマンド>"。` };
  }
  const r = judgeTool(input.tool_name, input.tool_input, open);
  if (!r) return null;
  recordOutcome(input, { hook: 'guard-task-conditions', decision: 'deny', reasonCategory: 'condition-open' });
  return { kind: 'deny', reason: r.reason };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  let r = null;
  try {
    r = main();
  } catch {
    // fail-open
  }
  if (r?.kind === 'stop') {
    process.stderr.write(r.reason + '\n');
    process.exit(2);
  }
  if (r?.kind === 'deny') process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: r.reason } }));
  if (r?.kind === 'context') process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: r.text } }));
  process.exit(0);
}
