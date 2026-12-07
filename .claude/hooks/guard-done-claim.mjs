#!/usr/bin/env node
// PreToolUse ガード（拒否・fail-open）: 「完了しました／マージしました／直しました」と人に報告する前に、
// このセッションで実際の場所（本番・PC・画面・ブラウザ）を動かして確かめた形跡があるかを見る。
// 正本: docs/claude-md/11-verification-rules.md「完了の前に実地で試す」。CI 側の門は templates/diagnostics/check-real-verification.mjs。
//
// なぜ要るか（2026-12-07 りんく「ちゃんとやったら裏どりしてできているかかくにんして　人間がつかってわかりやすいか
//   うごくかどうかみたいに　これ無視された」）:
//   スレッド「Claudeが画面を操作するとき画面に合わせる」（PR #405）は、PC アプリの最大化を実際の画面で一度も
//   試さずに完了と報告した。りんくが読むのはスレッドの報告で、そこに「試していない」が書かれていなかった。
//   既存の hook（check-commit-preceded-by-verification）は commit の前に注意を出すだけで、報告の瞬間には何も無かった。
//
// 判定（形だけ）:
//   報告文に完了の言い回しがある、または PR の URL を渡している →
//     (a) 文に「未確認: …」がある → 通す（正直に書いた。CI 側で Issue を求める）
//     (b) 文に「実際の場所で確かめた」記述（確かめ/試し/実測/動かし + 本番・PC・画面・ブラウザ…）があり、
//         かつ このセッションの会話ログで、最後のコード編集（.md 以外の Edit/Write）より後に
//         実地の道具（Chrome・内蔵ブラウザ・computer use・Remote Control・device_bash・WebFetch・curl/Playwright 等）を
//         使った形跡か、子エージェントが返した `実地:` の行があり、その中身が変えたもの（編集したファイルの名前）か
//         報告に書いた URL のホストに関係する → 通す（直す前に一度見ただけ・関係ない URL を1回叩いただけでは通さない。
//         後者は 2026-12-07 に会社PCの本物の会話ログで「無関係な curl 1回で通る」と分かって足した）
//     それ以外 → 拒否（実地で試すか、「未確認: 何を（#Issue）」と正直に書いて送り直す）
//   書いた確認が十分かは意味判断なので見ない。会話ログが読めないときは (b) の形跡の条件だけ外す（fail-open）。
// 無効化: 環境変数 DONE_CLAIM_CHECK_OFF=1。

import { readStdin, readTranscriptEntries } from './lib/transcript-reads.mjs';
import { REAL_PLACE_RE, TEST_ONLY_RE } from '../../templates/diagnostics/check-real-verification.mjs';

export const WATCHED_TOOLS = new Set(['mcp__hearthbot__post_message', 'mcp__hearthbot__edit_message']);

export const DONE_RE = /(マージしました|マージ済みです|マージ済み。|完了しました|完了です|仕上がりました|入れました|直しました|直りました|できました|反映しました|対応しました|終わりました)/;
export const PR_LINK_RE = /github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/;
export const PENDING_RE = /未確認\s*[:：]\s*\S/;
export const CLAIM_RE = /(確かめ|確認し|試し|実測|動かし|走らせ|撮っ|開いて|叩い|再現)/;

const REAL_TOOL_PREFIXES = [
  'mcp__claude-in-chrome__',
  'mcp__Claude_Browser__',
  'mcp__remote-devices__Claude_Browser__',
  'mcp__remote-devices__computer_',
  'mcp__computer-use__',
  'mcp__remote-devices__device_bash',
];
const REAL_TOOL_NAMES = new Set(['WebFetch', 'mcp__hearthbot__start_remote_control', 'mcp__hearthbot__remote_control_status']);
// 本番の状態を読む道具（ログ・デプロイ・本番の URL）
const REAL_TOOL_SUFFIX_RE = /__(web_fetch_vercel_url|get_runtime_logs|get_runtime_errors|get-logs|list_logs|get_deployment|execute|http-requests)$/;
// Bash で実際の場所を動かした形跡（GitHub への API は数えない＝CI の緑は実地ではない）
export const REAL_BASH_RE = /\b(curl|wget|playwright|chromium|appium|adb|emulator|lighthouse|wrangler\s+tail)\b|https?:\/\/(?!(api\.)?github\.com)[\w.-]+\.[a-z]{2,}/i;

export function isRealToolUse(u) {
  if (!u || typeof u.name !== 'string') return false;
  if (REAL_TOOL_NAMES.has(u.name)) return true;
  if (REAL_TOOL_PREFIXES.some((p) => u.name.startsWith(p))) return true;
  if (REAL_TOOL_SUFFIX_RE.test(u.name)) return true;
  if (u.name === 'Bash' && typeof u.input?.command === 'string') return REAL_BASH_RE.test(u.input.command);
  return false;
}

const CODE_EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit']);
export function isCodeEdit(u) {
  if (!u || !CODE_EDIT_TOOLS.has(u.name)) return false;
  const f = String(u.input?.file_path || u.input?.notebook_path || '');
  return !/\.(md|txt)$/i.test(f) || /(^|[\\/])(CLAUDE|AGENTS|SKILL)\.md$/.test(f);
}
const SUB_EVIDENCE_RE = /^\s*[-*]?\s*実地\s*[:：].*(→|->)/m;

/**
 * 会話ログ（古い順の entries）から「最後のコード編集」と「その後の実地の形跡」を数える。
 * @returns {{ edited: boolean, realAfterEdit: boolean, realAny: boolean }}
 */
export function scanEvidence(entries) {
  let lastEdit = -1;
  let lastReal = -1;
  let i = 0;
  const edited = new Set();
  let realTexts = []; // 最後のコード編集より後の実地の入力（関係あるものを確かめたかを見る）
  for (const e of entries || []) {
    const content = e && e.message ? e.message.content : null;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      i++;
      if (b?.type === 'tool_use') {
        const u = { name: b.name, input: b.input || {} };
        if (isCodeEdit(u)) {
          lastEdit = i;
          realTexts = [];
          const base = String(u.input.file_path || u.input.notebook_path || '').split(/[\\/]/).pop().replace(/\.(test|spec)\.[^.]+$/, '').replace(/\.[^.]+$/, '');
          if (base.length >= 3) edited.add(base);
        }
        // 変えたスクリプトそのものを走らせた（テストの道具でなく）のも実地に数える（12/7 会社PCで確かめて足した）
        const runsEdited = u.name === 'Bash' && typeof u.input.command === 'string' && !TEST_ONLY_RE.test(u.input.command) &&
          [...edited].some((n) => u.input.command.includes(n));
        if (isRealToolUse(u) || runsEdited) {
          lastReal = i;
          realTexts.push(JSON.stringify(u.input));
        }
      } else if (b?.type === 'tool_result') {
        // 子エージェント（Agent）が確かめて返した `実地: … → …` の行も形跡に数える
        const txt = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((c) => c?.text || '').join('\n') : '';
        if (SUB_EVIDENCE_RE.test(txt)) {
          lastReal = i;
          realTexts.push(txt);
        }
      }
    }
  }
  return { edited: lastEdit >= 0, realAfterEdit: lastReal > lastEdit, realAny: lastReal >= 0, editedNames: [...edited], realTexts };
}

const HOST_RE = /https?:\/\/([\w.-]+\.[a-z]{2,})/gi;
/** 直した後の実地が、変えたもの（編集したファイルの名前）か、報告に書いた URL のホストに関係するか。 */
export function isRelevant(text, scan) {
  if (!scan?.edited) return true;
  const names = scan.editedNames || [];
  const reportHosts = [...String(text || '').matchAll(HOST_RE)].map((m) => m[1].toLowerCase());
  return (scan.realTexts || []).some((t) => {
    if (names.some((n) => t.includes(n))) return true;
    const hosts = [...t.matchAll(HOST_RE)].map((m) => m[1].toLowerCase());
    return hosts.some((h) => reportHosts.includes(h));
  });
}

/** 報告文と会話ログの形跡から判定。null=通す、文字列=拒否の理由。scan=null は会話ログが読めない（形跡の条件は外す）。 */
export function judgeDoneClaim(text, scan) {
  const t = String(text || '');
  const m = DONE_RE.exec(t) || (scan?.edited ? PR_LINK_RE.exec(t) : null);
  if (!m) return null;
  if (PENDING_RE.test(t)) return null;
  const claimsReal = t.split(/[。\n]/).some((s) => CLAIM_RE.test(s) && REAL_PLACE_RE.test(s));
  if (!claimsReal) {
    return `完了の報告（「${m[0].slice(0, 40)}」）なのに、どこで動かして何が見えたかが書かれていない`;
  }
  if (scan && !scan.realAny) {
    return `「確かめた」と書いているが、このセッションで実地の道具（Chrome・内蔵ブラウザ・computer use・Remote Control・curl・Playwright など）を使った形跡が無い`;
  }
  if (scan && !scan.realAfterEdit) {
    return `実地の確認が最後のコード編集より前にしか無い（直した後のものを試していない）`;
  }
  if (scan && !isRelevant(t, scan)) {
    return `直した後の実地の確認が、変えたもの（${(scan.editedNames || []).slice(0, 3).join('・')}）にも報告に書いた URL にも関係していない（関係ない所を1回叩いただけでは通さない）`;
  }
  return null;
}

function main() {
  if (process.env.DONE_CLAIM_CHECK_OFF === '1') process.exit(0);
  let input;
  try {
    input = JSON.parse(readStdin() || '{}');
  } catch {
    process.exit(0);
  }
  if (!WATCHED_TOOLS.has(input.tool_name)) process.exit(0);
  const text = input.tool_input?.text;
  if (typeof text !== 'string') process.exit(0);
  let scan = null;
  if (input.transcript_path) {
    const entries = readTranscriptEntries(input.transcript_path);
    scan = entries.length ? scanEvidence(entries) : null; // 読めない・空なら形跡の条件は外す（fail-open）
  }
  const why = judgeDoneClaim(text, scan);
  if (!why) process.exit(0);
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason:
        '試さず完了と報告しようとしているので止めました: ' + why + '。' +
        'docs/claude-md/11-verification-rules.md「完了の前に実地で試す」（2026-12-07 りんく「ちゃんとやったら裏どりしてできているかかくにんして」）: ' +
        '(1) 実際の場所で動かす（本番の URL・会社PC は Remote Control・画面は Chrome／内蔵ブラウザ／computer use・アプリは Playwright／Appium）。' +
        '人が使って分かりやすいかも画面を見て一言で書く。' +
        '(2) 報告に「<どこで何をした> → <何が見えた>」を書く。' +
        '(3) どうしても今は試せない（PC が切れている等）なら、完了と言わずに「未確認: <何を>（#Issue で AI が確かめる）」と正直に書いて送り直す。',
    },
  }));
  process.exit(0);
}

if (process.argv[1]?.endsWith('guard-done-claim.mjs')) main();
