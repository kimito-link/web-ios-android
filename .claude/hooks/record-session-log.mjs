#!/usr/bin/env node
// record-session-log.mjs — 会話ログ（transcript_path）が渡されないセッションで、hook の判定に使う作業記録を残す（止めない）。
//
// PostToolUse（全部の道具）と UserPromptSubmit で呼ぶ。transcript_path が使えるときは何もしない。
// 中身と理由は lib/session-log.mjs の冒頭。2026-12-30: claude.ai のクラウドスレッドでは transcript_path が空文字で、
// 会話ログを読む hook（require-claude-md-read・guard-external-actions・guard-decision-recorded など）が何も見えていなかった。
// 出力は無し・終了コードは常に 0（fail-open）。

import { readFileSync } from 'node:fs';
import { recordSessionLog } from './lib/session-log.mjs';

let raw = '';
if (typeof globalThis.__WIA_RELAY_STDIN__ === 'string') raw = globalThis.__WIA_RELAY_STDIN__;
else {
  try {
    raw = readFileSync(0, 'utf8');
  } catch {
    raw = '';
  }
}
try {
  recordSessionLog(JSON.parse(raw || '{}'));
} catch {
  // 壊れた入力は無視
}
process.exit(0);
