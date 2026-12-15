// delegation-signals.mjs — 「このコマンドは検査か・委譲か」の判定の正本（純関数）。
//   使う所: hook nudge-delegate-verifiable.mjs（その場で気づかせる）と
//           docs/ai-workflows/tools/delegation-audit.mjs（あとで数える）。同じ物差しで数えるため1か所に置く。

export const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

// 合否を終了コードで返す検査。これを走らせながら編集している＝機械で合否が出せる仕事。
export const CHECK_RE =
  /\b(vitest|pytest|jest|npm (run )?(test|lint|check|typecheck|verify)\b|pnpm (run )?test|node --test|npx (vitest|playwright|tsc|eslint)|tsc\b|eslint\b|unittest|cargo test|go test|check-[\w-]+\.mjs|verify-[\w-]+\.mjs|run-instruments\.mjs)/;

/** つないだコマンドを1本ずつに分け、パイプの後ろ・リダイレクトを外した頭の部分を返す。 */
function segments(cmd) {
  return String(cmd ?? '')
    .split(/&&|\|\||;|\n/)
    .map((x) => x.split(/(?<!\|)\|(?!\|)/)[0].replace(/\s*\d?>&?\d?\s*\S*$/, '').replace(/^\s*cd\s+\S+\s*$/, '').trim())
    .filter(Boolean);
}
const READER_RE = /^(grep|rg|cat|sed|head|tail|ls|echo|git (diff|log|show|grep))\b/;

/** 検査に当たる1本（grep などで検査の名前を探しているだけのものは除く）。無ければ ''。 */
export function checkSegment(cmd) {
  return segments(cmd).find((x) => !READER_RE.test(x) && CHECK_RE.test(x)) || '';
}

/** Bash のコマンドを dispatch / job / check / other に分ける。 */
export function classifyBash(cmd) {
  const c = String(cmd ?? '');
  if (segments(c).some((x) => !READER_RE.test(x) && /dispatch\.py\b/.test(x))) return 'dispatch';
  if (/job-runner\.py\b|_jobs[\\/]inbox|label(s\[\])?=agy\b|--label[= ]agy\b/.test(c)) return 'job';
  if (checkSegment(c)) return 'check';
  return 'other';
}

/** 提案に使う検査コマンド（つないだ中の検査の1本だけ・長すぎるものは切る）。 */
export function verifyHint(cmd) {
  const c = checkSegment(cmd) || String(cmd ?? '').split('\n')[0].trim();
  return c.length > 120 ? c.slice(0, 120) + '…' : c;
}
