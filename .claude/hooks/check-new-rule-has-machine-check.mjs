#!/usr/bin/env node
// PreToolUse(Edit|Write) ガード。決めたこと台帳の欠けだけを拒否する。
// 規範文への注意（allow＋警告）は 2026-12-30 に廃止した（Issue #321。台帳で14日、warn も deny も 0件のうち注意の枝）。
// 拒否の枝は features.json「決めたこと台帳」の門なので残す（CI の check-decisions-enforced と同じ判定を編集前に行う）。
//
// ★拒否する場合（2026-12-05・決めたこと台帳）: リポ直下に decisions.json があるリポで、CLAUDE.md の核
// （冒頭〜core:end）に日付つきの本人決定（「2026-11-16 本人「…」」「りんく「…」」）を新しく足すのに、
// 台帳のどの件もそれを指していなければ deny する。先に decisions.json に件（止める検査か unenforced の理由つき）を足す。
// 結び方・赤の条件は templates/diagnostics/check-decisions-enforced.mjs（CI の門）と同じ部品を使う。
// 既にあった決定（編集前の核にも同じ文字があったもの）は止めない（借りを理由に編集を止めない）。
//
// 標準入力(JSON): session_id, tool_name, tool_input.file_path, tool_input.new_string / content, cwd
// 拒否したら結末台帳(lib/record-outcome.mjs)に decision:'deny' で残す。

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { normalizeWindowsPath, readStdin } from './lib/transcript-reads.mjs';

/**
 * 核に新しく足される本人決定のうち、decisions.json のどの件も指していないものを返す（無ければ null）。
 * decisions.json が無いリポ・CLAUDE.md 以外・核の宣言が無いときは null（止めない）。
 */
export async function findUnledgeredDecision(toolInput) {
  const fp = toolInput && toolInput.file_path;
  if (typeof fp !== 'string' || !/(^|[\\/])CLAUDE\.md$/.test(fp)) return null;
  const ledgerPath = join(dirname(fp), 'decisions.json');
  if (!existsSync(ledgerPath)) return null;
  const mod = await import('../../templates/diagnostics/check-decisions-enforced.mjs');
  const before = existsSync(fp) ? readFileSync(fp, 'utf8') : '';
  let after;
  if (typeof toolInput.content === 'string') after = toolInput.content;
  else if (typeof toolInput.old_string === 'string' && typeof toolInput.new_string === 'string') {
    after = toolInput.replace_all ? before.split(toolInput.old_string).join(toolInput.new_string) : before.replace(toolInput.old_string, () => toolInput.new_string);
  } else return null;
  const core = mod.coreOf(after);
  if (core == null) return null;
  const old = new Set(mod.extractCoreMarkers(mod.coreOf(before) || '').map((m) => m.raw));
  const decisions = JSON.parse(readFileSync(ledgerPath, 'utf8')).decisions || [];
  return mod.extractCoreMarkers(core).find((m) => !old.has(m.raw) && !decisions.some((e) => mod.markerMatches(e, m))) || null;
}

function isTargetFile(filePath) {
  if (typeof filePath !== 'string') return false;
  const normalized = normalizeWindowsPath(filePath).replace(/\\/g, '/');
  return /\/CLAUDE\.md$/.test(normalized)
    || /\/docs\/ai-rules\//.test(normalized)
    || /\/docs\/claude-md\//.test(normalized); // CLAUDE.md の後半の移動先(2026-11-05)
}

async function main() {
  const stdin = readStdin();
  let input;
  try {
    input = JSON.parse(stdin);
  } catch {
    process.exit(0);
  }

  if (input.tool_name !== 'Edit' && input.tool_name !== 'Write') {
    process.exit(0);
  }

  const toolInput = input.tool_input || {};
  if (!isTargetFile(toolInput.file_path)) {
    process.exit(0);
  }

  // 決めたこと台帳（拒否）。壊れた台帳・読めない部品は止めない（fail-open。CI の check-decisions-enforced が赤にする）。
  const missing = await findUnledgeredDecision(toolInput).catch(() => null);
  if (missing) {
    await import('./lib/record-outcome.mjs').then((m) => m.recordOutcome(input, { hook: 'check-new-rule-has-machine-check', decision: 'deny', reasonCategory: 'decision-not-in-ledger' })).catch(() => {});
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          `CLAUDE.md の核に本人の決定「${missing.raw}…」を足そうとしていますが、decisions.json にそれを指す件がありません。止めました。\n` +
          '先に decisions.json に1件足してください: { id, date, quote(本人の言葉), rule, source, enforcedBy:[{kind,path,mode}] }。\n' +
          '止める検査（拒否する hook・赤にする検査）が無いなら作るか、作れない理由を unenforced に書く（unenforced の件数は増やせません）。\n' +
          '結び方: date が同じで quote が引用の頭6字を含む（引用が無い決定は marker に核の文字を日付から書く）。正本: docs/ai-rules/11_NO_REGRESSION.md「決めたこと台帳」',
      },
    }));
    process.exit(0);
  }

  process.exit(0);
}

const isMain = Boolean(process.argv[1]) && /check-new-rule-has-machine-check\.mjs$/.test(process.argv[1].replace(/\\/g, '/'));
if (isMain) main();
