#!/usr/bin/env node
// 役割: X の人を出すアプリで、その人の X へのリンクを決まった部品1か所だけで組んでいるかを見る（lint CHECK 44）。
// なぜ要るか: りんくの指示（2026-12-23）「人を出すところは全部、アイコン・アカウント名・@ID・フォロワー数をセットで出す。
//   …」「計器にもいれて」。同日夕の更新版「押すと、その人の kimito.link のプロフィールページを開く。X などへは、そのページから飛ぶ。
//   いきなり X へは飛ばさない」。
//   ルール本文: docs/ai-rules/25_PERSON_DISPLAY.md、金型: templates/person-chip/
// 使い方:
//   node scripts/check-person-display.mjs            # このリポ
//   node scripts/check-person-display.mjs <dir>      # ほかのフォルダ
//   node scripts/check-person-display.mjs --selftest # 一時フォルダで期待どおりの判定になるか
// 各リポへは このファイルと lib/person-display-check.mjs の2つだけ写す（ほかの検査に頼らない）。
// 終了コード: 0 = ok / warn / skip、1 = fail

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkPersonDisplay, collectSources } from './lib/person-display-check.mjs';

export function personDisplayReport(root) {
  const { sources, tests } = collectSources(root);
  return checkPersonDisplay({ sources, tests });
}

function selftest() {
  const canon = '// person-link: canonical\nexport function kimitoProfileHref(u){ return `https://kimito.link/${u}` }\nexport function xProfileHref(u){ return `https://x.com/${u}` }\n';
  const oldCanon = '// person-link: canonical\nexport function xProfileHref(u){ return `https://x.com/${u}` }\n';
  const test = 'import { xProfileHref } from "../lib/person-link.mjs";\n';
  const cases = [
    ['部品があり、札は personCard、X はプロフィールページだけなら ok', { 'lib/person-link.mjs': canon, 'test/person-link.test.mjs': test, 'components/Card.tsx': 'import { personCard } from "../lib/person-link.mjs";\n<a href={personCard(p).href} />\n', 'app/[username]/page.tsx': '// person-link: profile-page\nimport { xProfileHref } from "../lib/person-link.mjs";\n<a href={xProfileHref(u)}>X で見る</a>\n' }, 'ok'],
    ['札から xProfileHref で X へ直接飛べば fail（12/23 夕の更新版）', { 'lib/person-link.mjs': canon, 'test/person-link.test.mjs': test, 'components/Card.tsx': 'import { xProfileHref } from "../lib/person-link.mjs";\n<a href={xProfileHref(u)} />\n' }, 'fail'],
    ['部品が古い版（kimitoProfileHref なし）なら warn', { 'lib/person-link.mjs': oldCanon, 'test/person-link.test.mjs': test }, 'warn'],
    ['画面で x.com/${} を組めば fail（全アプリ点検の形）', { 'lib/person-link.mjs': canon, 'test/person-link.test.mjs': test, 'components/CheersCard.tsx': '<a href={`https://x.com/${encodeURIComponent(h)}`}>\n' }, 'fail'],
    ['部品が無いのに twitter.com を組めば fail', { 'lib/external-links.ts': "Linking.openURL('https://twitter.com/' + username)\n" }, 'fail'],
    ['共有・フォローの URL は数えない', { 'components/Share.tsx': '<a href={`https://x.com/intent/tweet?text=${t}`} />\n<a href={`https://twitter.com/intent/follow?screen_name=${u}`} />\n' }, 'skip'],
    ['コメントの中は数えない', { 'components/A.tsx': '// 例: https://x.com/${name}\nconst a = 1\n' }, 'skip'],
    ['投稿の URL（x.com/${名前}/status/）を見分けるだけの形は数えない（健康診断の掲示板の関連づけ）', { 'src/lib/relevance.ts': 'return url.includes(`x.com/${h}/status/`) || url.includes(`twitter.com/${h}/status/`);\n' }, 'skip'],
    ['${ で改行して次の行で閉じるプロフィールの URL は fail のまま', { 'lib/person-link.mjs': canon, 'test/person-link.test.mjs': test, 'components/Card.tsx': '<a href={`https://x.com/${\n  encodeURIComponent(h)\n}`}>\n' }, 'fail'],
    ['サーバーの中は数えない', { 'server/og.ts': 'const u = `https://x.com/${name}`\n' }, 'skip'],
    ['部品の試験が無ければ warn', { 'lib/person-link.mjs': canon }, 'warn'],
    ['@ID とフォロワー数を出すのに部品が無ければ warn（Voice の形）', { 'js/lp-voices.js': "el.textContent = '@' + v.handle; f.textContent = 'フォロワー ' + v.followers;\n" }, 'warn'],
    ['部品が2つなら warn', { 'lib/person-link.mjs': canon, 'src/x-link.ts': canon, 'test/person-link.test.mjs': test }, 'warn'],
  ];
  const fails = [];
  for (const [label, files, want] of cases) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'person-display-selftest-'));
    try {
      for (const [rel, body] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), body);
      }
      const r = personDisplayReport(root);
      if (r.status !== want) fails.push(`${label}: 期待 ${want} / 実際 ${r.status}（${r.detail}）`);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  if (fails.length) {
    console.error(`[check-person-display] selftest ❌ ${fails.length} 件\n  ${fails.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`[check-person-display] selftest ✅ ${cases.length} 件すべて期待どおり`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  if (args.includes('--selftest')) selftest();
  else {
    const root = path.resolve(args.find((a) => !a.startsWith('--')) ?? process.cwd());
    const r = personDisplayReport(root);
    const mark = { ok: '✅', warn: '⚠️', fail: '❌', skip: '⏭' }[r.status];
    console.log(`[check-person-display] ${mark} ${r.status}: ${r.detail}`);
    process.exit(r.status === 'fail' ? 1 : 0);
  }
}
