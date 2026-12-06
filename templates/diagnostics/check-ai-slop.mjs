#!/usr/bin/env node
/**
 * check-ai-slop.mjs — ★AIスロップ（パッと見は整っているが、定番・冗長・古い書き方の AI 出力）を差分で止める（配布用）。
 *
 * ───────────────────────────────────────────────────────────────────────────
 * ■ なぜ要るか（2026-12-06 りんく「全体設計としてこれにならないようにして」）
 *
 *   clockmaker（池田泰延）「AIで失敗しがちなHTMLコーディング」（2026-12-05、speakerdeck 261205-ai-slop）が、
 *   AI の出力に繰り返し出る型を並べた: 紫のグラデーション・角丸＋片側だけの線・絵文字の乱発・ポエム調の見出し・
 *   「〜を、〜。」構文・同じ文の繰り返し・rgba() のカンマ書き・古いメディアクエリ・0.31s のような細かすぎる数値・
 *   自作モーダル・要らない aria-*・主要ブラウザが対応済みの機能の分岐。
 *   このキットは LP・SEO ページ・ストア文言・SNS 文を AI に量産させるので、文章（frontend-design スキル）で
 *   「避けて」と書くだけでは、書く瞬間に読まれない（no-regression と同じ教訓）。
 *   ⟹ 差分の**足した行だけ**を見て、型に当たる行を赤にする。昔からある行は見ない（触った所から直る）。
 *
 * ■ 何を見るか（ルールID は宣言に使う。正本: docs/ai-rules/21_NO_AI_SLOP.md）
 *   見た目   D1 紫〜藍のグラデーション / D2 角丸＋片側だけの太線（カードの定番装飾） / D3 画面の文言の絵文字の乱発 /
 *            D4 広すぎる字間（letter-spacing ≥ 0.15em）
 *   文章     W1 「〜を、〜。」構文の連発 / W2 ポエム調の決まり文句 / W3 同じ文の繰り返し / W4 水増しの言い回し
 *   CSS      C1 rgba()/hsla() のカンマ書き / C2 min-width・max-width のメディアクエリ / C3 細かすぎる数値（0.31s・scale(1.078)）
 *   HTML     H1 div に role="dialog" の自作モーダル / H2 要らない ARIA（role の二重・nav 1つに aria-label・aria-hidden="false"）
 *   JS       J1 主要ブラウザが対応済みの機能の有無分岐（ResizeObserver・IntersectionObserver・fetch・Promise・
 *            animation-timeline・WebGPURenderer の手動フォールバック）
 *
 *   文章のルール（W）は人が読む所だけに当てる: 画面のファイル（html/jsx/tsx/vue/svelte/astro）と、
 *   store-assets・content・posts・sns・site・public・lp・copy の下の md/txt/json。AI どうしの設計書・規則文書は見ない。
 *
 * ■ 通し方（わざとそうしているなら）
 *   ・その行に `slop-ok: 理由` を書く（CSS/JS のコメント・HTML コメントの中）。
 *   ・または PR 本文かコミットメッセージに1行ずつ: `スロップ許可: C2（理由: 既存の部品と揃えるため）`
 *     ID ごとに書く。全部をまとめて通す書き方は用意していない（抜け道になる）。
 *
 * ■ ★この検査が判定しないこと（過信を防ぐ）
 *   ・中身が薄いか・役に立つかは測れない。測れるのは「型」だけ。型を避けても別の定番に変わるだけのことがある
 *     （スライドの指摘どおり）。方向を決めるのは frontend-design / anything-frontend-art-direction スキルの仕事。
 *   ・キーボードとスクリーンリーダーで本当に使えるかは見ない（それは Playwright の a11y 検査の仕事）。
 *   ・昔からある行は見ない。足した行だけ。
 *
 * ■ 使い方
 *   node check-ai-slop.mjs [対象ディレクトリ]                 # 既定ブランチとの差分（なければ直前のコミット）
 *   node check-ai-slop.mjs . --base origin/main --declare-env PR_BODY   # CI
 *   node check-ai-slop.mjs --stdin --as post.txt < 下書き.txt  # SNS 文・ストア文言など、まだファイルでない文を見る
 *   node check-ai-slop.mjs --selftest
 *
 * ■ 終了コード
 *   0 = 当たり無し、または全部宣言あり / 1 = 宣言の無い当たりがある / 2 = ★測れなかった（緑ではない）
 * ───────────────────────────────────────────────────────────────────────────
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseUnifiedDiff, resolveBase } from './check-unrequested-removal.mjs';

export const EXIT = Object.freeze({ PASS: 0, FAIL: 1, INCONCLUSIVE: 2 });

const UI_EXT = new Set(['.html', '.htm', '.jsx', '.tsx', '.vue', '.svelte', '.astro', '.php']);
const STYLE_EXT = new Set(['.css', '.scss', '.sass', '.less', '.pcss']);
const SCRIPT_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.jsx', '.tsx', '.vue', '.svelte', '.astro']);
const COPY_EXT = new Set(['.md', '.mdx', '.txt', '.json']);
const COPY_DIR_RE = /(^|\/)(store-assets|content|posts?|sns|site|public|lp|copy|fastlane\/metadata)\//i;
const SKIP_PATH_RE = /(^|\/)(node_modules|dist|build|\.next|\.expo|coverage|vendor|\.vercel|\.turbo|out|prerendered|\.claude)\/|\.min\.(js|css)$|(\.|_)(test|spec)\.[cm]?[jt]sx?$|(^|\/)(__tests__|tests?|e2e|fixtures?)\//;
/** この検査自身と規則文書は、型を「例」として書くので見ない。 */
const SELF_RE = /(^|\/)(check-ai-slop\.mjs|21_NO_AI_SLOP\.md)$/;

export const DECLARE_RE = /^\s*[-*>]?\s*(スロップ許可|slop-ok)\s*[:：]\s*([A-Z]\d)\b/gim;
const INLINE_OK_RE = /slop-ok\s*[:：]/i;

/** ポエム調の決まり文句（W2）。スライドの指摘＋このキットの LP で実際に出たもの。 */
export const POEM_PHRASES = [
  'その先へ', 'の、その先', 'のかたち', 'に寄り添う', 'に寄り添い', '紡ぐ', '紡ぎ', '彩る', '解き放', '未来を創', '想いをカタチ',
  '心に響く', '魔法のよう', '革命的', 'シームレスな', '次世代の', 'あなたらしい', '新しい当たり前', '新たな地平', '無限の可能性',
  'ワンランク上', '圧倒的な', '唯一無二',
];
/** 水増しの言い回し（W4）。中身を足さずに文を長くする定型。 */
export const PADDING_PHRASES = ['することができます', 'することが可能です', 'と言えるでしょう', 'いかがでしたか', 'ではないでしょうか', 'と言っても過言ではありません', '重要なポイントです'];

// ── 色（D1） ────────────────────────────────────────────────────────────

function hexToRgb(h) {
  let s = h.replace('#', '');
  if (s.length === 3 || s.length === 4) s = s.slice(0, 3).split('').map((c) => c + c).join('');
  if (s.length !== 6 && s.length !== 8) return null;
  return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16));
}
function hsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b); const min = Math.min(r, g, b); const l = (max + min) / 2; const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h;
  if (max === r) h = ((g - b) / d) % 6; else if (max === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s, l };
}
/** 紫〜藍（色相 245〜300°、彩度 0.35 以上）か。 */
export function isPurple(color) {
  const c = String(color).trim().toLowerCase();
  if (/^(purple|violet|indigo|blueviolet|mediumpurple|darkviolet|rebeccapurple|slateblue|mediumslateblue)$/.test(c)) return true;
  let rgb = null;
  if (c.startsWith('#')) rgb = hexToRgb(c);
  else {
    const m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(c);
    if (m) rgb = [m[1], m[2], m[3]].map(Number);
    const hm = /^hsla?\(\s*([\d.]+)(?:deg)?[\s,]+([\d.]+)%/.exec(c);
    if (hm) { const h = Number(hm[1]); const s = Number(hm[2]) / 100; return h >= 245 && h <= 300 && s >= 0.35; }
  }
  if (!rgb) return false;
  const { h, s, l } = hsl(rgb);
  return h >= 245 && h <= 300 && s >= 0.35 && l > 0.15 && l < 0.9;
}
const COLOR_TOKEN_RE = /#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)|\b(?:purple|violet|indigo|blueviolet|mediumpurple|darkviolet|rebeccapurple|slateblue|mediumslateblue)\b/gi;
const TW_PURPLE_RE = /\b(?:from|via|to)-(?:purple|violet|indigo|fuchsia)-\d{2,3}\b/;

// ── 1行ずつ・まとめての判定 ──────────────────────────────────────────────

const LINE_RULES = [
  {
    id: 'D1', on: ['ui', 'style'], msg: '紫〜藍のグラデーション（AI の定番の色）',
    test: (l) => {
      if (/gradient\s*\(/i.test(l)) return (l.match(COLOR_TOKEN_RE) || []).some(isPurple);
      return /\bbg-gradient-to-|\bbg-linear-/.test(l) && TW_PURPLE_RE.test(l);
    },
  },
  {
    id: 'D2', on: ['ui'], msg: '角丸＋片側だけの太線（カードの定番装飾）',
    test: (l) => /\bborder-[lrtbse]-(?:[2-8])\b/.test(l) && /\brounded(?:-\w+)?\b/.test(l),
  },
  { id: 'D4', on: ['ui', 'style'], msg: '字間が広すぎる（letter-spacing ≥ 0.15em。和文は詰めすぎより広げすぎが AI の癖）',
    test: (l) => { const m = /letter-spacing\s*:\s*([\d.]+)em/i.exec(l); return Boolean(m && Number(m[1]) >= 0.15); } },
  { id: 'C1', on: ['ui', 'style'], msg: 'rgba()/hsla() のカンマ書き → rgb(0 0 0 / 50%) の空白区切りで書ける',
    test: (l) => /\b(?:rgba|hsla)\(\s*[\d.]+%?\s*,/.test(l) },
  { id: 'C2', on: ['ui', 'style'], msg: 'min-width/max-width のメディアクエリ → 範囲の書き方 (width <= 600px) で境目の隙間をなくす',
    test: (l) => /@media[^{]*\(\s*(?:min|max)-(?:width|height)\s*:/.test(l) },
  { id: 'C3', on: ['ui', 'style'], msg: '細かすぎる数値（0.31s・scale(1.078) など）→ 意味のある丸い値に',
    test: (l) => {
      if (/cubic-bezier|matrix|path\(|d=|viewBox|points=/.test(l)) return false;
      // 0.15s・0.25s のような5刻みは意味のある値。0.31s・0.37s・0.125s のような半端だけを拾う。
      if (/(?:transition|animation)[\w-]*\s*:[^;]*(?<![\d.])\d*\.(?:\d[1-46-9]|\d{3,})m?s\b/i.test(l)) return true;
      return /\b(?:scale|rotate|opacity)[XYZ3d]*\s*[:(]\s*-?\d*\.\d{3,}/i.test(l);
    } },
  { id: 'H1', on: ['ui'], msg: 'div に role="dialog" の自作モーダル → <dialog> と command/commandfor で JS なしに開閉できる',
    test: (l) => /<div\b[^>]*\brole\s*=\s*["']dialog["']/i.test(l) },
  { id: 'H2', on: ['ui'], msg: '要らない ARIA（標準の要素と同じ role・aria-hidden="false"）→ 二重読み上げのもと',
    test: (l) => /<(nav)\b[^>]*role\s*=\s*["']navigation|<(main)\b[^>]*role\s*=\s*["']main|<(button)\b[^>]*role\s*=\s*["']button|<(header)\b[^>]*role\s*=\s*["']banner|<(footer)\b[^>]*role\s*=\s*["']contentinfo|<(a)\b[^>]*\shref[^>]*role\s*=\s*["']link|aria-hidden\s*=\s*["']false/i.test(l) },
  { id: 'J1', on: ['script'], msg: '主要ブラウザが対応済みの機能の有無分岐 → 分岐ごと要らない',
    test: (l) => /['"](?:ResizeObserver|IntersectionObserver|MutationObserver|fetch|Promise|requestAnimationFrame|matchMedia)['"]\s+in\s+(?:window|globalThis|self)\b/.test(l)
      || /typeof\s+(?:window\.)?(?:ResizeObserver|IntersectionObserver|MutationObserver|fetch|Promise|requestAnimationFrame)\s*[!=]==?\s*['"]undefined['"]/.test(l)
      || /CSS\.supports\(\s*['"]animation-timeline/.test(l)
      || /\bsupportsScrollTimeline\b/.test(l)
      || (/\bWebGLRenderer\b/.test(l) && /navigator\.gpu|WebGPU/.test(l)) },
  { id: 'W2', on: ['copy'], msg: 'ポエム調の決まり文句 → 何が・誰に・どう効くかを具体的に',
    test: (l) => POEM_PHRASES.some((p) => l.includes(p)) },
  { id: 'W4', on: ['copy'], msg: '水増しの言い回し（することができます・と言えるでしょう 等）→ 短く言い切る',
    test: (l) => PADDING_PHRASES.some((p) => l.includes(p)) },
];

const EMOJI_RE = /\p{Emoji_Presentation}/gu;
const WO_COMMA_RE = /を、[^。！？\n]{1,40}[。！？]/g;

/** ファイルの種類（1ファイルが複数に当たる）。 */
export function kindsOf(path) {
  const p = path.replace(/\\/g, '/');
  const ext = extname(p).toLowerCase();
  const k = new Set();
  if (UI_EXT.has(ext)) { k.add('ui'); k.add('copy'); }
  if (STYLE_EXT.has(ext)) k.add('style');
  if (SCRIPT_EXT.has(ext)) k.add('script');
  if (COPY_EXT.has(ext) && COPY_DIR_RE.test(p)) k.add('copy');
  if (p === '<stdin>') k.add('copy');
  return k;
}

/** 文に分ける（W3 用）。20字未満は数えない（短い決まり文句の重複は普通）。 */
function sentences(text) {
  return String(text).replace(/<[^>]+>/g, ' ').split(/(?<=[。！？!?])|\n/).map((s) => s.replace(/\s+/g, ' ').trim())
    // 日本語の文だけ（コードの行・データの繰り返しは数えない）
    .filter((s) => s.length >= 20 && /[\u3040-\u30ff\u4e00-\u9fff]/.test(s) && !/[=;{}]|^["'`]?[\w-]+["'`]?\s*:/.test(s));
}

/**
 * 1ファイル分の足した行から当たりを拾う（宣言はまだ見ない）。
 * @param {{path:string, added:string[], fullText?:string}} f
 */
export function findInFile(f) {
  const kinds = kindsOf(f.path);
  if (f.stdin) kinds.add('copy');  // 渡された文は人が読む文として見る
  const hits = [];
  if (!kinds.size) return hits;
  f.added.forEach((line, i) => {
    if (INLINE_OK_RE.test(line)) return;
    for (const r of LINE_RULES) {
      if (r.on.some((k) => kinds.has(k)) && r.test(line)) hits.push({ id: r.id, path: f.path, line: i + 1, text: line.trim().slice(0, 120), msg: r.msg });
    }
  });
  const okLines = f.added.filter((l) => !INLINE_OK_RE.test(l));
  const body = okLines.join('\n');
  // D3: 画面の文言の絵文字。1ファイルで足した絵文字が3つ以上。
  if (kinds.has('ui')) {
    const n = (body.replace(/<!--[\s\S]*?-->|\/\/.*$/gm, '').match(EMOJI_RE) || []).length;
    if (n >= 3) hits.push({ id: 'D3', path: f.path, line: 0, text: `絵文字 ${n} 個`, msg: '画面の文言の絵文字の乱発 → 使わない（要るならアイコン部品で）' });
  }
  if (kinds.has('copy')) {
    // W1: 「〜を、〜。」が1ファイルで2回以上。
    const wo = body.match(WO_COMMA_RE) || [];
    if (wo.length >= 2) hits.push({ id: 'W1', path: f.path, line: 0, text: wo.slice(0, 2).join(' / ').slice(0, 120), msg: '「〜を、〜。」構文の連発 → 読点で間を作らず普通の語順で' });
    // W3: 同じ文が2回以上（json は項目ごとに同じ値を持つのが普通なので見ない）。
    const seen = new Map();
    if (extname(f.path).toLowerCase() !== '.json') for (const s of sentences(body)) seen.set(s, (seen.get(s) || 0) + 1);
    for (const [s, c] of seen) if (c >= 2) hits.push({ id: 'W3', path: f.path, line: 0, text: `${c}回: ${s.slice(0, 80)}`, msg: '同じ文の繰り返し → 1か所にまとめる' });
  }
  // H2 の続き: ファイル全体で <nav> が1つだけなのに aria-label を付けた。
  if (kinds.has('ui') && f.fullText) {
    const navs = f.fullText.match(/<nav\b/gi) || [];
    if (navs.length === 1 && okLines.some((l) => /<nav\b[^>]*aria-label/i.test(l))) {
      hits.push({ id: 'H2', path: f.path, line: 0, text: '<nav aria-label=…>（ページに nav は1つ）', msg: 'nav が1つなら aria-label は要らない（二重読み上げのもと）' });
    }
  }
  return hits;
}

/** 宣言の ID を集める。 */
export function parseDeclarations(text) {
  const ids = new Set();
  DECLARE_RE.lastIndex = 0;
  let m;
  while ((m = DECLARE_RE.exec(String(text || ''))) !== null) ids.add(m[2].toUpperCase());
  return ids;
}

export function judge(hits, declared) {
  const open = hits.filter((h) => !declared.has(h.id));
  const allowed = hits.filter((h) => declared.has(h.id));
  return { exit: open.length ? EXIT.FAIL : EXIT.PASS, open, allowed };
}

export function formatReport(r, scanned) {
  if (r.exit === EXIT.PASS) {
    return `[check-ai-slop] ✅ AIスロップの型は無し（見た ${scanned} ファイル${r.allowed.length ? `・宣言で通した ${r.allowed.length} 件` : ''}）`;
  }
  const lines = [`[check-ai-slop] ❌ AIスロップの型が ${r.open.length} 件（足した行だけを見ています）`];
  for (const h of r.open.slice(0, 60)) lines.push(`  ${h.id} ${h.path}${h.line ? `（足した ${h.line} 行目）` : ''}: ${h.msg}\n       ${h.text}`);
  if (r.open.length > 60) lines.push(`  …ほか ${r.open.length - 60} 件`);
  lines.push('  直すのが基本。わざとなら、その行に `slop-ok: 理由` か、PR 本文に `スロップ許可: <ID>（理由）` を1行ずつ。');
  lines.push('  正本: https://github.com/kimito-link/web-ios-android/blob/main/docs/ai-rules/21_NO_AI_SLOP.md');
  return lines.join('\n');
}

// ── git ───────────────────────────────────────────────────────────────────

function git(root, args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
}

export function run(o) {
  const root = o.root || '.';
  let files;
  let declText = String(o.message || '');
  if (o.stdinText !== undefined) {
    files = [{ path: o.as || '<stdin>', added: String(o.stdinText).split('\n'), stdin: true }];
  } else {
    let diff;
    try {
      if (o.staged) diff = git(root, ['diff', '--cached', '-M', '--unified=0', '--no-color']);
      else {
        const base = resolveBase(root, o.base);
        diff = git(root, ['diff', '-M', '--unified=0', '--no-color', `${base}...HEAD`]);
        declText += '\n' + git(root, ['log', '--format=%B', `${base}..HEAD`]);
      }
    } catch (e) {
      return { exit: EXIT.INCONCLUSIVE, text: `[check-ai-slop] 🟡 測れませんでした（git の差分が取れない: ${String(e.message).split('\n')[0]}）` };
    }
    files = parseUnifiedDiff(diff).filter((f) => f.status !== 'D' && !SKIP_PATH_RE.test(f.path) && !SELF_RE.test(f.path));
    for (const f of files) {
      const abs = join(root, f.path);
      if (existsSync(abs)) { try { f.fullText = readFileSync(abs, 'utf8'); } catch { /* 読めなくても行の判定はできる */ } }
    }
  }
  if (o.declareEnv && process.env[o.declareEnv]) declText += '\n' + process.env[o.declareEnv];
  const hits = files.flatMap(findInFile);
  const result = judge(hits, parseDeclarations(declText));
  return { exit: result.exit, text: formatReport(result, files.length), result };
}

// ── selftest（★毒→赤・良い書き方→緑） ───────────────────────────────────

export function runSelftest() {
  const F = (path, added, fullText) => findInFile({ path, added, fullText });
  const ids = (hits) => hits.map((h) => h.id);
  const cases = [
    ['D1 紫のグラデは赤', () => ids(F('a.css', ['background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);'])).includes('D1')],
    ['D1 Tailwind の紫グラデは赤', () => ids(F('a.tsx', ['<div className="bg-gradient-to-r from-purple-500 to-indigo-600">'])).includes('D1')],
    ['D1 青→緑のグラデは緑', () => !ids(F('a.css', ['background: linear-gradient(90deg, #0ea5e9, #22c55e);'])).includes('D1')],
    ['D2 角丸＋左だけ太線は赤', () => ids(F('a.html', ['<div class="rounded-xl border-l-4 border-blue-500 p-4">'])).includes('D2')],
    ['D3 画面に絵文字3つは赤', () => ids(F('a.html', ['<h2>🚀 速い</h2>', '<p>✨ 簡単</p>', '<p>🎉 無料</p>'])).includes('D3')],
    ['D3 ★や→は絵文字に数えない', () => !ids(F('a.html', ['<p>★ 速い → 簡単 ※ 無料 ★</p>'])).includes('D3')],
    ['D4 字間0.2emは赤', () => ids(F('a.css', ['  letter-spacing: 0.2em;'])).includes('D4')],
    ['C1 rgba のカンマ書きは赤', () => ids(F('a.css', ['color: rgba(0, 0, 0, 0.5);'])).includes('C1')],
    ['C1 rgb の空白区切りは緑', () => !ids(F('a.css', ['color: rgb(0 0 0 / 50%);'])).includes('C1')],
    ['C2 max-width のメディアクエリは赤', () => ids(F('a.css', ['@media (max-width: 600px) {'])).includes('C2')],
    ['C2 範囲の書き方は緑', () => !ids(F('a.css', ['@media (width <= 600px) {'])).includes('C2')],
    ['C3 0.31s は赤', () => ids(F('a.css', ['transition: transform 0.31s ease;'])).includes('C3')],
    ['C3 scale(1.078) は赤', () => ids(F('a.css', ['transform: scale(1.078);'])).includes('C3')],
    ['C3 0.15s（5刻み）は緑', () => !ids(F('a.css', ['transition: background 0.15s, color 0.25s;'])).includes('C3')],
    ['W3 コードの同じ行は数えない', () => !ids(F('a.html', ["window.removeEventListener('message', receiveMessage);", "window.removeEventListener('message', receiveMessage);"])).includes('W3')],
    ['C3 0.3s と cubic-bezier は緑', () => !ids(F('a.css', ['transition: all 0.3s cubic-bezier(0.25, 0.46, 0.45, 0.94);'])).includes('C3')],
    ['H1 div の自作モーダルは赤', () => ids(F('a.html', ['<div class="modal" role="dialog" aria-modal="true">'])).includes('H1')],
    ['H2 nav に role=navigation は赤', () => ids(F('a.html', ['<nav role="navigation">'])).includes('H2')],
    ['H2 nav 1つに aria-label は赤', () => ids(F('a.html', ['<nav aria-label="メイン">'], '<body><nav aria-label="メイン"></nav></body>')).includes('H2')],
    ['H2 nav 2つに aria-label は緑', () => !ids(F('a.html', ['<nav aria-label="メイン">'], '<nav aria-label="メイン"></nav><nav aria-label="パンくず"></nav>')).includes('H2')],
    ['J1 ResizeObserver の有無分岐は赤', () => ids(F('a.js', ["if ('ResizeObserver' in window) {"])).includes('J1')],
    ['J1 animation-timeline の分岐は赤', () => ids(F('a.ts', ["const ok = CSS.supports('animation-timeline: scroll()');"])).includes('J1')],
    ['W1 「〜を、〜。」2回は赤', () => ids(F('site/index.html', ['<p>毎日の記録を、もっと簡単に。</p>', '<p>あなたの声を、届けよう。</p>'])).includes('W1')],
    ['W2 ポエム調は赤', () => ids(F('store-assets/ja/description.txt', ['働き方の、その先へ。'])).includes('W2')],
    ['W3 同じ文の繰り返しは赤', () => ids(F('a.html', ['<p>ご予約はページ下のボタンからいつでも受け付けています。</p>', '<p>ご予約はページ下のボタンからいつでも受け付けています。</p>'])).includes('W3')],
    ['W4 水増しは赤', () => ids(F('<stdin>', ['この機能で記録を共有することができます。'])).includes('W4')],
    ['★設計書（docs/ の md）に文章ルールは当てない', () => F('docs/ai-rules/x.md', ['働き方の、その先へ。することができます。']).length === 0],
    ['★テスト・生成物は見ない（run が外す）', () => SKIP_PATH_RE.test('dist/app.css') && SKIP_PATH_RE.test('src/a.test.js')],
    ['行に slop-ok を書けば通る', () => F('a.css', ['@media (max-width: 600px) { /* slop-ok: 旧ブラウザ向け管理画面 */']).length === 0],
    ['宣言の ID だけ通る', () => {
      const hits = [...F('a.css', ['color: rgba(0, 0, 0, 0.5);']), ...F('a.css', ['@media (max-width: 600px) {'])];
      const r = judge(hits, parseDeclarations('スロップ許可: C1（理由: 既存の部品と揃える）'));
      return r.exit === EXIT.FAIL && r.open.length === 1 && r.open[0].id === 'C2';
    }],
    ['まとめて通す書き方は効かない', () => parseDeclarations('スロップ許可: 全部').size === 0],
  ];
  const failed = cases.filter(([, ok]) => { try { return !ok(); } catch { return true; } }).map(([n]) => n);
  if (failed.length) {
    console.error('[check-ai-slop] ★selftest 失敗（検知器が効いていません）:');
    for (const n of failed) console.error(`  - ${n}`);
    process.exit(EXIT.FAIL);
  }
  console.log(`[check-ai-slop] ✅ selftest 合格（${cases.length}件: スライドの型は赤 / 良い書き方・設計書・宣言は緑）`);
  process.exit(EXIT.PASS);
}

// ── 実行 ──────────────────────────────────────────────────────────────────

const isMain = Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const argv = process.argv.slice(2);
  if (argv.includes('--selftest')) runSelftest();
  const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const valueFlags = new Set(['--base', '--message', '--declare-env', '--as']);
  const positional = argv.filter((a, i) => !a.startsWith('--') && !valueFlags.has(argv[i - 1]));
  const r = run({
    root: positional[0] || '.',
    base: opt('--base'),
    staged: argv.includes('--staged'),
    message: opt('--message'),
    declareEnv: opt('--declare-env'),
    as: opt('--as'),
    stdinText: argv.includes('--stdin') ? readFileSync(0, 'utf8') : undefined,
  });
  (r.exit === EXIT.PASS ? console.log : console.error)(r.text);
  process.exit(r.exit);
}
