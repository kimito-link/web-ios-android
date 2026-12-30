// session-log.mjs — 会話ログ（transcript_path）が渡されないセッションで、hook が判定に使う「作業記録」を自分で残す。
//
// ■ なぜ要るか（2026-12-30 実測・Issue は PR 本文）
//   claude.ai のプロジェクトのクラウドスレッドでは、hook の入力の transcript_path が空文字で、会話ログのファイルも
//   コンテナの中に無い（PostToolBatch の入力を記録して確かめた: "transcript_path":""）。
//   会話ログを読んで「CLAUDE.md を読んだか」「Grep したか」「本人が何と言ったか」を見る hook は、
//   ログが無いと何も見えず、require-claude-md-read・check-write-preceded-by-search・guard-external-actions は
//   毎回拒否（読んだ形跡が無い扱い）、Stop で本人の発言を見る hook は毎回素通しになる。
//
// ■ どうするか
//   transcript_path が空のときだけ、PostToolUse と UserPromptSubmit で、Claude の会話ログと同じ形の行を
//   os.tmpdir()/wia-session-log/<session_id>.jsonl に足す（record-session-log.mjs）。
//   readStdin（transcript-reads.mjs）が、空の transcript_path をこのファイルに差し替えるので、
//   会話ログを読む部品（collectReadChunks・collectRecentToolUses・humanText など）は1行も変えずにそのまま使える。
//   transcript_path が渡される普段の環境（PC の端末・デスクトップ）では何もしない。
//
// ■ 残すもの（会話ログと同じ形・判定に要る分だけ）
//   - 道具を使った: assistant 行の tool_use（id・name・input）。Read だけは tool_result に「N\t本文」形式の中身も残す
//     （require-claude-md-read が「今の内容と行ごとに一致するか」を見るため）。ほかの道具の結果は残さない（ファイルを小さく保つ）。
//   - 本人の発言: user 行（content は文字列）。
//   どれも fail-open（書けなくてもセッションを止めない）。

import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

/** session_id をファイル名に使える形にする（英数字・-・_ 以外は _）。空なら null。 */
export function safeSessionId(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) return null;
  return sessionId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);
}

/** このセッションの作業記録の置き場所（WIA_SESSION_LOG_DIR で変えられる＝試験用）。 */
export function sessionLogPath(sessionId, dir = process.env.WIA_SESSION_LOG_DIR || join(tmpdir(), 'wia-session-log')) {
  const id = safeSessionId(sessionId);
  return id ? join(dir, `${id}.jsonl`) : null;
}

/** 会話ログが渡されていないか（空・無い・ファイルが無い）。 */
export function transcriptMissing(input) {
  const p = input && typeof input.transcript_path === 'string' ? input.transcript_path : '';
  return !p || !existsSync(p);
}

/**
 * hook の入力の transcript_path が使えないとき、作業記録のパスへ差し替えた入力を返す（純関数に近い: ファイルの有無だけ見る）。
 * 差し替えられないとき（session_id が無い・作業記録がまだ無い）は元の入力をそのまま返す。
 */
export function withSessionLog(input) {
  if (!input || typeof input !== 'object' || !transcriptMissing(input)) return input;
  const p = sessionLogPath(input.session_id);
  if (!p || !existsSync(p)) return input;
  return { ...input, transcript_path: p };
}

/** Read の結果を、会話ログの tool_result と同じ「N\t本文」形式にする。形が分からなければ null。 */
export function readResultText(toolResponse) {
  const file = toolResponse && typeof toolResponse === 'object' ? toolResponse.file : null;
  if (file && typeof file.content === 'string') {
    const start = Number.isSafeInteger(file.startLine) && file.startLine >= 1 ? file.startLine : 1;
    const rows = file.content.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
    return rows.map((row, i) => `${String(start + i).padStart(6)}\t${row}`).join('\n');
  }
  if (typeof toolResponse === 'string' && /^\s*\d+\t/.test(toolResponse)) return toolResponse;
  return null;
}

/** PostToolUse の入力から、会話ログに足す行（assistant の tool_use と user の tool_result）を作る（純関数）。 */
export function toolUseEntries(input) {
  if (!input || typeof input.tool_name !== 'string' || !input.tool_name) return [];
  const id = typeof input.tool_use_id === 'string' && input.tool_use_id ? input.tool_use_id : `wia-${Date.now()}`;
  const out = [{ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: input.tool_name, input: input.tool_input || {} }] } }];
  const text = input.tool_name === 'Read' ? readResultText(input.tool_response) : null;
  out.push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text ?? '' }] } });
  return out;
}

/** UserPromptSubmit の入力から、本人の発言の行を作る（純関数）。 */
export function promptEntries(input) {
  const prompt = input && typeof input.prompt === 'string' ? input.prompt : '';
  return prompt ? [{ type: 'user', message: { role: 'user', content: prompt } }] : [];
}

/** 会話ログが無いセッションでだけ、作業記録に行を足す。足した行数を返す（fail-open）。 */
export function recordSessionLog(input) {
  try {
    if (!input || typeof input !== 'object' || !transcriptMissing(input)) return 0;
    const p = sessionLogPath(input.session_id);
    if (!p) return 0;
    const ev = input.hook_event_name;
    const rows = ev === 'UserPromptSubmit' ? promptEntries(input) : ev === 'PostToolUse' ? toolUseEntries(input) : [];
    if (!rows.length) return 0;
    mkdirSync(join(p, '..'), { recursive: true });
    appendFileSync(p, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
    return rows.length;
  } catch {
    return 0;
  }
}
