#!/usr/bin/env node
// PreToolUse ガード（拒否・fail-open）: 人に「コマンドを貼って実行して」「画面を送って」と頼む文を、
// 理由の一行なしでは送らせない。正本: docs/ai-rules/08_NO_HUMAN_HANDS.md §2・§6。
// もう1つ（2026-11-16）: 人に確認・許可・選択を求める文と request_decision／AskUserQuestion を、「確認が要る理由: お金／消す／戻せない」なしでは通さない。
// もう1つ（2026-11-11）: 人への返信に .md/.txt を添付するのを「ファイルにする理由:」なしでは通さない（同 §3.6）。
// もう1つ（2026-11-16）: 「スマホ／LINEで押して確かめて」も手作業の依頼として扱う（docs/ai-rules/12_LINE_SIMULATION.md）。
// もう1つ（2026-12-05）: 「テスト版を入れて確かめて」「本番に反映したので見てください」も手作業の依頼として扱う（08 §2 の4）。
// もう1つ（2026-11-16）: 人に渡すコマンドのコードブロックに「どこで（フォルダ・PC・シェル）」が無ければ通さない（同 §3.7）。
//
// なぜ要るか（2026-11-10 りんく「極力人間の手を使わないルールが守られていない気がする」）:
//   ルール本文（08・CLAUDE.md 核の ★★★）は 10/28 からあるのに、プロジェクトのスレッドが
//   Git Bash に貼るコマンド（wrangler deploy / wrangler login / 拡張入れ替え）や「画面を送って」
//   「PC で tsuioku を最新にしてから会議を動かして」を何度も頼んだ。そのスレッドは Remote Control で
//   PC のコマンドを自分で走らせられた。
//   原因: 既存の機械検査は AskUserQuestion（check-ask-preceded-by-research）と git 管理の .cmd
//   （check-human-script-no-wait）しか見ておらず、プロジェクトのスレッドが人に話す道
//   （mcp__hearthbot__post_message ほか）には何も無かった。文章のルールは「人に頼む瞬間」に読まれない。
//
// 判定するのは形だけ: 「人に手作業を頼む言い回し」があり、かつ「人に頼む理由:」の一行が無い → 拒否。
//   理由の中身が本当か（本当に AI ではできなかったか）は意味判断なので検出しない。書いた理由が記録に残る
//   ＝後から検査できる、までが限界（08 §6）。
// 無効化: 環境変数 HUMAN_HANDOFF_CHECK_OFF=1。壊れた入力・想定外の形は通す（fail-open）。

import { readStdin } from './lib/transcript-reads.mjs';
import { recordOutcome } from './lib/record-outcome.mjs';

export const WATCHED_TOOLS = new Set([
  'AskUserQuestion',
  'mcp__hearthbot__post_message',
  'mcp__hearthbot__request_decision',
  'mcp__hearthbot__post_widget',
  'mcp__hearthbot__edit_message',
]);

// 黒い画面・PC での実行を指す言葉
const TERMINAL_RE = /(Git ?Bash|PowerShell|ターミナル|コマンドプロンプト|黒い画面|cmd\.exe|\.cmd\b|wrangler|npm (run|i|install)|npx |git (pull|push|checkout|fetch|clone)|node [\w./-]+\.m?js)/i;
// 人に手を動かしてもらう依頼の言い回し
const ASK_RE = /(貼って|貼り付けて|コピペして|打って|入力して|叩いて|実行して|走らせて|動かして|最新にして|Enter ?(キー)?を?押して|エンターを?押して)(ください|下さい|ほしい|欲しい|もらえ|いただけ|くれ|ね|。|$)/i;
// 画面を送ってもらう依頼（これ単独で依頼とみなす）
const SCREEN_RE = /(スクショ|スクリーンショット|画面|黒い画面の(中身|最後|下))を?(撮って|とって|送って|貼って|見せて|教えて)/;
// スマホ・LINE で押して／送って確かめてもらう依頼（これ単独で依頼とみなす。2026-11-16）。
// LINE Bot の確認は docs/ai-rules/12_LINE_SIMULATION.md の LINEシミュレーションで AI が自分でやる。
const PHONE_RE = /(スマホ|携帯|iPhone|Android|LINE|ライン|トーク画面)[^。\n]{0,30}(押して|送って|タップして|確かめて|確認して|試して|話しかけて)(みて)?(ください|下さい|ほしい|欲しい|もらえ|いただけ|くれ|ね|。|$)/i;
// テスト版・本番・画面を人に入れて／開いて確かめてもらう依頼（これ単独で依頼とみなす。2026-11-30 本人「テスト版のたしかめめんどう　appiumでできない？」）。
// 確かめは API の読み直し・Playwright・Appium／エミュレータで AI がやる（08 §2 の4・docs/claude-md/11-verification-rules.md）。
// 直した後の「見てください」も同じ（2026-11-27 本人「自動デバッグシステムも活用されてないような」・17_AUTO_DEBUG.md）。
const VERIFY_RE = /(テスト版|TestFlight|テストフライト|内部テスト|実機|エミュレータ|本番|画面|ページ|サイト|アプリ|反映)[^。\n]{0,30}(確かめて|確認して|試して|触って|入れて|インストールして)(みて)?(ください|下さい|ほしい|欲しい|もらえ|いただけ|くれ)/i;
const LOOK_AFTER_FIX_RE = /(テスト版|TestFlight|テストフライト|実機|本番|反映|直った|直りました|直しました|修正しました)[^。\n]{0,30}見て(みて)?(ください|下さい|ほしい|欲しい|もらえ|いただけ|くれ)/i;
export const REASON_RE = /人に頼む理由[:：]\s*\S/;

// 理由の一行を「通行証」にしない（2026-12-03 りんく「人間にできない作業以外を人間にさせるなというルールがうまくまわっていない」）。
// 12/2〜12/3 の3件はどれも「人に頼む理由:」が書いてあったので素通りした。書かれた理由はどれも AI の道を1つ試していなかった:
//   - schtasks 登録「PC側の安全判定がAIには許可しない」→ templates/auto-mode/rules.json に本人の常設許可を足せば次から AI が通せた
//   - Vercel の申し込み解除「API に無く画面でしかできない」→ PC の内蔵ブラウザ（Claude_Browser）で AI が押せた（試していない）
//   - Claude アプリのフォルダ上限「設定画面は AI から見えない」→ 同じ穴が次も来るのに、塞ぐ Issue が無かった
// そこで、本人しかできない種類（ログイン・鍵の発行・課金・本人確認・規約への同意・OKの一言）以外は、
// 「塞ぐ手当て: #<番号> か URL」（同じ手を二度と頼まないための PR / Issue）を必ず添えさせる。Issue はラベル human-hand で数える（08 §6）。
// 「画面でしか／API に無い」を理由にするときは、内蔵ブラウザ・Chrome の Claude で試したかを書かせる（08 §3.5）。
export const HUMAN_ONLY_RE = /(ログイン|サインイン|本人確認|鍵の?発行|キーの?発行|シークレットの?発行|課金|支払い|お支払|カード|規約への同意|同意ボタン|2段階|二段階|パスキー|認証アプリ|画像認証|OKの一言|ＯＫの一言|パスワード)/;
export const FIX_TICKET_RE = /塞ぐ手当て[:：]\s*(#\d+|https?:\/\/\S+|[\w.-]+\/[\w.-]+#\d+)/;
const SCREEN_ONLY_RE = /(画面(から|で)しか|画面だけ|API\s*(に|で)は?(無|な)|CLI\s*(に|で)は?(無|な)|UI\s*でしか|ダッシュボードでしか)/i;
const BROWSER_TRIED_RE = /(内蔵ブラウザ|Claude_Browser|Claude in Chrome|Chrome の Claude|Chromeの Claude|Chrome にいる Claude|computer_?use|computer_screenshot)/i;

/** 「人に頼む理由:」の中身が足りなければ、足りないものの説明を返す。足りていれば null。 */
export function findWeakReason(texts) {
  const all = texts.join('\n');
  const line = (all.match(/人に頼む理由[:：][^\n]*/) || [''])[0];
  if (!line) return null;
  if (HUMAN_ONLY_RE.test(line)) return null;
  if (SCREEN_ONLY_RE.test(line) && !BROWSER_TRIED_RE.test(all)) {
    return '「画面でしか／API に無い」が理由なのに、PC の内蔵ブラウザ（mcp__remote-devices__Claude_Browser__*）か Claude in Chrome で AI が自分で押せるかを試した形跡が無い。まず試し、だめだった理由を書く';
  }
  if (!FIX_TICKET_RE.test(all)) {
    return '本人しかできない種類（ログイン・鍵の発行・課金・本人確認・規約への同意・OKの一言）ではないのに、同じ手を二度と頼まないための「塞ぐ手当て: #<PR か Issue の番号> か URL」が無い。' +
      '安全判定（auto mode）が止めたなら templates/auto-mode/rules.json に本人の常設許可を足す PR、道具が無いなら作る Issue（ラベル human-hand）を先に立てて番号を書く';
  }
  return null;
}

// 鍵・トークンを人に聞かない（2026-12-05 りんく「全部MCPで鍵のやり取りなど面倒くさいのを無くすのを共通ルールにしたはず」「わすれたらな再度ルール化して」）。
// 実例: web-health-check-lp の secret のために「鍵の置き場所を教えて／クリップボードにコピーして」と頼んだ。Cloudflare MCP を先に試していなかった。
// 鍵・トークンの値・置き場所・コピーを人に頼む文は、MCP（コネクタ）で試した中身「MCPで試した: <何を叩いて・どうだったか>」の一行が無ければ拒否する。
// 「人に頼む理由:」があっても通さない（理由の一行は通行証にしない、と同じ考え）。
const KEY_WORD_RE = /(鍵|トークン|APIキー|API キー|アクセスキー|シークレット|secret|クレデンシャル|認証情報)/i;
const KEY_ASK_RE = /(置き場所|保管(場所|先)|どこに(ある|保管|置)|入っている(ファイル|所|場所)|クリップボード|コピー(して|を)|貼って|貼り付けて|教えて|渡して|送って|発行して)/;
export const MCP_TRIED_RE = /MCPで試した[:：]\s*\S/;

/** 鍵・トークンを人に頼む文で、MCP を試した一行が無ければ、その文を返す。 */
export function findKeyAskWithoutMcp(texts) {
  const all = texts.join('\n');
  if (MCP_TRIED_RE.test(all)) return null;
  const body = stripQuotes(all.replace(/```[\s\S]*?```/g, ' '));
  for (const s of body.split(/[。\n]/)) {
    if (KEY_WORD_RE.test(s) && KEY_ASK_RE.test(s) && /(ください|下さい|ほしい|欲しい|もらえ|いただけ|くれ|言って)/.test(s)) return s.trim();
  }
  return null;
}

// 人に確認・許可・選択を求める文（2026-11-16 りんく「全体設定として人間に確認をもとめさせない」、CLAUDE.md 核の表）。
// 止まってよいのは お金がかかる・消す・戻せない 操作と、今の利用者の使い方が変わる直し（おすすめを付けて）だけ。その一行「確認が要る理由: …」があれば通す。
// 2026-12-25: 「〜と書いている／書いてある」は説明で頼みではない（dispatch の grok の答え5件を人への確認と誤判定）
const CONFIRM_RE = /(と(一言|ひとこと)?(書いて|言って|返信して|返事して|伝えて)(?!いる|いた(?!だ)|いま|いな|ある|あり|あっ)|(OK|ＯＫ|許可|承認|了承|ゴーサイン|返事|返答|ご判断|ご確認)を?(ください|下さい|お願い|いただけ|もらえ|ほしい)|(よろしい|いい|良い|大丈夫)(ですか|でしょうか)|(進めて|マージして|続けて|やって)(も)?(よい|いい|良い)(ですか|でしょうか)|どちら(に|が)(しますか|よいですか|いいですか)|どれ(に|が)(しますか|よいですか|いいですか)|ご指示(を|ください)|待っています|お待ちしています)/;
// ★聞いてよい理由のタグはこの1か所だけ（2026-12-05）。check-ask-preceded-by-research.mjs もここから import する。
//   （2026-12-05 まで「単独で写されるので lib に置けない」としていたが、setup.sh が浅い clone＋relay になり単独コピーは無くなった。
//    使う側がこの hook と check-ask-preceded-by-research の2本だけなので、正本はこのままここに置く。）
export const CONFIRM_REASON_RE = /確認が要る理由[:：]\s*\S*(お金|課金|費用|有料|契約|消す|削除|停止|戻せない|取り消せない|secret|シークレット|審査|提出|外への送信|投稿|自動の安全確認|使い方が変わる(?!わけ|ことは|のでは))/i;
// ★2026-12-24 りんく「使い方が変わるものは、おすすめを付けて聞く」（docs/ai-rules/28_USER_WALKTHROUGH.md）: 今の利用者の手順・画面の場所が変わる直しだけ聞いてよい。
//   この理由で聞くときは、おすすめ（推奨・Recommended）を必ず付ける。付いていなければ通さない（別AIレビュー grok の指摘）。
export const RECOMMEND_RE = /(おすすめ|オススメ|お勧め|推奨|Recommended)/i;
/** 確認が要る理由の一行で聞いてよいか。「使い方が変わる」だけが理由なら、おすすめも要る。 */
export function hasConfirmReason(texts) {
  const hits = texts.map((t) => CONFIRM_REASON_RE.exec(String(t || ''))).filter(Boolean);
  if (hits.some((m) => m[1] !== '使い方が変わる')) return true;
  return hits.length > 0 && texts.some((t) => RECOMMEND_RE.test(String(t || '')));
}
const ALWAYS_CONFIRM_TOOLS = new Set(['AskUserQuestion', 'mcp__hearthbot__request_decision']);

/** 人に確認を求める文を見つけたら、その文を返す。選択肢カード・質問ツールは文が無くても確認とみなす。 */
export function findConfirmationAsk(toolName, texts) {
  if (ALWAYS_CONFIRM_TOOLS.has(toolName)) return '(' + toolName + ')';
  const body = stripQuotes(texts.join('\n').replace(/```[\s\S]*?```/g, ' ').replace(/~~[\s\S]*?~~/g, ' '));
  for (const s of body.split(/[。\n？?]/)) if (CONFIRM_RE.test(s)) return s.trim();
  return null;
}

// 人に渡す返信へテキストのファイルを添付するとき（docs/ai-rules/08_NO_HUMAN_HANDS.md §3.6、2026-11-11）。
// 貼る文・手順・設定値はチャットのコードブロックで渡す。ファイルにする理由の一行があれば通す。
export const FILE_REASON_RE = /ファイルにする理由[:：]\s*\S/;
const TEXT_FILE_RE = /\.(md|markdown|txt)$/i;

/** attached_outputs の中の、テキストのファイル（.md / .txt）の ref を返す。無ければ []。 */
export function findTextFileAttachments(toolInput) {
  const outs = toolInput && Array.isArray(toolInput.attached_outputs) ? toolInput.attached_outputs : [];
  return outs
    .filter((o) => o && o.kind === 'file' && typeof o.ref === 'string' && TEXT_FILE_RE.test(o.ref))
    .map((o) => o.ref);
}

// 人に渡すコマンドには、どこで走らせるかを必ず入れる（docs/ai-rules/08_NO_HUMAN_HANDS.md §3.7、2026-11-16 りんく
// 「コマンド出すときは、ディレクトリの位置も必ずいれるようにルール化し方がいいかも」）。
// コードブロックの中身がコマンドらしく見えるとき、①ブロックの中に cd / Set-Location / pushd / git -C で場所が入っているか、
// 本文に「場所はどこでもよい」がある ②本文にPC（会社PC／レッツノート／どちらのPCでも）がある ③シェル（PowerShell 等）が本文か
// ブロックの言語名にある、の3つを見る。
const COMMAND_LINE_RE = /^\s*(?:[$>]\s*|PS [^>]*>\s*)?(git|npm|npx|pnpm|yarn|node|wrangler|vercel|gh|python3?|py|pip|winget|choco|cd|Set-Location|pushd|powershell|pwsh|claude|ollama|agy|tailscale|curl|docker|code|start|explorer|\.[\\/][\w.-]+)(\s|$)/im;
const LOCATION_IN_BLOCK_RE = /^\s*(?:[$>]\s*)?(cd|Set-Location|sl|pushd)\s+\S|\bgit\s+-C\s+\S|--prefix[ =]\S|--cwd[ =]\S/im;
const LOCATION_ANY_RE = /(場所|フォルダ|ディレクトリ)(は|:|：)?\s*(どこでも|どのフォルダでも|問わない|関係ない)|どの(フォルダ|ディレクトリ|場所)で(実行して|走らせて|開いて)?も(よい|いい|同じ|大丈夫|動く)/;
const PC_RE = /(会社の?PC|besttrust|レッツノート|let'?s ?note|2台目のPC|どちらのPCでも|どのPCでも|両方のPC)/i;
const SHELL_RE = /(PowerShell|pwsh|Git ?Bash|コマンドプロンプト|cmd(\.exe)?|ターミナル|WSL|bash|zsh)/i;

/** 人に渡すコマンドのコードブロックで、どこで走らせるかが欠けていれば欠けているものの一覧を返す。無ければ null。 */
export function findCommandWithoutPlace(texts) {
  const all = texts.join('\n');
  const blocks = [...all.matchAll(/```([\w-]*)[^\S\n]*\n?([\s\S]*?)```/g)];
  const cmdBlocks = blocks.filter((m) => COMMAND_LINE_RE.test(m[2]));
  if (cmdBlocks.length === 0) return null;
  const outside = all.replace(/```[\s\S]*?```/g, ' ');
  const missing = [];
  if (!LOCATION_ANY_RE.test(outside) && !cmdBlocks.every((m) => LOCATION_IN_BLOCK_RE.test(m[2]))) missing.push('フォルダ（cd "<場所>"）');
  if (!PC_RE.test(outside)) missing.push('PC（会社PC／レッツノート）');
  if (!SHELL_RE.test(outside) && !cmdBlocks.every((m) => SHELL_RE.test(m[1]))) missing.push('シェル（PowerShell 等）');
  return missing.length ? missing : null;
}

/** tool_input の中の文字列を全部集める（ツールごとの形の違いを気にしない）。 */
export function collectTexts(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) collectTexts(v, out);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) collectTexts(v, out);
  return out;
}

/** 「」で括った引用は「言及」なので外す（例: 「貼って」と頼むのをやめる）。 */
function stripQuotes(text) {
  return text.replace(/「[^」]*」/g, '');
}

/** 人に手作業を頼む文を見つけたら、その文を返す。無ければ null。 */
export function findHumanHandoff(texts) {
  const all = texts.join('\n');
  const hasCodeBlock = /```[\s\S]*?```/.test(all);
  const body = stripQuotes(all.replace(/```[\s\S]*?```/g, ' [code] '));
  const sentences = body.split(/[。\n]/);
  for (const s of sentences) {
    if (SCREEN_RE.test(s)) return s.trim();
    if (PHONE_RE.test(s)) return s.trim();
    if (VERIFY_RE.test(s) || LOOK_AFTER_FIX_RE.test(s)) return s.trim();
    if (ASK_RE.test(s) && (TERMINAL_RE.test(s) || (hasCodeBlock && /\[code\]|これ|下の|次の|以下/.test(s)))) return s.trim();
  }
  return null;
}

/** hook と標準入力の結果文に共通する優先順で、最初の違反を返す。 */
export function findHandoffViolation({ toolName = '', texts = [], toolInput = null } = {}) {
  const files = findTextFileAttachments(toolInput);
  if (files.length > 0 && !texts.some((t) => FILE_REASON_RE.test(t))) {
    return { kind: 'text_file_attachment', files };
  }

  const keyAsk = findKeyAskWithoutMcp(texts);
  if (keyAsk) return { kind: 'key_ask', hit: keyAsk };

  if (!hasConfirmReason(texts)) {
    const ask = findConfirmationAsk(toolName, texts);
    if (ask) return { kind: 'confirmation_ask', hit: ask };
  }

  const placeMissing = findCommandWithoutPlace(texts);
  if (placeMissing && (texts.some((t) => REASON_RE.test(t)) || findHumanHandoff(texts))) {
    return { kind: 'command_without_place', missing: placeMissing };
  }

  if (texts.some((t) => REASON_RE.test(t))) {
    const weak = findWeakReason(texts);
    if (weak) return { kind: 'weak_reason', weak };
    return null;
  }

  const hit = findHumanHandoff(texts);
  return hit ? { kind: 'human_handoff', hit } : null;
}

/**
 * 頭脳が人へ返す結果文を、hook と同じ判定部品で検査する。
 * dispatch.py など Claude の PreToolUse hook が届かない経路向けの薄い入口。
 */
export function findResultHandoffViolation(text) {
  const violation = findHandoffViolation({ texts: [typeof text === 'string' ? text : ''] });
  if (!violation) return null;
  if (violation.kind === 'key_ask') {
    return { ...violation, reason: '鍵・トークンを人に頼む文: ' + violation.hit.slice(0, 120) };
  }
  if (violation.kind === 'confirmation_ask') {
    return { ...violation, reason: '人に確認・許可・選択を求める文: ' + violation.hit.slice(0, 120) };
  }
  if (violation.kind === 'command_without_place') {
    return { ...violation, reason: '人に渡すコマンドの実行場所が不足: ' + violation.missing.join('・') };
  }
  if (violation.kind === 'weak_reason') {
    return { ...violation, reason: '「人に頼む理由:」が不十分: ' + violation.weak };
  }
  return { ...violation, reason: '人に手作業を頼む文: ' + violation.hit.slice(0, 120) };
}

function checkTextMain() {
  if (process.env.HUMAN_HANDOFF_CHECK_OFF === '1') {
    process.stdout.write(JSON.stringify({ violation: null }));
    return;
  }
  process.stdout.write(JSON.stringify({ violation: findResultHandoffViolation(readStdin()) }));
}

function main() {
  let input;
  try {
    input = JSON.parse(readStdin());
  } catch {
    process.exit(0);
  }
  if (process.env.HUMAN_HANDOFF_CHECK_OFF === '1') process.exit(0);
  if (!input || !WATCHED_TOOLS.has(input.tool_name)) process.exit(0);

  const texts = collectTexts(input.tool_input);
  const violation = findHandoffViolation({ toolName: input.tool_name, texts, toolInput: input.tool_input });
  if (!violation) process.exit(0);
  // 止めた回数を結末台帳へ（2026-12-31: 記録が無く、決まりが守られているか数えられなかった）
  recordOutcome(input, { hook: 'check-human-handoff', decision: 'deny', reasonCategory: String(violation.kind || 'human-hands').replace(/_/g, '-') });

  if (violation.kind === 'text_file_attachment') {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          '人に渡す返信にテキストのファイル（' + violation.files.join(', ').slice(0, 120) + '）を添付しているので止めました。' +
          'docs/ai-rules/08_NO_HUMAN_HANDS.md §3.6: 貼る文・手順・設定値・まとめは、ファイルにせず返信の中のコードブロック（```）で渡す。' +
          'ファイルにするのは AI どうしの引き継ぎ・正本の設計書だけ（作ってよいが、人への返信には使う部分をコードブロックで写す）。' +
          'それでも添付するなら（長すぎて返信に入らない・本人がファイルを名指しした等）、本文に「ファイルにする理由: …」を一行書いて送り直す。',
      },
    }));
    process.exit(0);
  }

  if (violation.kind === 'key_ask') {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          '鍵・トークンを人に頼んでいるので止めました（該当: 「' + violation.hit.slice(0, 80) + '」）。' +
          '2026-12-05 りんく「全部MCPで鍵のやり取りなど面倒くさいのを無くすのを共通ルールに」: 鍵は人とやり取りしない。' +
          '先に MCP・コネクタで、鍵の要らない道（GitHub 連携のビルド・MCP からの直接の公開・設定の書き込み）か、MCP で鍵を作って入れる道を実際に叩く。' +
          'それでも人の一押しが残るなら、鍵ではなくその一押し（許可のボタン等）だけを頼み、本文に「MCPで試した: <何を叩いて・どう返ったか>」を一行書いて送り直す。',
      },
    }));
    process.exit(0);
  }

  if (violation.kind === 'confirmation_ask') {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          '人に確認・許可・選択を求めているので止めました（該当: 「' + violation.hit.slice(0, 80) + '」）。' +
          'CLAUDE.md 核「確認なしでやってよいこと」表とプロジェクト指示7番（2026-11-16 りんく「人間に確認をもとめさせない」）: ' +
          '迷ったら判断の軸で自分で決めて実行し、決めた中身と理由をあとで報告する。マージはチェックが緑なら聞かずに行う。' +
          '自動の安全確認（auto mode）が止める所は templates/auto-mode/README.md の手順で本人の言葉を先に入れておく。' +
          '聞いてよいのは お金がかかる・消す・戻せない 操作と、今の利用者の使い方が変わる直し（おすすめを付けて）だけ。その場合は本文に「確認が要る理由: <お金／消す／戻せない／使い方が変わる のどれか・何を>」を一行書いて送り直す。',
      },
    }));
    process.exit(0);
  }

  if (violation.kind === 'command_without_place') {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          '人に渡すコマンドに「どこで走らせるか」が欠けているので止めました（欠けているもの: ' + violation.missing.join('・') + '）。' +
          'docs/ai-rules/08_NO_HUMAN_HANDS.md §3.7（2026-11-16 りんく「コマンド出すときは、ディレクトリの位置も必ずいれる」）: ' +
          'コードブロックの1行目を cd "C:\\Users\\info\\OneDrive\\デスクトップ\\Resilio\\github\\<リポ>" にし、' +
          '本文に「会社PC（またはレッツノート）の PowerShell で」と一言添える。場所に関係ないコマンドなら本文に「場所はどこでもよい」と書く。',
      },
    }));
    process.exit(0);
  }

  if (violation.kind === 'weak_reason') {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          '「人に頼む理由:」はあるが、まだ人に頼む段階ではないので止めました: ' + violation.weak + '。' +
          'docs/ai-rules/08_NO_HUMAN_HANDS.md §2・§6（2026-12-03）。理由の一行は通行証ではなく、次から AI がやるための記録です。',
      },
    }));
    process.exit(0);
  }

  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason:
        '人に手作業を頼む文なので止めました（該当: 「' + violation.hit.slice(0, 80) + '」）。' +
        'docs/ai-rules/08_NO_HUMAN_HANDS.md §2 の順に、まず自分でやる: ' +
        '(1) もう保管されていないか (2) 公式API/CLI/MCPで書き込みまで通るか実際に叩く ' +
        '(3) PCで走らせるコマンド（git pull・npm・wrangler・拡張の入れ替え等）は、クラウドのスレッドなら ' +
        'mcp__hearthbot__start_remote_control（Remote Control）で自分で実行する／フォルダ接続があれば device_* で読む・書く ' +
        '(4) 画面は自分でスクリーンショット（computer_*）を撮る・状態ファイルを読む。' +
        'LINE Bot の挙動（押す・送る・返事）は docs/ai-rules/12_LINE_SIMULATION.md の LINEシミュレーション（偽の利用者で本番 webhook に署名して送り、返事を記録から読む）で自分で確かめる。' +
        '人に残すのは、本人のログイン画面での操作・鍵の発行・課金・OKの一言だけ。' +
        'それでも頼むなら、文の中に「人に頼む理由: <§2のどこでだめだったか>」を一行書いて送り直す。',
    },
  }));
  process.exit(0);
}

if (process.argv[1]?.endsWith('check-human-handoff.mjs')) {
  if (process.argv.includes('--check-text')) checkTextMain();
  else main();
}
