#!/usr/bin/env node
// 数字・残り件数を、見ていないのに言い切って伝えるのを止める hook（拒否・fail-open）。
//
// なぜ要るか（2026-12-29 りんく「いったことが守られないのが続出」・プロジェクト指示13「確かめてから伝える」）:
//   - 無料APIの上限を「1日100〜500回」と伝えた。実際は入金しないと合計10回。出典を開かずに書いていた。
//   - GitHub の承認を「残りはこれ1つ」と伝えたあと、何度も追加でお願いした。残りを数えずに言い切っていた。
//   guard-done-claim は「完了しました」「はずです」の形しか見ないので、断定の数字・残り件数は素通りした。
//
// 判定（返事＝post_message・edit_message・request_decision と、会社PCの最後の返事＝Stop）:
//   (N) 上限・料金・枠・回数の文にある数字（「1日100〜500回」「$200」「月10GB」）が、会話のどの道具の結果にも本人の発言にも
//       単位つきで出てこない → 止める。出典を開いて書く、「出典: <開いたURL>」を書く、画面の画像から読んだなら「出典: 画像」、
//       調べきれないなら「未確認: <何を>（理由）」。
//   (R) 「残りはこれ1つ」「これで最後」「あと2件で終わり」と残りを言い切っているのに、このターンに何も調べていない
//       （返事・メモ以外の道具を1度も使っていない）か、「根拠: <何を数えたか>」が無い → 止める。
// 無効化: 環境変数 UNSOURCED_CLAIM_CHECK_OFF=1。
import { pathToFileURL } from 'node:url';
import { readStdin, readTranscriptEntries } from './lib/transcript-reads.mjs';
import { recordOutcome } from './lib/record-outcome.mjs';
import { extract } from './guard-done-claim.mjs';
import { ownWords } from './lib/decision-triggers.mjs';

export const WATCHED = new Set(['mcp__hearthbot__post_message', 'mcp__hearthbot__edit_message', 'mcp__hearthbot__request_decision']);
export const LIMIT_RE = /(上限|無料枠|無料で|無料の|(?<!入力|外|窓|表示|点線の|赤い)枠(?!線|組|内|の中)|(?<![0-9０-９月])(1|１|一)日(あたり|に|で|の上限|最大|\s*[0-9０-９])|毎日|毎月|(?<![0-9０-９先今来前])月に|残高|クレジット|リクエスト|レート制限|制限|クォータ|使える回数|まで使え|回まで)/; // 値段・料金は外す（買い物の画面の価格まで止めた。2026-12-29 再生）。「12月1日」「入力枠」は除く（別AIレビュー）
const UNIT = String.raw`(回|件|リクエスト|トークン|円|ドル|GB|MB|TB|万|%|％|req|RPM|RPD|TPM)`;
export const CLAIM_NUM_RE = new RegExp(String.raw`([0-9０-９][0-9０-９,，.]*)\s*(?:[〜~～\-－–ー]\s*([0-9０-９][0-9０-９,，.]*))?\s*` + UNIT + String.raw`|[$＄¥￥]\s*([0-9０-９][0-9０-９,，.]*)(?:\s*[〜~～\-－–]\s*[$＄¥￥]?\s*([0-9０-９][0-9０-９,，.]*))?`, 'gi');
// 「これで終わり」と言い切る形だけ（「残り2件は未解明」のような途中の内訳は止めない。2026-12-29 再生で誤りが多かった）
const N = String.raw`([0-9０-９]+|一|ひと|ふた|二|三)`;
export const REMAINING_RE = new RegExp(
  String.raw`(残りは(これ|あと)\s*(だけ|` + N + String.raw`\s*(つ|件|個))|残りは` + N + String.raw`\s*(つ|件|個)(だけ)?(です|。|$)|残り(は)?` + N + String.raw`\s*(つ|件|個)(だけ)?(です|で終わり|で全部)|これ(で|が)(最後|全部|すべて|ぜんぶ|終わり)(です(?!か)|。|$|の(お願い|依頼|作業|一つ|1つ|ひとつ)(です|。|$))|あと(これ)?\s*` + N + String.raw`\s*(つ|件|回|個)(だけ)?(です|で(終わり|完了|おしまい|済み|すべて)))`,
);
const PENDING_RE = /未確認\s*[:：]\s*\S/;
const SOURCE_RE = /出典\s*[:：]\s*(\[[^\]\n]*\]\([^)\s]+\)|\S+)/; // Markdown のリンクはラベルに空白があっても1つ（2026-12-30 別AIレビュー）
const BASIS_RE = /根拠\s*[:：]\s*\S/;
// 単位は語の境目つき（「helper」「callback」「line 500 in a/b.js」に当たらないように。2026-12-29 別AIレビュー）
const CORPUS_UNIT = String.raw`(回|件|リクエスト|トークン|円|ドル|(?<![a-z])req(uests?)?\b|(?<![a-z])calls?\b|(?<![a-z])per\b|\/(day|日|month|月|min)|(?<![a-z])day\b|日|(?<![a-z])month\b|月|(?<![a-z])yen\b|(?<![a-z])usd\b|(?<![a-z])dollars?\b|(?<![a-z])tokens?\b|%|％|(?<![a-z])gb\b|(?<![a-z])mb\b|(?<![a-z])tb\b|万|(?<![a-z])times\b|(?<![a-z])credits?\b|クレジット|(?<![a-z])limit\b|上限|(?<![a-z])rpm\b|(?<![a-z])rpd\b|(?<![a-z])tpm\b)`;
const PASSIVE_TOOLS = /^(mcp__hearthbot__|mcp__memory__|TodoWrite|Task(Create|Update|List|Get))/;

const toHalf = (s) => String(s).replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0)).replace(/[,，]/g, '').replace(/[￥]/g, '¥').replace(/[＄]/g, '$'); // 全角の円・ドル記号もそろえる（2026-12-30 別AIレビュー）
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 会話ログから、照らし合わせる材料（道具の結果・本人の発言・道具の入力・画像の有無・このターンに調べたか）を集める。 */
export function collect(entries) {
  const texts = [];
  const inputs = [];
  let image = false;
  let lookedThisTurn = false;
  for (const e of entries || []) {
    const c = e?.message?.content;
    // hook の差し込み（週の枠の % など）・添付・システムの行も材料に入れる（本人やAIが見た情報。2026-12-29 再生で「週の枠は99%」を誤って止めた）
    if (e && e.type !== 'assistant' && e.type !== 'user') {
      texts.push(JSON.stringify(e));
      continue;
    }
    if (e?.type === 'user' && e.isMeta) {
      texts.push(typeof c === 'string' ? c : JSON.stringify(c ?? ''));
      continue;
    }
    if (e?.type === 'user' && !e.isMeta && (typeof c === 'string' || (Array.isArray(c) && !c.some((b) => b?.type === 'tool_result')))) {
      const t = typeof c === 'string' ? c : c.map((b) => b?.text || '').join('\n');
      if (!e.isCompactSummary && ownWords(t).trim()) lookedThisTurn = false; // 本人の言葉でだけターンが変わる（通知・要約では戻さない）
      texts.push(t);
      continue;
    }
    if (!Array.isArray(c)) continue;
    for (const b of c) {
      if (b?.type === 'tool_use') {
        inputs.push(JSON.stringify(b.input || {}));
        if (!PASSIVE_TOOLS.test(String(b.name || ''))) lookedThisTurn = true;
      } else if (b?.type === 'tool_result') {
        const parts = typeof b.content === 'string' ? [{ type: 'text', text: b.content }] : Array.isArray(b.content) ? b.content : [];
        for (const p of parts) {
          if (p?.type === 'image') image = true;
          else if (p?.text) texts.push(p.text);
        }
      }
    }
  }
  return { corpus: toHalf(texts.join('\n')), inputs: inputs.join('\n'), image, lookedThisTurn };
}

/** 数字が材料に単位つきで出てくるか。 */
export function numberSeen(num, corpus) {
  const n = esc(toHalf(num));
  if (!n || n.length === 0) return true;
  const re = new RegExp(String.raw`(^|[^0-9.])` + n + String.raw`(?![0-9]|\.[0-9])[^\n]{0,14}?` + CORPUS_UNIT + String.raw`|[$＄¥]\s?` + n + String.raw`(?![0-9]|\.[0-9])`, 'i');
  return re.test(corpus);
}

/** 判定（純関数）。null=通す、文字列=拒否の理由。ctx=null は会話ログが読めない（fail-open）。 */
export function judge(text, ctx) {
  if (!ctx || !text) return null;
  const whole = String(text).replace(/```[\s\S]*?```/g, ''); // コードの例は主張ではない
  const srcRaw = whole.match(SOURCE_RE);
  const src = srcRaw && [srcRaw[0], (srcRaw[1].match(/\((https?:\/\/[^)\s]+)\)/) || srcRaw[1].match(/(https?:\/\/[^\s`)>]+)/) || [null, srcRaw[1]])[1]]; // Markdown のリンク・` で囲んだ URL
  const sourced = src && ((/^(画像|スクショ|スクリーンショット|画面)/.test(src[1]) && ctx.image) || (/^(実測|集計|記録|ログ|コマンド)/.test(src[1]) && ctx.lookedThisTurn) || (/^https?:\/\//.test(src[1]) && (ctx.inputs.includes(src[1].replace(/[)）。、]+$/, '')) || ctx.corpus.includes(src[1].replace(/[)）。、]+$/, '')))));
  const ss = whole.split(/(?<=[。！？!?\n])/).filter((x) => x.trim()); // 「。\n」で空の文が挟まって「直後の未確認:」が効かなかった（2026-12-30 別AIレビュー）
  for (let k = 0; k < ss.length; k++) {
    const s = ss[k];
    if (PENDING_RE.test(s) || PENDING_RE.test(ss[k + 1] || '')) continue; // その文か直後の文で「未確認: …」と書いた
    if (REMAINING_RE.test(s) && !(BASIS_RE.test(whole) && ctx.lookedThisTurn)) {
      return `(R) 「${s.trim().slice(0, 50)}」と残りを言い切っているが、このターンに残りを数えた形跡（道具で一覧を見た＋「根拠: <何を数えたか>」）が無い。全部を洗い出してから言う。数えきれないなら「未確認: 残りの件数（理由）」`;
    }
    if (!LIMIT_RE.test(s) || sourced) continue;
    for (const m of s.matchAll(CLAIM_NUM_RE)) {
      const nums = [m[1], m[2], m[4], m[5]].filter(Boolean);
      const missing = nums.find((n) => !numberSeen(n, ctx.corpus));
      if (missing) {
        return `(N) 「${s.trim().slice(0, 60)}」の数字「${missing}」が、会話で開いた資料・道具の結果・本人の発言のどこにも出てこない（出典を見ずに書いている）。公式の資料を開いて確かめてから書き、「出典: <開いたURL>」を添える。画面の画像から読んだなら「出典: 画像」。調べきれないなら「未確認: <何を>（理由）」`;
      }
    }
  }
  return null;
}

export function main(raw = readStdin(), env = process.env) {
  if (env.UNSOURCED_CLAIM_CHECK_OFF === '1') return null;
  let input;
  try {
    input = JSON.parse(raw || '{}');
  } catch {
    return null;
  }
  let x = extract(input);
  if (!x && WATCHED.has(input?.tool_name)) {
    const t = input.tool_input?.text ?? input.tool_input?.question;
    x = typeof t === 'string' ? { text: [t, ...(input.tool_input?.options || []).map((o) => `${o.label} ${o.consequence}`)].join('\n'), stop: false } : null;
  }
  if (!x || !x.text.trim()) return null;
  const entries = readTranscriptEntries(input.transcript_path);
  if (!entries.length) return null;
  const why = judge(x.text, collect(entries));
  if (!why) return null;
  recordOutcome({ ...input, tool_use_id: input.tool_use_id || `stop-${entries.length}` }, { hook: 'guard-unsourced-claim', decision: 'deny', reasonCategory: why.startsWith('(R)') ? 'remaining-unchecked' : 'number-unsourced' });
  return { stop: x.stop, reason: '確かめずに数字・残りを伝えようとしているので止めました: ' + why };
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
