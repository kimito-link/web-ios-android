#!/usr/bin/env node
// 役割: お知らせの一覧があるアプリで、ログイン後の上のバーの右にベル（未読の赤い印・読み上げ名「お知らせ、未読N件」）があるか、
//   呼び名が「お知らせ」にそろっているか、通知の許可で「前に断られた人を本体の設定へ案内する道」があるかを見る。
// なぜ要るか: りんくの指示（2026-12-22）。動員ちゃれんじで、お知らせが右上の三本線メニューの奥（上から6番目）にあり見つけられなかった。
//   ルール本文: docs/ai-rules/23_NOTICE_ENTRY.md、金型: templates/notice-bell/
// 使い方:
//   node scripts/check-notice-entry.mjs            # このリポ（lint CHECK 42 と同じ判定）
//   node scripts/check-notice-entry.mjs <dir>      # ほかのフォルダ
//   node scripts/check-notice-entry.mjs --selftest # 一時フォルダで、入っているリポが通り・無いリポが赤になるか
// 終了コード: 0 = ok / warn / skip、1 = fail

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { collect } from './check-app-update.mjs';
import { checkNoticeEntry } from './lib/notice-entry-check.mjs';

export function noticeEntryReport(root) {
  const { sources, tests } = collect(root);
  return checkNoticeEntry({ sources, tests });
}

/** --selftest: 一時フォルダで期待どおりの判定になるか。 */
function selftest() {
  const list = 'export default function Notifications() { return null }\n';
  const bell = 'import { bellState } from "./notice-core.mjs";\n<Pressable accessibilityLabel={bellState({ unread }).label} />\n';
  const test = 'import { bellState } from "../src/notice-core.mjs";\n';
  const cases = [
    ['一覧があってベルと試験があれば ok', { 'app/notifications.tsx': list, 'components/app-header.tsx': bell, 'test/bell.test.mjs': test }, 'ok'],
    ['一覧があってベルが無ければ fail（動員ちゃれんじの形）', { 'app/notifications.tsx': list, 'components/global-menu.tsx': '{ icon: "notifications", label: "お知らせ", path: "/notifications" }\n' }, 'fail'],
    ['呼び名が「通知」なら fail', { 'app/notifications.tsx': list, 'components/app-header.tsx': bell, 'test/bell.test.mjs': test, 'components/menu.tsx': '{ label: "通知", path: "/notifications" }\n' }, 'fail'],
    ['ベルの試験が無ければ warn', { 'app/notifications.tsx': list, 'components/app-header.tsx': bell }, 'warn'],
    ['許可を聞くのに設定へ案内しなければ warn', { 'src/push.js': 'await Notification.requestPermission()\n' }, 'warn'],
    ['許可を聞き、断られたら設定を開けば ok', { 'src/push.ts': 'await Notifications.requestPermissionsAsync(); Linking.openSettings();\n' }, 'ok'],
    ['サーバーの notifications は一覧に数えない', { 'server/routers/notifications.ts': 'export const r = 1\n' }, 'skip'],
    ['お知らせも許可も無ければ skip（新しく作らない）', { 'src/main.js': 'console.log(1)\n' }, 'skip'],
  ];
  const fails = [];
  for (const [label, files, want] of cases) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'notice-entry-selftest-'));
    try {
      for (const [rel, body] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), body);
      }
      const r = noticeEntryReport(root);
      if (r.status !== want) fails.push(`${label}: 期待 ${want} / 実際 ${r.status}（${r.detail}）`);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  if (fails.length) {
    console.error(`[check-notice-entry] selftest 失敗:\n  ${fails.join('\n  ')}`);
    return 1;
  }
  console.log(`[check-notice-entry] selftest OK (${cases.length}/${cases.length})`);
  return 0;
}

function main() {
  if (process.argv.includes('--selftest')) return selftest();
  const dir = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? process.cwd();
  const r = noticeEntryReport(path.resolve(dir));
  const mark = { ok: '✓', warn: '!', fail: '✗', skip: '-' };
  console.log(`${mark[r.status]} ${r.name}: ${r.detail}`);
  return r.status === 'fail' ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(main());
