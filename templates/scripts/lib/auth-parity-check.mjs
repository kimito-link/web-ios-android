// Web とアプリの両立の検査（docs/ai-rules/26_WEB_APP_PARITY.md）。純関数＋ファイル集め。
//
// 見ること（アプリの殻＝Capacitor・Expo・TWA があるリポだけ。無ければ skip）:
//   A1 fail: 「ログイン中か」を、ブラウザにしか無いもの（Platform.OS === 'web'・document.cookie・localStorage・
//            sessionStorage・window.Clerk・typeof window・〜InStorage() など）で決めている行か、
//            `if (Platform.OS === 'web') {` の枝の中でだけログイン中にしている行が、決まった部品の外にある。
//            ★2026-12-23 りんく「アプリの画面なのに、ログインの確認が Web 版用の作りになっていた」。
//              すれ違ひ app/u/[slug].tsx は isAuthenticated を Platform.OS === "web" のときだけ立て、アプリでは
//              ログインしていても常に「はじめる」が出た。
//   A2 warn: 殻ごとに別のログイン判定のフックを選んでいる（`useXAuth = Platform.OS === 'web' ? A : B`）。
//            片方だけ直してずれる元。決まった部品1つ（サーバーに聞く）にまとめる。
//   A3 warn: 決まった部品（`auth-state: canonical` の印）が無い。
//   A4 warn: 決まった部品が2つ以上ある。
//   A5 warn: 決まった部品の試験が無い。
// 判定しないこと: 画面でログイン済みの人にゲストの入口が出ていないか（画面の数だけ違う）。
//   各アプリで「ログイン済みの人」として Web・iOS・Android を Playwright／エミュレータで開いて AI が見る。

import fs from 'node:fs';
import path from 'node:path';

export const CANONICAL_MARK = /^\s*(?:\/\/|\*|\/\*|<!--)\s*auth-state:\s*canonical\b/m;

const AUTH_ID = '(?:isAuthenticated|isSignedIn|isLoggedIn|loggedIn|signedIn|isLogin|hasSession|isAuthed|authed)';
const AUTH_ASSIGN_RE = new RegExp(
  `(?:\\b(?:const|let|var)\\s+${AUTH_ID}\\s*=(?!=)|(?:^|[^.\\w])${AUTH_ID}\\s*=(?![=>])|\\b${AUTH_ID}\\s*:(?!:)|\\bset(?:IsAuthenticated|IsSignedIn|IsLoggedIn|LoggedIn|SignedIn|IsLogin|HasSession|IsAuthed|Authed)\\s*\\()`,
);
const WEB_ONLY_RE = /Platform\.OS\s*[!=]==?\s*['"]web['"]|document\.cookie|\b(?:local|session)Storage\b|window\.Clerk\b|typeof\s+window\s*[!=]==?|\b\w*(?:InStorage|FromStorage|Cookie)\w*\s*\(/;
// 少し上の行で「Web のときだけ」の枝に入っている（すれ違ひの実物: if (Platform.OS === "web") { setIsAuthenticated(…) }）。
const WEB_BRANCH_RE = /\bif\s*\(\s*(?:Platform\.OS\s*===?\s*['"]web['"]|typeof\s+window\s*!==?\s*['"]undefined['"])\s*\)\s*\{?\s*$/;
const BRANCH_LOOKBACK = 3;
const HOOK_SPLIT_RE = /\buse\w*Auth\w*\s*=\s*Platform\.OS\s*[!=]==?\s*['"]web['"]\s*\?/;

const UI_PATH_RE = /\.(?:html?|tsx|jsx|ts|js|mjs|vue|svelte)$/i;
const SERVER_ONLY_RE = /(?:^|\/)(?:server|api|scripts|migrations|workers?|diagnostics|instruments)\//;

const keepNewlines = (m) => m.replace(/[^\n]/g, '');
export function stripComments(text) {
  let out = String(text)
    .replace(/\/\*[\s\S]*?\*\//g, keepNewlines)
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  let prev;
  do { prev = out; out = out.replace(/<!--[\s\S]*?(?:-->|$)/g, keepNewlines); } while (out !== prev);
  return out;
}

/** 1つのファイルの中で、ログイン中かをブラウザだけのもので決めている行番号。 */
export function webOnlyAuthLines(text) {
  const out = [];
  const lines = stripComments(text).split('\n');
  lines.forEach((l, i) => {
    const a = l.search(AUTH_ASSIGN_RE);
    if (a === -1) return;
    if (l.slice(a).search(WEB_ONLY_RE) !== -1) { out.push(i + 1); return; }
    // useState の初期値（const [isAuthenticated, setIsAuthenticated] = useState(false)）は枝を見ない
    if (/\buseState\s*\(/.test(l)) return;
    for (let k = i - 1; k >= Math.max(0, i - BRANCH_LOOKBACK); k--) {
      if (WEB_BRANCH_RE.test(lines[k].trim())) { out.push(i + 1); return; }
      if (/^\s*\}/.test(lines[k])) break;
    }
  });
  return out;
}

export function hookSplitLines(text) {
  const out = [];
  stripComments(text).split('\n').forEach((l, i) => { if (HOOK_SPLIT_RE.test(l)) out.push(i + 1); });
  return out;
}

/** アプリの殻があるか（Capacitor・Expo のネイティブ・TWA・同梱型の ios-app/android-app）。 */
export function detectAppShells(files, deps = {}) {
  const has = (re) => files.some((f) => re.test(f));
  const shells = [];
  // ★prebuild 型の Expo は ios/・android/・eas.json がリポに無い（doin-challenge.com で見落とした、2026-12-23）。依存でも見る。
  if (deps.expo && deps['react-native'] && !has(/(?:^|\/)eas\.json$/)) shells.push('expo');
  if (deps['@capacitor/core'] && !has(/(?:^|\/)capacitor\.config\.(?:ts|js|json)$/)) shells.push('capacitor');
  if (has(/(?:^|\/)capacitor\.config\.(?:ts|js|json)$/)) shells.push('capacitor');
  if (!shells.includes('expo') && (has(/(?:^|\/)eas\.json$/) || (has(/^(?:ios|android)\/.+/) && has(/(?:^|\/)app\.(?:json|config\.(?:ts|js))$/)))) shells.push('expo');
  if (has(/(?:^|\/)twa-manifest\.json$/)) shells.push('twa');
  if (has(/^(?:ios-app|android-app)\//)) shells.push('bundled');
  return shells;
}

export function checkAuthParity({ files = [], sources = [], tests = [], deps = {} } = {}) {
  const name = 'Web とアプリの両立（ログインの確かめ方を殻で変えない）';
  const guideline = 'docs/ai-rules/26_WEB_APP_PARITY.md';
  const shells = detectAppShells(files, deps);
  if (shells.length === 0) return { status: 'skip', name, guideline, detail: 'アプリの殻（Capacitor・Expo・TWA）が無い Web だけのリポ' };

  const canon = sources.filter((s) => CANONICAL_MARK.test(s.text)).map((s) => s.path);
  const bad = [];
  const split = [];
  for (const s of sources) {
    if (!UI_PATH_RE.test(s.path) || SERVER_ONLY_RE.test(s.path) || CANONICAL_MARK.test(s.text)) continue;
    const a = webOnlyAuthLines(s.text);
    const h = hookSplitLines(s.text);
    // Web 用とアプリ用のフックを選び分けているファイルの Web 用の判定は、アプリでは呼ばれない → 壊れてはいないので warn（まとめる対象）
    if (h.length) split.push(`${s.path}:${[...h, ...a].sort((x, y) => x - y).join(',')}`);
    else if (a.length) bad.push(`${s.path}:${a.join(',')}`);
  }
  const list = (xs) => xs.slice(0, 8).join(' / ') + (xs.length > 8 ? ` ほか ${xs.length - 8} か所` : '');
  const fix = canon.length
    ? `決まった部品（${canon[0]}）の resolveAuthState（サーバーの「自分は誰？」）で決める`
    : 'templates/auth-state/auth-state.mjs を1か所にコピーして（`auth-state: canonical` の印を残す）サーバーに聞いて決める';
  if (bad.length) {
    return { status: 'fail', name, guideline, detail: `アプリ（${shells.join('・')}）があるのに、ログイン中かを Web にしか無いもので決めている: ${list(bad)}。${fix}` };
  }
  if (split.length) {
    return { status: 'warn', name, guideline, detail: `殻ごとに別のログイン判定を選んでいる: ${list(split)}。${fix}` };
  }
  if (canon.length === 0) {
    return { status: 'warn', name, guideline, detail: `アプリ（${shells.join('・')}）があるのに、ログインの決め方の部品が無い。${fix}` };
  }
  if (canon.length > 1) {
    return { status: 'warn', name, guideline, detail: `決まった部品が ${canon.length} つある（${canon.join('・')}）。1か所にまとめる` };
  }
  const base = canon[0].split('/').pop().replace(/\.[^.]+$/, '');
  if (!tests.some((t) => t.text.includes(base))) {
    return { status: 'warn', name, guideline, detail: `決まった部品 ${canon[0]} の試験が無い（401 で signed-out・通信の失敗で unknown を見る）` };
  }
  return { status: 'ok', name, guideline, detail: `アプリ（${shells.join('・')}）も Web も ${canon[0]} でログインを決めている` };
}

// ---- ファイル集め（★各リポに2ファイルだけ写せば動くよう、ほかの検査に頼らない） ----
const SRC_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.vue', '.svelte', '.html']);
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.next', '.nuxt', '.vercel', '.wrangler', '.turbo', '.cache', 'dist', 'build', 'out', 'coverage',
  'Pods', 'DerivedData', '.gradle', 'docs', '_docs', '.claude', '.agent', 'templates', 'store-assets', 'www',
]);
const TEST_DIRS = new Set(['test', 'tests', '__tests__', 'e2e']);
const isTestName = (n) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(n);
// 殻の見分けに使う名前（中身は読まない）。ios/・android/ は1段目だけ見る。
const SHELL_FILE_RE = /^(?:capacitor\.config\.(?:ts|js|json)|eas\.json|twa-manifest\.json|app\.json|app\.config\.(?:ts|js))$/;

/** { files, sources, tests, deps }。files は殻の見分け用の相対パス、sources/tests は { path, text }、deps は直下の package.json の依存。 */
export function collectSources(root, { maxBytes = 1_500_000 } = {}) {
  const files = [];
  const sources = [];
  const tests = [];
  for (const top of ['ios', 'android', 'ios-app', 'android-app']) {
    try { if (fs.statSync(path.join(root, top)).isDirectory()) files.push(`${top}/.dir`); } catch { /* 無い */ }
  }
  const walk = (dir, inTest) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.') && !['ios', 'android'].includes(rel)) walk(full, inTest || TEST_DIRS.has(e.name));
        continue;
      }
      if (SHELL_FILE_RE.test(e.name)) files.push(rel);
      if (!SRC_EXT.has(path.extname(e.name).toLowerCase())) continue;
      let text;
      try {
        const buf = fs.readFileSync(full);
        if (buf.length > maxBytes) continue;
        text = buf.toString('utf8');
      } catch { continue; }
      (inTest || isTestName(e.name) ? tests : sources).push({ path: rel, text });
    }
  };
  walk(root, false);
  let deps = {};
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    deps = { ...(pkg.devDependencies || {}), ...(pkg.dependencies || {}) };
  } catch { /* package.json が無い・読めない */ }
  return { files, sources, tests, deps };
}
