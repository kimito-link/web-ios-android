#!/usr/bin/env node
// dev-env-sync: 別のPC(ノートなど)に、メインPCと同じ開発環境を1コマンドで揃える。
//
//   node templates/dev-env-sync/sync.mjs [--root C:/Users/info/ai-repos] [--no-install] [--no-build]
//                                        [--open-chrome] [--branch <repo>=<branch>] [--dry-run]
//
// やること(リポごと。一覧は repos.json):
//   1. 無ければ partial clone(--filter=blob:none)、あれば fetch。
//   2. 既定ブランチ(または --branch で指定)へ。作業ツリーに未コミット変更があれば触らずに報告だけ。
//      fast-forward できるときだけ進める(reset --hard はしない)。
//   3. upstream に無い自分のコミット(未push)を一覧にする(push はしない)。
//   4. package-lock.json があれば npm ci(lock のハッシュが前回と同じなら飛ばす)。
//      localFiles(gitignore されていて clone に来ない手元ファイル)が無ければ雛形からコピー(あれば触らない)。
//      build があれば実行。
//   5. 拡張の読み込み先の絶対パスを <root>/ext-paths.txt に1行ずつ書き、最初の1つをクリップボードへ。
//   6. 拡張の読み込みは人が chrome://extensions で行う(AI は人の普段の Chrome に繋がない)。
//   結果は <root>/dev-env-state.json。Enter 待ちはしない。
//
// ★作業用クローンは Resilio などの同期フォルダの外に置く(.git と node_modules が別PCとぶつかるため)。
//   既定の root は web-ios-android の親(= ai-repos)。tsuioku 等の npm script が ../web-ios-android を
//   参照するので、web-ios-android と同じ親に並べるのが前提。

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const IS_WIN = process.platform === 'win32';

/** 引数を読む。純関数(テスト対象)。 */
export function parseArgs(argv) {
  const opt = { root: null, install: true, build: true, openChrome: false, dryRun: false, branches: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') opt.root = argv[++i];
    else if (a === '--no-install') opt.install = false;
    else if (a === '--no-build') opt.build = false;
    else if (a === '--open-chrome') opt.openChrome = true;
    else if (a === '--dry-run') opt.dryRun = true;
    else if (a === '--branch') {
      const v = argv[++i] || '';
      const eq = v.indexOf('=');
      if (eq <= 0 || eq === v.length - 1) throw new Error(`--branch は <repo>=<branch> の形: ${v}`);
      opt.branches[v.slice(0, eq)] = v.slice(eq + 1);
    } else throw new Error(`知らない引数: ${a}`);
  }
  return opt;
}

/** git status --porcelain の出力から、触ってはいけない変更があるか。ビルド生成物だけの差分も「変更あり」と数える。 */
export function isDirty(porcelain) {
  return porcelain.split(/\r?\n/).some((l) => l.trim() !== '');
}

/** porcelain の変更が全部 build の生成物(prefixes)か。全部ならそのパス一覧、1つでも違えば null。 */
export function onlyBuildOutputs(porcelain, prefixes = []) {
  const files = porcelain.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.slice(3).trim());
  if (!files.length || !prefixes.length) return null;
  return files.every((f) => prefixes.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p))) ? files : null;
}

/** lock ファイルの中身から npm ci を飛ばしてよいか。 */
export function needInstall(lockText, lastHash, hasNodeModules) {
  if (lockText == null) return { need: false, hash: null };
  const hash = createHash('sha256').update(lockText).digest('hex').slice(0, 16);
  return { need: !hasNodeModules || hash !== lastHash, hash };
}

/** localFiles のうち、作る(雛形からコピーする)べきもの。to が既にあれば触らない。純関数(テスト対象)。 */
export function localFilesToCreate(localFiles = [], exists) {
  return localFiles.filter((f) => !exists(f.to)).map((f) => ({ ...f, missingFrom: !exists(f.from) }));
}

function run(cmd, args, cwd, { dryRun = false, shell = false } = {}) {
  if (dryRun) return { status: 0, stdout: '', stderr: '', dry: true };
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', shell, maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status ?? 1, stdout: (r.stdout || '').trimEnd(), stderr: (r.stderr || '').trim() };
}
const git = (cwd, ...args) => run('git', args, cwd);

function syncRepo(owner, spec, opt, prevState) {
  const dir = join(opt.root, spec.name);
  const out = { name: spec.name, dir, steps: [], warnings: [] };
  if (!existsSync(join(dir, '.git'))) {
    const r = run('git', ['clone', '-q', '--filter=blob:none', `https://github.com/${owner}/${spec.name}.git`, dir], opt.root, opt);
    out.steps.push(`clone:${r.status}`);
    if (r.status !== 0) return { ...out, error: `clone 失敗: ${r.stderr}` };
  } else {
    const r = git(dir, 'fetch', '-q', '--prune', 'origin');
    out.steps.push(`fetch:${r.status}`);
    if (r.status !== 0) out.warnings.push(`fetch 失敗: ${r.stderr}`);
  }
  const def = git(dir, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD').stdout.replace(/^origin\//, '') || 'main';
  const want = opt.branches[spec.name] || def;
  const cur = git(dir, 'branch', '--show-current').stdout;
  let porcelain = git(dir, 'status', '--porcelain', '--untracked-files=no').stdout;
  const generated = onlyBuildOutputs(porcelain, spec.buildOutputs);
  if (generated && !opt.dryRun) {
    const r = git(dir, 'restore', '--', ...generated);
    out.steps.push(`restore build outputs(${generated.length}):${r.status}`);
    porcelain = git(dir, 'status', '--porcelain', '--untracked-files=no').stdout;
  }
  const dirty = isDirty(porcelain);
  out.defaultBranch = def;
  if (dirty) {
    out.warnings.push(`未コミット変更あり(${cur})。ブランチ切替と pull を飛ばした。build の生成物以外の変更があるので消さずに残した`);
  } else {
    if (cur !== want) {
      const r = git(dir, 'switch', '-q', want);
      out.steps.push(`switch ${want}:${r.status}`);
      if (r.status !== 0) out.warnings.push(`switch 失敗: ${r.stderr}`);
    }
    const r = git(dir, 'merge', '--ff-only', '-q', '@{u}');
    out.steps.push(`ff:${r.status}`);
    if (r.status !== 0) out.warnings.push(`fast-forward できない(手元に別のコミットがある): ${r.stderr.split('\n')[0]}`);
  }
  out.branch = git(dir, 'branch', '--show-current').stdout;
  out.head = git(dir, 'log', '-1', '--format=%h %cI %s').stdout;
  const unpushed = git(dir, 'log', '--format=%h %s', '@{u}..HEAD');
  out.unpushed = unpushed.status === 0 ? unpushed.stdout.split('\n').filter(Boolean) : ['(upstream なし)'];

  const lockPath = join(dir, 'package-lock.json');
  const inst = needInstall(existsSync(lockPath) ? readFileSync(lockPath, 'utf8') : null, prevState?.lockHash, existsSync(join(dir, 'node_modules')));
  out.lockHash = inst.hash;
  if (opt.install && inst.need) {
    const r = run(IS_WIN ? 'npm.cmd' : 'npm', ['ci', '--no-audit', '--no-fund'], dir, { ...opt, shell: IS_WIN });
    out.steps.push(`npm ci:${r.status}`);
    if (r.status !== 0) { out.lockHash = null; out.warnings.push(`npm ci 失敗: ${r.stderr.split('\n').slice(-3).join(' / ')}`); }
  } else out.steps.push(inst.hash ? 'npm ci:skip(lock 変化なし)' : 'npm ci:skip(lock なし)');

  for (const f of localFilesToCreate(spec.localFiles, (p) => existsSync(join(dir, p)))) {
    if (f.missingFrom) { out.warnings.push(`雛形が無い: ${f.from}(${f.to} を作れない)`); continue; }
    if (!opt.dryRun) copyFileSync(join(dir, f.from), join(dir, f.to));
    out.steps.push(`local ${f.to}:copied`);
  }

  if (opt.build && spec.build) {
    const r = run(spec.build, [], dir, { ...opt, shell: true });
    out.steps.push(`build:${r.status}`);
    if (r.status !== 0) out.warnings.push(`build 失敗: ${r.stderr.split('\n').slice(-3).join(' / ')}`);
  }
  const extDir = resolve(dir, spec.extensionDir);
  const manifest = join(extDir, 'manifest.json');
  if (existsSync(manifest)) {
    const m = JSON.parse(readFileSync(manifest, 'utf8'));
    out.extension = { path: extDir, version: m.version, name: m.name };
  } else out.warnings.push(`manifest.json が無い: ${manifest}`);
  return out;
}

function toolVersions() {
  const v = (cmd, args) => { const r = run(cmd, args, process.cwd(), { shell: IS_WIN }); return r.status === 0 ? r.stdout.split('\n')[0] : null; };
  return { node: process.version, npm: v('npm', ['-v']), git: v('git', ['--version']), gh: v('gh', ['--version']) };
}

/** コミット署名の鍵がこのPCにあるか(commit.gpgsign=true なのに鍵が無いとコミットできない)。 */
function signingState() {
  const get = (k) => run('git', ['config', '--global', '--get', k], process.cwd()).stdout || null;
  const sign = get('commit.gpgsign') === 'true';
  const key = get('user.signingkey');
  const keyFile = key && /[\\/]/.test(key) ? key.replace(/\.pub$/, '') : null;
  const ok = !sign || !keyFile || (existsSync(keyFile) && existsSync(`${keyFile}.pub`));
  return { commitSign: sign, signingKey: key, ok, note: ok ? null : `署名鍵 ${keyFile}(.pub) はこのPCに無い。このPCでのコミットは gh api 経由(GitHub 側で作るコミット。PUT repos/<owner>/<repo>/contents/<path> を branch 指定で)で入れる。鍵は持ってこない・署名も外さない` };
}

function main() {
  const opt = parseArgs(process.argv.slice(2));
  opt.root = resolve(opt.root || join(HERE, '..', '..', '..'));
  const cfg = JSON.parse(readFileSync(join(HERE, 'repos.json'), 'utf8'));
  const statePath = join(opt.root, 'dev-env-state.json');
  const prev = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { repos: [] };
  const repos = cfg.repos.map((spec) => {
    process.stdout.write(`[dev-env-sync] ${spec.name} ... `);
    const r = syncRepo(cfg.owner, spec, opt, prev.repos.find((p) => p.name === spec.name));
    console.log(r.error ? `NG ${r.error}` : `${r.branch} ${r.head?.slice(0, 40)} ${r.warnings.length ? `(注意 ${r.warnings.length})` : 'OK'}`);
    return r;
  });
  const paths = repos.map((r) => r.extension?.path).filter(Boolean);
  if (!opt.dryRun) writeFileSync(join(opt.root, 'ext-paths.txt'), paths.join('\n') + '\n');
  if (IS_WIN && paths[0] && !opt.dryRun) spawnSync('powershell', ['-NoProfile', '-Command', `Set-Clipboard -Value '${paths[0].replace(/'/g, "''")}'`]);
  if (opt.openChrome && IS_WIN && !opt.dryRun) spawnSync('cmd', ['/c', 'start', '', 'chrome', 'chrome://extensions'], { stdio: 'ignore' });
  const state = {
    at: new Date().toISOString(),
    root: opt.root,
    tools: toolVersions(),
    signing: signingState(),
    nextStep: '初回だけ: chrome://extensions → デベロッパーモード → パッケージ化されていない拡張機能を読み込む で ext-paths.txt の各パスを選ぶ。以後は sync.mjs のあと拡張カードの再読み込みボタン',
    repos,
  };
  if (!opt.dryRun) writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');
  console.log(`[dev-env-sync] 状態: ${statePath}`);
  console.log(`[dev-env-sync] 読み込み先(${paths.length}):\n  ${paths.join('\n  ')}`);
  if (!state.signing.ok) console.log(`[dev-env-sync] コミット: ${state.signing.note}`);
  process.exitCode = repos.some((r) => r.error) ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
