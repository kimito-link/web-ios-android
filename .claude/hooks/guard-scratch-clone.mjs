#!/usr/bin/env node
// guard-scratch-clone.mjs — リポの作業用コピーを C:\tmp や /tmp に作る git clone / git worktree add を止めるフック。
//
// なぜ要るか(2026-12-03・会社PCのC容量):
//   AI のセッションが C:\tmp にリポを丸ごと clone し、1件ずつ npm install していた。tsuioku だけで1日約40件・1件0.35〜2GB。
//   C の空きが 29GB → 7GB まで減った(tsuioku #819)。「worktree は github\_worktrees\<リポ>\<作業名> に作る」決まりは
//   CLAUDE.md と AGENTS.md にあったが、文章だけでは守られなかったので、事実で拾える所は拒否する。
//   正本: templates/pc-janitor/README.md「作業用コピーの置き場所」
// 使い方: .claude/settings.json の PreToolUse(matcher: Bash|PowerShell) に配線する。他プロジェクトには hooks-relay で届く。
// 判定しないこと: 引用符や変数に隠した行き先・他のツール(Codex 等)が作るコピー(そちらは AGENTS.md と disk-janitor が受け持つ)。
// I/O: 標準入力(JSON)で tool_name, tool_input を受け取り、該当すれば PreToolUse の deny を返す。読めなければ止めない(fail-open)。

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readStdin } from './lib/transcript-reads.mjs';

// git の clone / worktree add(git -C <dir> や -c k=v を前に置いても拾う)。
const GIT_COPY = /\bgit(\.exe)?\s+((-C\s+("[^"]*"|'[^']*'|\S+)|-c\s+\S+)\s+)*(clone\b|worktree\s+add\b)/i;
// 行き先が C:\tmp・/c/tmp・/tmp(Git Bash では %TEMP%)のもの。区切りの直後にだけ数える(foo/tmp/ は数えない)。
const SCRATCH_DIR = /(^|[\s"'=(])((?:[a-z]:)?[\\/]+tmp|\/[a-z]\/tmp)([\\/]|(?=[\s"')]|$))/i;

// 純関数。返り値 null=通す / 文字列=拒否理由。
export function decide(toolName, toolInput) {
  if (toolName !== 'Bash' && toolName !== 'PowerShell') return null;
  const command = toolInput && typeof toolInput.command === 'string' ? toolInput.command : '';
  if (!GIT_COPY.test(command) || !SCRATCH_DIR.test(command)) return null;
  return (
    'リポの作業用コピーを C:\\tmp(または /tmp)に作ろうとしています。止めました。\n' +
    'C:\\tmp への clone は1件ずつ .git と node_modules を丸ごと持ち、会社PCの C を1日で20GB以上埋めた(2026-12-03)。\n' +
    '代わりに、元のリポから worktree を github\\_worktrees\\<リポ名>\\<作業名> に作る(.git を共有するので軽い):\n' +
    '  git -C <github>\\<リポ名> fetch origin\n' +
    '  git -C <github>\\<リポ名> worktree add ..\\_worktrees\\<リポ名>\\<作業名> -b claude/<作業名> origin/<既定ブランチ>\n' +
    'PR を見るだけなら clone せず gh pr diff / gh pr view で読む。\n' +
    '置き場所の決まり: web-ios-android/CLAUDE.md「git worktree は github\\_worktrees …」、片づけ: templates/pc-janitor/README.md'
  );
}

function main() {
  let input;
  try {
    input = JSON.parse(readStdin());
  } catch {
    process.exit(0);
  }
  const reason = decide(input && input.tool_name, input && input.tool_input);
  if (!reason) process.exit(0);
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    })
  );
  process.exit(0);
}

const isMain = Boolean(process.argv[1]) && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) main();
