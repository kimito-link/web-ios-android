#!/usr/bin/env node
// PreToolUse ＋ Stop ガード（拒否・fail-open）: 「完了しました／マージしました／直しました」と人に報告する前、また確かめずに状態を伝える前（下の judgeUnverified）に、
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

import { pathToFileURL } from 'node:url';
import { readStdin, readTranscriptEntries } from './lib/transcript-reads.mjs';
import { REAL_PLACE_RE, TEST_ONLY_RE } from '../../templates/diagnostics/check-real-verification.mjs';
import { sentences, prose, NEG_AFTER_RE } from './guard-root-cause.mjs';
import { recordOutcome } from './lib/record-outcome.mjs';

export const WATCHED_TOOLS = new Set(['mcp__hearthbot__post_message', 'mcp__hearthbot__edit_message']);

export const DONE_RE = /(マージしました|マージ済みです|マージ済み。|完了しました|完了です|仕上がりました|入れました|直しました|直りました|できました|反映しました|反映されました|反映されています|対応しました|終わりました)/;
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
export const REAL_BASH_RE = /\b(curl|wget|playwright|chromium|appium|adb|emulator|lighthouse|wrangler\s+tail|Invoke-WebRequest|Start-Process)\b|verify[:-]extension|https?:\/\/(?!(api\.)?github\.com)[\w.-]+\.[a-z]{2,}/i;

export function isRealToolUse(u) {
  if (!u || typeof u.name !== 'string') return false;
  if (REAL_TOOL_NAMES.has(u.name)) return true;
  if (REAL_TOOL_PREFIXES.some((p) => u.name.startsWith(p))) return true;
  if (REAL_TOOL_SUFFIX_RE.test(u.name)) return true;
  if ((u.name === 'Bash' || u.name === 'PowerShell') && typeof u.input?.command === 'string') return REAL_BASH_RE.test(u.input.command);
  return false;
}

const CODE_EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
export function isCodeEdit(u) {
  if (!u || !CODE_EDIT_TOOLS.has(u.name)) return false;
  const f = String(u.input?.file_path || u.input?.notebook_path || '');
  // 決まり・記録の台帳は「動くもの」でない（確かめた後に decisions.json へ書くと「実地が編集より前」になっていた。別AIレビュー grok）
  if (/(^|[\\/])(decisions|\.decision-receipts)\.json$|(^|[\\/])\.cross-review[\\/]/.test(f)) return false;
  return !/\.(md|txt)$/i.test(f) || /(^|[\\/])(CLAUDE|AGENTS|SKILL)\.md$/.test(f);
}
// 会社PCの再生（12/24）で、使用量の json・ルールや調査メモの md を書いたターンまで「変えた」に数えて止めていたので、動くものに絞る
export const RUNNABLE_RE = /\.(m?js|cjs|ts|tsx|jsx|py|sh|ps1|bat|cmd|html?|css|vue|svelte|go|rs|swift|kts?|java|rb|php|sql|ya?ml|toml)$|(^|[\\/])(package|settings|vercel|manifest|app|eas|wrangler)\.json$/i;
const SUB_EVIDENCE_RE = /^\s*[-*]?\s*実地\s*[:：].*(→|->)/m;

/**
 * 会話ログ（古い順の entries）から「最後のコード編集」と「その後の実地の形跡」を数える。
 * @returns {{ edited: boolean, realAfterEdit: boolean, realAny: boolean }}
 */
export function scanEvidence(entries) {
  let lastEdit = -1;
  let lastReal = -1;
  let lastHuman = -1; // このターンの始まり（本人の発言・wake）
  let lastRunEdit = -1; // 動くもの（プログラム・設定）の編集。記録の json・メモの md は数えない
  let i = 0;
  const edited = new Set();
  let realTexts = []; // 最後のコード編集より後の実地の入力（関係あるものを確かめたかを見る）
  for (const e of entries || []) {
    const content = e && e.message ? e.message.content : null;
    if (e?.type === 'user' && !e.isMeta && !e.isCompactSummary && (typeof content === 'string' || (Array.isArray(content) && !content.some((b) => b?.type === 'tool_result') && content.some((b) => b?.type === 'text')))) {
      i++;
      lastHuman = i;
      continue;
    }
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      i++;
      if (b?.type === 'tool_use') {
        const u = { name: b.name, input: b.input || {} };
        if (isCodeEdit(u)) {
          lastEdit = i;
          if (RUNNABLE_RE.test(String(u.input.file_path || u.input.notebook_path || ''))) lastRunEdit = i;
          realTexts = [];
          const base = String(u.input.file_path || u.input.notebook_path || '').split(/[\\/]/).pop().replace(/\.(test|spec)\.[^.]+$/, '').replace(/\.[^.]+$/, '');
          if (base.length >= 3) edited.add(base);
        }
        // 変えたスクリプトそのものを走らせた（テストの道具でなく）のも実地に数える（12/7 会社PCで確かめて足した）
        const runsEdited = (u.name === 'Bash' || u.name === 'PowerShell') && typeof u.input.command === 'string' && !TEST_ONLY_RE.test(u.input.command) &&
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
  return { edited: lastEdit >= 0, editedThisTurn: lastRunEdit > lastHuman, realAfterEdit: lastReal > lastEdit, realAny: lastReal >= 0, editedNames: [...edited], realTexts };
}

const HOST_RE = /https?:\/\/([\w.-]+\.[a-z]{2,})/gi;
/** 直した後の実地が、変えたもの（編集したファイルの名前）か、報告に書いた URL のホストに関係するか。 */
export function isRelevant(text, scan) {
  if (!scan?.edited) return true;
  const names = scan.editedNames || [];
  if (!names.length) return true; // 変えたファイルの名前が取れない（短すぎる名前など）ときは関係を問わない（再生で「変えたもの（）」で止めていた）
  const reportHosts = [...String(text || '').matchAll(HOST_RE)].map((m) => m[1].toLowerCase());
  return (scan.realTexts || []).some((t) => {
    if (names.some((n) => t.includes(n))) return true;
    const hosts = [...t.matchAll(HOST_RE)].map((m) => m[1].toLowerCase());
    return hosts.some((h) => reportHosts.includes(h));
  });
}

const DOMAIN_RE = /[\w-]+\.(com|jp|link|app|dev|net|io|org)\b|\s\/[a-z][\w/-]*/i;
/** 完了の言い回し（「〜とは言いません」のような否定・引用・コードの中は数えない）。 */
function doneHit(t) {
  for (const s of sentences(t)) {
    const m = DONE_RE.exec(s);
    if (m && !NEG_AFTER_RE.test(s.slice(m.index + m[0].length))) return m;
  }
  return null;
}

/** 報告文と会話ログの形跡から判定。null=通す、文字列=拒否の理由。scan=null は会話ログが読めない（形跡の条件は外す）。 */
export function judgeDoneClaim(text, scan) {
  const t = String(text || '');
  const m = doneHit(t) || (scan?.edited ? PR_LINK_RE.exec(prose(t)) : null);
  if (!m) return null;
  if (PENDING_RE.test(t)) return null;
  const claimsReal = t.split(/[。\n]/).some((s) => (CLAIM_RE.test(s) || /(で確認|実機確認|確認済)/.test(s)) && (REAL_PLACE_RE.test(s) || DOMAIN_RE.test(s)));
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

// ---- 確かめずに言う（2026-12-24 りんく「全体設定で 確かめていませんでしたとないようにするようにしてください」） ----
// 会社PCの会話記録30日で、AI が「確かめていません／見ていませんでした／試していませんでした」と言った返事が154件あった。
// 上の完了の判定をすり抜けた理由は2つ:
//   ①この hook はスレッドの返事（hearthbot）しか見ておらず、会社PCの Claude Code の最後の返事（Stop）を一度も見ていなかった。
//   ②完了の言い回し（完了しました・直しました…）しか見ておらず、「今この通り出ます」「〜はずです」「試して教えてください」
//     「確かめていません」のような、確かめずに状態を言う・確かめを人に回す・確かめないまま報告を締める形を素通ししていた。
// 判定（形だけ。コードブロック・引用行は見ない）:
//   (A) 「確かめていません／未確認です」で報告を締める → 先に試す。試せないなら「未確認: <何を>（試せない理由: … ／ #Issue）」
//   (B) 確かめを人に回す（試してください・見ていただけると・確認されますか・結果を教えて）→ AI が試す。「人に頼む理由:」があれば通す
//   (C) 推量で状態を言う（〜はずです・〜と思います＋動く／出る／反映…）のに、最後のコード編集より後の実地の形跡が無い
//   （「確認済み」と書くのに実地の形跡が無い、は上の judgeDoneClaim が完了の報告で見る。返事全体に当てると Vercel・Railway の MCP や DB への問い合わせで
//    確かめた返事まで止めた＝再生で8件中8件が誤りだったので入れない）
export const ADMIT_RE = /((確かめ|確認し|試し|見|測っ|動かし|撮っ|開い|叩い)て(い)?(ません|ない(?!よう|ように|と)|なかった)|未確認(です|でした|のまま|(?=[。、]|$))|\b(didn'?t|did not|haven'?t|have not) (yet )?(verif|test|check|tr(y|ied)|confirm))/i;
export const REACHABLE_RE = /(本番|反映|画面|表示|URL|https?:|起動|動(く|い|か)|サイト|ページ|アプリ|拡張|ブラウザ|Chrome|開いて|届(く|い))/i;
export const PENDING_OK_RE = /未確認\s*[:：][^\n]*(理由|#\d{2,}|issues\/\d+)/;
export const HAND_VERIFY_RE = /((試し|確かめ|確認し)て(みて)?(ください|下さい|いただけ|もらえ|ほしい|欲しい)|見ていただけると確認|確認されますか|試されますか|確認をお願い|(結果|どうなったか|動いたか)を?(教えて|知らせて)|(試し|確かめ|見)て[、,][^。]{0,30}(教えて|知らせて)(ください|下さい|ほしい|もらえ|いただけ))/;
export const HANDOFF_OK_RE = /人に頼む理由\s*[:：]\s*\S/;
export const GUESS_RE = /(はずです|はずだ|はず(?=[。、]|$)|見込みです|と思います|と思われます|おそらく|たぶん|多分)/;
export const STATE_RE = /(動|出ま|出る|出て|表示|反映|直|通り(ます|ました)|通る|変わ|届|入っ|効|消え|戻)/;
export const REASON_RE = /(ため|ので|(?<!わ)から[、,。です]|できな|でき(ませ|ず)|弾か|拒否|権限|理由|切れて|止められ|止まっ|約束|失敗し(た|て|まし)|直って(い)?ません|\bbecause\b|\bblocked\b|\bdenied\b|\bnever\b)/i;

/** 確かめずに言っていないか。null=通す、文字列=拒否の理由。scan=null は会話ログが読めない（C・D は見ない）。 */
export function judgeUnverified(text, scan) {
  // このターンに何かを変えたとき（コードの編集）だけ (A)〜(C) を見る。会社PCの記録14日9,550ターンで、ターンを問わず当てると
  // 31.7% を止めた（文面づくり・相談・できない理由の正直な報告まで）。変えたのに確かめずに伝えるのが本人の言う形。
  if (!scan) return null; // 会話ログが読めない（fail-open）
  const ss = sentences(text);
  // 形の芯: このターンに動くもの（プログラム・設定）を変え、その後に実際の場所を1度も触っていない。言い回しだけで当てると
  // 再生で止めた返事の4分の3が誤り（確かめた後の「試してみて」・測った範囲の正直な報告・製品の画面の文）だった。
  if (!scan.editedThisTurn) return null;
  const checked = scan.realAfterEdit && isRelevant(text, scan); // 変えた後に、変えたもの・報告の URL に関係する実際の場所を触った
  // (B) 確かめを人に回すのは、変えた後に何かを触っていても止める（再生で、確かめを回す返事は変えた後の実地の有無と関係なく8件中7件が正しい止めだった）
  if (!HANDOFF_OK_RE.test(text)) {
    for (const s of ss) {
      const m = s.match(HAND_VERIFY_RE);
      if (!m || NEG_AFTER_RE.test(s.slice(m.index + m[0].length)) || /(しまいました|しました|してよい|よろしい)/.test(s.slice(m.index + m[0].length)) || /(USB|抜き差し|ケーブル|マージしてよい|許可)/.test(s)) continue; // 過去のお詫び・戻せない操作の承認・物の抜き差し
      if (checked && /(確かめ|確認し)ました/.test(text) && !/(実機|スマホ|反映|普段の Chrome)/.test(s)) continue; // 自分で確かめた後の「試してみてください」
      return `(B) 「${s.slice(0, 50)}」と確かめを人に回している。AI が自分で試して、見えたものを書く（本当に人しかできないなら「人に頼む理由: …」を一行）`;
    }
  }
  if (checked) return null;
  const pendingOk = PENDING_OK_RE.test(text);
  for (const s of ss) {
    const m = s.match(ADMIT_RE);
    if (!m || /未確認\s*[:：]/.test(s) || /「[^」]*未確認[^」]*」/.test(s)) continue; // 決めた書式で正直に書いた・製品の画面の文
    if (!REACHABLE_RE.test(s)) continue; // AI が今すぐ見に行ける所（本番・画面・URL…）の話だけ止める（測った範囲を正直に書いた返事は止めない）
    if (/(言わない|書かない|報告しない|完了と|完了に|のに)/.test(s.slice(m.index + m[0].length, m.index + m[0].length + 12))) continue; // 決まりの説明
    if (pendingOk && /未確認/.test(m[0])) continue;
    if (REASON_RE.test(s)) continue; // 試せない理由を書いている
    return `(A) 「${s.slice(0, 50)}」と確かめないまま報告を締めている。先に実際の場所で試す（会社PCは Remote Control・画面は Chrome／内蔵ブラウザ・本番は curl／Playwright）。どうしても試せないなら「未確認: <何を>（試せない理由: <試した AI の道とだめだった理由> ／ #Issue）」の形で書く`;
  }
  for (const s of ss) {
    const g = s.match(GUESS_RE);
    if (!g || !STATE_RE.test(s) || /(未確認|見立て|原理的に|直すなら|するなら)/.test(s)) continue;
    return `(C) 「${s.slice(0, 50)}」と推量で状態を言っているが、最後のコード編集より後に実際の場所で確かめた形跡が無い。試して見えたことを書くか、「未確認: …（試せない理由）」と書く`;
  }
  return null;
}

const ADVICE =
  'docs/claude-md/11-verification-rules.md「完了の前に実地で試す」（2026-12-07 りんく「ちゃんとやったら裏どりしてできているかかくにんして」、2026-12-24「確かめていませんでしたとないようにする」）: ' +
  '(1) 実際の場所で動かす（本番の URL・会社PC は Remote Control・画面は Chrome／内蔵ブラウザ／computer use・アプリは Playwright／Appium）。' +
  '人が使って分かりやすいかも画面を見て一言で書く。' +
  '(2) 報告に「<どこで何をした> → <何が見えた>」を書く。' +
  '(3) どうしても今は試せない（PC が切れている等）なら、完了と言わずに「未確認: <何を>（試せない理由: … ／ #Issue で AI が確かめる）」と正直に書いて送り直す。';

/** hook の判定の全体（再生でも同じものを使う）。stop=会社PCの最後の返事。 */
export function judgeAll(text, scan, stop) {
  // Stop は、このターンにコードを変えたときだけ完了の判定をする（文面の中の「完了しました」・相談の返事を拾わない）
  // さらに Stop は、変えた後に実際の場所を触っていれば言い回しは問わない（「〜で引けることを確認」など書き方が多様で、言い回しの判定は誤りが多かった）
  // 関係の判定（isRelevant）は judgeDoneClaim の中で見る。ここで足すと、テスト用の別ホストで確かめた返事まで止めた（再生で新しく止めた8件中7件が誤り）
  const done = stop && (!scan?.editedThisTurn || scan.realAfterEdit) ? null : judgeDoneClaim(text, scan);
  return { done, why: done ? '試さず完了と報告しようとしている: ' + done : judgeUnverified(text, scan) };
}

/** 入力から判定する文を取り出す。対象外は null。Stop は会社PCの Claude Code の最後の返事（一度止めた後は通す）。 */
export function extract(input) {
  if (input?.hook_event_name === 'Stop' || (input && 'last_assistant_message' in input && !input.tool_name)) {
    if (input.stop_hook_active) return null;
    return { text: String(input.last_assistant_message || ''), stop: true };
  }
  if (!WATCHED_TOOLS.has(input?.tool_name)) return null;
  const text = input.tool_input?.text;
  return typeof text === 'string' ? { text, stop: false } : null;
}

export function main(raw = readStdin(), env = process.env) {
  if (env.DONE_CLAIM_CHECK_OFF === '1') return null;
  let input;
  try {
    input = JSON.parse(raw || '{}');
  } catch {
    return null;
  }
  const x = extract(input);
  if (!x || !x.text.trim()) return null;
  let scan = null;
  if (input.transcript_path) {
    const entries = readTranscriptEntries(input.transcript_path);
    scan = entries.length ? scanEvidence(entries) : null; // 読めない・空なら形跡の条件は外す（fail-open）
  }
  const { why, done } = judgeAll(x.text, scan, x.stop);
  if (!why) return null;
  try {
    recordOutcome({ ...input, tool_use_id: input.tool_use_id || `stop-${x.text.length}` }, { hook: 'guard-done-claim', decision: 'deny', reasonCategory: done ? 'done-unverified' : `unverified-${why.slice(1, 2).toLowerCase()}` });
  } catch {
    // 記録できなくても判定は続ける
  }
  return { stop: x.stop, reason: '確かめずに伝えようとしているので止めました: ' + why + '。' + ADVICE };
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
  if (r) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: r.reason } }));
  process.exit(0);
}
