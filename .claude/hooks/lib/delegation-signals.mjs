// delegation-signals.mjs — 「このコマンドは検査か・委譲か」の判定の正本（純関数）。
//   使う所: hook nudge-delegate-verifiable.mjs（その場で気づかせる）と
//           docs/ai-workflows/tools/delegation-audit.mjs（あとで数える）。同じ物差しで数えるため1か所に置く。

export const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

// 合否を終了コードで返す検査。これを走らせながら編集している＝機械で合否が出せる仕事。
export const CHECK_RE =
  /\b(vitest|pytest|jest|npm (run )?(test|lint|check|typecheck|verify)\b|pnpm (run )?test|node --test|npx (vitest|playwright|tsc|eslint)|tsc\b|eslint\b|unittest|cargo test|go test|check-[\w-]+\.mjs|verify-[\w-]+\.mjs|run-instruments\.mjs)/;

/** Bash のコマンドを dispatch / job / check / other に分ける。 */
export function classifyBash(cmd) {
  const c = String(cmd ?? '');
  if (/dispatch\.py\b/.test(c) && !/\b(grep|rg|cat|sed|head|tail|git (diff|log|show))\b[^|]*dispatch\.py/.test(c)) return 'dispatch';
  if (/job-runner\.py\b|_jobs[\\/]inbox|label(s\[\])?=agy\b|--label[= ]agy\b/.test(c)) return 'job';
  if (CHECK_RE.test(c)) return 'check';
  return 'other';
}

/** 提案に使う検査コマンド（長すぎるもの・複数行は切る）。 */
export function verifyHint(cmd) {
  const c = String(cmd ?? '').split('\n')[0].replace(/^cd\s+\S+\s*&&\s*/, '').trim();
  return c.length > 120 ? c.slice(0, 120) + '…' : c;
}
