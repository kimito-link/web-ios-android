#!/usr/bin/env node
// guard-pr-draft.mjs — PR を下書き（draft）でなく出そうとしたら止めるフック。
//
// なぜ要るか(2026-12-23 りんく、GitHub Actions の費用を下げる):
//   返信サジェストの Smoke Test は PR 1本に平均5回走り、先週だけで約4,300分・約26ドル。下書きでは検査を飛ばす仕組みが
//   12/14 に入ったのに、PR を下書きで出していないので効いていなかった。決まり(docs/ai-rules/24_CROSS_AI_REVIEW.md §5):
//   ① PR は下書きで出す ② 手元の検査と別の AI のレビューを済ませ、直しをまとめてから push ③ そろったら「準備完了」にして、
//   GitHub の検査は原則1回で済ませる。文章だけでは守られないので、事実で拾える「下書きでない PR の作成」を拒否する。
// 使い方: .claude/settings.json の PreToolUse(matcher: Bash|PowerShell と GitHub MCP の PR 作成) に配線する。他プロジェクトには hooks-relay で届く。
// 抜け道: 下書きでなく出す理由があるときだけ、コマンドに NOT_DRAFT_REASON="<理由>" を付ける(付けた事実はコマンド履歴に残る)。
// 判定しないこと: --input <ファイル> で本文を渡す作成(中身を読まない)・変数に隠した draft・PR を出した後の push の回数。
// I/O: 標準入力(JSON)で tool_name, tool_input を受け取り、該当すれば PreToolUse の deny を返す。読めなければ止めない(fail-open)。

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readStdin } from './lib/transcript-reads.mjs';

const GH_PR_CREATE = /\bgh(\.exe)?\s+pr\s+create\b/i;
// gh api の PR 作成: repos/<o>/<r>/pulls で終わる道（pulls/123/... は別の操作）に、本文の欄（-f/-F/--field/--raw-field）を付けたもの
const GH_API_PULLS = /\bgh(\.exe)?\s+api\b[^;&|\n]*\brepos\/[^/\s"']+\/[^/\s"']+\/pulls(?=["'\s]|$)/i;
const HAS_FIELDS = /\s(-f|-F|--field|--raw-field)\s/;
const DRAFT_TRUE = /\bdraft=true\b|"draft"\s*:\s*true/i;
const ESCAPE = /\bNOT_DRAFT_REASON=("[^"]{4,}"|'[^']{4,}'|\S{4,})/;

const REASON =
  'PR を下書き（draft）でなく出そうとしています。止めました。\n' +
  'GitHub Actions の費用を下げる決まり(2026-12-23・docs/ai-rules/24_CROSS_AI_REVIEW.md §5): PR は下書きで出し、手元の検査と別の AI のレビューを\n' +
  '済ませて直しをまとめてから push し、全部そろったら「準備完了」にして GitHub の検査を原則1回で済ませる。\n' +
  '  gh api repos/<owner>/<repo>/pulls -f title=… -f head=… -f base=main -f body=… -F draft=true\n' +
  '  準備完了: gh api -X POST repos/<owner>/<repo>/pulls/<番号>/ccr/ready_for_review\n' +
  '下書きにしない理由があるときだけ NOT_DRAFT_REASON="<理由>" をコマンドに付ける。';

// 純関数。返り値 null=通す / 文字列=拒否理由。
export function decide(toolName, toolInput) {
  const input = toolInput || {};
  if (/create_pull_request$/.test(toolName || '')) {
    return input.draft === true || input.draft === 'true' ? null : REASON;
  }
  if (toolName !== 'Bash' && toolName !== 'PowerShell') return null;
  const command = typeof input.command === 'string' ? input.command : '';
  if (ESCAPE.test(command)) return null;
  if (GH_PR_CREATE.test(command)) return /\s(--draft|-d)(\s|$)/.test(command) ? null : REASON;
  if (GH_API_PULLS.test(command) && HAS_FIELDS.test(command)) {
    if (/-X\s+(GET|PATCH|PUT|DELETE)\b|--method\s+(GET|PATCH|PUT|DELETE)\b/i.test(command)) return null;
    return DRAFT_TRUE.test(command) ? null : REASON;
  }
  return null;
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
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  }));
  process.exit(0);
}

const isMain = Boolean(process.argv[1]) && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) main();
