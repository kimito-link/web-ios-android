#!/usr/bin/env node
// 役割: アプリの殻があり、ログインが外のアカウント（X・Google・Apple）だけのリポで、審査用のデモアカウント
//   （ID とパスワードで入れる「デモアカウントでログイン（Demo account）」）があるかを見る（lint CHECK 46）。
// なぜ要るか: りんく（2026-12-25）「すれちがいでやったみたいなことできる？」「できるならキットにも伝えてこの方針を」。
//   ルール本文: docs/ai-rules/26_WEB_APP_PARITY.md の 8。
// 使い方:
//   node scripts/check-review-demo.mjs            # このリポ
//   node scripts/check-review-demo.mjs <dir>      # ほかのフォルダ
//   node scripts/check-review-demo.mjs --selftest # 一時フォルダで期待どおりの判定になるか
// 各リポへは このファイルと lib/review-demo-check.mjs・lib/auth-parity-check.mjs の3つを写す。
// 終了コード: 0 = ok / warn / skip、1 = fail

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { collectSources } from './lib/auth-parity-check.mjs';
import { checkReviewDemo } from './lib/review-demo-check.mjs';

export function reviewDemoReport(root) {
  return checkReviewDemo(collectSources(root));
}

function selftest() {
  const cap = { 'capacitor.config.ts': 'export default {}' };
  const expo = { 'app.json': '{"expo":{}}', 'eas.json': '{}' };
  const xOnly = 'await signIn.authenticateWithRedirect({ strategy: "oauth_x", redirectUrl });\n';
  const server = 'const pw = process.env.REVIEW_DEMO_PASSWORD;\n';
  const ui = '<button>デモアカウントでログイン（Demo account）</button>\n';
  const cases = [
    ['殻が無い Web だけのリポは skip', { 'app/sign-in.tsx': xOnly }, 'skip'],
    ['殻があっても外のアカウントのログインが無ければ skip', { ...cap, 'app/page.tsx': 'export default 1;\n' }, 'skip'],
    ['Capacitor で X だけ・デモ無しは fail（kimito.link の前の形）', { ...cap, 'app/sign-in.tsx': xOnly }, 'fail'],
    ['Expo で useSSO だけ・デモ無しは fail', { ...expo, 'app/login.tsx': 'const { startSSOFlow } = useSSO();\n' }, 'fail'],
    ['サーバー側と入口がそろえば ok（すれ違ひの形）', { ...expo, 'app/login.tsx': 'useOAuth({ strategy: "oauth_x" });\n' + ui, 'server/review-demo-login.ts': server }, 'ok'],
    ['サーバー側だけで入口が無ければ fail', { ...cap, 'app/sign-in.tsx': xOnly, 'lib/server/review-demo-login.ts': server }, 'fail'],
    ['入口だけでサーバー側が無ければ fail', { ...cap, 'app/sign-in.tsx': xOnly + ui }, 'fail'],
    ['メールとパスワードで入る道があれば ok', { ...cap, 'app/sign-in.tsx': xOnly + 'await signIn.create({ identifier, password });\n' }, 'ok'],
    ['ストア用の IOS_REVIEW_DEMO_PASSWORD はサーバー側と数えない', { ...cap, 'app/sign-in.tsx': xOnly + ui, 'lib/store.mjs': 'process.env.IOS_REVIEW_DEMO_PASSWORD;\n' }, 'fail'],
    ['キットの提出道具（scripts/）の「Demo account」は入口と数えない', { ...cap, 'app/sign-in.tsx': xOnly, 'server/review-demo-login.ts': server, 'scripts/lib/asc-rejection-classify.mjs': 'const t = "Demo account";\n' }, 'fail'],
    ['Clerk の標準ログイン画面だけでデモ無しは warn（エクソソームの形）', { ...cap, 'src/js/auth.js': 'Clerk.openSignIn({ fallbackRedirectUrl: url });\n' }, 'warn'],
    ['コメントの中の REVIEW_DEMO_PASSWORD は数えない', { ...cap, 'app/sign-in.tsx': xOnly + ui, 'lib/a.ts': '// REVIEW_DEMO_PASSWORD をあとで足す\n' }, 'fail'],
    ['TWA で X だけ・デモ無しは fail', { 'twa-manifest.json': '{}', 'src/login.ts': xOnly }, 'fail'],
    ['深い所の道具（mobile/scripts/）の「Demo account」は入口と数えない', { ...cap, 'app/sign-in.tsx': xOnly, 'src/server/review-demo-login.ts': server, 'mobile/scripts/x.mjs': 'const t = "Demo account";\n' }, 'fail'],
    ['サーバー側のファイルの「Demo account」は入口と数えない', { ...cap, 'app/sign-in.tsx': xOnly, 'server/review-demo-login.ts': server + 'const label = "Demo account";\n' }, 'fail'],
    ['1つのファイルでサーバー側と入口を両方満たしても ok にしない', { ...cap, 'app/sign-in.tsx': xOnly + ui + server }, 'fail'],
    ['/* */ の中の入口は数えない', { ...cap, 'app/sign-in.tsx': xOnly + '/* デモアカウントでログイン */\n', 'server/review-demo-login.ts': server }, 'fail'],
    ['HTML の <!-- --> の中の入口は数えない', { ...cap, 'src/login.html': '<!-- デモアカウントでログイン -->\n', 'src/auth.ts': xOnly, 'server/review-demo-login.ts': server }, 'fail'],
    ['サーバー側だけでもパスワードの道があれば ok', { ...cap, 'app/sign-in.tsx': xOnly + 'signInWithEmailAndPassword(auth, e, p);\n', 'server/review-demo-login.ts': server }, 'ok'],
    ['Clerk の標準画面でもデモがそろっていれば ok', { ...cap, 'src/js/auth.js': 'Clerk.openSignIn({});\n' + ui, 'server/review-demo-login.ts': server }, 'ok'],
    ['画面部品なら components/server/ の下でも入口と数える', { ...cap, 'app/sign-in.tsx': xOnly, 'components/server/ReviewDemoButton.tsx': ui, 'lib/server/review-demo-login.ts': server }, 'ok'],
  ];
  const fails = [];
  for (const [label, files, want] of cases) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-demo-selftest-'));
    try {
      for (const [rel, body] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), body);
      }
      const r = reviewDemoReport(root);
      if (r.status !== want) fails.push(`${label}: 期待 ${want} / 実際 ${r.status}（${r.detail}）`);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  if (fails.length) {
    console.error(`[check-review-demo] selftest ❌ ${fails.length} 件\n  ${fails.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`[check-review-demo] selftest ✅ ${cases.length} 件すべて期待どおり`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  if (args.includes('--selftest')) selftest();
  else {
    const root = path.resolve(args.find((a) => !a.startsWith('--')) ?? process.cwd());
    const r = reviewDemoReport(root);
    const mark = { ok: '✅', warn: '⚠️', fail: '❌', skip: '⏭' }[r.status];
    console.log(`[check-review-demo] ${mark} ${r.status}: ${r.detail}`);
    process.exit(r.status === 'fail' ? 1 : 0);
  }
}
