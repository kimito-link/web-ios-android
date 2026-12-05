#!/usr/bin/env node
// PreToolUse(Edit|Write) ガード。CLAUDE.md・docs/ai-rules/・docs/claude-md/への編集を対象に、
// 規範文の注意は非ブロッキング(fail-open)。決めたこと台帳の欠けだけは拒否する(下の★)。
//
// CLAUDE.md「新しいルールを書いたら、その場で機械検査化を検討する」節
// (2026-09-14追記)は、規範的な文章を追記したその場で
//   1. 客観的事実として検出できるか → check-*.mjsを作る
//   2. 自然言語判断が要るか → ハイブリッド型(check-decision-receipt.mjsの型)
//   3. どちらも無理なら「なぜ機械化できないか」を明示する
// を自問せよと定める。だがこの節自体が「AIの自己申告」に依存しており、
// 実際にはMain-Write Pauseが6日間無検査だった等、書いた直後に検討されない
// 事故が繰り返された(2026-09-24発覚、_docs/DESIGN-claude-md-decay-2026-09-24.md)。
//
// このhookは「規範文を新規追加した」という客観的事実(正規表現マッチ)は検出できるが、
// 「対応する機械検査を本当に検討したか」という意味判断はできない。検出できるのは
// 「check-*.mjsへの言及」または「機械化できない理由らしき文言」が同じ追加内容の
// 近くにあるかという事実だけ(ハイブリッド型)。誤魔化しの一文(キーワードだけ書いて
// 中身が伴わない)は検出できない、という限界がある。
//
// ★拒否する場合（2026-12-05・決めたこと台帳）: リポ直下に decisions.json があるリポで、CLAUDE.md の核
// （冒頭〜core:end）に日付つきの本人決定（「2026-11-16 本人「…」」「りんく「…」」）を新しく足すのに、
// 台帳のどの件もそれを指していなければ deny する。先に decisions.json に件（止める検査か unenforced の理由つき）を足す。
// 結び方・赤の条件は templates/diagnostics/check-decisions-enforced.mjs（CI の門）と同じ部品を使う。
// 既にあった決定（編集前の核にも同じ文字があったもの）は止めない（借りを理由に編集を止めない）。
//
// 標準入力(JSON): session_id, tool_name, tool_input.file_path, tool_input.new_string / content, cwd
// 注意を出したら結末台帳(lib/record-outcome.mjs)に decision:'warn' で残す。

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

// 「〜すること」「〜しないこと」「〜する」等の命令形で終わる行を規範文の候補とみなす。
// 粗い正規表現であり、単なる説明文(「〜である」等)は拾わない設計だが、
// 完全ではない(過検出・過検出漏れの両方がありうる)。
const NORMATIVE_PATTERN = /(すること|しないこと|してはいけない|してはならない|する(?:。|$))/;

// 対応する機械検査への言及、または機械化できない理由の明示とみなすキーワード。
const MACHINE_CHECK_MENTION = /check-[\w-]+\.mjs|機械化できない|自然言語判断|意味判断|ハイブリッド型|性善説の登録簿依存/;

function isTargetFile(filePath) {
  if (typeof filePath !== 'string') return false;
  const normalized = normalizeWindowsPath(filePath).replace(/\\/g, '/');
  return /\/CLAUDE\.md$/.test(normalized)
    || /\/docs\/ai-rules\//.test(normalized)
    || /\/docs\/claude-md\//.test(normalized); // CLAUDE.md の後半の移動先(2026-11-05)
}

function extractAddedText(toolInput) {
  // Edit: new_string が追加分の近似(old_stringとの厳密diffは取らない、粗い近似)。
  // Write: content全体が対象(新規ファイルまたは全文書き換え)。
  if (typeof toolInput.new_string === 'string') return toolInput.new_string;
  if (typeof toolInput.content === 'string') return toolInput.content;
  return '';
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

  const addedText = extractAddedText(toolInput);
  if (!addedText) {
    process.exit(0);
  }

  const lines = addedText.split('\n');
  const normativeLines = lines.filter((line) => NORMATIVE_PATTERN.test(line));

  if (normativeLines.length === 0) {
    process.exit(0);
  }

  const hasMention = MACHINE_CHECK_MENTION.test(addedText);
  if (hasMention) {
    process.exit(0);
  }

  // 台帳の部品は注意を出すときだけ読む（黙って通る大半の呼び出しで読み込み時間を払わない）。fail-open。
  await import('./lib/record-outcome.mjs').then((m) => m.recordOutcome(input, { hook: 'check-new-rule-has-machine-check', decision: 'warn', reasonCategory: 'no-machine-check' })).catch(() => {});

  const output = {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      systemMessage:
        '★規範的な文章（「〜すること」等）を新規追加していますが、' +
        '対応するcheck-*.mjsへの言及や「なぜ機械化できないか」の明示が見当たりません。' +
        'CLAUDE.md「新しいルールを書いたら、その場で機械検査化を検討する」節の3項目を確認しましたか。',
    },
  };
  process.stdout.write(JSON.stringify(output));
  process.exit(0);
}

const isMain = Boolean(process.argv[1]) && /check-new-rule-has-machine-check\.mjs$/.test(process.argv[1].replace(/\\/g, '/'));
if (isMain) main();
