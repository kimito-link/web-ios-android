#!/usr/bin/env node
// 役割: アプリ（Capacitor・Expo・TWA）があるリポで、「ログイン中か」を Web にしか無いもので決めていないかを見る（lint CHECK 45）。
// なぜ要るか: りんく（2026-12-23）「原因は Web 版が開いていたことではなく、アプリの画面なのに、ログインの確認が Web 版用の作りに
//   なっていたことでした」「全体設定としてそれを何か設定してほしい」。ルール本文: docs/ai-rules/26_WEB_APP_PARITY.md、金型: templates/auth-state/
// 使い方:
//   node scripts/check-auth-parity.mjs            # このリポ
//   node scripts/check-auth-parity.mjs <dir>      # ほかのフォルダ
//   node scripts/check-auth-parity.mjs --selftest # 一時フォルダで期待どおりの判定になるか
// 各リポへは このファイルと lib/auth-parity-check.mjs の2つだけ写す。
// 終了コード: 0 = ok / warn / skip、1 = fail

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkAuthParity, collectSources } from './lib/auth-parity-check.mjs';

export function authParityReport(root) {
  return checkAuthParity(collectSources(root));
}

function selftest() {
  const canon = '// auth-state: canonical\nexport async function resolveAuthState(){}\n';
  const test = 'import { resolveAuthState } from "../lib/auth-state.mjs";\n';
  const expo = { 'app.json': '{"expo":{}}', 'eas.json': '{}' };
  const cases = [
    ['アプリの殻が無い Web だけのリポは skip', { 'app/page.tsx': 'const isSignedIn = typeof window !== "undefined" && !!document.cookie;\n' }, 'skip'],
    ['Platform.OS === "web" のときだけログイン中にすれば fail（すれ違ひの形）', { ...expo, 'app/u/[slug].tsx': 'const isAuthenticated = Platform.OS === "web" && !!clerkUser;\n' }, 'fail'],
    ['Capacitor で document.cookie を見てログイン中を決めれば fail', { 'capacitor.config.ts': 'export default {}', 'components/Header.tsx': 'const loggedIn = document.cookie.includes("__session");\n' }, 'fail'],
    ['setIsSignedIn に localStorage を入れれば fail', { 'twa-manifest.json': '{}', 'js/auth.js': 'setIsSignedIn(!!localStorage.getItem("token"));\n' }, 'fail'],
    ['殻ごとに別の判定フックを選べば warn', { ...expo, 'lib/x.ts': canon, 'test/x.test.ts': 'x', 'app/u.tsx': 'const useViewerAuth = Platform.OS === "web" ? useWebViewerAuth : useNativeViewerAuth;\n' }, 'warn'],
    ['Platform.OS を見ても、ログインの判定でなければ数えない', { ...expo, 'lib/auth-state.mjs': canon, 'test/a.test.mjs': test, 'app/premium.tsx': 'const showNativePurchase = Platform.OS !== "web" && isAuthenticated;\n' }, 'ok'],
    ['部品の中は数えない', { ...expo, 'lib/auth-state.mjs': canon + 'const isSignedIn = typeof window !== "undefined";\n', 'test/a.test.mjs': test }, 'ok'],
    ['prebuild 型の Expo（ios/・eas.json 無し、依存だけ）も殻と見る', { 'package.json': '{"dependencies":{"expo":"1","react-native":"1"}}', 'app.config.ts': 'export default {}', 'hooks/use-auth.ts': 'const isSignedIn = Platform.OS === "web" && !!window.Clerk?.user;\n' }, 'fail'],
    ['Web の枝の中でだけ setIsAuthenticated すれば fail（すれ違ひ #268 の前の実物）', { ...expo, 'app/u/[slug].tsx': 'const [isAuthenticated, setIsAuthenticated] = useState(false);\nuseEffect(() => {\n  if (Platform.OS === "web") {\n    setIsAuthenticated(hasClerkSessionInStorage());\n  }\n}, []);\n' }, 'fail'],
    ['枝が閉じた後の setIsAuthenticated は数えない', { ...expo, 'lib/auth-state.mjs': canon, 'test/a.test.mjs': test, 'app/a.tsx': 'if (Platform.OS === "web") {\n  track();\n}\nsetIsAuthenticated(r.status === "signed-in");\n' }, 'ok'],
    ['選び分けた Web 用フックの中の Storage は warn（すれ違ひの今の形）', { ...expo, 'app/u.tsx': 'function useWebViewerAuth() {\n  const [isAuthenticated, setIsAuthenticated] = useState(false);\n  useEffect(() => {\n    setIsAuthenticated(hasClerkSessionInStorage());\n  }, []);\n}\nconst useViewerAuth = Platform.OS === "web" ? useWebViewerAuth : useNativeViewerAuth;\n' }, 'warn'],
    ['部品が無ければ warn', { ...expo, 'app/a.tsx': 'const isSignedIn = !!user;\n' }, 'warn'],
    ['部品の試験が無ければ warn', { ...expo, 'lib/auth-state.mjs': canon }, 'warn'],
    ['コメントの中は数えない', { ...expo, 'lib/auth-state.mjs': canon, 'test/a.test.mjs': test, 'app/a.tsx': '// const isSignedIn = Platform.OS === "web" && x\n' }, 'ok'],
  ];
  const fails = [];
  for (const [label, files, want] of cases) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-parity-selftest-'));
    try {
      for (const [rel, body] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), body);
      }
      const r = authParityReport(root);
      if (r.status !== want) fails.push(`${label}: 期待 ${want} / 実際 ${r.status}（${r.detail}）`);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  if (fails.length) {
    console.error(`[check-auth-parity] selftest ❌ ${fails.length} 件\n  ${fails.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`[check-auth-parity] selftest ✅ ${cases.length} 件すべて期待どおり`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  if (args.includes('--selftest')) selftest();
  else {
    const root = path.resolve(args.find((a) => !a.startsWith('--')) ?? process.cwd());
    const r = authParityReport(root);
    const mark = { ok: '✅', warn: '⚠️', fail: '❌', skip: '⏭' }[r.status];
    console.log(`[check-auth-parity] ${mark} ${r.status}: ${r.detail}`);
    process.exit(r.status === 'fail' ? 1 : 0);
  }
}
