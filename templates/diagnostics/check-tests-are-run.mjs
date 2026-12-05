#!/usr/bin/env node
// check-tests-are-run.mjs — テストらしきファイル(*.test.mjs 等)が、CI で走る vitest の対象か、理由つきの「vitest 以外で走る」一覧のどちらかに入っているかを見る。
//
// なぜ要るか(2026-12-05・Issue #309): このキットの vitest のテスト 72 ファイル・819 件が CI のどこでも走っておらず、
//   7 ファイルが壊れたまま誰も気づかなかった。「テスト付きで残す」と決めても、走らないテストはゴミになる。
//   check-gates-are-wired は check-*/verify-* の「検査」が呼ばれているかを見る。テストファイルは見ていない(役目が違うので別の検査)。
// 何を見るか(vitest を使うリポだけ。使わないリポは (skip)):
//   1. CI(.github/workflows/*.yml)のどこかが vitest を走らせているか(`vitest run` か、vitest を呼ぶ npm test)。
//   2. vitest.config.{mjs,js} の exclude に、既定(node_modules・.git)と NOT_RUN_BY_VITEST の宣言以外の除外が無いか(理由なしの除外を作らない)。
//   3. NOT_RUN_BY_VITEST の各行が、実在するファイル・空でない理由・本当に走る代わり(runBy)を持っているか。
//      runBy 'npm run <名前>' は、その script がファイルを指し、CI から呼ばれていること
//      (workflow が直接呼ぶ、または :selftest で終わり workflow が npm run verify を呼びキットの verify-all.mjs が :selftest を全部拾う)。
//      runBy '配布先' は、配布先のリポに写して走る雛形。
//   ⟹ 1〜3 が通れば、git が追うテストらしきファイルは全部「CI の vitest」か「宣言した代わり」で走る。
// 判定しないこと: テストの中身が正しいか・CI のその段が push/PR で起動するか・vitest.config.ts(読めないので 2)・workspace/projects 構成。
//
// 使い方:
//   node check-tests-are-run.mjs [リポのルート]   (既定: cwd)
//   node check-tests-are-run.mjs --selftest
// 終了コード: 0 = 合格 / 1 = 走っていないテストがある / 2 = 測れなかった(git が使えない・設定が読めない・include を既定から変えている)

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** vitest 5 の既定(vitest/dist/chunks/defaults の defaultInclude / defaultExclude)。 */
export const DEFAULT_INCLUDE = ['**/*.{test,spec}.?(c|m)[jt]s?(x)'];
export const DEFAULT_EXCLUDE = ['**/node_modules/**', '**/.git/**'];
/** 既定の include と同じ形をファイル名で判定する。 */
export const TEST_FILE_RE = /(^|\/)[^/]+\.(test|spec)\.(c|m)?[jt]sx?$/;
const READABLE_CONFIGS = ['vitest.config.mjs', 'vitest.config.js'];
const UNREADABLE_CONFIGS = ['vitest.config.ts', 'vitest.config.mts', 'vitest.config.cts', 'vitest.config.cjs'];

const sameList = (a, b) => Array.isArray(a) && a.length === b.length && a.every((x, i) => x === b[i]);

/** package.json がこのリポで vitest を使っていると言っているか。 */
export function usesVitest(pkg, hasConfig) {
  if (hasConfig) return true;
  const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
  if ('vitest' in deps) return true;
  return Object.values(pkg?.scripts ?? {}).some((c) => /\bvitest\b/.test(String(c)));
}

/** workflow の本文の中で、vitest が走るか。 */
export function ciRunsVitest(workflowsText, pkg) {
  if (/\bvitest\b[^\n]*\brun\b/.test(workflowsText)) return true;
  const testScript = String(pkg?.scripts?.test ?? '');
  return /\bvitest\b/.test(testScript) && /\b(npm|pnpm|yarn)\s+(run\s+)?test\b/.test(workflowsText);
}

/** runBy の 'npm run <名前>' が CI から呼ばれるか。 */
export function scriptReachedByCi(name, workflowsText, verifyAllSrc) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`\\b(npm|pnpm|yarn)\\s+(run\\s+)?${esc}(?![\\w:-])`).test(workflowsText)) return true;
  return name.endsWith(':selftest')
    && /\bnpm\s+run\s+verify(?![\w:-])/.test(workflowsText)
    && /endsWith\(\s*['"]:selftest['"]\s*\)/.test(verifyAllSrc ?? '');
}

/**
 * 判定の本体(純関数)。
 * @param {{ files: string[], pkg: any, config: any, configName: string|null, unreadableConfig: string|null,
 *           workflowsText: string, verifyAllSrc: string }} p
 * @returns {{ status: 'skip'|'pass'|'fail'|'unmeasured', problems: string[], tests: number, declared: number }}
 */
export function judge(p) {
  const problems = [];
  const tests = p.files.filter((f) => TEST_FILE_RE.test(f) && !/(^|\/)(node_modules|\.git)\//.test(f));
  if (!usesVitest(p.pkg, Boolean(p.configName || p.unreadableConfig))) {
    return { status: 'skip', problems: ['vitest を使っていない'], tests: tests.length, declared: 0 };
  }
  if (p.unreadableConfig) {
    return { status: 'unmeasured', problems: [`${p.unreadableConfig} は読めない(.mjs/.js にすると測れる)`], tests: tests.length, declared: 0 };
  }
  const test = p.config?.test ?? {};
  if (test.include !== undefined && !sameList(test.include, DEFAULT_INCLUDE)) {
    return { status: 'unmeasured', problems: [`include が既定(${DEFAULT_INCLUDE[0]})と違う。この検査はその形しか判定できない`], tests: tests.length, declared: 0 };
  }
  if (test.workspace !== undefined || test.projects !== undefined) {
    return { status: 'unmeasured', problems: ['workspace/projects 構成は判定できない'], tests: tests.length, declared: 0 };
  }
  const declared = Array.isArray(p.config?.NOT_RUN_BY_VITEST) ? p.config.NOT_RUN_BY_VITEST : [];
  const declaredFiles = new Set(declared.map((d) => d?.file));
  const fileSet = new Set(p.files);

  // 1. CI が vitest を走らせているか
  if (tests.length > 0 && !ciRunsVitest(p.workflowsText, p.pkg)) {
    problems.push('CI(.github/workflows)のどこも vitest を走らせていない(`npm test` か `npx vitest run` の段を足す)');
  }
  // 2. 宣言の無い除外
  const exclude = test.exclude === undefined ? DEFAULT_EXCLUDE : test.exclude;
  if (!Array.isArray(exclude)) {
    problems.push('exclude が配列でない');
  } else {
    for (const e of DEFAULT_EXCLUDE) if (!exclude.includes(e)) problems.push(`exclude から既定の ${e} が消えている(node_modules の中まで走る)`);
    for (const e of exclude) {
      if (!DEFAULT_EXCLUDE.includes(e) && !declaredFiles.has(e)) problems.push(`理由の宣言が無い除外: ${e}(NOT_RUN_BY_VITEST に file・runBy・why を書く)`);
    }
    for (const f of declaredFiles) if (!exclude.includes(f)) problems.push(`宣言したのに exclude に入っていない(vitest でも走って二重になる/形が合わず赤): ${f}`);
  }
  // 3. 宣言の中身
  for (const d of declared) {
    const f = d?.file;
    if (typeof f !== 'string' || f === '') { problems.push('NOT_RUN_BY_VITEST に file の無い行がある'); continue; }
    if (!fileSet.has(f)) problems.push(`宣言したファイルが無い(古い宣言): ${f}`);
    if (typeof d.why !== 'string' || d.why.trim() === '') problems.push(`理由(why)が空: ${f}`);
    const runBy = String(d.runBy ?? '');
    const m = /^npm run (\S+)$/.exec(runBy);
    if (runBy === '配布先') continue;
    if (!m) { problems.push(`runBy が 'npm run <名前>' でも '配布先' でもない: ${f}`); continue; }
    const cmd = p.pkg?.scripts?.[m[1]];
    if (typeof cmd !== 'string') problems.push(`runBy の script が package.json に無い: ${m[1]}(${f})`);
    else if (!cmd.includes(f)) problems.push(`runBy の script がそのファイルを走らせていない: ${m[1]}(${f})`);
    else if (!scriptReachedByCi(m[1], p.workflowsText, p.verifyAllSrc)) problems.push(`runBy の script が CI から呼ばれていない: ${m[1]}(${f})`);
  }
  return { status: problems.length ? 'fail' : 'pass', problems, tests: tests.length, declared: declared.length };
}

/** リポから判定の材料を集める(I/O)。 */
export async function collect(root) {
  const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\n').filter(Boolean);
  const pkgPath = join(root, 'package.json');
  const pkg = existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, 'utf8')) : {};
  const configName = READABLE_CONFIGS.find((n) => existsSync(join(root, n))) ?? null;
  const unreadableConfig = configName ? null : (UNREADABLE_CONFIGS.find((n) => existsSync(join(root, n))) ?? null);
  let config = null;
  if (configName) {
    // ?t= を付けて毎回読み直す(同じ URL の import は使い回されるため)。
    const mod = await import(`${pathToFileURL(join(root, configName)).href}?t=${Date.now()}-${Math.random()}`);
    config = { ...(mod.default ?? {}), NOT_RUN_BY_VITEST: mod.NOT_RUN_BY_VITEST };
  }
  const wfDir = join(root, '.github', 'workflows');
  const workflowsText = existsSync(wfDir)
    ? readdirSync(wfDir).filter((n) => /\.ya?ml$/.test(n)).map((n) => readFileSync(join(wfDir, n), 'utf8')).join('\n')
    : '';
  const va = join(root, 'scripts', 'verify-all.mjs');
  const verifyAllSrc = existsSync(va) ? readFileSync(va, 'utf8') : '';
  return { files, pkg, config, configName, unreadableConfig, workflowsText, verifyAllSrc };
}

async function selftest() {
  const base = {
    files: ['a.test.mjs', 'lib/b.test.ts', 'node_modules/x/c.test.js', 'tpl/d.test.mjs'],
    pkg: { scripts: { test: 'npx --yes vitest@5 run', verify: 'node scripts/verify-all.mjs', 'd:selftest': 'node --test tpl/d.test.mjs' } },
    config: {
      test: { include: DEFAULT_INCLUDE, exclude: [...DEFAULT_EXCLUDE, 'tpl/d.test.mjs'] },
      NOT_RUN_BY_VITEST: [{ file: 'tpl/d.test.mjs', runBy: 'npm run d:selftest', why: 'node:test' }],
    },
    configName: 'vitest.config.mjs',
    unreadableConfig: null,
    workflowsText: 'run: npm test\nrun: npm run verify\n',
    verifyAllSrc: ".filter((k) => k.endsWith(':selftest'))",
  };
  const clone = () => JSON.parse(JSON.stringify(base));
  const cases = [
    ['正しい形は緑', () => judge(base).status === 'pass'],
    ['node_modules の中はテストに数えない', () => judge(base).tests === 3],
    ['★CI が vitest を走らせていない(Issue #309 そのもの)は赤', () => { const c = clone(); c.workflowsText = 'run: npm run verify\n'; return judge(c).status === 'fail'; }],
    ['npm test でも test script が vitest でなければ赤', () => { const c = clone(); c.pkg.scripts.test = 'jest'; return judge(c).status === 'fail'; }],
    ['npx vitest run を直接呼ぶ workflow は緑', () => { const c = clone(); c.workflowsText = 'run: npx --yes vitest@5 run\nrun: npm run verify\n'; return judge(c).status === 'pass'; }],
    ['★理由の宣言が無い除外は赤', () => { const c = clone(); c.config.test.exclude.push('templates/**'); return judge(c).status === 'fail'; }],
    ['既定の node_modules 除外を消したら赤', () => { const c = clone(); c.config.test.exclude = ['tpl/d.test.mjs']; return judge(c).status === 'fail'; }],
    ['宣言したのに exclude に無いのは赤', () => { const c = clone(); c.config.test.exclude = [...DEFAULT_EXCLUDE]; return judge(c).status === 'fail'; }],
    ['古い宣言(ファイルが無い)は赤', () => { const c = clone(); c.files = c.files.filter((f) => f !== 'tpl/d.test.mjs'); return judge(c).status === 'fail'; }],
    ['理由が空は赤', () => { const c = clone(); c.config.NOT_RUN_BY_VITEST[0].why = ' '; return judge(c).status === 'fail'; }],
    ['runBy の script が無いのは赤', () => { const c = clone(); delete c.pkg.scripts['d:selftest']; return judge(c).status === 'fail'; }],
    ['runBy の script が別のファイルを走らせているのは赤', () => { const c = clone(); c.pkg.scripts['d:selftest'] = 'node --test other.mjs'; return judge(c).status === 'fail'; }],
    ['★runBy の script が CI から呼ばれないのは赤(verify が :selftest を拾わない)', () => { const c = clone(); c.verifyAllSrc = ''; return judge(c).status === 'fail'; }],
    [':selftest でない script でも workflow が直接呼べば緑', () => { const c = clone(); c.pkg.scripts.dt = c.pkg.scripts['d:selftest']; c.config.NOT_RUN_BY_VITEST[0].runBy = 'npm run dt'; c.workflowsText += 'run: npm run dt\n'; return judge(c).status === 'pass'; }],
    ['runBy の形が違うのは赤', () => { const c = clone(); c.config.NOT_RUN_BY_VITEST[0].runBy = 'たぶん手で'; return judge(c).status === 'fail'; }],
    ["runBy '配布先' は理由があれば緑", () => { const c = clone(); c.config.NOT_RUN_BY_VITEST[0].runBy = '配布先'; return judge(c).status === 'pass'; }],
    ['include を変えたら測れない(2)', () => { const c = clone(); c.config.test.include = ['src/**/*.test.ts']; return judge(c).status === 'unmeasured'; }],
    ['vitest.config.ts は測れない(2)', () => { const c = clone(); c.config = null; c.configName = null; c.unreadableConfig = 'vitest.config.ts'; return judge(c).status === 'unmeasured'; }],
    ['vitest を使わないリポは skip', () => judge({ ...clone(), pkg: { scripts: { test: 'jest' } }, config: null, configName: null }).status === 'skip'],
    ['設定が無くても vitest を使うなら既定で判定する(宣言なし・CI ありで緑)', () => { const c = clone(); c.config = null; c.configName = null; return judge(c).status === 'pass'; }],
  ];
  // 実物の読み込み(collect)も、一時リポで1回通す。
  const dir = mkdtempSync(join(tmpdir(), 'tests-are-run-'));
  try {
    mkdirSync(join(dir, '.github', 'workflows'), { recursive: true });
    mkdirSync(join(dir, 'scripts'));
    writeFileSync(join(dir, '.github', 'workflows', 'ci.yml'), base.workflowsText);
    writeFileSync(join(dir, 'scripts', 'verify-all.mjs'), base.verifyAllSrc);
    writeFileSync(join(dir, 'package.json'), JSON.stringify(base.pkg));
    writeFileSync(join(dir, 'a.test.mjs'), '');
    mkdirSync(join(dir, 'tpl'));
    writeFileSync(join(dir, 'tpl', 'd.test.mjs'), '');
    writeFileSync(join(dir, 'vitest.config.mjs'),
      `export const NOT_RUN_BY_VITEST = ${JSON.stringify(base.config.NOT_RUN_BY_VITEST)};\nexport default { test: ${JSON.stringify(base.config.test)} };\n`);
    execFileSync('git', ['init', '-q'], { cwd: dir });
    const got = await collect(dir);
    cases.push(['collect: 一時リポを読んで緑', () => judge(got).status === 'pass']);
    writeFileSync(join(dir, 'vitest.config.mjs'), `export default { test: { exclude: ${JSON.stringify([...DEFAULT_EXCLUDE, 'tpl/**'])} } };\n`);
    const got2 = await collect(dir);
    cases.push(['collect: 書き換えた設定を読み直し、宣言なしの除外を赤にする(import の使い回しで古い設定を見ない)', () => judge(got2).status === 'fail']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const bad = cases.filter(([, ok]) => { try { return !ok(); } catch { return true; } });
  for (const [name] of bad) console.error(`  ✗ ${name}`);
  if (bad.length) { console.error(`[check-tests-are-run] ★selftest 失敗 ${bad.length}/${cases.length}`); process.exit(1); }
  console.log(`[check-tests-are-run] selftest OK(${cases.length}件・毒を入れると赤になる)`);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  if (process.argv.includes('--selftest')) {
    await selftest();
  } else {
    const root = resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : process.cwd());
    let input;
    try {
      input = await collect(root);
    } catch (e) {
      console.error(`[check-tests-are-run] ★測れませんでした: ${e.message.split('\n')[0]}`);
      process.exit(2);
    }
    const r = judge(input);
    if (r.status === 'skip') {
      console.log(`[check-tests-are-run] vitest を使っていない(対象外) (skip)`);
    } else if (r.status === 'unmeasured') {
      console.error(`[check-tests-are-run] ★測れませんでした: ${r.problems.join(' / ')}`);
      process.exit(2);
    } else if (r.status === 'fail') {
      console.error('[check-tests-are-run] 🔴 走っていない(走らなくなる)テストがあります:');
      for (const p of r.problems) console.error(`  - ${p}`);
      console.error('  → 直し方: vitest で走らせないテストは vitest.config.mjs の NOT_RUN_BY_VITEST に file・runBy・why を書き、runBy の script を CI から呼ぶ。');
      process.exit(1);
    } else {
      console.log(`[check-tests-are-run] OK: テストらしきファイル ${r.tests} 本(vitest 以外で走る宣言 ${r.declared} 本)・CI が vitest を走らせている`);
    }
  }
}
