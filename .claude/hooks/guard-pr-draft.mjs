#!/usr/bin/env node
// guard-pr-draft.mjs — PR を下書き（draft）でなく出そうとしたら止め、落ちた検査を直さずに回し直そうとしたら止めるフック。
//
// なぜ要るか(2026-12-23 りんく、GitHub Actions の費用を下げる):
//   返信サジェストの Smoke Test は PR 1本に平均5回走り、先週だけで約4,300分・約26ドル。下書きでは検査を飛ばす仕組みが
//   12/14 に入ったのに、PR を下書きで出していないので効いていなかった。決まり(docs/ai-rules/24_CROSS_AI_REVIEW.md §5):
//   ① PR は下書きで出す ② 手元の検査と別の AI のレビューを済ませ、直しをまとめてから push ③ そろったら「準備完了」にして、
//   GitHub の検査は原則1回で済ませる。文章だけでは守られないので、事実で拾える「下書きでない PR の作成」を拒否する。
// 使い方: .claude/settings.json の PreToolUse(matcher: Bash|PowerShell と GitHub MCP の PR 作成) に配線する。他プロジェクトには hooks-relay で届く。
// 抜け道: 下書きでなく出す理由があるときだけ、コマンドに NOT_DRAFT_REASON="<理由>" を付ける(付けた事実はコマンド履歴に残る)。
// 判定しないこと: --input <ファイル> で本文を渡す作成(中身を読まない)・変数や bash -c "…" に隠した作成・PR を出した後の push の回数。
// I/O: 標準入力(JSON)で tool_name, tool_input を受け取り、該当すれば PreToolUse の deny を返す。読めなければ止めない(fail-open)。

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readStdin } from './lib/transcript-reads.mjs';

// gh の前に付くリポ指定（gh --repo o/r pr create・gh -R o/r api …）と gh.exe・gh.cmd も拾う
const GH = String.raw`\bgh(?:\.exe|\.cmd)?(?:\s+(?:-R|--repo)(?:\s+|=)\S+)*\s+`;
const GH_PR_CREATE = new RegExp(`${GH}pr\\s+create\\b`, 'i');
// gh api の PR 作成: repos/<o>/<r>/pulls で終わる道（pulls/123/... は別の操作）に、本文の欄（-f/-F/--field/--raw-field。-ftitle=… のくっつけ書きも）を付けたもの
const GH_API_PULLS = new RegExp(`${GH}api\\b[^;&|\\n]*\\brepos\\/[^/\\s]+\\/[^/\\s]+\\/pulls(?=\\s|$)`, 'i');
const HAS_FIELDS = /\s(?:-[fF]|--(?:raw-)?field\b)/;
const DRAFT_FIELD = /(?:\s-[fF]\s*|\s--(?:raw-)?field(?:\s+|=))draft=true\b/i;
const DRAFT_FLAG = /\s(?:--draft(?:=true)?|-d)(?=\s|$)/;
const NOT_POST = /\s(?:-X|--method)(?:\s+|=)?(?:GET|PATCH|PUT|DELETE)\b/i;
// 抜け道は「コマンドの区切りの頭に置いた環境変数」だけ（本文や引用の中に書いた文字では通さない）
const ESCAPE = /(?:^|[;&|\n(]\s*)(?:env\s+)?NOT_DRAFT_REASON=(?:"[^"\n]{4,}"|'[^'\n]{4,}'|[^\s;&|]{4,})/;

/**
 * 判定用に命令の形だけを残す: 行の継ぎ（\改行）をつなぎ、heredoc の中身を消し、引用は「空白を含むもの（本文・説明）」だけ空にする。
 * 空白の無い引用（"repos/o/r/pulls"・'draft=true'）は中身を残す。本文に「gh pr create」と書いただけで止めないため。
 */
export function shape(cmd) {
  let s = String(cmd ?? '').replace(/\\\r?\n/g, ' ');
  s = s.replace(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[^\n]*\n[\s\S]*?\n\s*\2\b/g, '<<HEREDOC');
  s = s.replace(/"((?:\\.|[^"\\])*)"|'([^']*)'/g, (m, d, q) => { const v = d ?? q; return /\s/.test(v) ? '""' : v; });
  return s;
}

const REASON =
  'PR を下書き（draft）でなく出そうとしています。止めました。\n' +
  'GitHub Actions の費用を下げる決まり(2026-12-23・docs/ai-rules/24_CROSS_AI_REVIEW.md §5): PR は下書きで出し、手元の検査と別の AI のレビューを\n' +
  '済ませて直しをまとめてから push し、全部そろったら「準備完了」にして GitHub の検査を原則1回で済ませる。\n' +
  '  gh api repos/<owner>/<repo>/pulls -f title=… -f head=… -f base=main -f body=… -F draft=true\n' +
  '  準備完了: gh api -X POST repos/<owner>/<repo>/pulls/<番号>/ccr/ready_for_review\n' +
  '下書きにしない理由があるときだけ NOT_DRAFT_REASON="<理由>" をコマンドに付ける。';

// 検査の回し直し（2026-12-23 りんく「検査が落ちたら、原因を直してから回し直す。直さずに何度も回さない」）
const RERUN = new RegExp(`${GH}(?:run\\s+rerun\\b|api\\b[^;&|\\n]*\\/actions\\/(?:runs|jobs)\\/\\d+\\/rerun)`, 'i');
const RERUN_ESCAPE = /(?:^|[;&|\n(]\s*)(?:env\s+)?RERUN_REASON=(?:"[^"\n]{4,}"|'[^'\n]{4,}'|[^\s;&|]{4,})/;
const RERUN_REASON_TEXT =
  '落ちた検査を、直さずに回し直そうとしています。止めました。\n' +
  '決まり(2026-12-23 りんく・docs/ai-rules/24_CROSS_AI_REVIEW.md §5): 検査が落ちたら原因を直す commit を作って push し、それで回す。\n' +
  '直さずに何度も回さない(GitHub Actions の費用)。GitHub 側の一時的な障害など直す物が無いときだけ RERUN_REASON="<理由>" を付ける。';

// 純関数。返り値 null=通す / 文字列=拒否理由。
export function decide(toolName, toolInput) {
  const input = toolInput || {};
  if (/create_pull_request$/.test(toolName || '')) {
    return input.draft === true || input.draft === 'true' ? null : REASON;
  }
  if (toolName !== 'Bash' && toolName !== 'PowerShell') return null;
  const raw = typeof input.command === 'string' ? input.command : '';
  if (ESCAPE.test(raw.replace(/\\\r?\n/g, ' '))) return null;
  const command = shape(raw);
  if (RERUN.test(command)) return RERUN_ESCAPE.test(raw.replace(/\\\r?\n/g, ' ')) ? null : RERUN_REASON_TEXT;
  // 区切り（; & | 改行）ごとに見る。別の命令にある --draft や -X GET で作成を通さないため（echo --draft && gh pr create）
  for (const seg of command.split(/[;&|\n]+/)) {
    const part = ` ${seg} `;
    if (GH_PR_CREATE.test(part) && !DRAFT_FLAG.test(part)) return REASON;
    if (GH_API_PULLS.test(part) && HAS_FIELDS.test(part) && !NOT_POST.test(part) && !DRAFT_FIELD.test(part)) return REASON;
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
