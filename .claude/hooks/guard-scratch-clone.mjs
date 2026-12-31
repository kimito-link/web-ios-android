#!/usr/bin/env node
// guard-scratch-clone.mjs — リポの作業用コピーを C:\tmp や /tmp に作る git clone / git worktree add を止めるフック。
//   2026-12-05 から、worktree を github\_worktrees の外（github 直下の <リポ>-wt-* 等）に作る git worktree add も止める。
//
// なぜ要るか(2026-12-03・会社PCのC容量):
//   AI のセッションが C:\tmp にリポを丸ごと clone し、1件ずつ npm install していた。tsuioku だけで1日約40件・1件0.35〜2GB。
//   C の空きが 29GB → 7GB まで減った(tsuioku #819)。「worktree は github\_worktrees\<リポ>\<作業名> に作る」決まりは
//   CLAUDE.md と AGENTS.md にあったが、文章だけでは守られなかったので、事実で拾える所は拒否する。
//   正本: templates/pc-janitor/README.md「作業用コピーの置き場所」
// 使い方: .claude/settings.json の PreToolUse(matcher: Bash|PowerShell) に配線する。他プロジェクトには hooks-relay で届く。
// 判定しないこと: 引用符や変数に隠した行き先・他のツール(Codex 等)が作るコピー(そちらは AGENTS.md と disk-janitor が受け持つ)。
// ★同期: docs/ai-workflows/tools/dispatch.py の OPENCODE_WORKTREE_RULES と OPENCODE_BASH_DENY の /tmp の型は、この判定の意図の複製
//   (OpenCode は hook を走らせない)。test_dispatch_outward_guard.py が同じコマンドで両方の答えを比べ、ずれたら赤にする。
// I/O: 標準入力(JSON)で tool_name, tool_input を受け取り、該当すれば PreToolUse の deny を返す。読めなければ止めない(fail-open)。

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readStdin } from './lib/transcript-reads.mjs';

// git の clone / worktree add(git -C <dir> や -c k=v を前に置いても拾う)。
const GIT_COPY = /\bgit(\.exe)?\s+((-C\s+("[^"]*"|'[^']*'|\S+)|-c\s+\S+)\s+)*(clone\b|worktree\s+add\b)/i;
// 行き先が C:\tmp・/c/tmp・/tmp(Git Bash では %TEMP%)のもの。区切りの直後にだけ数える(foo/tmp/ は数えない)。
const SCRATCH_DIR = /(^|[\s"'=(])((?:[a-z]:)?[\\/]+tmp|\/[a-z]\/tmp)([\\/]|(?=[\s"')]|$))/i;

// git worktree add の行き先（最初の位置引数）。値を取るオプション（-b/-B/--reason）は値ごと飛ばす。
const WORKTREE_ADD = /\bgit(\.exe)?\s+((-C\s+("[^"]*"|'[^']*'|\S+)|-c\s+\S+)\s+)*worktree\s+add\s+([^;&|\n]*)/i;
export function worktreeDest(command) {
  const m = WORKTREE_ADD.exec(command);
  if (!m) return null;
  const toks = (m[5].match(/"[^"]*"|'[^']*'|\S+/g) || []).map((t) => t.replace(/^["']|["']$/g, ''));
  for (let i = 0; i < toks.length; i++) {
    if (/^(-b|-B|--reason)$/.test(toks[i])) { i++; continue; }
    if (toks[i].startsWith('-')) continue;
    return toks[i];
  }
  return null;
}

// clone / worktree add の行に /tmp があるか、それより前の行で /tmp へ cd しているか（2026-12-31）。
// ★なぜ行で見るか: 以前はコマンド全体のどこかに「git clone」と「/tmp」があれば止めていたので、
//   `cat > /tmp/x.py <<EOF` の中に git clone という文字があるだけの複数行コマンドまで止めていた（#613 の確認で実測）。
const CD_SCRATCH = /(^|[;&|]\s*)(cd|pushd|Set-Location|sl)\s+/i;
export function copiesIntoScratch(command) {
  const lines = String(command || '').split(/\r?\n/);
  let cdIntoScratch = false;
  for (const line of lines) {
    if (GIT_COPY.test(line) && (SCRATCH_DIR.test(line) || cdIntoScratch)) return true;
    if (CD_SCRATCH.test(line) && SCRATCH_DIR.test(line)) cdIntoScratch = true;
  }
  return false;
}

// 純関数。返り値 null=通す / 文字列=拒否理由。
export function decide(toolName, toolInput) {
  if (toolName !== 'Bash' && toolName !== 'PowerShell') return null;
  const command = toolInput && typeof toolInput.command === 'string' ? toolInput.command : '';
  // worktree を github\_worktrees の外（github 直下の <リポ>-wt-* など）に作るのも止める
  // （2026-11-16 りんく「github直下にたくさんできたのをまとめたい」。2026-12-05 に拒否へ）。
  const dest = worktreeDest(command);
  if (dest && !SCRATCH_DIR.test(command) && !dest.split(/[\\/]/).includes('_worktrees')) {
    return (
      `git worktree を _worktrees の外（${dest}）に作ろうとしています。止めました。\n` +
      'worktree の置き場所は github\\_worktrees\\<リポ名>\\<作業名> に決まっています(2026-11-16 りんく「github直下にたくさんできたのをまとめたい」)。\n' +
      '  git -C <github>\\<リポ名> worktree add ..\\_worktrees\\<リポ名>\\<作業名> -b claude/<作業名> origin/<既定ブランチ>\n' +
      '置き場所の決まり: web-ios-android/CLAUDE.md「置き場所」'
    );
  }
  if (!copiesIntoScratch(command)) return null;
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
