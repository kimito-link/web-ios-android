#!/usr/bin/env node
// PreToolUse(Write|Edit) ガード。新規関数の前に Grep/Glob が無ければ拒否する。
// 2026-12-30 Issue #321: 会社PCの台帳14日で promote（出たセッションの50%以上が同じセッションで2回以上）。
// 注意（allow）のままでは読まれなかった。入力が壊れているときだけ通す。
//
// CLAUDE.md非交渉ルール1番「実装前に既存実装を検索する」・基準②「車輪の
// 再発明をしない」は、Write/Editで新規コード（特に新規関数定義）を書く前に
// Grep/Globで既存実装を探すよう定める。だが文章のルールのままで機械検査が
// 伴っていなかった。
//
// 実損（2026-09-27〜28、soushin-suggest.link）: 同一セッション内で3回、
// 「既存実装を検索せずに新規関数を書く」が繰り返された。1回目はヘッダーバンド
// を座標手打ちで自作（既存の確立されたヘッダーバンド実装を見ずに）、2回目は
// フッター実装（AddWindowFooter・LauncherRelayoutFooterForWidth）を新規に
// 2つ作った（ランチャーに既に13部品の完成したフッターがあったのに見なかった）、
// 3回目はさらに深刻——自分自身が074-common.ahkに作ったAddWindowFooter()を、
// 別ファイルでは使わず個別実装のままにした（同じセッション内での自己不整合）。
// このhookは「Write/Edit直前にGrep/Globを呼んだか」という客観的事実だけを
// 検出する（call-before-write heuristic）。「本当に重複を探したか」は意味判断であり検出できない
// （偽陽性: 無関係な検索でも通る。偽陰性: 関数定義に見えない追記は見ない）。
// 直しは Grep か Glob を1回先に行うこと。検索の形跡があれば通す。
//
// 標準入力(JSON): session_id, transcript_path, tool_name, tool_input, cwd
// transcript の走査は lib/transcript-reads.mjs の collectRecentToolNames（共通部品・2026-12-05 に複製を解消）。
// 拒否したら結末台帳(lib/record-outcome.mjs)に decision:'deny' で残す。

import { collectRecentToolUses, readStdin } from './lib/transcript-reads.mjs';

const SEARCH_TOOLS = new Set(['Grep', 'Glob']);
// ★Bash の grep・rg・find・git grep・gh の search/code も検索として数える（2026-12-31 #613）。
//   クラウドのスレッドには Grep・Glob ツールが無く（「Grep is not available — use grep via the Bash tool」）、
//   Grep/Glob だけを数えていたので、新しい関数を書く Edit が検索しても必ず断られていた。
const SHELL_SEARCH = /(^|[\s;&|(])(grep|egrep|rg|ugrep|ag|git\s+grep|find\s+\S+.*\s-(i?name|path|regex)|Select-String|gh\s+api\b.*\bsearch\/code)\b/;
function isSearchUse(use) {
  if (SEARCH_TOOLS.has(use.name)) return true;
  const cmd = use.input && typeof use.input.command === 'string' ? use.input.command : '';
  return (use.name === 'Bash' || use.name === 'PowerShell') && SHELL_SEARCH.test(cmd);
}
const LOOKBACK_TOOL_USES = 15;

// ★新規関数定義の目印。言語非依存の緩い検出（偽陰性側に倒す。検出漏れは通すだけ）。
const NEW_FUNCTION_PATTERNS = [
  /function\s+[A-Za-z_$][\w$]*\s*\(/, // JS/TS/AHKのfunction宣言
  /^[A-Za-z_][\w]*\s*\([^)]*\)\s*\{?\s*$/m, // AutoHotkey v2の関数定義（行頭・波括弧なしもあり）
  /const\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s*)?\(/, // アロー関数の代入
  /def\s+[A-Za-z_][\w]*\s*\(/, // Python
];

// 新規に書こうとしている内容(new_stringまたはcontent)に、新規関数定義らしき
// パターンが含まれるか。含まれなければ「重複検索が要る変更」ではない可能性が
// 高い（単純な文言修正・既存関数の呼び出し追加等）ので、このhookの対象外とする。
function looksLikeNewFunctionDefinition(toolInput) {
  const text = toolInput && (toolInput.new_string || toolInput.content || '');
  if (typeof text !== 'string' || !text) return false;
  return NEW_FUNCTION_PATTERNS.some((re) => re.test(text));
}

async function main() {
  const stdin = readStdin();
  let input;
  try {
    input = JSON.parse(stdin);
  } catch {
    process.exit(0);
  }

  if (input.tool_name !== 'Write' && input.tool_name !== 'Edit') {
    process.exit(0);
  }

  if (!looksLikeNewFunctionDefinition(input.tool_input)) {
    process.exit(0);
  }

  const hasSearch = collectRecentToolUses(input.transcript_path, LOOKBACK_TOOL_USES).some(isSearchUse);

  if (hasSearch) {
    process.exit(0);
  }

  // 台帳の部品は拒否するときだけ読む（黙って通る大半の呼び出しで読み込み時間を払わない）。記録の失敗では止めない。
  await import('./lib/record-outcome.mjs').then((m) => m.recordOutcome(input, { hook: 'check-write-preceded-by-search', decision: 'deny', reasonCategory: 'no-search' })).catch(() => {});

  const output = {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason:
        '★新しい関数らしきものを書く前の直近' +
        LOOKBACK_TOOL_USES +
        '回に Grep・Glob も Bash の grep・rg・find もありません。止めました。先にどれかで、同じ責務の実装がリポに無いか探してください（CLAUDE.md 非交渉ルール1番）。',
    },
  };
  process.stdout.write(JSON.stringify(output));
  process.exit(0);
}

main();
