#!/usr/bin/env node
// check-hidden-scheduled-tasks.mjs — Windows の定期タスクを「窓が出る形」で登録するコードがあれば赤（exit 1）にする。
// なぜ: タスクが powershell.exe / pwsh.exe / cmd.exe / node.exe / python.exe / .cmd を直接起動すると、
//   -WindowStyle Hidden を付けても黒い窓が一瞬出て、作業中の画面の前に割り込む。
//   2026-12-14、templates/pc-janitor/register-disk-janitor.ps1 が ClaudeRunawayGuard（15分おき）を
//   「pwsh -WindowStyle Hidden」で登録し直し、以前の wscript 包みを上書きして15分ごとに窓が出ていた（りんく「コマンドラインが定期的にたちあがるのとめて」）。
// 直し方: templates/pc-janitor/hidden-task.ps1 の New-HiddenTaskAction（schtasks なら New-HiddenTaskWrapper）で包む。
//   wscript.exe は窓を持たないので、中で WScript.Shell.Run(cmd, 0, True) すると窓は一度も作られない。
// 見るもの: git に入っている .ps1/.psm1/.cmd/.bat/.mjs/.js/.py/.sh の
//   New-ScheduledTaskAction -Execute <X> と schtasks /Create ... /TR <X>。X が変数なら同じファイルの代入を1段たどる。
// 判定しないこと: PC に今登録されているタスク（そちらは runaway-guard.ps1 が15分ごとに hidden-task.ps1 -Fix で包み直す）、
//   文字列を何段も組み立てた起動コマンド、レジストリの Run キー。
// 使い方: node templates/diagnostics/check-hidden-scheduled-tasks.mjs [リポ] [--json] / --selftest

import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const EXT = /\.(ps1|psm1|cmd|bat|mjs|js|py|sh)$/i;
const CONSOLE = /\b(powershell|pwsh|cmd|node|python3?|py|bash|conhost|wsl)(\.exe)?\b|\.(cmd|bat|ps1)\b|\$(pwsh|ps|powershell|node|python|cmd)\b/i;
const SELF_ALLOWED = ['templates/pc-janitor/hidden-task.ps1', 'templates/diagnostics/check-hidden-scheduled-tasks.mjs'];

/** 同じファイルの `$name = ...` / `name = ...` の右辺を返す（無ければ ''）。 */
function assignedValue(text, name) {
  const bare = name.replace(/^\$/, '');
  const re = new RegExp(`^\\s*\\$?${bare}\\s*=\\s*(.+)$`, 'gmi');
  let m, last = '';
  while ((m = re.exec(text))) last = m[1];
  return last;
}

/** 1ファイルの中の「窓が出る登録」を返す。 */
export function findVisibleRegistrations(text) {
  const hits = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    if (/^\s*(#|\/\/|rem\b|::)/i.test(line)) return;
    let target = null;
    let m = line.match(/New-ScheduledTaskAction\b.*?-Execute\s+("[^"]*"|'[^']*'|\S+)/i);
    if (m) target = m[1];
    if (!target) {
      m = line.match(/schtasks(\.exe)?\b.*\/create\b.*?\/tr\s+("[^"]*"|'[^']*'|\S+)/i);
      if (m) target = m[2];
    }
    if (!target) return;
    let resolved = target;
    const v = target.match(/^\$?([A-Za-z_][\w]*)$/);
    if (v && target.startsWith('$')) resolved = assignedValue(text, v[1]) || target;
    if (/wscript(\.exe)?/i.test(resolved)) return;
    if (CONSOLE.test(resolved) || CONSOLE.test(target)) hits.push({ line: i + 1, text: line.trim(), target: resolved.trim() });
  });
  return hits;
}

function scan(root) {
  const files = execFileSync('git', ['-C', root, 'ls-files'], { encoding: 'utf8' }).split('\n').filter((f) => EXT.test(f));
  const out = [];
  for (const f of files) {
    if (SELF_ALLOWED.includes(f) || f.includes('/test-fixtures/') || /\.test\.(mjs|js)$/.test(f)) continue;
    let text;
    try { text = readFileSync(join(root, f), 'utf8'); } catch { continue; }
    if (!/New-ScheduledTaskAction|schtasks/i.test(text)) continue;
    for (const h of findVisibleRegistrations(text)) out.push({ file: f, ...h });
  }
  return out;
}

function selftest() {
  const cases = [
    ['$a = New-ScheduledTaskAction -Execute $pwsh -Argument "-WindowStyle Hidden -File x.ps1"', 1],
    ['$a = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-File x.ps1"', 1],
    ['$tr = \'"\' + $node + \'" worker.mjs\'\nschtasks /Create /SC MINUTE /MO 10 /TN t /TR $tr /F', 1],
    ['schtasks /Create /TN t /TR "C:\\x\\run.cmd" /F', 1],
    ['$a = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "//B x.vbs"', 0],
    ['$tr = "wscript.exe //B //Nologo `"$vbs`""\nschtasks /Create /TN t /TR $tr /F', 0],
    ['$a = New-ScheduledTaskAction -Execute "C:\\Program Files\\App\\app.exe"', 0],
    ['# New-ScheduledTaskAction -Execute powershell.exe (comment)', 0],
    ['schtasks /Run /TN QwenProxy', 0],
  ];
  let bad = 0;
  for (const [src, want] of cases) {
    const got = findVisibleRegistrations(src).length;
    if (got !== want) { bad++; console.log(`  ✗ want ${want} got ${got}: ${src.split('\n').pop()}`); }
  }
  // 実際の git リポで拾えるか（毒のファイルを1つ入れて赤、包めば緑）
  const base = mkdtempSync(join(tmpdir(), 'check-hidden-tasks-'));
  try {
    execFileSync('git', ['init', '-q', base]);
    mkdirSync(join(base, 'x'));
    writeFileSync(join(base, 'x', 'reg.ps1'), '$pwsh = (Get-Command pwsh).Source\n$a = New-ScheduledTaskAction -Execute $pwsh -Argument "-WindowStyle Hidden"\n');
    execFileSync('git', ['-C', base, 'add', '.']);
    if (scan(base).length !== 1) { bad++; console.log('  ✗ 毒のリポで赤にならない'); }
    writeFileSync(join(base, 'x', 'reg.ps1'), '. .\\hidden-task.ps1\n$a = New-HiddenTaskAction -Name t -Command "pwsh -File x.ps1"\n');
    if (scan(base).length !== 0) { bad++; console.log('  ✗ 包んだのに赤'); }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
  console.log(bad ? `[check-hidden-scheduled-tasks] ★selftest 失敗 ${bad}件` : `[check-hidden-scheduled-tasks] selftest OK（${cases.length + 2}件）`);
  process.exit(bad ? 1 : 0);
}

const args = process.argv.slice(2);
if (args.includes('--selftest')) selftest();
const root = resolve(args.find((a) => !a.startsWith('--')) || process.cwd());
const hits = scan(root);
if (args.includes('--json')) {
  console.log(JSON.stringify({ status: hits.length ? 'fail' : 'pass', hits }));
} else if (hits.length) {
  console.log(`[check-hidden-scheduled-tasks] ✗ 窓が出る形で定期タスクを登録しているコードが ${hits.length} 件`);
  for (const h of hits) console.log(`  ${h.file}:${h.line}  ${h.text}`);
  console.log('  直し方: templates/pc-janitor/hidden-task.ps1 の New-HiddenTaskAction / New-HiddenTaskWrapper で wscript に包む');
} else {
  console.log('[check-hidden-scheduled-tasks] ✓ 定期タスクはすべて窓を出さない形で登録している');
}
process.exit(hits.length ? 1 : 0);
