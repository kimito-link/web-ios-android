#!/usr/bin/env node
// 役割: このアプリのリポで、アプリ名の商標確認の記録(store-assets/trademark-check.json)があり、いまの名前と合っているかを見る。
// なぜ要るか: App Store・Google Play には商標侵害の申し立て窓口があり、通るとアプリの削除・改名になる。名前は公開後に変えるほど高い。
//   りんくの指示(2026-11-21「これも全体設定に」)。ルール本文: docs/ai-rules/14_TRADEMARK_CHECK.md
// 使い方:
//   node scripts/check-trademark.mjs          # 点検(lint-pre-submission の CHECK 36 と同じ判定)
//   node scripts/check-trademark.mjs --init   # 記録の雛形を作る(既にあれば上書きしない)。検索は AI が J-PlatPat で行って埋める
//   node scripts/check-trademark.mjs --selftest  # 一時フォルダの正しい記録で通り、conflict・記録なしで赤になるかを確かめる
// 終了コード: 0 = ok / warn / skip、1 = fail
// ★J-PlatPat はロボットアクセスを禁止しているので、このスクリプトは検索しない。検索は内蔵ブラウザで1回ずつ(14 §2)。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { JPLATPAT_URL, TRADEMARK_RECORD_PATH, checkTrademarkRecord, trademarkRecordTemplate } from './lib/trademark-check.mjs';

export function trademarkReport(root) {
  let displayName = '';
  try {
    displayName = JSON.parse(fs.readFileSync(path.join(root, 'app.config.json'), 'utf8'))?.identity?.displayName ?? '';
  } catch { /* 無くてもよい */ }
  if (/^<.*>$/.test(displayName)) displayName = ''; // プレースホルダのまま
  let record = null;
  let recordError;
  const file = path.join(root, TRADEMARK_RECORD_PATH);
  if (fs.existsSync(file)) {
    try { record = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { recordError = e.message; }
  }
  return { displayName, ...checkTrademarkRecord({ record, recordError, displayName }) };
}

/** --selftest: 一時フォルダに app.config.json と記録を置き、trademarkReport が正常で ok・異常で fail になるか。 */
function selftest() {
  const today = new Date().toISOString().slice(0, 10);
  const mk = (record) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trademark-selftest-'));
    fs.writeFileSync(path.join(root, 'app.config.json'), JSON.stringify({ identity: { displayName: 'ねこ日記' } }));
    if (record) {
      fs.mkdirSync(path.join(root, path.dirname(TRADEMARK_RECORD_PATH)), { recursive: true });
      fs.writeFileSync(path.join(root, TRADEMARK_RECORD_PATH), JSON.stringify(record));
    }
    return root;
  };
  const good = { name: 'ねこ日記', checkedAt: today, classes: [9, 42], searches: [{ term: 'ねこ日記', hits: 0 }], verdict: 'clear' };
  const cases = [
    ['正しい記録は ok', good, 'ok'],
    ['他人の商標とかぶる(conflict)は fail', { ...good, verdict: 'conflict' }, 'fail'],
    ['第42類を調べていないのは fail', { ...good, classes: [9] }, 'fail'],
    ['記録が無いのは fail', null, 'fail'],
  ];
  const fails = [];
  for (const [label, record, want] of cases) {
    const root = mk(record);
    try {
      const got = trademarkReport(root).status;
      if (got !== want) fails.push(`${label}: 期待 ${want} / 実際 ${got}`);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  if (fails.length) {
    console.error(`[check-trademark] selftest 失敗:\n  ${fails.join('\n  ')}`);
    return 1;
  }
  console.log(`[check-trademark] selftest OK (${cases.length}/${cases.length})`);
  return 0;
}

function main() {
  if (process.argv.includes('--selftest')) return selftest();
  const root = process.cwd();
  if (process.argv.includes('--init')) {
    const file = path.join(root, TRADEMARK_RECORD_PATH);
    if (fs.existsSync(file)) {
      console.log(`${TRADEMARK_RECORD_PATH} は既にある(上書きしない)`);
    } else {
      const { displayName } = trademarkReport(root);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${JSON.stringify(trademarkRecordTemplate({ displayName }), null, 2)}\n`);
      console.log(`${TRADEMARK_RECORD_PATH} を作った。J-PlatPat(${JPLATPAT_URL})で調べて searches・similar・verdict を埋める`);
    }
  }
  const r = trademarkReport(root);
  const mark = { ok: '✓', warn: '!', fail: '✗', skip: '-' }[r.status];
  console.log(`${mark} 商標確認: ${r.detail}`);
  return r.status === 'fail' ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(main());
