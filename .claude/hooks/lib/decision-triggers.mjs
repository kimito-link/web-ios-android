// decision-triggers.mjs — 本人の決定の台帳（キット直下の decisions.json）を「いまの作業に関係する件」だけに絞る共通部品。
//
// なぜ要るか（2026-12-24 会社PCの会話記録 14日＋届いた発言779件の実測、りんく「なんかわすれっぽいので調査して会議して改善して」）:
//   本人が忘れを指摘した24件のうち13件は、決まりが CLAUDE.md の核・decisions.json・memory に書いてあったのに守られなかった。
//   核は288行あり、該当の1行がその作業の直前に目に入らない（会議の少数意見 cloudflare/deepseek・gemini-3-flash-preview・nemotron-3.5-super）。
//   そこで各決定に triggers（どの言葉・どのファイル・どのコマンドのときに関係するか）を持たせ、当たった件の1行だけを差し込む。
//   毎ターンの固定の読み込みは増やさない（当たったときだけ・同じセッションで同じ件は1回）。
//
// triggers の形（decisions.json の各件）:
//   "triggers": { "prompt": ["正規表現", ...], "path": ["正規表現", ...], "command": ["正規表現", ...] }
//   または "triggersNone": "差し込まない理由"（例: 返信の形の決まりで、拒否する hook がその場で中身を出す）。
//   正規表現は大文字小文字を区別しない。path はファイルの区切りを / にそろえてから当てる。
// 台帳はキットの決まりなので、どのリポで動いていても「この hook が置かれたキット」の decisions.json を読む（relay 経由でも同じ）。

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const KIT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const LEDGER_PATH = join(KIT_ROOT, 'decisions.json');

// スレッドの wake・司令塔の relay は、本人の言葉が <message … from="human"> と <cited author="user"> の中にだけある。
// 外側（スレッド名・司令塔の説明・hook の説明文）で拾うと誤検知になる（2026-12-24 会社PCの再生で block 12件中5件がこれ）。
const HUMAN_MSG_RE = /<message\b[^>]*\bfrom="human"[^>]*>([\s\S]*?)<\/message>/g;
const CITED_RE = /<cited\b[^>]*\bauthor="user"[^>]*>([\s\S]*?)<\/cited>/g;
const WRAPPED_RE = /<(wake|coordinator-relay|relay|cross-session-message|task-notification)\b/;
// compact の後の要約（本人の引用を含む）は本人の新しい発言ではない
const SUMMARY_RE = /^\s*This session is being continued from a previous conversation/;

/** 本人の言葉だけを取り出す（純関数）。包みの中に本人の言葉が無ければ ''。 */
export function ownWords(text) {
  if (typeof text !== 'string') return '';
  if (SUMMARY_RE.test(text)) return '';
  if (!WRAPPED_RE.test(text)) return text;
  const parts = [];
  for (const re of [HUMAN_MSG_RE, CITED_RE]) for (const m of text.matchAll(re)) parts.push(m[1]);
  return parts.join('\n');
}

/** 台帳を読む。読めなければ空（fail-open）。 */
export function loadDecisions(path = process.env.DECISIONS_LEDGER_PATH || LEDGER_PATH) {
  try {
    const j = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
    return Array.isArray(j?.decisions) ? j.decisions : [];
  } catch {
    return [];
  }
}

function anyMatch(patterns, text) {
  if (!Array.isArray(patterns) || typeof text !== 'string' || !text) return false;
  for (const p of patterns) {
    try {
      if (new RegExp(p, 'i').test(text)) return true;
    } catch {
      // 壊れた正規表現は当たらない扱い（台帳の検査 check-decisions-enforced が赤にする）
    }
  }
  return false;
}

/**
 * いまの作業に関係する決定を返す（純関数）。
 * @param {object[]} decisions
 * @param {{prompt?:string, path?:string, command?:string}} ctx
 */
export function matchDecisions(decisions, ctx) {
  const path = typeof ctx.path === 'string' ? ctx.path.replace(/\\/g, '/') : '';
  return (decisions || []).filter((d) => {
    const t = d && d.triggers;
    if (!t || typeof t !== 'object') return false;
    return anyMatch(t.prompt, ctx.prompt) || anyMatch(t.path, path) || anyMatch(t.command, ctx.command);
  });
}

/** 差し込む1行。本人の言葉があれば短く添える（なぜその決まりか が分かると守られやすい）。 */
export function decisionLine(d) {
  const quote = typeof d.quote === 'string' && d.quote ? `（本人 ${d.date}「${d.quote.length > 40 ? d.quote.slice(0, 40) + '…' : d.quote}」）` : `（${d.date}）`;
  return `- [${d.id}] ${d.rule}${quote}`;
}
