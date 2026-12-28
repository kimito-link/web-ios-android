#!/usr/bin/env node
/**
 * check-shift-left.mjs — ★直した不具合に「先に見つける検査」を足し、その検査が直しを外すと本当に赤になるかを CI が自分で確かめる（配布用）。
 *
 * ───────────────────────────────────────────────────────────────────────────
 * ■ なぜ要るか（2026-12-28 りんく「これを直して、左へシフトしてください。私が気づく前に、何があればこれを検出できましたか？
 *   それを追加し、あなたの修正がなければ失敗することを見せてください。…チェックがチェックとして機能するのは、
 *   失敗するのを実際に確認したときだけです。全体設計に」）
 *   根本解決（27番）は「原因:」「再発防止:」を書かせるが、書いた再発防止が本当にその不具合を捕まえるかは誰も見ていなかった。
 *   足したテストが、直す前のコードでも緑のまま（＝何も見ていない）でも、PR は通ってしまう。
 *   ⟹ 直しの PR では、CI が「直した後で緑」と「直しだけを元に戻すと赤」の両方を実際に走らせて確かめる。
 *
 * ■ 対象（直しの PR）: PR 本文かコミットに `原因:` の行がある、またはコミットの件名が `fix:` / `fix(…):` で始まる。
 *   変わったファイルが文書・生成物だけなら見ない。
 *
 * ■ PR 本文（かコミット）に書くもの
 *   検出: <先に見つける検査のファイル>            … 本人が気づく前にこれがあれば見つかった、というテスト・検査（複数行可）
 *   検出コマンド: <走らせ方>                      … 任意。無ければファイルの種類から決める（*.test.* → vitest か node --test、*.py → pytest、他 → node）
 *   直す前は赤: <直しを外して走らせたときに見えた失敗>  … 自分で確かめた失敗の中身（例「expected 3, got 2」）
 *   どうしても検査が作れないときだけ: `検出不要: <理由>`（外のサービスだけの障害など）。
 *
 * ■ 赤にする条件
 *   S1 直しの PR なのに `検出:` も `検出不要:` も無い
 *   S2 `直す前は赤:` の行が無い
 *   S3 検出のファイルが PR の後の木に無い／コマンドが許した形でない（node・npx vitest|jest|playwright・npm test|run・python・pytest、
 *      引数は英数字と ./_-:=@,+ だけ・.. や絶対パスは不可。シェルを通さず走らせる）
 *   S4 PR の後の木で検出コマンドが赤（直した後は緑であること）
 *   S5 ★直しのファイル（変わったファイルからテスト・文書・生成物・検出のファイルを除いたもの）だけを直す前に戻すと、検出コマンドが緑のまま
 *      ＝その検査はこの不具合を見つけられない
 *   S6 直しのファイルが1つも無い（テストだけの PR に `原因:` を書いた）＝直しと検査は同じ PR に入れる
 *
 * ■ この検査が判定しないこと（過信を防ぐ）
 *   ・検査が「本人の気づいた症状」と同じものを見ているか（中身は AI が考える。機械は直しを外すと赤になるかだけを見る）。
 *   ・依存（package.json・lock）を変えた直し: 直す前に戻す木でも、後の木の node_modules を使う。
 *   ・直しを外したときの赤が「不具合のせい」か「別の理由（読み込み失敗など）」か。ログの最後を出すので人と AI が読む。
 *
 * ■ 使い方
 *   node check-shift-left.mjs [対象ディレクトリ] --base origin/main --declare-env PR_BODY   # CI（no-regression-all.mjs から）
 *   node check-shift-left.mjs . --base origin/main --body-file body.md                    # 手元で PR 本文を試す
 *   node check-shift-left.mjs --selftest
 *   終了コード: 0=合格・対象外 / 1=赤 / 2=測れない（git の差分が取れない・直す前の木を作れない）
 * ───────────────────────────────────────────────────────────────────────────
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const EXIT = Object.freeze({ PASS: 0, FAIL: 1, INCONCLUSIVE: 2 });
const TAG = '[check-shift-left]';

export const DOC_ONLY_RE = /\.(md|txt)$|(^|\/)(LICENSE|CHANGELOG)(\.\w+)?$/i;
export const GENERATED_RE = /(^|\/)(dist|build|\.next|\.vercel|out|prerendered|node_modules)\//;
export const TEST_LIKE_RE = /\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)(tests?|__tests__|e2e|fixtures?|__fixtures__|test-data)\/|(^|\/)test_[^/]*\.py$|_test\.(py|go)$/i;

const line = (key) => new RegExp(`^\\s*[-*>]?\\s*(?:${key})\\s*[:：]\\s*(.+)$`, 'gim');
export const CAUSE_LINE_RE = line('原因|Root cause');
export const DETECT_RE = line('検出|Detector');
export const DETECT_CMD_RE = line('検出コマンド|Detector command');
export const RED_BEFORE_RE = line('直す前は赤|Red without fix');
export const NO_DETECT_RE = line('検出不要|No detector');
// 依存の自動更新（renovate の fix(deps): …）は直しの PR に数えない
export const FIX_SUBJECT_RE = /^(fix|hotfix|bugfix)(\((?!deps\b)[^)]*\))?!?:/i;

function all(re, text) {
  const out = [];
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(String(text || ''))) !== null) out.push(m[1].trim());
  return out;
}

/** 行の値からパスだけを取り出す（「（理由）」や「 — 説明」を外す）。 */
export function pathOf(value) {
  return String(value).replace(/^[`'"]+/, '').split(/[`'"\s（(—]/)[0].trim();
}

const SAFE_TOKEN_RE = /^[A-Za-z0-9_./:=@,+-]+$/;
/**
 * 検出コマンドを、シェルを通さずに走らせられる引数の列にする。許さない形なら { error }。
 * @returns {{argv?:string[], error?:string}}
 */
export function parseCommand(cmd) {
  const argv = String(cmd).trim().split(/\s+/).filter(Boolean);
  if (!argv.length) return { error: '検出コマンドが空' };
  for (const t of argv) {
    if (!SAFE_TOKEN_RE.test(t)) return { error: `検出コマンドに使えない文字（「${t}」）。シェルを通さないので ; | & $ や引用符は使えない` };
    if (t.startsWith('/') || t.split('/').includes('..')) return { error: `検出コマンドにリポの外を指す引数（「${t}」）` };
  }
  const [head, ...rest] = argv;
  const ok = (
    head === 'node' ||
    head === 'python' || head === 'python3' || head === 'pytest' ||
    (head === 'npm' && (rest[0] === 'test' || rest[0] === 'run')) ||
    (head === 'npx' && /^(vitest|jest|playwright)(@[\w.-]+)?$/.test(rest[rest[0] === '--yes' ? 1 : 0] || ''))
  );
  if (!ok) return { error: `検出コマンドの頭は node / npx vitest|jest|playwright / npm test|run / python / pytest のどれか（「${head}」は不可）` };
  return { argv };
}

/** 検出のファイルから既定の走らせ方を決める。 */
export function defaultCommand(path, pkgText = '') {
  if (/\.py$/.test(path)) return /(^|\/)test_[^/]*\.py$|_test\.py$/.test(path) ? `python -m pytest ${path}` : `python ${path}`;
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(path)) {
    let pkg = {};
    try { pkg = JSON.parse(pkgText || '{}'); } catch { /* 読めなければ node --test */ }
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    const testScript = String((pkg.scripts || {}).test || '');
    const vitest = deps.vitest ? 'vitest' : (testScript.match(/vitest@[\w.-]+/) || [])[0];
    if (vitest) return `npx --yes ${vitest} run ${path}`;
    if (deps.jest) return `npx jest ${path}`;
    return `node --test ${path}`;
  }
  return `node ${path}`;
}

/**
 * 判定の前半（純関数）。本文と変わったファイルから、何を走らせるかを決める。
 * @param {{text:string, subjects:string[], changed:{status:string,path:string}[], exists:(p:string)=>boolean, pkgText?:string}} o
 */
export function planCheck(o) {
  const text = String(o.text || '');
  const isFix = all(CAUSE_LINE_RE, text).length > 0 || (o.subjects || []).some((s) => FIX_SUBJECT_RE.test(s));
  const code = (o.changed || []).filter((c) => !DOC_ONLY_RE.test(c.path) && !GENERATED_RE.test(c.path));
  if (!isFix) return { skip: '直しの PR ではない（「原因:」の行も fix: のコミットも無い）' };
  if (!code.length) return { skip: '変わったのは文書・生成物だけ' };
  const noDetect = all(NO_DETECT_RE, text).find((v) => v.replace(/\s/g, '').length >= 6);
  if (noDetect) return { skip: `検出不要: ${noDetect}` };
  const problems = [];
  const detectors = [...new Set(all(DETECT_RE, text).map(pathOf).filter(Boolean))];
  if (!detectors.length) problems.push('S1 直しの PR なのに「検出: <先に見つける検査のファイル>」が無い（本人が気づく前に何があれば見つかったか、を足して書く。どうしても作れないときだけ「検出不要: <理由>」）');
  if (!all(RED_BEFORE_RE, text).some((v) => v.replace(/\s/g, '').length >= 4)) problems.push('S2 「直す前は赤: <直しを外して走らせたときに見えた失敗>」が無い（自分で直しを外して赤になるのを見てから書く）');
  for (const d of detectors) if (!o.exists(d)) problems.push(`S3 検出のファイル「${d}」が PR の後の木に無い`);
  const cmdTexts = all(DETECT_CMD_RE, text);
  const commands = [];
  const sources = cmdTexts.length ? cmdTexts : detectors.map((d) => defaultCommand(d, o.pkgText));
  for (const c of sources) {
    const p = parseCommand(c);
    if (p.error) problems.push(`S3 ${p.error}`); else commands.push({ text: c, argv: p.argv });
  }
  const isDetector = (p) => detectors.includes(p);
  const fixFiles = code.filter((c) => !TEST_LIKE_RE.test(c.path) && !isDetector(c.path));
  if (detectors.length && !fixFiles.length) problems.push('S6 直しのファイルが1つも無い（変わったのはテスト・検査だけ）。直しと、それを見つける検査は同じ PR に入れる');
  return { problems, commands, fixFiles, detectors };
}

/** 判定の後半（純関数）。走らせた結果から赤を決める。 */
export function judgeRuns(commands, headRuns, baseRuns) {
  const problems = [];
  commands.forEach((c, i) => {
    const h = headRuns[i]; const b = baseRuns[i];
    if (h && h.code !== 0) problems.push(`S4 直した後の木で「${c.text}」が赤（終了コード ${h.code}）。直した後は緑であること\n${tail(h.out)}`);
    else if (b && b.code === 0) problems.push(`S5 ★直しを外しても「${c.text}」が緑のまま。この検査はこの不具合を見つけられない（直す前のコードで赤になる検査に書き直す）\n${tail(b.out)}`);
  });
  return problems;
}

function tail(s, n = 8) { return String(s || '').trim().split('\n').slice(-n).map((l) => '      ' + l).join('\n'); }

function git(root, args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

function resolveBase(root, base) {
  const cands = [base, 'origin/main', 'origin/master', 'main', 'master'].filter(Boolean);
  for (const b of cands) {
    try { return git(root, ['merge-base', b, 'HEAD']).trim(); } catch { /* 次へ */ }
  }
  throw new Error(`分かれ目が見つからない（${cands.join(' / ')}）`);
}

function exec(argv, cwd, timeoutSec = 600) {
  const r = spawnSync(argv[0], argv.slice(1), { cwd, encoding: 'utf8', timeout: timeoutSec * 1000, maxBuffer: 64 * 1024 * 1024, shell: process.platform === 'win32', env: { ...process.env, CI: process.env.CI || '1' } });
  return { code: r.status == null ? 124 : r.status, out: String(r.stdout || '') + String(r.stderr || '') + (r.error ? String(r.error.message) : '') };
}

/**
 * 依存を入れるコマンド。リポが使っているパッケージ管理（lock のファイル）に合わせる。
 * ★2026-12-28: pnpm のリポ（pnpm-lock.yaml）で npm install を走らせ、peer の食い違いで入らず「測れない」で赤になっていた
 *   （surechigai-romi.link#336・doin-challenge.com#533）。pnpm・yarn は package.json の packageManager の版を npx で呼ぶ。
 */
export function installCommand(root) {
  let pm = '';
  try {
    pm = String(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).packageManager || '');
  } catch {}
  const pinned = (name, fallback) => (pm.startsWith(`${name}@`) ? pm.split('+')[0] : `${name}@${fallback}`);
  if (existsSync(join(root, 'pnpm-lock.yaml'))) return ['npx', '--yes', pinned('pnpm', '9'), 'install', '--frozen-lockfile', '--ignore-scripts'];
  if (existsSync(join(root, 'yarn.lock'))) return ['npx', '--yes', pinned('yarn', '1'), 'install', '--frozen-lockfile', '--ignore-scripts'];
  if (existsSync(join(root, 'package-lock.json'))) return ['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'];
  return ['npm', 'install', '--ignore-scripts', '--no-audit', '--no-fund'];
}

/** 後の木に依存が無ければ入れる（node のコマンドがあり、lock があり、node_modules が無いとき）。 */
function prepare(root, commands) {
  const needsNode = commands.some((c) => ['npx', 'npm'].includes(c.argv[0]));
  if (!needsNode || existsSync(join(root, 'node_modules')) || !existsSync(join(root, 'package.json'))) return null;
  const argv = installCommand(root);
  const r = exec(argv, root, 900);
  return r.code === 0 ? null : `依存を入れられない（${argv.join(' ')}）\n${tail(r.out)}`;
}

export function run(o) {
  const root = resolve(o.root || '.');
  let base; let changed; let subjects; let text = String(o.body || '');
  try {
    base = resolveBase(root, o.base);
    changed = git(root, ['diff', '--name-status', '--no-renames', `${base}...HEAD`]).split('\n').filter(Boolean).map((l) => {
      const [status, ...rest] = l.split('\t');
      return { status: status[0], path: rest.join('\t') };
    });
    const log = git(root, ['log', '--format=%s%x00%B%x01', `${base}..HEAD`]);
    subjects = log.split('\x01').map((e) => e.split('\x00')[0].trim()).filter(Boolean);
    text += '\n' + log.replace(/[\x00\x01]/g, '\n');
  } catch (e) {
    return { exit: EXIT.INCONCLUSIVE, text: `${TAG} 🟡 測れませんでした（git の差分が取れない: ${String(e.message).split('\n')[0]}）` };
  }
  if (o.declareEnv && process.env[o.declareEnv]) text += '\n' + process.env[o.declareEnv];
  let pkgText = '';
  try { pkgText = readFileSync(join(root, 'package.json'), 'utf8'); } catch { /* 無い */ }
  const plan = planCheck({ text, subjects, changed, exists: (p) => existsSync(join(root, p)), pkgText });
  if (plan.skip) return { exit: EXIT.PASS, text: `${TAG} 対象外です(skip): ${plan.skip}` };
  const problems = [...plan.problems];
  let headRuns = []; let baseRuns = [];
  if (!problems.length) {
    const prep = prepare(root, plan.commands);
    if (prep) return { exit: EXIT.INCONCLUSIVE, text: `${TAG} 🟡 測れませんでした: ${prep}` };
    headRuns = plan.commands.map((c) => exec(c.argv, root));
    // 直す前の木: 後の木をそのまま写し、直しのファイルだけを分かれ目の中身に戻す（テスト・検出のファイルは後のまま）
    const wt = mkdtempSync(join(tmpdir(), 'shift-left-'));
    try {
      git(root, ['worktree', 'add', '--detach', wt, 'HEAD']);
      for (const f of plan.fixFiles) {
        if (f.status === 'A') rmSync(join(wt, f.path), { force: true });
        else git(wt, ['checkout', base, '--', f.path]);
      }
      if (existsSync(join(root, 'node_modules')) && !existsSync(join(wt, 'node_modules'))) symlinkSync(join(root, 'node_modules'), join(wt, 'node_modules'), 'junction');
      baseRuns = plan.commands.map((c) => exec(c.argv, wt));
    } catch (e) {
      return { exit: EXIT.INCONCLUSIVE, text: `${TAG} 🟡 測れませんでした（直しを外した木を作れない: ${String(e.message).split('\n')[0]}）` };
    } finally {
      try { git(root, ['worktree', 'remove', '--force', wt]); } catch { rmSync(wt, { recursive: true, force: true }); }
    }
    problems.push(...judgeRuns(plan.commands, headRuns, baseRuns));
  }
  const out = [];
  if (problems.length) {
    out.push(`${TAG} ❌ 直した不具合を先に見つける検査が無い・効いていない（${problems.length} 件）:`);
    for (const p of problems) out.push(`  - ${p}`);
    out.push('  ★書く形: 「検出: <検査のファイル>」「直す前は赤: <見えた失敗>」（任意「検出コマンド: …」）。正本: web-ios-android docs/ai-rules/30_SHIFT_LEFT.md');
  } else {
    out.push(`${TAG} ✅ 先に見つける検査が効いています（直しを外すと赤・直すと緑。直しのファイル ${plan.fixFiles.length} 件を戻して確かめた）`);
    plan.commands.forEach((c, i) => out.push(`  · ${c.text}: 直した後 終了コード ${headRuns[i].code} ／ 直しを外すと 終了コード ${baseRuns[i].code}\n${tail(baseRuns[i].out, 4)}`));
  }
  return { exit: problems.length ? EXIT.FAIL : EXIT.PASS, text: out.join('\n') };
}

// ── selftest（★毒→赤。本物の git の木で、効く検査・効かない検査の両方を走らせる） ──────────────

export function runSelftest() {
  const cases = [];
  const repo = mkdtempSync(join(tmpdir(), 'shift-left-selftest-'));
  const g = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (rel, t) => { mkdirSync(dirname(join(repo, rel)), { recursive: true }); writeFileSync(join(repo, rel), t); };
  const BUGGY = 'export const add = (a, b) => a - b;\n';
  const FIXED = 'export const add = (a, b) => a + b;\n';
  const GOOD_TEST = "import { test } from 'node:test';import assert from 'node:assert';import { add } from '../app/add.mjs';test('add', () => assert.equal(add(1, 2), 3));\n";
  const WEAK_TEST = "import { test } from 'node:test';import assert from 'node:assert';import { add } from '../app/add.mjs';test('add', () => assert.equal(typeof add, 'function'));\n";
  const BODY = '原因: 引き算になっていた\n再発防止: テストを足した\n検出: test/add.test.mjs\n直す前は赤: expected 3, actual -1\n';
  const reset = () => {
    rmSync(repo, { recursive: true, force: true }); mkdirSync(repo, { recursive: true });
    g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
    write('app/add.mjs', BUGGY); write('docs/a.md', 'a'); write('package.json', '{"type":"module"}');
    g('add', '-A'); g('commit', '-qm', 'base'); g('checkout', '-qb', 'pr');
  };
  const check = (name, expect, files, { body = '', msg = 'change', remove = [], re } = {}) => {
    reset();
    for (const [k, v] of Object.entries(files)) write(k, v);
    for (const r of remove) rmSync(join(repo, r), { force: true });
    g('add', '-A'); g('commit', '-qm', msg);
    const r = run({ root: repo, base: 'main', body });
    cases.push({ name, ok: r.exit === expect && (!re || re.test(r.text)), got: r.exit, text: r.text });
  };
  try {
    check('直し＋直す前に赤になる検査 → 緑', EXIT.PASS, { 'app/add.mjs': FIXED, 'test/add.test.mjs': GOOD_TEST }, { body: BODY });
    check('★直しを外しても緑の検査（何も見ていない）→ 赤 S5', EXIT.FAIL, { 'app/add.mjs': FIXED, 'test/add.test.mjs': WEAK_TEST }, { body: BODY, re: /S5/ });
    check('★直した後で検査が赤 → 赤 S4', EXIT.FAIL, { 'test/add.test.mjs': GOOD_TEST, 'app/other.mjs': 'export {};\n' }, { body: BODY, re: /S4/ });
    check('★「原因:」があるのに「検出:」が無い → 赤 S1', EXIT.FAIL, { 'app/add.mjs': FIXED }, { body: '原因: 引き算\n再発防止: 気をつける\n', re: /S1/ });
    check('★「直す前は赤:」が無い → 赤 S2', EXIT.FAIL, { 'app/add.mjs': FIXED, 'test/add.test.mjs': GOOD_TEST }, { body: '原因: x\n検出: test/add.test.mjs\n', re: /S2/ });
    check('★fix: のコミットだけでも対象（検出が無ければ赤）', EXIT.FAIL, { 'app/add.mjs': FIXED }, { msg: 'fix: 足し算', re: /S1/ });
    check('コミットメッセージに書いても読む → 緑', EXIT.PASS, { 'app/add.mjs': FIXED, 'test/add.test.mjs': GOOD_TEST }, { msg: `fix: 足し算\n\n${BODY}` });
    check('「検出不要: 理由」なら緑', EXIT.PASS, { 'app/add.mjs': FIXED }, { body: '原因: 外の API が落ちていた\n検出不要: 外のサービスだけの障害で手元の検査が成り立たない\n' });
    check('依存の自動更新（fix(deps): …）は直しの PR に数えない（緑）', EXIT.PASS, { 'app/add.mjs': FIXED }, { msg: 'fix(deps): update dependency x to v2' });
    check('直しの PR でない → 対象外（緑）', EXIT.PASS, { 'app/add.mjs': FIXED }, { body: '新しい機能を足した' });
    check('文書だけ → 対象外（緑）', EXIT.PASS, { 'docs/a.md': 'b' }, { body: '原因: 誤字' });
    check('★危ないコマンド（; やシェル）→ 赤 S3', EXIT.FAIL, { 'app/add.mjs': FIXED, 'test/add.test.mjs': GOOD_TEST }, { body: BODY + '検出コマンド: bash -c rm\n', re: /S3/ });
    check('★引用符・; の入ったコマンド → 赤 S3', EXIT.FAIL, { 'app/add.mjs': FIXED, 'test/add.test.mjs': GOOD_TEST }, { body: BODY + '検出コマンド: node --test test/add.test.mjs;rm\n', re: /S3/ });
    check('★検出のファイルが無い → 赤 S3', EXIT.FAIL, { 'app/add.mjs': FIXED }, { body: BODY, re: /S3/ });
    check('★テストだけで直しが無い → 赤 S6', EXIT.FAIL, { 'test/add.test.mjs': WEAK_TEST }, { body: BODY, re: /S6/ });
    check('検出コマンドを書けばそれで走らせる → 緑', EXIT.PASS, { 'app/add.mjs': FIXED, 'test/add.test.mjs': GOOD_TEST }, { body: BODY + '検出コマンド: node --test test/add.test.mjs\n' });
    // 直しが新しいファイル（足したファイルは直しを外すと消える）
    check('直しが新しいファイルでも、外すと赤になれば緑', EXIT.PASS, {
      'app/add.mjs': "export { add } from './impl.mjs';\n", 'app/impl.mjs': FIXED, 'test/add.test.mjs': GOOD_TEST,
    }, { body: BODY });
    cases.push({ name: 'parseCommand: npx vitest は可・curl は不可・.. は不可', ok: !parseCommand('npx --yes vitest@5.1.2 run a.test.mjs').error && parseCommand('curl x').error && parseCommand('node ../x.mjs').error });
    cases.push({ name: 'defaultCommand: vitest の依存があれば vitest・無ければ node --test・py は pytest', ok: defaultCommand('a.test.mjs', '{"devDependencies":{"vitest":"1"}}').startsWith('npx --yes vitest run') && defaultCommand('a.test.mjs', '{}') === 'node --test a.test.mjs' && defaultCommand('tests/test_a.py') === 'python -m pytest tests/test_a.py' && defaultCommand('a.test.mjs', '{"scripts":{"test":"npx --yes vitest@5.1.2 run"}}') === 'npx --yes vitest@5.1.2 run a.test.mjs' });
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
  const failed = cases.filter((c) => !c.ok);
  if (failed.length) {
    console.error(`${TAG} ❌ selftest 失敗 ${failed.length}/${cases.length}`);
    for (const f of failed) console.error(`  - ${f.name}（終了コード ${f.got}）\n${String(f.text || '').split('\n').map((l) => '      ' + l).join('\n')}`);
    process.exit(EXIT.FAIL);
  }
  console.log(`${TAG} ✅ selftest 合格（${cases.length}件: 効く検査は緑・直しを外しても緑の検査は赤・検出や「直す前は赤」が無ければ赤・危ないコマンドは赤）`);
  process.exit(EXIT.PASS);
}

const isMain = Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const argv = process.argv.slice(2);
  if (argv.includes('--selftest')) runSelftest();
  const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const valueFlags = new Set(['--base', '--declare-env', '--body-file']);
  const positional = argv.filter((a, i) => !a.startsWith('--') && !valueFlags.has(argv[i - 1]));
  const bodyFile = opt('--body-file');
  const r = run({ root: positional[0] || '.', base: opt('--base'), declareEnv: opt('--declare-env'), body: bodyFile ? readFileSync(bodyFile, 'utf8') : '' });
  (r.exit === EXIT.PASS ? console.log : console.error)(r.text);
  process.exit(r.exit);
}
