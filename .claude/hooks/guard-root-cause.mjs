#!/usr/bin/env node
// PreToolUse ＋ Stop ガード（拒否・fail-open）: 症状を消すだけの直し（応急処置・回避策）で終わらせない。
//
// なぜ要るか（2026-12-24 りんく「すぐに表面的解決ににげて根本解決しないほうこうにもっていくののやめてほしい」。
//   11/23 にプロジェクト指示9番「根本解決だけを目指す」を入れたのに起きた）:
//   - 9番はプロジェクト指示・AGENTS.md・01_CORE_RULES §2-1 の文章にしか無く、decisions.json（本人の決定の台帳）に件が無かった。
//     だから #532 の差し込み（inject-decisions-for-task）にも、止める hook にも、check-decisions-enforced にも乗っていなかった。
//   - 会社PCの会話記録（75日・2,053本）で、本人が「根本解決して」「根本からなおす」「根本療法で」「なおってない」と言い直した直前の
//     AI の返事は、どれも次の形だった:
//       ① 応急の案を人に選ばせる（「数え方を合わせて検査を通すか、製品を直すか」「直し方の案（未実施）」）
//       ② 原因が分からないまま止まる（「原因は見つけていません」「別に調べる必要があります」）
//       ③ 原因を書かずに版を重ねる（「入れました、次で分かります」を4版）
//     どれも「書くべき行が無い」形なので、送る直前に形で止められる。中身（本当に根本か）は AI が考える＝機械は欄の有無だけ見る。
//
// 判定（形だけ。コードブロック・引用・否定の文は数えない）:
//   根本不要: <理由> がある（誤字・文言など直す原因の無い変更）→ 通す
//   (a) 人に選ばせる道具（request_decision・AskUserQuestion）に応急の言い回し → 拒否（根本の直しを自分で選んで進める）
//   (b)〜(d) は、このターンの本人の発言が不具合・直しの話（DEFECT_RE）のときだけ見る。
//     全部の返事に当てると会社PCの14日・9,536ターンで669回（7%）止まり、半分は不具合と関係ない返事だった（2026-12-24 再生）。
//     本人の発言は貼り付けを除いた頭600字だけ見る。毒の試験（「無効化すると3件落ちる」）は応急に数えない。
//   (b) 返事に応急の言い回し → 「原因:」と「一時対応」＋根本を直す Issue（#番号）が無ければ拒否
//   (c) 「直しました／修正しました」の報告 → 「原因:」と「再発防止:」、さらに「直す前は赤:」（か「検出不要: 理由」）が無ければ拒否（2026-12-28 左へシフト）
//   (d) 「原因は分かっていません」等 → 調べ続ける。残すなら #Issue が無ければ拒否
//   Stop（会社PCの Claude Code の最後の返事）も同じ判定。stop_hook_active（一度止めた後）は通す。
// 無効化: 環境変数 ROOT_CAUSE_CHECK_OFF=1。

import { pathToFileURL } from 'node:url';
import { readStdin, readTranscriptEntries } from './lib/transcript-reads.mjs';
import { ownWords } from './lib/decision-triggers.mjs';
import { humanText } from './guard-decision-recorded.mjs';
import { recordOutcome } from './lib/record-outcome.mjs';

export const HOOK = 'guard-root-cause';
export const REPORT_TOOLS = new Set(['mcp__hearthbot__post_message', 'mcp__hearthbot__edit_message']);
export const CHOICE_TOOLS = new Set(['mcp__hearthbot__request_decision', 'AskUserQuestion', 'mcp__hearthbot__post_widget']);

export const SURFACE_RE = /(一時対応|暫定(対応|処置|策|的に)|応急(処置)?|とりあえず|ひとまず|その場しのぎ|回避策|回避(し|す)(ます|ました|て|る)|迂回(し|す)|ワークアラウンド|様子見|握りつぶ|スキップ(する|します|した|させ)|無効化(する|します|した|して|すれば)|(閾値|しきい値|基準|上限)を(緩|ゆる|下げ|上げ)|(タイムアウト|待ち時間)を(延|伸|長|増)|(リトライ|再試行)(回数)?を(増|足)|(検査|テスト|チェック)(側|の数え方|の期待値)?を(合わせ|変え|外し|緩め)|数え方を(合わせ|変え)|手で(直|消|戻)しました|(再起動|キャッシュ(を)?(消|クリア))(すれば|で直|したら直)|\bwork-?around\b|\btemporary fix\b|\bskip (the|this) (test|check)\b|\bbump (the )?timeout\b|\bincrease (the )?retr)/i;
export const FIX_CLAIM_RE = /(直しました|直りました|なおしました|修正しました|解消しました|治りました|対処しました|(直した|修正した|解消した|直った)(?=[。、\s]|$)|\bI fixed\b|\bFixed\b)/;
export const UNKNOWN_CAUSE_RE = /(原因(は|が)?(まだ)?(分かって|わかって|見つかって|見つけて|特定(でき|して))(い)?(ません|ない)|原因不明|別に調べる必要があ(る|ります)|I haven't found the cause|needs its own investigation|cause (is )?(still )?unknown)/i;
// 否定・規則の説明（「応急処置は出さない」「タイムアウトを延ばすのではなく」）は数えない。
// 文の中のどこかに否定があれば捨てる作りだと「…を止めて回避しました」まで通ってしまう（2026-12-24 別AIレビュー grok）ので、
// 当たった語のすぐ後ろ（日本語）・すぐ前（英語）だけを見る。毒の試験（「無効化すると3件落ちる」）も数えない。
export const NEG_AFTER_RE = /^[^。、]{0,12}?(は?出さない|は?出しません|しない|しません|させない|せず|は禁止|は?避け|はやめ|のではなく|ではなく|でなく|ません)|^(と|ると|すると|たら|したら|れば)[^。]{0,20}(落ち|赤|失敗|fail)/i;
export const NEG_BEFORE_RE = /(\bnot\b|\bno\b|\bnever\b|\bdon't\b|\bwithout\b)[^.]{0,15}$/i;
// [ \t]*: \s* だと改行をまたぎ、空の「直す前は赤:」でも次の行で通っていた（2026-12-29 別AIレビュー codex）
export const CAUSE_RE = /(原因|真因|根本原因|(?<![A-Za-z])Root cause|(?<![A-Za-z])Cause)[ \t]*[:：][ \t]*\S/i;
export const PREVENT_RE = /(再発防止|二度と起きない仕組み|Prevention)[ \t]*[:：][ \t]*\S/i;
// 2026-12-28 りんく「私が気づく前に、何があればこれを検出できましたか？ それを追加し、あなたの修正がなければ失敗することを見せてください」。
// 再発防止の検査が本当に効くかは、直しを外して赤になるのを見たときだけ分かる（正本 docs/ai-rules/30_SHIFT_LEFT.md）。
export const RED_BEFORE_RE = /(直す前は赤|Red without fix)[ \t]*[:：][ \t]*\S/i;
export const NO_DETECT_RE = /(検出不要|No detector)[ \t]*[:：][ \t]*\S/i;
export const TEMP_DECLARED_RE = /一時対応|temporary/i;
export const ISSUE_RE = /((?<![&\w])#\d{2,}\b|github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+)/;
// 本人の発言が不具合・直しの話か（このターンの判定を (b)〜(d) まで広げるか）
export const DEFECT_RE = /((?<![見み])直して|(?<![見み])なおして|治して|直ってない|なおってない|治ってない|直らない|なおらない|不具合|バグ|エラー|おかしい|壊れ|こわれ|落ちる|落ちた|おちる|動かない|うごかない|表示されない|出てこない|消えた|きえた|真っ白|まっしろ|真っ黒|まっくろ|チカチカ|ちかちか|(検査|チェック|CI|テスト)が?赤|失敗|再発|根本|表面|応急|対処療法|対症療法|\bbug\b|\berror\b|\bbroken\b|\bcrash|\bfail)/i;
export const EXEMPT_RE = /根本不要[ \t]*[:：][ \t]*\S/;

/**
 * 本人の発言の頭だけ（貼り付けた資料・文字起こし・状態速報の本文で当てない）。
 * 再生の誤検知（2026-12-24）: 動画の文字起こし・診断の貼り付けの中の「エラー」で当たっていた。
 */
export function promptHead(prompt) {
  return String(prompt || '').replace(/<pasted_content[\s\S]*?<\/pasted_content[^>]*>/g, '').slice(0, 600);
}

/** コードブロック・引用行を外した本文（検出も「原因:」などの宣言も、これだけを見る）。 */
export function prose(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, '\n')
    .split('\n')
    .filter((l) => !/^\s*>/.test(l))
    .join('\n');
}

/** 本文を文に分ける。 */
export function sentences(text) {
  return prose(text)
    .split(/(?<=[。！？!?])|\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** re が当たるか（skipNegated のときは否定・規則の説明の文を除く）。当たった語を返す。 */
export function hit(text, re, { skipNegated = true } = {}) {
  for (const s of sentences(text)) {
    const m = s.match(re);
    if (!m) continue;
    if (skipNegated && (NEG_AFTER_RE.test(s.slice(m.index + m[0].length)) || NEG_BEFORE_RE.test(s.slice(0, m.index)))) continue;
    return m[0];
  }
  return null;
}

/**
 * 判定（純関数）。kind: 'report'（返事・最後の文）| 'choice'（人に選ばせる道具）。prompt: このターンの本人の発言
 * @returns {string|null} 拒否の理由（null は通す）
 */
export function judgeRootCause(text, kind = 'report', prompt = '') {
  const t = prose(text);
  if (!t.trim() || (kind !== 'choice' && EXEMPT_RE.test(t))) return null;
  const surface = hit(t, SURFACE_RE);
  if (kind === 'choice' && surface) {
    return `人に選ばせる案に応急の直し（「${surface}」）が入っている。症状を消す案を選択肢に出さず、原因を直す方を自分で選んで進める`;
  }
  if (!DEFECT_RE.test(promptHead(prompt))) return null;
  const hasCause = CAUSE_RE.test(t);
  if (surface && !(hasCause && TEMP_DECLARED_RE.test(t) && ISSUE_RE.test(t))) {
    return `応急の直し（「${surface}」）で終えようとしている。原因を突き止めて直す。本番が止まっていてどうしても今は一時対応しか無いときだけ、「原因: …」「一時対応」と根本を直す Issue（#番号）を書く`;
  }
  const fixed = hit(t, FIX_CLAIM_RE, { skipNegated: false });
  if (fixed && !(hasCause && PREVENT_RE.test(t))) {
    return `「${fixed}」と報告しているのに「原因: <なぜ起きたか>」と「再発防止: <同じことが二度と起きない仕組み（コード・検査・設計）>」の行が無い`;
  }
  if (fixed && !RED_BEFORE_RE.test(t) && !NO_DETECT_RE.test(t)) {
    return `「${fixed}」と報告しているのに「直す前は赤: <直しを外して検査を走らせたときに見えた失敗>」の行が無い。本人が気づく前にこれを見つけられた検査を足し、直しを外すと赤になるのを実際に見てから書く（どうしても検査が作れないときだけ「検出不要: <理由>」）`;
  }
  const unknown = hit(t, UNKNOWN_CAUSE_RE, { skipNegated: false });
  if (unknown && !ISSUE_RE.test(t)) {
    return `原因が分からないまま（「${unknown}」）終えようとしている。調べ続ける（ログ・再現・コード）。どうしても残すなら原因を突き止める Issue（#番号）を立てて書く`;
  }
  return null;
}

const ADVICE =
  'プロジェクト指示9番（2026-11-23 りんく「根本解決のみめざして 目先の解決はださないで」、2026-12-24「すぐに表面的解決ににげて根本解決しないほうこうにもっていくののやめてほしい」）。' +
  '書く形: 「原因: …」「再発防止: …」「直す前は赤: <直しを外して検査を走らせたら見えた失敗>」。一時対応は本番が止まっているときだけで「一時対応」＋根本の Issue #番号。直す原因の無い変更（誤字・文言）は「根本不要: <理由>」。';

/** 会話ログの最後の本人の発言（本人の言葉だけ）。読めなければ ''（＝(b)〜(d) は見ない・fail-open）。 */
export function lastPrompt(entries) {
  for (let i = (entries || []).length - 1; i >= 0; i--) {
    const h = humanText(entries[i]);
    const own = h === null ? '' : ownWords(h);
    if (own.trim()) return own; // 通知・本人の言葉の無い relay（''）は飛ばして、前の本人の発言を見る（別AIレビュー grok）
  }
  return '';
}

/** 道具の入力の文字列を全部（質問・選択肢・説明を1行ずつに分ける。JSON のまま1文にすると否定の語が隣の選択肢に効いてしまう）。 */
export function stringsOf(v) {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v)) return v.flatMap(stringsOf);
  if (v && typeof v === 'object') return Object.values(v).flatMap(stringsOf);
  return [];
}

/** 入力から判定する文と種類を取り出す。対象外は null。 */
export function extract(input) {
  if (input?.hook_event_name === 'Stop' || (input && 'last_assistant_message' in input && !input.tool_name)) {
    if (input.stop_hook_active) return null;
    return { text: input.last_assistant_message || '', kind: 'report' };
  }
  const ti = input?.tool_input || {};
  if (REPORT_TOOLS.has(input?.tool_name)) return { text: typeof ti.text === 'string' ? ti.text : '', kind: 'report' };
  if (CHOICE_TOOLS.has(input?.tool_name)) return { text: stringsOf(ti).join('\n'), kind: 'choice' };
  return null;
}

export function main(raw = readStdin(), env = process.env) {
  if (env.ROOT_CAUSE_CHECK_OFF === '1') return null;
  let input;
  try {
    input = JSON.parse(raw || '{}');
  } catch {
    return null;
  }
  const x = extract(input);
  if (!x) return null;
  const why = judgeRootCause(x.text, x.kind, lastPrompt(readTranscriptEntries(input.transcript_path)));
  if (!why) return null;
  recordOutcome({ ...input, tool_use_id: input.tool_use_id || `stop-${String(x.text).length}` }, { hook: HOOK, decision: 'deny', reasonCategory: x.kind === 'choice' ? 'surface-option' : 'no-root-cause' });
  return { stop: !input.tool_name, reason: `表面的な直しで終えようとしているので止めました: ${why}。${ADVICE}` };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  let r = null;
  try {
    r = main();
  } catch {
    // fail-open
  }
  if (r && r.stop) {
    process.stderr.write(r.reason + '\n');
    process.exit(2);
  }
  if (r) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: r.reason } }));
  }
  process.exit(0);
}
