#!/usr/bin/env node
/**
 * check-behavior-kept.mjs — ★触った機能の「動き」を、直す前と後で同じ入力で動かして比べる（配布用）。
 *
 * ───────────────────────────────────────────────────────────────────────────
 * ■ なぜ要るか（2026-12-07 りんく「元から動いていたものを壊すというるーるもやぶっている」）
 *
 *   壊れ止め（check-unrequested-removal・check-features-alive）は「消したか」と「入口の文字が残っているか」
 *   しか見ていなかった。中身を書き換えて壊したものは「テストの仕事」と文章に書いただけで、止める物が無かった。
 *   実例: 返信サジェストの #647〜#653（2026-11-30、6時間で7件）は、どれも検査が緑のまま、
 *   統合チャットと会話一覧が全サービスで壊れ、#656 で丸ごと戻した。テストは「書いた人が思いついた所」しか見ない。
 *   ⟹ 機能ごとに「同じ入力で動かして、見えたものを JSON で出す」写し取り（probe）を features.json に置き、
 *     PR が触った機能だけ、直す前（分かれ目）と後で**同じ probe** を走らせて出力を比べる。
 *     違ったら赤。わざと変えたなら PR 本文かコミットに `変えてよい: 機能名（理由）` を書く（消してよい: と同じ形）。
 *   #646→#653 の木で試作の probe を走らせると、一覧の行の顔（画像→頭文字）と LINE の「要返信」が変わったのが出た。
 *
 * ■ features.json の形（足すところだけ）
 *   {
 *     "behaviorSetup": "npm ci --ignore-scripts",          // 任意。後の木で1回だけ走らせる準備（probe は後の木から走る）
 *     "behaviorSetupBase": "npm run build",                 // 任意。前の木にも準備が要るときだけ
 *     "features": [{
 *       "name": "会話一覧",
 *       "anchors": [...],
 *       "behavior": {
 *         "run": "node test/probes/chat-list-probe.mjs \"$BEHAVIOR_ROOT\"",  // 標準出力に見えたものを出す。決まった入力・時刻なし
 *         "covers": ["chat/**", "sw/**"],                  // このファイルを触った PR だけ走らせる
 *         "timeoutSec": 600                                  // 任意
 *       }
 *     }]
 *   }
 *   ★probe は「後」の木のものを使い、$BEHAVIOR_ROOT に「前」の木を渡して走らせる（前の木に probe が無くても比べられる）。
 *   ★新しく足した機能は behavior か smoke（ページの確かめ）か `"noBehavior": "理由"` のどれかが要る（無いと赤）。
 *
 * ■ 判定
 *   - 後で probe が失敗（終了コード≠0）→ 赤「動かなくなった」
 *   - 前は動き、後と出力が違い、宣言が無い → 赤（違いの行を出す）。後を2回走らせて揺れたら赤（probe を決まった形にする）
 *   - 前で probe が失敗（前の木には合わない等）→ 比べられない旨を出して、後が動けば緑
 *   - --all（週1）: 全部の behavior を後の木だけで走らせ、失敗があれば赤
 *
 * ■ この検査が判定しないこと
 *   probe が見ていない所は見ない（probe の出力に入れた物だけを比べる）。covers に入っていないファイルの変更では走らない。
 *
 * ■ 使い方
 *   node check-behavior-kept.mjs . --base origin/main --declare-env PR_BODY   # PR
 *   node check-behavior-kept.mjs . --all                                      # 週1
 *   node check-behavior-kept.mjs --selftest
 *
 * ■ 終了コード: 0 = 合格・対象なし / 1 = 壊れた・宣言の無い変化・揺れ / 2 = ★測れなかった
 * ───────────────────────────────────────────────────────────────────────────
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveBase } from './check-unrequested-removal.mjs';

export const EXIT = Object.freeze({ PASS: 0, FAIL: 1, INCONCLUSIVE: 2 });
export const CHANGE_RE = /^\s*[-*>]?\s*(変えてよい|動きを変えた|behavior-change)\s*[:：]\s*(.+)$/gim;

const TAG = '[check-behavior-kept]';

export function parseChangeDeclarations(text) {
  const out = [];
  CHANGE_RE.lastIndex = 0;
  let m;
  while ((m = CHANGE_RE.exec(String(text || ''))) !== null) out.push(m[2].trim());
  return out;
}

/** "chat/**" "sw/*.js" "manifest.json" を正規表現に。 */
export function globToRe(glob) {
  let re = '';
  const g = String(glob).replace(/^\.\//, '');
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') { re += '.*'; i++; if (g[i + 1] === '/') i++; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export function touchedFeatures(features, changedFiles) {
  const out = [];
  for (const f of features || []) {
    const b = f && f.behavior;
    if (!b || !b.run) continue;
    const res = (b.covers || []).map(globToRe);
    const hit = changedFiles.filter((p) => res.some((r) => r.test(p)));
    if (hit.length) out.push({ feature: f, hit });
  }
  return out;
}

/** 新しく足した機能に、動きか本番の確かめか「無い理由」があるか。 */
export function newFeaturesWithoutCheck(baseRegistry, headRegistry) {
  const before = new Set(((baseRegistry && baseRegistry.features) || []).map((f) => f && f.name));
  return ((headRegistry && headRegistry.features) || [])
    .filter((f) => f && !before.has(f.name))
    .filter((f) => !(f.behavior && f.behavior.run) && !(Array.isArray(f.smoke) && f.smoke.length) && !String(f.noBehavior || '').trim())
    .map((f) => f.name);
}

/** 出力を比べられる形に（JSON ならキーを並べ直す）。 */
export function normalize(stdout) {
  const t = String(stdout || '').replace(/\r\n/g, '\n').trim();
  try {
    const sort = (v) => Array.isArray(v) ? v.map(sort) : v && typeof v === 'object'
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : v;
    return JSON.stringify(sort(JSON.parse(t)), null, 1);
  } catch { return t; }
}

export function lineDiff(a, b, max = 20) {
  const A = a.split('\n'); const B = b.split('\n');
  const setA = new Set(A); const setB = new Set(B);
  const out = [];
  for (const l of A) if (!setB.has(l)) out.push(`  前: ${l.trim()}`);
  for (const l of B) if (!setA.has(l)) out.push(`  後: ${l.trim()}`);
  return out.length > max ? [...out.slice(0, max), `  …ほか ${out.length - max} 行`] : out;
}

/**
 * 判定だけ（走らせ方は runner に任せる＝selftest で差し替える）。
 * @param {{touched:{feature:any,hit:string[]}[], declarations:string[], runner:(feature:any, tree:'head'|'base')=>{code:number,out:string}}} o
 */
export function judge(o) {
  const problems = []; const notes = [];
  for (const { feature, hit } of o.touched) {
    const name = feature.name;
    const head = o.runner(feature, 'head');
    if (head.code !== 0) { problems.push(`「${name}」が動かなくなった（probe が終了コード ${head.code}。触ったファイル: ${hit.slice(0, 3).join(', ')}）\n${head.out.split('\n').slice(-8).map((l) => '    ' + l).join('\n')}`); continue; }
    const base = o.runner(feature, 'base');
    if (base.code !== 0) { notes.push(`「${name}」は直す前の木で probe が走らなかった（比べられない。後は動いた）`); continue; }
    const a = normalize(base.out); const b = normalize(head.out);
    if (a === b) { notes.push(`「${name}」は直す前と同じ動き`); continue; }
    const again = normalize(o.runner(feature, 'head').out);
    if (again !== b) { problems.push(`「${name}」の probe が同じ木で2回とも違う出力を出した（揺れる probe では比べられない。時刻・乱数・順番を固定する）`); continue; }
    const declared = o.declarations.some((d) => d.includes(name));
    if (declared) { notes.push(`「${name}」は動きが変わった（宣言あり）`); continue; }
    problems.push(`「${name}」の動きが直す前と変わった（宣言なし）:\n${lineDiff(a, b).join('\n')}`);
  }
  return { exit: problems.length ? EXIT.FAIL : EXIT.PASS, problems, notes };
}

// ── 実際に走らせる ─────────────────────────────────────────────────────────

function git(root, args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

// features.json の run は POSIX 流に "$BEHAVIOR_ROOT" と書く。Windows の shell:true は cmd.exe で $ を展開しないので、
// 渡す変数だけ cmd.exe の %NAME% に書き換える（値は環境変数のまま渡し、コマンド文字列へは埋め込まない）。
export function shellCommand(cmd, env, platform = process.platform) {
  if (platform !== 'win32') return cmd;
  return Object.keys(env).reduce((c, k) => c.replace(new RegExp('\\$(?:\\{' + k + '\\}|' + k + '(?![A-Za-z0-9_]))', 'g'), '%' + k + '%'), cmd);
}

function sh(cmd, cwd, env, timeoutSec) {
  const r = spawnSync(shellCommand(cmd, env), { cwd, env: { ...process.env, ...env }, shell: true, encoding: 'utf8', timeout: timeoutSec * 1000, maxBuffer: 64 * 1024 * 1024 });
  const code = r.status == null ? 124 : r.status;
  return { code, out: String(r.stdout || ''), err: String(r.stderr || '') + (r.error ? String(r.error.message) : '') };
}

function readRegistry(text) { try { return JSON.parse(text); } catch { return null; } }

export function run(o) {
  const root = resolve(o.root || '.');
  const p = join(root, 'features.json');
  if (!existsSync(p)) return { exit: EXIT.PASS, text: `${TAG} features.json が無いので対象外です(skip)。` };
  const head = readRegistry(readFileSync(p, 'utf8'));
  if (!head) return { exit: EXIT.INCONCLUSIVE, text: `${TAG} 🟡 測れませんでした: features.json が読めない` };
  // probe は後の木から走るので、準備（依存の取得など）は後の木だけ。前の木にもビルド等が要るときだけ behaviorSetupBase を書く。
  const setups = { head: head.behaviorSetup, base: head.behaviorSetupBase };
  const prepared = new Set();
  const trees = { head: root, base: null };
  const runner = (feature, which) => {
    const tree = trees[which];
    const setup = setups[which];
    if (setup && !prepared.has(which)) {
      const s = sh(setup, tree, {}, 900);
      prepared.add(which);
      if (s.code !== 0) return { code: s.code, out: `準備（behaviorSetup）が失敗:\n${(s.err || s.out).slice(-1500)}` };
    }
    const r = sh(feature.behavior.run, root, { BEHAVIOR_ROOT: tree }, Number(feature.behavior.timeoutSec) || 600);
    return { code: r.code, out: r.code === 0 ? r.out : (r.out + '\n' + r.err).slice(-3000) };
  };

  if (o.all) {
    const list = (head.features || []).filter((f) => f && f.behavior && f.behavior.run);
    if (!list.length) return { exit: EXIT.PASS, text: `${TAG} 動きの確かめ（behavior）が1件も無いので対象外です(skip)。` };
    const bad = [];
    for (const f of list) { const r = runner(f, 'head'); if (r.code !== 0) bad.push(`「${f.name}」が動かない（終了コード ${r.code}）\n${r.out.split('\n').slice(-6).map((l) => '    ' + l).join('\n')}`); }
    return bad.length
      ? { exit: EXIT.FAIL, text: `${TAG} ❌ 動かない機能があります:\n${bad.join('\n')}` }
      : { exit: EXIT.PASS, text: `${TAG} ✅ 動きの確かめ ${list.length} 件が全部動きました` };
  }

  let base; let changed; let declText = String(o.message || '');
  try {
    base = resolveBase(root, o.base);
    changed = git(root, ['diff', '--name-only', '-M', `${base}...HEAD`]).split('\n').map((s) => s.trim()).filter(Boolean);
    declText += '\n' + git(root, ['log', '--format=%B', `${base}..HEAD`]);
  } catch (e) {
    return { exit: EXIT.INCONCLUSIVE, text: `${TAG} 🟡 測れませんでした（git の差分が取れない: ${String(e.message).split('\n')[0]}）` };
  }
  if (o.declareEnv && process.env[o.declareEnv]) declText += '\n' + process.env[o.declareEnv];

  const problems = [];
  let baseRegistry = null;
  try { baseRegistry = readRegistry(git(root, ['show', `${base}:features.json`])); } catch { /* 前は一覧が無い */ }
  const lacking = newFeaturesWithoutCheck(baseRegistry || { features: [] }, head);
  for (const n of lacking) problems.push(`新しい機能「${n}」に動きの確かめが無い（behavior か smoke を足す。どちらも作れないなら "noBehavior": "理由"）`);

  const touched = touchedFeatures(head.features, changed);
  let result = { exit: EXIT.PASS, problems: [], notes: [] };
  if (touched.length) {
    const wt = mkdtempSync(join(tmpdir(), 'behavior-base-'));
    try {
      git(root, ['worktree', 'add', '--detach', wt, base]);
      trees.base = wt;
      result = judge({ touched, declarations: parseChangeDeclarations(declText), runner });
    } catch (e) {
      return { exit: EXIT.INCONCLUSIVE, text: `${TAG} 🟡 測れませんでした（直す前の木を作れない: ${String(e.message).split('\n')[0]}）` };
    } finally {
      try { git(root, ['worktree', 'remove', '--force', wt]); } catch { rmSync(wt, { recursive: true, force: true }); }
    }
  }
  problems.push(...result.problems);
  const lines = [];
  if (problems.length) {
    lines.push(`${TAG} ❌ 元から動いていたものが変わった・確かめが無い（${problems.length} 件）:`);
    for (const pr of problems) lines.push(`  - ${pr}`);
    lines.push('  ★わざと変えたなら PR 本文に「変えてよい: 機能名（理由）」。そうでなければ直す前の動きに戻す。正本: web-ios-android docs/ai-rules/11_NO_REGRESSION.md §2.5');
  } else {
    lines.push(`${TAG} ✅ ${touched.length ? `触った機能 ${touched.length} 件の動きを前後で比べました` : '触ったファイルに動きの確かめ（behavior）の付いた機能はありません'}`);
  }
  for (const n of result.notes) lines.push(`  · ${n}`);
  return { exit: problems.length ? EXIT.FAIL : EXIT.PASS, text: lines.join('\n') };
}

// ── selftest（★毒→赤。本物の git の木で前後を作って走らせる） ─────────────────

export function runSelftest() {
  const cases = [];
  const repo = mkdtempSync(join(tmpdir(), 'behavior-selftest-'));
  const g = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (rel, text) => { mkdirSync(dirname(join(repo, rel)), { recursive: true }); writeFileSync(join(repo, rel), text); };
  const registry = (extra = []) => JSON.stringify({ features: [
    { name: '会話一覧', behavior: { run: 'node probe.mjs "$BEHAVIOR_ROOT"', covers: ['app/**'] } },
    { name: '規約ページ', smoke: [{ path: '/terms', contains: '規約' }] },
    ...extra,
  ] });
  const probe = "import {readFileSync} from 'node:fs';const r=process.argv[2];const v=readFileSync(r+'/app/list.txt','utf8').trim();if(v==='CRASH')process.exit(3);console.log(JSON.stringify({rows:v.split(','),n:v.split(',').length}));";
  const reset = () => {
    rmSync(repo, { recursive: true, force: true }); mkdirSync(repo, { recursive: true });
    g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
    write('probe.mjs', probe); write('app/list.txt', 'a,b,c'); write('docs/x.md', 'x'); write('features.json', registry());
    g('add', '-A'); g('commit', '-qm', 'base'); g('checkout', '-qb', 'pr');
  };
  const commit = (files, msg = 'change') => { for (const [k, v] of Object.entries(files)) write(k, v); g('add', '-A'); g('commit', '-qm', msg); };
  const check = (name, expect, files, msg, envBody) => {
    reset(); commit(files, msg);
    if (envBody != null) process.env.SELFTEST_PR_BODY = envBody; else delete process.env.SELFTEST_PR_BODY;
    const r = run({ root: repo, base: 'main', declareEnv: 'SELFTEST_PR_BODY' });
    cases.push({ name, ok: r.exit === expect, got: r.exit, text: r.text });
  };
  try {
    check('触った機能の出力が変わり宣言なし → 赤', EXIT.FAIL, { 'app/list.txt': 'a,b' });
    check('★動かなくなった（probe が失敗）→ 赤', EXIT.FAIL, { 'app/list.txt': 'CRASH' }, 'x', '変えてよい: 会話一覧（理由）');
    check('宣言（PR 本文）があれば変化は緑', EXIT.PASS, { 'app/list.txt': 'a,b' }, 'x', '変えてよい: 会話一覧（行を1つ減らす仕様変更）');
    check('宣言（コミットメッセージ）でも緑', EXIT.PASS, { 'app/list.txt': 'a,b' }, 'fix\n\n変えてよい: 会話一覧（理由）');
    check('別の機能名の宣言では通らない', EXIT.FAIL, { 'app/list.txt': 'a,b' }, 'x', '変えてよい: 設定画面（理由）');
    check('出力が同じなら緑', EXIT.PASS, { 'app/list.txt': 'a,b,c\n' });
    check('covers の外だけ触ったら走らせない（緑）', EXIT.PASS, { 'docs/x.md': 'y' });
    check('★新しい機能に確かめが無ければ赤', EXIT.FAIL, { 'features.json': registry([{ name: '新機能', anchors: [] }]) });
    check('新しい機能に noBehavior の理由があれば緑', EXIT.PASS, { 'features.json': registry([{ name: '新機能', noBehavior: '外部 API だけで画面が無い' }]) });
    // 揺れる probe
    reset(); commit({ 'probe.mjs': "console.log(JSON.stringify({t:Math.random()}))", 'app/list.txt': 'z' });
    const r = run({ root: repo, base: 'main' });
    cases.push({ name: '★揺れる probe は赤', ok: r.exit === EXIT.FAIL && /2回とも違う/.test(r.text), got: r.exit, text: r.text });
    // 週1
    reset(); commit({ 'app/list.txt': 'CRASH' });
    const w = run({ root: repo, all: true });
    cases.push({ name: '★週1（--all）で動かない機能は赤', ok: w.exit === EXIT.FAIL, got: w.exit, text: w.text });
    cases.push({ name: 'glob: chat/** は chat/a/b.js に当たり chatx/a.js に当たらない', ok: globToRe('chat/**').test('chat/a/b.js') && !globToRe('chat/**').test('chatx/a.js') && globToRe('sw/*.js').test('sw/a.js') && !globToRe('sw/*.js').test('sw/x/a.js') });
  } finally {
    delete process.env.SELFTEST_PR_BODY;
    rmSync(repo, { recursive: true, force: true });
  }
  const failed = cases.filter((c) => !c.ok);
  if (failed.length) {
    console.error(`${TAG} ❌ selftest 失敗 ${failed.length}/${cases.length}`);
    for (const f of failed) console.error(`  - ${f.name}（終了コード ${f.got}）\n${String(f.text || '').split('\n').map((l) => '      ' + l).join('\n')}`);
    process.exit(EXIT.FAIL);
  }
  console.log(`${TAG} ✅ selftest 合格（${cases.length}件: 動きが変わったら赤・壊れたら赤・宣言で緑・揺れたら赤・新機能に確かめが無ければ赤）`);
  process.exit(EXIT.PASS);
}

const isMain = Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const argv = process.argv.slice(2);
  if (argv.includes('--selftest')) runSelftest();
  const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const valueFlags = new Set(['--base', '--message', '--declare-env']);
  const positional = argv.filter((a, i) => !a.startsWith('--') && !valueFlags.has(argv[i - 1]));
  const r = run({ root: positional[0] || '.', base: opt('--base'), message: opt('--message'), declareEnv: opt('--declare-env'), all: argv.includes('--all') });
  (r.exit === EXIT.PASS ? console.log : console.error)(r.text);
  process.exit(r.exit);
}
