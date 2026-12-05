#!/usr/bin/env node
/**
 * check-proposal.mjs — 自己改善ループの提案書(Markdown)が決まった形かを検査する CLI（3値 exit）。
 *
 * 使い方: node scripts/check-proposal.mjs <提案書.md> [--cards <カードのディレクトリ>] [--ledger <decisions.jsonl>]
 *         node scripts/check-proposal.mjs --selftest   # 一時フォルダの正しい提案書で 0・見出しの欠けた提案書で 1・無いファイルで 2 になるかをこの CLI 自身で確かめる
 *   --cards を付けると、ヘッダーの cards: が指すカードを読み、観測の数字がカードの値だけかを照合する。
 *   --ledger を付けると、本文の「却下済み: <id>」が台帳で本当に rejected かを照合する。
 * 終了コード: 0=合格 / 1=違反（人間に渡さない。台帳に rejected(format) を記録する） / 2=対象が読めない（測れていない＝緑ではない）
 * 判定の本体は lib/proposal-format-core.mjs。違反の出力には本文を載せない（場所と規則名だけ）。
 */
import { existsSync, readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EXIT } from './lib/instrument-core.mjs';
import { validateProposal } from './lib/proposal-format-core.mjs';

/** --selftest: 一時フォルダに提案書を書き、この CLI 自身を子プロセスで走らせて終了コードを見る。 */
function selftest() {
  const dir = mkdtempSync(join(tmpdir(), 'proposal-selftest-'));
  const good = [
    'schema: 1', 'proposal: P0001-comment-lag', 'project: tsuioku', 'cards: comment-lag', 'writer: ai:qwen3-local', '',
    '## 症状', 'コメント表示が遅れる。', '',
    '## 観測', '- コメント件数 120 件、p95 は 840 ms。', '',
    '## 原因仮説', '- 【推測】描画のたびに全件を再計算している。確度: 中。反証: 件数を半分にして p95 が変わらなければ誤り。', '',
    '## 版の提案', '- 変更: 再計算を差分更新に変える', '- 触るファイル候補: src/lib/commentTimelineMirror.js', '- やらないこと: 表示仕様の変更', '',
    '## 検証手順', '実機で件数120のとき p95 を測る。', '',
  ].join('\n');
  const run = (f) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), f], { encoding: 'utf8' }).status;
  const fails = [];
  try {
    writeFileSync(join(dir, 'good.md'), good);
    writeFileSync(join(dir, 'no-verify.md'), good.replace(/## 検証手順[\s\S]*$/, ''));
    writeFileSync(join(dir, 'human-writer.md'), good.replace('writer: ai:qwen3-local', 'writer: たろう'));
    const cases = [
      ['正しい提案書は 0', run(join(dir, 'good.md')), EXIT.PASS],
      ['検証手順の無い提案書は 1', run(join(dir, 'no-verify.md')), EXIT.FAIL],
      ['writer が決まった形でない提案書は 1', run(join(dir, 'human-writer.md')), EXIT.FAIL],
      ['無いファイルは 2（緑にしない）', run(join(dir, 'missing.md')), EXIT.INCONCLUSIVE],
    ];
    for (const [label, got, want] of cases) if (got !== want) fails.push(`${label}: 実際 ${got}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (fails.length) {
    console.error(`[check-proposal] selftest 失敗:\n  ${fails.join('\n  ')}`);
    process.exit(EXIT.FAIL);
  }
  console.log('[check-proposal] selftest OK (4/4)');
  process.exit(EXIT.PASS);
}
if (process.argv.includes('--selftest')) selftest();

const args = process.argv.slice(2);
const file = args.find((x) => !x.startsWith('--'));
/** @param {string} k */
const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
if (!file || !existsSync(file)) {
  console.error('[check-proposal] 提案書が読めない（測れていない。緑ではない）');
  process.exit(EXIT.INCONCLUSIVE);
}

/** @type {{ cards?: any[], ledger?: any[] }} */
const opts = {};
try {
  const cardsDir = opt('cards');
  if (cardsDir) opts.cards = readdirSync(cardsDir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(cardsDir, f), 'utf8')));
  const ledger = opt('ledger');
  if (ledger) opts.ledger = existsSync(ledger) ? readFileSync(ledger, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)) : [];
} catch {
  console.error('[check-proposal] カードまたは台帳が読めない（測れていない。緑ではない）');
  process.exit(EXIT.INCONCLUSIVE);
}

const res = validateProposal(readFileSync(file, 'utf8'), opts);
if (res.ok) {
  console.log(`✓ ${file}`);
  process.exit(EXIT.PASS);
}
console.error(`✗ ${file}`);
for (const x of res.violations) console.error(`    ${x.where}: ${x.rule}`);
process.exit(EXIT.FAIL);
