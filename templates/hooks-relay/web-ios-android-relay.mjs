#!/usr/bin/env node
// web-ios-android-relay.mjs — 他プロジェクトのセッションから、web-ios-android の hook を呼ぶ中継。
//
// ■ なぜ要るか
//   web-ios-android の hook（guard-external-actions など）は、このリポの .claude/settings.json からは
//   `${CLAUDE_PROJECT_DIR}` で呼べるが、他プロジェクト（line-bot 等）のセッションからは場所が分からない。
//   そこで ~/.claude/settings.json に `node "<~/.claude/hooks>/web-ios-android-relay.mjs" <hook名.mjs>` と書き、
//   この中継が checkout を探して、その `.claude/hooks/<hook名.mjs>` を起動する。
//   以前は PC の ~/.claude/hooks/ にだけ実体があり、新しい PC のたびに人の手と記憶に頼っていた（2026-11-16 リポへ）。
//   入れ方: `node templates/hooks-relay/install.mjs`（README.md）。
//
// ■ checkout を探す順（最初に見つかったもの）
//   1. 環境変数 WEB_IOS_ANDROID_DIR
//   2. 作業ディレクトリ（stdin の cwd → CLAUDE_PROJECT_DIR → process.cwd()）とその祖先。各階層で「そこ自身」と
//      「その下の web-ios-android」（兄弟リポの形）を見る
//   3. install.mjs が書いた web-ios-android-relay.json の root（この中継と同じフォルダ）
//   4. 各 PC の決まった置き場所（warn-long-running-session.mjs の findWebIosAndroidRoot と同じ並び）
//   5. ~/.claude/web-ios-android（hook 専用の浅い clone）
//   「web-ios-android の checkout」とは、package.json の name が web-ios-android で `.claude/hooks/` があるフォルダ。
//
// ■ 動かすのは「origin/main の hook」（2026-12-03、#292）
//   本体の checkout は、そのとき作業しているセッションのブランチに切り替わっていることがある。作業ツリーの hook を
//   そのまま動かすと、main に入った新しい hook が他プロジェクトで動かない／書きかけの hook が全プロジェクトに効く。
//   そこで checkout の git から origin/main の hook と、それが相対パスで参照するファイル（./lib/…・../../templates/…）だけを
//   取り出し、~/.claude/hooks/web-ios-android-main/<commit>/ に読み取り専用のキャッシュとして置いて、そちらを起動する。
//   - ~/.claude 配下なので pc-janitor（github/_worktrees と C:\tmp だけを片づける）に消されない。作業ツリーには一切触らない。
//   - origin/main は6時間に1回、裏で `git fetch origin main` して新しくする（待たない。結果は次の呼び出しから効く）。
//   - origin/main に無い hook は動かさない（書きかけを全プロジェクトに効かせない）。
//   - git が無い・origin/main が無い（zip で置いた checkout 等）ときだけ、従来どおり作業ツリーの hook を動かす。
//   - WEB_IOS_ANDROID_RELAY_WORKTREE=1 で、作業ツリーの hook を動かす（書きかけの hook を他プロジェクトで試すとき）。
//
// ■ 失敗したとき（既存 hook 群と同じ fail-open）
//   checkout が無い・hook ファイルが無い・引数が不正 → hook を起動せず exit 0（stderr に1行）。
//   hook 自体の不具合や置き場所の問題でセッションを止めない。止めるかどうかは起動した hook の終了コードだけが決める。
//
// ■ 引数はファイル名だけ（`guard-external-actions.mjs`）。パス区切り・`..` は受け付けない（任意のファイル実行を防ぐ）。
//   stdin・stdout・stderr・終了コードはそのまま通す。

import { existsSync, readFileSync, statSync, mkdirSync, writeFileSync, renameSync, rmSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, posix } from 'node:path';
import { homedir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const SIDECAR_NAME = 'web-ios-android-relay.json';
export const MAIN_REF = 'origin/main';
export const FETCH_INTERVAL_MS = 6 * 60 * 60 * 1000;
const COMPLETE_MARK = '.relay-complete';
const FETCH_MARK = '.last-fetch';
const KEEP_OLD_MS = 24 * 60 * 60 * 1000;
const HOOK_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:mjs|cjs|js)$/;

/** hook 名として受け付けてよいか（ファイル名だけ。パス区切り・`..` は不可）。 */
export function isValidHookName(name) {
  return typeof name === 'string' && HOOK_NAME_RE.test(name) && !name.includes('..');
}

/** Windows のパス表記ゆれ（/c/Users/... → C:\Users\...）だけ直す。 */
function normalizePath(p) {
  if (typeof p !== 'string' || !p) return null;
  const m = /^\/([a-zA-Z])\/(.*)$/.exec(p);
  return m && process.platform === 'win32' ? `${m[1].toUpperCase()}:\\${m[2].replace(/\//g, '\\')}` : p;
}

/** dir が web-ios-android の checkout か（package.json の name と .claude/hooks/ で見る）。 */
export function isCheckout(dir) {
  try {
    if (!statSync(join(dir, '.claude', 'hooks')).isDirectory()) return false;
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    return pkg?.name === 'web-ios-android';
  } catch {
    return false;
  }
}

/** 探す順に並べた候補（重複は除く）。純関数に近い形にして、テストで HOME・cwd を差し替えられるようにする。 */
export function candidateRoots({ env = process.env, cwds = [], home = homedir(), relayDir } = {}) {
  const out = [];
  const push = (p) => {
    if (p && !out.includes(p)) out.push(p);
  };
  if (env.WEB_IOS_ANDROID_DIR) push(resolve(env.WEB_IOS_ANDROID_DIR));
  for (const start of cwds) {
    if (!start) continue;
    let d = resolve(start);
    for (;;) {
      push(d);
      push(join(d, 'web-ios-android'));
      const up = dirname(d);
      if (up === d) break;
      d = up;
    }
  }
  if (relayDir) {
    try {
      const side = JSON.parse(readFileSync(join(relayDir, SIDECAR_NAME), 'utf8'));
      if (typeof side?.root === 'string' && side.root) push(resolve(side.root));
    } catch {
      // 置き場所の記録が無い・壊れている → 次の候補へ
    }
  }
  const rel = ['github', 'web-ios-android'];
  // ★意図的な複製: .claude/hooks/warn-long-running-session.mjs の findWebIosAndroidRoot と同じ並び。
  //   あちらは中継経由で呼ばれる側なので、この中継を import できない（同期対象。片方を変えたらもう片方も）。
  for (const p of [
    join(home, 'OneDrive', 'デスクトップ', 'Resilio', ...rel),
    join(home, 'Desktop', 'Resilio', ...rel),
    join(home, ...rel),
    join(home, 'Documents', ...rel),
    join(home, 'repos', 'web-ios-android'),
    join(home, 'projects', 'web-ios-android'),
    join(home, '.claude', 'web-ios-android'),
  ]) push(p);
  return out;
}

/** origin/main のキャッシュの既定の置き場所（~/.claude/hooks/web-ios-android-main）。 */
export function defaultCacheDir(home = homedir()) {
  return join(home, '.claude', 'hooks', 'web-ios-android-main');
}

function git(root, args, input) {
  const r = spawnSync('git', ['-C', root, ...args], {
    input,
    maxBuffer: 256 * 1024 * 1024,
    timeout: 15000,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  return r.status === 0 && !r.error ? r.stdout : null;
}

function samePath(a, b) {
  try {
    const x = realpathSync(a);
    const y = realpathSync(b);
    return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
  } catch {
    return false;
  }
}

/** root が git の作業ツリーの一番上なら origin/main の commit を返す。無ければ null。 */
export function mainCommit(root, ref = MAIN_REF) {
  const top = git(root, ['rev-parse', '--show-toplevel']);
  if (!top || !samePath(top.toString('utf8').trim(), root)) return null;
  const out = git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  const sha = out?.toString('utf8').trim();
  return sha && /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
}

/** `git cat-file --batch` で <commit>:<path> をまとめて読む。無いものは null。 */
function readBlobs(root, sha, paths) {
  const res = new Map();
  if (!paths.length) return res;
  const out = git(root, ['cat-file', '--batch'], paths.map((p) => `${sha}:${p}\n`).join(''));
  if (!out) return null;
  let pos = 0;
  for (const p of paths) {
    const nl = out.indexOf(0x0a, pos);
    if (nl < 0) return null;
    const header = out.subarray(pos, nl).toString('utf8');
    pos = nl + 1;
    const m = /^[0-9a-f]+ (\w+) (\d+)$/.exec(header);
    if (!m) {
      res.set(p, null); // "<name> missing" など
      continue;
    }
    const size = Number(m[2]);
    res.set(p, m[1] === 'blob' ? out.subarray(pos, pos + size) : null);
    pos += size + 1;
  }
  return res;
}

// hook が相対パスで参照するファイル（import './lib/x.mjs'・resolve(HERE, '../../templates/…/y.mjs')）。
const REL_REF_RE = /['"`](\.\.?\/[^'"`\s]+?\.(?:mjs|cjs|js|json))['"`]/g;

/** ファイルの中身から、相対参照しているリポ内のパスを返す（リポの外を指すものは捨てる）。 */
export function relativeRefs(fromPath, text) {
  const out = new Set();
  for (const m of text.matchAll(REL_REF_RE)) {
    const p = posix.normalize(posix.join(posix.dirname(fromPath), m[1]));
    if (!p.startsWith('../') && p !== '..' && !posix.isAbsolute(p)) out.add(p);
  }
  return [...out];
}

/**
 * origin/main の .claude/hooks/（テストを除く）と、そこから相対参照でたどれるファイルを cacheDir/<commit>/ に展開する。
 * 既にあれば何もしない。返り値は { sha, dir }、git が使えない等で作れなければ null。
 */
export function materializeMain(root, { cacheDir = defaultCacheDir(), ref = MAIN_REF } = {}) {
  const sha = mainCommit(root, ref);
  if (!sha) return null;
  const dir = join(cacheDir, sha);
  if (existsSync(join(dir, COMPLETE_MARK))) return { sha, dir };
  const listed = git(root, ['ls-tree', '-r', '-z', '--name-only', sha, '--', '.claude/hooks/']);
  if (!listed) return null;
  const seeds = listed
    .toString('utf8')
    .split('\0')
    .filter((p) => p && !/\.test\.[cm]?js$/.test(p));
  const files = new Map();
  let queue = [...seeds, 'package.json'];
  while (queue.length) {
    const want = [...new Set(queue)].filter((p) => !files.has(p));
    queue = [];
    if (!want.length) break;
    const blobs = readBlobs(root, sha, want);
    if (!blobs) return null;
    for (const [p, buf] of blobs) {
      files.set(p, buf);
      if (buf && /\.(?:mjs|cjs|js)$/.test(p)) queue.push(...relativeRefs(p, buf.toString('utf8')));
    }
  }
  const tmp = `${dir}.tmp-${process.pid}-${Date.now()}`;
  try {
    for (const [p, buf] of files) {
      if (!buf) continue;
      const dest = join(tmp, ...p.split('/'));
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, buf);
    }
    writeFileSync(join(tmp, COMPLETE_MARK), `${sha}\n`);
    try {
      renameSync(tmp, dir);
    } catch (e) {
      // 同時に走った別の relay が先に置いた → そちらを使う
      if (!existsSync(join(dir, COMPLETE_MARK))) throw e;
      rmSync(tmp, { recursive: true, force: true });
    }
  } catch {
    rmSync(tmp, { recursive: true, force: true });
    return null;
  }
  pruneCache(cacheDir, sha);
  return { sha, dir };
}

/** 古い commit のキャッシュを片づける（いま使う commit と、1日以内に作ったものは残す）。 */
function pruneCache(cacheDir, keepSha, now = Date.now()) {
  try {
    for (const name of readdirSync(cacheDir)) {
      if (name === keepSha || name.startsWith('.')) continue;
      const p = join(cacheDir, name);
      try {
        if (now - statSync(p).mtimeMs > KEEP_OLD_MS) rmSync(p, { recursive: true, force: true });
      } catch {
        // 使用中などで消せない → 次の機会に
      }
    }
  } catch {
    // キャッシュがまだ無い
  }
}

/** 前回から interval 以上たっていれば、裏で `git fetch origin main` を起動する（待たない）。起動したら true。 */
export function maybeFetchInBackground(root, { cacheDir = defaultCacheDir(), now = Date.now(), interval = FETCH_INTERVAL_MS, run = spawnDetached } = {}) {
  const mark = join(cacheDir, FETCH_MARK);
  try {
    if (now - statSync(mark).mtimeMs < interval) return false;
  } catch {
    // 一度も fetch していない
  }
  try {
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(mark, `${new Date(now).toISOString()} ${root}\n`);
  } catch {
    return false;
  }
  run('git', ['-C', root, 'fetch', '--quiet', 'origin', 'main']);
  return true;
}

function spawnDetached(cmd, args) {
  try {
    const c = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
    c.on('error', () => {});
    c.unref();
  } catch {
    // git が無い → 何もしない
  }
}

/**
 * 候補のうち最初の checkout から、起動する hook ファイルを返す。
 *   - 既定: origin/main のキャッシュの hook（{ root, file, source: 'origin/main', sha }）。origin/main に無い hook は null。
 *   - git・origin/main が使えない checkout、または useWorktree: 作業ツリーの hook（source: 'worktree'）。
 * cacheDir を渡さないと origin/main は見ない（作業ツリーだけを見る。テストと手で試すとき用）。
 */
export function findHook(hookName, opts = {}) {
  const { cacheDir, useWorktree = false, fetch = false } = opts;
  for (const root of candidateRoots(opts)) {
    if (!isCheckout(root)) continue;
    if (cacheDir && !useWorktree) {
      if (fetch) maybeFetchInBackground(root, { cacheDir });
      const m = materializeMain(root, { cacheDir });
      if (m) {
        const file = join(m.dir, '.claude', 'hooks', hookName);
        return existsSync(file) ? { root, file, source: MAIN_REF, sha: m.sha } : null;
      }
    }
    const file = join(root, '.claude', 'hooks', hookName);
    if (existsSync(file)) return { root, file, source: 'worktree' };
  }
  return null;
}

function note(msg) {
  process.stderr.write(`[web-ios-android-relay] ${msg}\n`);
}

function main() {
  const [hookName, ...rest] = process.argv.slice(2);
  if (!isValidHookName(hookName)) {
    note(`hook 名が不正なので起動しません（ファイル名だけを渡す）: ${JSON.stringify(hookName ?? null)}`);
    process.exit(0);
  }
  let stdin = Buffer.alloc(0);
  try {
    stdin = readFileSync(0);
  } catch {
    // stdin が無い（手で試したとき等）
  }
  let inputCwd = null;
  try {
    inputCwd = normalizePath(JSON.parse(stdin.toString('utf8'))?.cwd);
  } catch {
    // JSON でなければ cwd は使わない
  }
  const found = findHook(hookName, {
    cwds: [inputCwd, normalizePath(process.env.CLAUDE_PROJECT_DIR), process.cwd()],
    relayDir: dirname(fileURLToPath(import.meta.url)),
    cacheDir: process.env.WEB_IOS_ANDROID_RELAY_CACHE || defaultCacheDir(),
    useWorktree: process.env.WEB_IOS_ANDROID_RELAY_WORKTREE === '1',
    fetch: true,
  });
  if (!found) {
    note(`${hookName} を持つ web-ios-android の checkout（origin/main）が見つからないので素通しします（WEB_IOS_ANDROID_DIR で場所を指定できます）`);
    process.exit(0);
  }
  const r = spawnSync(process.execPath, [found.file, ...rest], { input: stdin, stdio: ['pipe', 'inherit', 'inherit'] });
  if (r.error) {
    note(`${hookName} を起動できませんでした: ${r.error.message}`);
    process.exit(0);
  }
  process.exit(typeof r.status === 'number' ? r.status : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
