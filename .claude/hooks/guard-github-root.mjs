#!/usr/bin/env node
// guard-github-root.mjs — github 直下（リポが並ぶ親フォルダ）に、決まりに無いフォルダやファイルを新しく作るのを止めるフック。
//
// なぜ要るか(2026-12-05・会社PC): github 直下が 93 項目に散らかった。AI のセッションが作業ごとに思いついた名前で
//   直下に出力を書いていた（_council-outputs・_affiliate-out・_row-contract-…・*.log・*.zip、hook の台帳 .loop）。
//   「置き場所」の決まりは CLAUDE.md にあったが文章だけで、出力先を決める道具も止める検査も無かった。
//   りんく「まとめる」「今後ばらばらにならないように」。決まりの中身は lib/github-root-layout.mjs（ALLOWED）。
// 何をするか:
//   PreToolUse(Write|Edit|NotebookEdit): file_path が github 直下の決まりに無い名前の中なら拒否する。
//   PreToolUse(Bash|PowerShell): 書き出し先（> / >> / tee / mkdir / touch / cp・mv の行き先 / --out 等 / New-Item・Out-File・Set-Content）が
//     github 直下の新しい名前（まだ無く、決まりにも無い）なら拒否する。git clone・gh repo clone・git init は新しいリポなので通す。
//   UserPromptSubmit: いまの直下に決まりに無いものがあれば、片づけ先を添えて知らせる（止めない）。
// 判定しないこと: 変数・引用符の中の式で組み立てた行き先、スクリプトが中で作るフォルダ（そちらは check-github-root.mjs が後から赤にする）。
// 配線: .claude/settings.json。他プロジェクトには hooks-relay で届く。読めなければ止めない(fail-open)。

import { existsSync } from 'node:fs';
import { resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readStdin } from './lib/transcript-reads.mjs';
import { firstTime } from './lib/notice-once.mjs';
import {
  findGithubRoot,
  isAllowedTop,
  strayEntries,
  topNameOf,
  normalizePath,
  HOW_TO_PLACE,
} from './lib/github-root-layout.mjs';

// 新しいリポを作る操作は直下に作ってよい（できたものは本物の git なので決まりに合う）。
const NEW_REPO = /\b(git(\.exe)?\s+((-C\s+\S+|-c\s+\S+)\s+)*(clone|init)\b|gh\s+repo\s+(clone|create)\b)/i;

const unquote = (t) => t.replace(/^["']|["']$/g, '');
const tokensOf = (s) => (s.match(/"[^"]*"|'[^']*'|[^\s;&|]+/g) || []).map(unquote);

/** コマンドから「書き出し先」らしいパスを拾う。拾い漏れは check-github-root.mjs が後で拾う。 */
export function writeTargets(command) {
  const out = [];
  const add = (t) => {
    if (t && !/[$%`*?<>]/.test(t) && !t.startsWith('-')) out.push(t);
  };
  // リダイレクト（2>&1 は除く）
  for (const m of command.matchAll(/(?:^|[^0-9&>])>{1,2}\s*("[^"]*"|'[^']*'|[^\s;&|]+)/g)) {
    if (!m[1].startsWith('&')) add(unquote(m[1]));
  }
  // オプションの値（--out x / --out=x / -o x / --output / --dest / --outdir / -OutFile / -Path / -Destination）
  for (const m of command.matchAll(
    /(?:^|\s)(?:--out(?:put)?(?:-?dir)?|--dest(?:ination)?|-o|-OutFile|-Path|-LiteralPath|-Destination|-FilePath)(?:=|\s+)("[^"]*"|'[^']*'|[^\s;&|]+)/gi
  )) {
    add(unquote(m[1]));
  }
  // 1つのコマンド（; && || | で区切る）ごとに、作る系の引数を拾う
  for (const seg of command.split(/;|&&|\|\||\||\n/)) {
    const toks = tokensOf(seg.trim());
    if (!toks.length) continue;
    const cmd = toks[0].toLowerCase();
    const args = toks.slice(1).filter((t) => !t.startsWith('-'));
    if (['mkdir', 'md', 'touch', 'tee', 'new-item', 'ni', 'out-file', 'set-content', 'add-content'].includes(cmd)) {
      args.forEach(add);
    } else if (['cp', 'mv', 'copy', 'move', 'copy-item', 'move-item', 'robocopy', 'rename-item'].includes(cmd) && args.length >= 2) {
      add(args[args.length - 1]);
    }
  }
  return out;
}

/** 絶対パス p が github 直下の決まりに無い名前の中か。存在するものも含めて見るかは mustBeNew で決める。 */
function strayTop(root, p, mustBeNew) {
  const name = topNameOf(root, p);
  if (!name) return null;
  if (isAllowedTop(root, name)) return null;
  if (mustBeNew && existsSync(resolve(root, name))) return null;
  return name;
}

const message = (name, what) =>
  `github 直下に「${name}」を${what}としています。止めました。\n` + HOW_TO_PLACE;

// 純関数（ファイルの有無だけ見る）。返り値 null=通す / 文字列=拒否理由。
export function decide(toolName, toolInput, cwd) {
  const base = cwd || process.cwd();
  const root = findGithubRoot(base);
  if (!root || !toolInput) return null;
  if (toolName === 'Write' || toolName === 'Edit' || toolName === 'NotebookEdit') {
    const fp = toolInput.file_path || toolInput.notebook_path;
    if (typeof fp !== 'string' || !fp) return null;
    const abs = resolve(base, normalizePath(fp));
    // 既に散らかっている所への書き足しも止める（片づけ先へ移してから書く）。
    const name = strayTop(root, abs, false);
    return name ? message(name, '書こう') : null;
  }
  if (toolName === 'Bash' || toolName === 'PowerShell') {
    const command = typeof toolInput.command === 'string' ? toolInput.command : '';
    if (!command || NEW_REPO.test(command)) return null;
    for (const t of writeTargets(command)) {
      const p = normalizePath(t);
      const abs = isAbsolute(p) ? resolve(p) : resolve(base, p);
      const name = strayTop(root, abs, true);
      if (name) return message(name, '作ろう');
    }
  }
  return null;
}

/** UserPromptSubmit で添える知らせ。無ければ null。 */
export function notice(cwd) {
  const root = findGithubRoot(cwd || process.cwd());
  if (!root) return null;
  const strays = strayEntries(root);
  if (!strays.length) return null;
  return (
    `github 直下に決まりに無いものが ${strays.length} 件あります: ${strays.slice(0, 12).join(', ')}${strays.length > 12 ? ' …' : ''}\n` +
    'このセッションが作ったものなら、決まった置き場へ移してください（移すのは戻せる操作なので確認は要りません。参照しているパスも一緒に直す）。\n' +
    HOW_TO_PLACE
  );
}

function main() {
  let input;
  try {
    input = JSON.parse(readStdin());
  } catch {
    process.exit(0);
  }
  try {
    if (input && input.hook_event_name === 'UserPromptSubmit') {
      const text = notice(input.cwd);
      // 同じ中身は同じセッションで1回だけ（毎ターン足すと週の枠を食う。lib/notice-once.mjs）
      if (text && firstTime('github-root', input.session_id, text)) {
        process.stdout.write(
          JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text } })
        );
      }
      process.exit(0);
    }
    const reason = decide(input && input.tool_name, input && input.tool_input, input && input.cwd);
    if (!reason) process.exit(0);
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
      })
    );
  } catch {
    // 判定できなければ止めない
  }
  process.exit(0);
}

const isMain = Boolean(process.argv[1]) && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) main();
