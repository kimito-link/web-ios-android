#!/usr/bin/env node
// PostToolUse 注意。非ブロッキング(fail-open)。
//
// 何のため: 大きな出力（ログ全文・JSON 丸ごと・長い一覧・MCP の巨大な返り値）をそのまま会話に入れると、
// その分の文脈が以後の全ターンで送り直され、週間上限を食う。Anthropic 公式の
// 「Code execution with MCP」（2025-11-04, https://www.anthropic.com/engineering/code-execution-with-mcp）は、
// 「途中のデータはコードの側で絞り・集計してからモデルに渡す（1万行→5行）」「待つ・繰り返すはコードのループで回す」
// で大きく減らせると示した。正本: docs/ai-workflows/MULTI-BRAIN-HOWTO.md §1b「コードで絞ってから読む」。
//
// 検出できること: 直前の道具の出力が LIMIT 文字を超えたという事実だけ。
// 検出できないこと: その全文が本当に必要だったか（意味判断）。だから止めず、気づきを1行足すだけ。
// 1セッションあたり MAX_WARN 回までにして、注意そのものが文脈を食わないようにする。
//
// ★2026-12-03 追加「同じ手順の繰り返し」: 12/3 の実測（docs/ai-workflows/tools/claude-repeat-finder.mjs）で、
// 週の使用の上位セッションは「画像を書き出す→Read で目視→直す」を同じ画像で最大56回、同じ形の Bash を数十回
// 繰り返していた。画像は1枚で数千トークン、文脈に残って以後の全ターンで送り直される。決まった確認（はみ出し・黒画面・
// 長さ・解像度・音量）は検査スクリプトに任せ、AI は最後にまとめ画像を1回見るだけにする（正本 §1b「決まった処理はプログラムへ」）。
// 同じ画像を IMG_REPEAT 回目に Read したとき／同じ形のコマンドを CMD_REPEAT 回目に走らせたときに1行足す。
//
// 標準入力(JSON): session_id, tool_use_id, cwd, tool_name, tool_input, tool_response
// 注意を出したら結末台帳(lib/record-outcome.mjs)に decision:'warn' で残す（効いているかを後で数えるため）。
// 無効化: WARN_LARGE_OUTPUT_DISABLE=1

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { readStdin } from './lib/transcript-reads.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LIMIT = 20000; // 文字。日本語・コード混じりでおよそ 5千〜7千トークン
export const MAX_WARN = 3;
export const IMG_REPEAT = 3;
export const CMD_REPEAT = 5;
export const MAX_REPEAT_WARN = 3;
const IMG_RE = /\.(png|jpe?g|webp|gif|bmp)$/i;

/** コマンドの形（パス・数字・長い文字列を伏せる）。同じ手順の繰り返しを数える鍵（純関数）。 */
export function commandShape(cmd) {
  return String(cmd ?? '')
    .replace(/"[^"]{40,}"|'[^']{40,}'/g, '"…"')
    .replace(/[A-Za-z]:[\\/][^\s"']*|\/[^\s"']*/g, '<path>')
    .replace(/\d+/g, 'N')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

/** 繰り返しの注意を返す。state を更新した新しい state も返す（純関数）。 */
export function judgeRepeat(input, state = {}) {
  const st = { images: { ...(state.images || {}) }, cmds: { ...(state.cmds || {}) }, repeatWarned: state.repeatWarned || 0 };
  if (!input || typeof input !== 'object') return { msg: null, state: st };
  const tool = String(input.tool_name || '');
  const ti = input.tool_input || {};
  let msg = null;
  if (tool === 'Read' && IMG_RE.test(String(ti.file_path || ''))) {
    const k = String(ti.file_path);
    const n = (st.images[k] = (st.images[k] || 0) + 1);
    if (n === IMG_REPEAT)
      msg =
        `[決まった処理はプログラムへ] 同じ画像（${k.split(/[\\/]/).pop()}）を${n}回目に見ています。画像は1枚で数千トークン、文脈に残って毎ターン送り直されます。` +
        `はみ出し・黒画面・文字切れ・長さ・解像度・音量のような決まった確認は検査スクリプト（ffprobe・PIL など、合否を終了コードで返す）に任せ、` +
        `AI は最後にまとめ画像を1回だけ見てください。既に検査スクリプトが無いか先に探し（スキル一覧・リポの scripts・templates/）、無ければ作って残す。`;
  } else if (/^(Bash|PowerShell)$/.test(tool) && ti.command) {
    const k = commandShape(ti.command);
    const n = (st.cmds[k] = (st.cmds[k] || 0) + 1);
    if (n === CMD_REPEAT)
      msg =
        `[決まった処理はプログラムへ] 同じ形のコマンドを${n}回目に走らせています（${k.slice(0, 60)}…）。` +
        `繰り返す手順・待つ確認は1本のスクリプト（ループ・until・Monitor）にまとめ、AI は結果の1行だけ読んでください。` +
        `まず既存の道具が無いか探し（スキル一覧・リポの scripts・templates/・ai-hub find）、無ければリポの scripts/ に「動詞-対象.mjs＋隣にテスト」で作って PR で残すと、次回から AI を呼ばずに済みます（使い捨ての python -c にしない）。`;
  }
  if (msg && st.repeatWarned >= MAX_REPEAT_WARN) msg = null;
  if (msg) st.repeatWarned++;
  // 状態が膨らみすぎないよう、鍵は最大200件
  for (const o of [st.images, st.cmds]) {
    const keys = Object.keys(o);
    if (keys.length > 200) for (const x of keys.slice(0, keys.length - 200)) delete o[x];
  }
  return { msg, state: st };
}

/** 出力の大きさ（文字数）。文字列以外は JSON にして測る（純関数）。 */
export function outputSize(resp) {
  if (resp == null) return 0;
  if (typeof resp === 'string') return resp.length;
  try {
    return JSON.stringify(resp).length;
  } catch {
    return 0;
  }
}

/** 注意文を返す。不要なら null（純関数）。 */
export function judge(input, warnedSoFar = 0) {
  if (!input || typeof input !== 'object') return null;
  const tool = String(input.tool_name || '');
  // サブエージェントの報告は既に要約なので対象外
  if (/^(Agent|Task)$/.test(tool)) return null;
  if (warnedSoFar >= MAX_WARN) return null;
  const size = outputSize(input.tool_response);
  if (size <= LIMIT) return null;
  return (
    `[コードで絞ってから読む] 直前の ${tool} の出力が約${size.toLocaleString('en-US')}文字ありました。` +
    `この分は以後のターンでも毎回送り直されます。次からは grep / jq / head・tail / 小さなスクリプトで` +
    `要る行・要る項目だけ取り出してから読み、待つ・繰り返す確認はコード（until ループ・Monitor）で回してください。` +
    `（正本: docs/ai-workflows/MULTI-BRAIN-HOWTO.md §1b「コードで絞ってから読む」）`
  );
}

function stateFile(sessionId) {
  const safe = String(sessionId || 'unknown').replace(/[^\w-]/g, '_').slice(0, 80);
  return join(tmpdir(), 'claude-warn-large-output', `${safe}.json`);
}

async function main() {
  if (process.env.WARN_LARGE_OUTPUT_DISABLE === '1') return;
  let input;
  try {
    input = JSON.parse(readStdin());
  } catch {
    return;
  }
  const file = stateFile(input?.session_id);
  let saved = {};
  try {
    saved = JSON.parse(readFileSync(file, 'utf8')) || {};
  } catch {
    /* 初回 */
  }
  const count = saved.count || 0;
  const big = judge(input, count);
  const rep = judgeRepeat(input, saved.repeat);
  const msg = [big, rep.msg].filter(Boolean).join('\n');
  try {
    mkdirSync(join(tmpdir(), 'claude-warn-large-output'), { recursive: true });
    writeFileSync(file, JSON.stringify({ count: count + (big ? 1 : 0), repeat: rep.state }));
  } catch {
    /* 数えられなくても注意は出す */
  }
  if (!msg) return;
  // 台帳の部品は注意を出すときだけ読む（黙って通る大半の呼び出しで読み込み時間を払わない）。fail-open。
  await import('./lib/record-outcome.mjs').then((m) => m.recordOutcome(input, { hook: 'warn-large-tool-output', decision: 'warn', reasonCategory: big ? 'large-output' : 'repeat' })).catch(() => {});
  process.stdout.write(
    JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: msg } }),
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
    .catch(() => {
      /* fail-open */
    })
    .finally(() => process.exit(0));
}
