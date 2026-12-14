#!/usr/bin/env node
// guard-console-window.mjs — 新しい黒い窓（コンソール）を開く起動を止めるフック。
//
// なぜ要るか(2026-12-14・会社PC):
//   定期タスクとスタートアップを窓の出ない形に直した後も、りんくの画面に黒い窓が出続けた。
//   窓を見張ると、別の AI のセッションが試しに書いた PowerShell が
//   `Start-Process powershell.exe -WindowStyle Hidden ...` で子を起動していた。
//   Start-Process でコンソールのプログラム(powershell・pwsh・cmd・node・python・.cmd など)を起動すると
//   新しいコンソールが作られ、-WindowStyle Hidden が効く前に窓が一瞬出る。
//   本人の言葉:「またくろいCLIがはしる」(2026-12-14)。決まりは decisions.json の no-console-window-tasks。
// 止めるもの:
//   - Bash / PowerShell のコマンドの中の、コンソールのプログラムを起動する Start-Process（-NoNewWindow が無いもの）
//   - Write / Edit で .ps1/.psm1 に書く、同じ形の Start-Process
// 代わりの書き方: `-NoNewWindow`（今の見えないコンソールの中で動く）か、`& <exe> ...` で直接呼ぶ。
//   ずっと別で動かすなら templates/pc-janitor/hidden-task.ps1 の New-HiddenTaskWrapper で wscript から起動する。
//   どうしても窓が要る行（人が見る画面を開くなど）は、その行に `# window-ok: <理由>` を書く。
// 判定しないこと: 変数に入れたプログラム名・Start-Process 以外の起動(.NET の Process.Start 等)・ほかのツールが開く窓。
// I/O: 標準入力(JSON)で tool_name, tool_input を受け取り、該当すれば PreToolUse の deny を返す。読めなければ止めない(fail-open)。

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readStdin } from './lib/transcript-reads.mjs';

// コンソールを持つプログラム（hidden-task.ps1 の ConsoleExe / ConsoleExt と同じ並び）。
const CONSOLE_PROGRAM =
  /(^|[\\/"'\s=(])(powershell|pwsh|cmd|node|python3?|py|bash|sh|git|conhost|wsl|uv|deno|bun)(\.exe)?(?=["'\s,)]|$)|\.(cmd|bat|ps1)(?=["'\s,)]|$)/i;
const START_PROCESS = /\b(Start-Process|saps)\b/i;

// バッククォートの行継続をつないでから、1行ずつ見る。
function statements(text) {
  return text.replace(/`\r?\n/g, ' ').split(/\r?\n/);
}

// 純関数。窓を開く Start-Process の行を返す（無ければ空）。
export function findWindowSpawns(text) {
  const hits = [];
  for (const line of statements(String(text || ''))) {
    if (!START_PROCESS.test(line)) continue;
    if (/-NoNewWindow\b/i.test(line)) continue;
    if (/#\s*window-ok:/i.test(line)) continue;
    const after = line.slice(line.search(START_PROCESS));
    // Start-Process の後ろ、最初の引数(-FilePath の値)か、-ArgumentList より前にプログラム名がある形。
    const head = after.split(/-ArgumentList\b|-Args\b/i)[0];
    if (/\bwscript(\.exe)?\b/i.test(head)) continue;
    if (!CONSOLE_PROGRAM.test(head.replace(START_PROCESS, ' '))) continue;
    hits.push(line.trim().slice(0, 200));
  }
  return hits;
}

// 純関数。返り値 null=通す / 文字列=拒否理由。
export function decide(toolName, toolInput) {
  const input = toolInput || {};
  let text = '';
  if (toolName === 'Bash' || toolName === 'PowerShell') text = input.command;
  else if (toolName === 'Write' || toolName === 'Edit') {
    if (!/\.(ps1|psm1)$/i.test(String(input.file_path || ''))) return null;
    text = toolName === 'Write' ? input.content : input.new_string;
  } else return null;
  if (typeof text !== 'string' || !text) return null;
  const hits = findWindowSpawns(text);
  if (!hits.length) return null;
  return (
    '新しい黒い窓を開く起動があります。止めました。\n' +
    hits.map((h) => '  ' + h).join('\n') + '\n' +
    'Start-Process でコンソールのプログラム(powershell・pwsh・cmd・node・python・.cmd 等)を起動すると、\n' +
    '-WindowStyle Hidden を付けても窓が一瞬出る（2026-12-14 りんく「またくろいCLIがはしる」）。\n' +
    '代わりに: Start-Process に -NoNewWindow を付ける／& <exe> ... で直接呼ぶ／ずっと別で動かすなら\n' +
    '  templates/pc-janitor/hidden-task.ps1 の New-HiddenTaskWrapper（wscript で窓なし起動）を使う。\n' +
    'どうしても窓が要る行は、その行に `# window-ok: <理由>` を書く。決まり: decisions.json no-console-window-tasks'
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
