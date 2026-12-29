// 人の表示の検査（docs/ai-rules/25_PERSON_DISPLAY.md）。純関数。入力は collect() の sources / tests。
//
// 見ること:
//   P1 fail: X のプロフィールの URL（x.com/<名前>・twitter.com/<名前>・twitter://user）を、決まった部品の外で組んでいる。
//            ★2026-12-23 全アプリ点検: 4つの項目がそろい X へ直接飛ぶのは kimito.link の1か所だけで、ほかは
//              画面ごとに x.com と twitter.com を混ぜて組み、Android のアプリの中で X が開いて戻れない所もあった。
//   P2 fail: 部品の外で組んでいるのに、決まった部品（`person-link: canonical` の印のファイル）がリポに無い。
//   P3 warn: 決まった部品が2つ以上ある（1か所にまとめる）。
//   P4 warn: 決まった部品の試験が無い。
//   P5 warn: 人（@ID とフォロワー数）を出している画面があるのに、決まった部品が無い（押した先が決まっていない。Voice のトップの形）。
//   P6 fail: 人の札から X へ直接飛んでいる（部品の xProfileHref を、kimito.link のプロフィールページ以外の画面で使っている）。
//            ★2026-12-23 夕 りんく更新版「押すと、その人の kimito.link のプロフィールページを開く。X などへは、そのページから飛ぶ。
//              いきなり X へは飛ばさない」。プロフィールページの画面には `person-link: profile-page` の印を付ける。
//   P7 warn: 決まった部品が古い版（kimitoProfileHref が無い＝押した先が X のまま）。templates/person-chip/person-link.mjs で置き換える。
// ok: 部品が1つあり、外で URL を組んでいない。skip: X の人を出していない（部品も、外で組む所も無い）。
// 判定しないこと: 画面の札に4つ（アイコン・名前・@ID・フォロワー数）が全部出ているか。画面の数だけ違うので、
//   各アプリで Playwright／エミュレータで撮って AI が見る（personCard().missing を試験で使う）。

export const CANONICAL_MARK = /^\s*(?:\/\/|\*|\/\*|<!--)\s*person-link:\s*canonical\b/m;
export const PROFILE_PAGE_MARK = /(?:\/\/|\*|\/\*|<!--|\{\/\*)\s*person-link:\s*profile-page\b/;
const X_HREF_CALL_RE = /\bxProfileHref\s*\(/;

// x.com/<変数>・twitter.com/<変数>・twitter://user を組む形（共有・フォロー・ログインの URL は数えない）。
const PROFILE_BUILD_RES = [
  /(?:x|twitter)\.com\/\$\{[^}]*\}(?!\/status\/)/,     // `https://x.com/${name}`（`x.com/${name}/status/` は投稿の URL を見分ける形なので数えない）
  /(?:x|twitter)\.com\/['"`]\s*\+/,                  // 'https://x.com/' + name
  /(?:x|twitter)\.com\/["'`]\s*,\s*\w/,              // ['https://x.com/', name].join
  /twitter:\/\/user\?screen_name=/,
];
// プロフィールでない X の URL（intent・share など）。正規表現でなく文字で探す
// （CodeQL が「どこにでも当たる URL の正規表現」と見なすため。2026-12-23）。
const NOT_PROFILE_PATHS = ['intent', 'i/', 'share', 'home', 'search', 'hashtag', 'messages', 'compose', 'settings', 'login', 'oauth', 'tos', 'privacy'];
function isNotProfileLine(l) {
  for (const host of ['x.com/', 'twitter.com/']) {
    let at = l.indexOf(host);
    while (at !== -1) {
      const before = at > 0 ? l[at - 1] : '';
      const rest = l.slice(at + host.length);
      if (!/[\w.-]/.test(before) && NOT_PROFILE_PATHS.some((p) => rest.startsWith(p))) return true;
      at = l.indexOf(host, at + 1);
    }
  }
  return false;
}

const UI_PATH_RE = /\.(?:html?|astro|tsx|jsx|ts|js|mjs|vue|svelte)$/i;
const SERVER_ONLY_RE = /(?:^|\/)(?:server|api|scripts|migrations|workers?|diagnostics|hooks|instruments)\//;

// ★コメントを消しても改行は残す（行番号がずれると、指す場所が違う行になる）。
const keepNewlines = (m) => m.replace(/[^\n]/g, '');
function stripComments(text) {
  let out = String(text)
    .replace(/\/\*[\s\S]*?\*\//g, keepNewlines)
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  // HTML のコメントは入れ子・欠けた閉じでも残らないよう、変わらなくなるまで外す（CodeQL js/incomplete-multi-character-sanitization）。
  let prev;
  do { prev = out; out = out.replace(/<!--[\s\S]*?(?:-->|$)/g, keepNewlines); } while (out !== prev);
  return out;
}

/** 部品の xProfileHref を呼んでいる行番号（コメントは数えない）。 */
export function xHrefCalls(text) {
  const out = [];
  stripComments(text).split('\n').forEach((l, i) => { if (X_HREF_CALL_RE.test(l)) out.push(i + 1); });
  return out;
}

/** 1つのファイルの中で、外で X のプロフィールの URL を組んでいる行番号の一覧。 */
export function inlineProfileBuilds(text) {
  const lines = stripComments(text).split('\n');
  const out = [];
  lines.forEach((l, i) => {
    if (isNotProfileLine(l) && !/twitter:\/\/user/.test(l)) return;
    if (PROFILE_BUILD_RES.some((re) => re.test(l))) out.push(i + 1);
  });
  return out;
}

const HANDLE_RENDER_RE = /`@\$\{|['"]@['"]\s*\+|>@\{/;
const FOLLOWERS_RE = /followers_?count|followersCount|フォロワー/i;

/** @ID とフォロワー数の両方を出していそうな画面のファイル。 */
export function personLikeFiles(sources) {
  return sources
    .filter((s) => UI_PATH_RE.test(s.path) && !SERVER_ONLY_RE.test(s.path))
    .filter((s) => { const t = stripComments(s.text); return HANDLE_RENDER_RE.test(t) && FOLLOWERS_RE.test(t); })
    .map((s) => s.path);
}

export function checkPersonDisplay({ sources = [], tests = [] } = {}) {
  const name = '人の表示（押すと kimito.link のページ・X の URL は決まった部品で）';
  const guideline = 'docs/ai-rules/25_PERSON_DISPLAY.md';
  const canon = sources.filter((s) => CANONICAL_MARK.test(s.text)).map((s) => s.path);
  const inline = [];
  for (const s of sources) {
    if (!UI_PATH_RE.test(s.path) || SERVER_ONLY_RE.test(s.path)) continue;
    if (CANONICAL_MARK.test(s.text)) continue;
    const lines = inlineProfileBuilds(s.text);
    if (lines.length) inline.push(`${s.path}:${lines.join(',')}`);
  }
  if (canon.length === 0 && inline.length === 0) {
    const people = personLikeFiles(sources);
    if (people.length) {
      return { status: 'warn', name, guideline, detail: `人（@ID とフォロワー数）を出しているのに、押して X へ飛ぶ部品が無い: ${people.slice(0, 6).join(' / ')}。templates/person-chip/person-link.mjs を1か所にコピーして使う` };
    }
    return { status: 'skip', name, guideline, detail: 'X の人の表示が無い（部品も、X のプロフィールを組む所も無い）' };
  }
  if (inline.length) {
    const where = inline.slice(0, 8).join(' / ') + (inline.length > 8 ? ` ほか ${inline.length - 8} か所` : '');
    const fix = canon.length
      ? `決まった部品（${canon[0]}）の xProfileHref を使う`
      : 'templates/person-chip/person-link.mjs を1か所にコピーして（`person-link: canonical` の印を残す）そこを使う';
    return { status: 'fail', name, guideline, detail: `X のプロフィールの URL を部品の外で組んでいる: ${where}。${fix}` };
  }
  const direct = [];
  for (const s of sources) {
    if (!UI_PATH_RE.test(s.path) || SERVER_ONLY_RE.test(s.path)) continue;
    if (CANONICAL_MARK.test(s.text) || PROFILE_PAGE_MARK.test(s.text)) continue;
    const lines = xHrefCalls(s.text);
    if (lines.length) direct.push(`${s.path}:${lines.join(',')}`);
  }
  if (direct.length) {
    const where = direct.slice(0, 8).join(' / ') + (direct.length > 8 ? ` ほか ${direct.length - 8} か所` : '');
    return { status: 'fail', name, guideline, detail: `人の札から X へ直接飛んでいる: ${where}。札は personCard().href（kimito.link のページか、アプリの中のプロフィール）へ。X へは kimito.link のプロフィールページ（\`person-link: profile-page\` の印）からだけ飛ぶ` };
  }
  if (canon.length > 1) {
    return { status: 'warn', name, guideline, detail: `決まった部品が ${canon.length} つある（${canon.join('・')}）。1か所にまとめる` };
  }
  const canonText = (sources.find((x) => x.path === canon[0]) || {}).text || '';
  if (!/kimitoProfileHref/.test(canonText)) {
    return { status: 'warn', name, guideline, detail: `決まった部品 ${canon[0]} が古い版（kimitoProfileHref が無い）。templates/person-chip/person-link.mjs で置き換え、札の押した先を kimito.link のページにする` };
  }
  const base = canon[0].split('/').pop().replace(/\.[^.]+$/, '');
  const tested = tests.some((t) => t.text.includes(base));
  if (!tested) {
    return { status: 'warn', name, guideline, detail: `決まった部品 ${canon[0]} の試験が無い（personCard().missing で4つそろうかを見る）` };
  }
  return { status: 'ok', name, guideline, detail: `決まった部品 ${canon[0]} だけで X のリンクを組み、人の札は X へ直接飛んでいない` };
}

// ---- ファイル集め（★この検査は各リポに2ファイルだけ写せば動くよう、ほかの検査に頼らない） ----
import fs from 'node:fs';
import path from 'node:path';

const SRC_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.vue', '.svelte', '.html', '.kt', '.java', '.swift']);
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.next', '.nuxt', '.vercel', '.wrangler', '.turbo', '.cache', 'dist', 'build', 'out', 'coverage',
  'Pods', 'DerivedData', '.gradle', 'docs', '_docs', '.claude', '.agent', 'templates', 'store-assets', 'www',
]);
const TEST_DIRS = new Set(['test', 'tests', '__tests__', 'e2e']);
const isTestName = (n) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(n);

/** 画面のソースと試験を集める。{ sources, tests }（どちらも { path, text } の並び）。 */
export function collectSources(root, { maxBytes = 1_500_000 } = {}) {
  const sources = [];
  const tests = [];
  const walk = (dir, inTest) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(full, inTest || TEST_DIRS.has(e.name));
        continue;
      }
      if (!SRC_EXT.has(path.extname(e.name).toLowerCase())) continue;
      let text;
      try {
        // ★先に読んでから大きさを見る（調べた後に中身が変わる隙を作らない。CodeQL js/file-system-race）。
        const buf = fs.readFileSync(full);
        if (buf.length > maxBytes) continue;
        text = buf.toString('utf8');
      } catch { continue; }
      const rel = path.relative(root, full).split(path.sep).join('/');
      (inTest || isTestName(e.name) ? tests : sources).push({ path: rel, text });
    }
  };
  walk(root, false);
  return { sources, tests };
}
