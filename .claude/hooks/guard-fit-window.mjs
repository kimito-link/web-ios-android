#!/usr/bin/env node
// guard-fit-window.mjs — AI が画面を操作するとき、操作するウィンドウを先に画面いっぱいに合わせさせるフック。
//
// なぜ要るか(2026-12-07 りんく「画面をclaudeがいじるとき画面にあわせるようにしておいていつもめんどう」):
//   会社PCの縦長モニター(1024x1280)で、Claude in Chrome が自分用に作るウィンドウが 1280x900 の決め打ちで開き、
//   画面の上 2/3 ほどにしか広がらず下が空く。りんくが毎回手でウィンドウを画面に合わせ直していた。
//   実測(2026-12-07 会社PC): tabs_context_mcp(createIfEmpty) で出来た窓は outer 1280x900・screen.avail 1024x1232。
//   resize_window(1024, 1232) を1回呼ぶと、Chrome が窓を画面の中へ寄せて outer 1024x1232 ちょうどになった。
//   → 「画面の大きさを読んで resize_window を1回呼ぶ」をセッションの最初の操作の前に必ず通す。
//   正本: docs/ai-rules/09_AI_TOOL_BROWSER_SAFETY.md §3-7
//
// 判定(PreToolUse, matcher: mcp__claude-in-chrome__.*):
//   - resize_window を呼ぶ／resize_window を含む browser_batch → 「合わせた」をセッションごとの印ファイルに残して通す
//   - computer(スクショ・クリック・入力)／computer を含む browser_batch → 印があれば通す。
//     印が無ければ会話ログに resize_window があるか一度だけ探し、あれば印を書いて通す。無ければ拒否して手順を返す。
//   - それ以外(navigate・read_page・javascript_tool 等の文字で読む道具)は止めない。画面の大きさを読むのに要るため。
// 判定(PostToolUse, matcher: computer_open_application):
//   - PCアプリを開いた直後に「Windows なら super+up で最大化」を知らせる(止めない。systemKeyCombos が無いと
//     キーが通らないことがあり、拒否にすると進めなくなるため)。
// 判定しないこと: 窓が本当に画面と同じ大きさになったか(resize_window の結果は Chrome が画面内に収める)。
// I/O: 標準入力(JSON)。読めない・セッションIDが無いときは止めない(fail-open)。

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readStdin, readTranscriptEntries } from './lib/transcript-reads.mjs';

const CHROME = 'mcp__claude-in-chrome__';
const RESIZE = `${CHROME}resize_window`;
const ON_SCREEN = new Set([`${CHROME}computer`]);
const OPEN_APP_RE = /(^|__)computer_open_application$|^mcp__computer-use__open_application$/;

/** browser_batch の中の道具名一覧(名前は短い "computer" でも完全名でも来る)。 */
function batchNames(toolInput) {
  const actions = toolInput && Array.isArray(toolInput.actions) ? toolInput.actions : [];
  return actions.map((a) => {
    const n = a && typeof a.name === 'string' ? a.name : '';
    return n.startsWith(CHROME) ? n : CHROME + n;
  });
}

/** この呼び出しが「窓を合わせる」か・「画面を見る/触る」か。 */
export function classify(toolName, toolInput) {
  if (toolName === RESIZE) return { fits: true, onScreen: false };
  if (ON_SCREEN.has(toolName)) return { fits: false, onScreen: true };
  if (toolName === `${CHROME}browser_batch`) {
    const names = batchNames(toolInput);
    return { fits: names.includes(RESIZE), onScreen: names.some((n) => ON_SCREEN.has(n)) };
  }
  return { fits: false, onScreen: false };
}

/** 会話ログに resize_window(単体か browser_batch の中)があるか。 */
export function transcriptHasResize(entries) {
  for (const e of entries) {
    const content = e && e.message && Array.isArray(e.message.content) ? e.message.content : [];
    for (const b of content) {
      if (!b || b.type !== 'tool_use') continue;
      if (classify(b.name, b.input).fits) return true;
    }
  }
  return false;
}

export const HOW_TO_FIT =
  'Claude in Chrome の窓が画面に合っていません(新しく作る窓は 1280x900 の決め打ちで、縦長モニターでは下が空く)。止めました。\n' +
  'スクショ・クリックの前に、このセッションで1回だけ窓を画面いっぱいに合わせる:\n' +
  '  1. javascript_tool で `[screen.availWidth, screen.availHeight]` を読む(chrome:// のページでは動かないので、先に https のページへ navigate)\n' +
  '  2. resize_window にその幅と高さを渡す(Chrome が窓を画面の中へ寄せる。2026-12-07 会社PCで 1280x900→1024x1232 を実測)\n' +
  '人に「ウィンドウを合わせて」と頼まない(2026-12-07 りんく「画面をclaudeがいじるとき画面にあわせるようにしておいて」)。\n' +
  '正本: web-ios-android/docs/ai-rules/09_AI_TOOL_BROWSER_SAFETY.md §3-7';

export const OPEN_APP_NOTICE =
  'PCアプリを開きました。操作の前に、そのウィンドウを画面いっぱいにする: Windows なら computer_key で `super+up`(最大化)。' +
  'キーが通らない(systemKeyCombos が無い等)ときはそのまま進めてよい。人に「ウィンドウを合わせて」と頼まない。' +
  '正本: web-ios-android/docs/ai-rules/09_AI_TOOL_BROWSER_SAFETY.md §3-7';

const markerDir = () => join(tmpdir(), 'wia-fit-window');
const markerPath = (sessionId) => join(markerDir(), String(sessionId).replace(/[^A-Za-z0-9._-]/g, '_'));

function writeMarker(sessionId) {
  try {
    mkdirSync(markerDir(), { recursive: true });
    writeFileSync(markerPath(sessionId), new Date().toISOString());
  } catch {
    // 書けなくても次回ログを探すだけ
  }
}

/**
 * 純関数に近い本体。deps で印ファイルと会話ログの読み書きを差し替えられる(テスト用)。
 * 返り値: null=何もしない / { deny: 理由 } / { notice: 文 }
 */
export function decide(input, deps = {}) {
  const hasMarker = deps.hasMarker || ((id) => existsSync(markerPath(id)));
  const setMarker = deps.setMarker || writeMarker;
  const readEntries = deps.readEntries || readTranscriptEntries;
  if (!input || typeof input.tool_name !== 'string') return null;
  const event = input.hook_event_name || 'PreToolUse';
  if (event === 'PostToolUse') return OPEN_APP_RE.test(input.tool_name) ? { notice: OPEN_APP_NOTICE } : null;
  if (!input.tool_name.startsWith(CHROME)) return null;
  const sessionId = input.session_id;
  if (!sessionId) return null;
  const { fits, onScreen } = classify(input.tool_name, input.tool_input);
  if (fits) {
    setMarker(sessionId);
    return null;
  }
  if (!onScreen || hasMarker(sessionId)) return null;
  const entries = readEntries(input.transcript_path);
  if (!Array.isArray(entries) || entries.length === 0) return null; // ログが読めない＝判定しない
  if (transcriptHasResize(entries)) {
    setMarker(sessionId);
    return null;
  }
  return { deny: HOW_TO_FIT };
}

function main() {
  let input;
  try {
    input = JSON.parse(readStdin());
  } catch {
    process.exit(0);
  }
  const r = decide(input);
  if (!r) process.exit(0);
  if (r.deny) {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: r.deny },
    }));
  } else if (r.notice) {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: r.notice },
    }));
  }
  process.exit(0);
}

const isMain = Boolean(process.argv[1]) && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) main();
