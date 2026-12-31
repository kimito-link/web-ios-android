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
//   1.5 install.mjs --main-mirror が書いた記録（web-ios-android-relay.json の {root, mirror: true}）の root
//       ＝ main だけを置く専用の worktree（github/_worktrees/web-ios-android/main-latest、HEAD は切り離し）。
//       作業フォルダの祖先より先に見るので、本体 checkout が作業ブランチにいても main の hook が効く（#292・#335 の決定）。
//       root が無い・checkout でないときは次の順へ落ちる（fail-open）。
//   2. 作業ディレクトリ（stdin の cwd → CLAUDE_PROJECT_DIR → process.cwd()）とその祖先。各階層で「そこ自身」と
//      「その下の web-ios-android」（兄弟リポの形）を見る
//   3. install.mjs が書いた web-ios-android-relay.json の root（この中継と同じフォルダ）
//   4. 各 PC の決まった置き場所（warn-long-running-session.mjs の findWebIosAndroidRoot と同じ並び）
//   5. ~/.claude/web-ios-android（hook 専用の浅い clone）
//   「web-ios-android の checkout」とは、package.json の name が web-ios-android で `.claude/hooks/` があるフォルダ。
//
// ■ 二重に走らせない（2026-12-05）
//   web-ios-android 自身（や同じ hook を直接配線したプロジェクト）を開くと、~/.claude/settings.json の relay 行と
//   プロジェクトの .claude/settings.json の行が両方走る（コマンド文字列が違うので Claude Code は重複と見なさない）。
//   そこで、いまのプロジェクトが「同じ hook」を同じイベント・同じ matcher で直接配線しているときは、relay は何もせず exit 0 する。
//   - いまのプロジェクト = 環境変数 CLAUDE_PROJECT_DIR（Claude Code がプロジェクト設定を読んだ場所）。無ければ stdin の cwd の git の最上位
//   - 「同じ hook」= プロジェクトの .claude/hooks/<名前> が実在し、かつ そのプロジェクトが web-ios-android の checkout か、
//     relay が見つけた本体とファイルの中身が同じ（古いコピーを配線したプロジェクトでは、正本の方も走らせる）
//   - 見るのは .claude/settings.json と .claude/settings.local.json。relay 経由の行（web-ios-android-relay.mjs <名前>）は数えない
//
// ■ 失敗したとき（既存 hook 群と同じ fail-open）
//   checkout が無い・hook ファイルが無い・引数が不正 → hook を起動せず exit 0（stderr に1行）。
//   hook 自体の不具合や置き場所の問題でセッションを止めない。止めるかどうかは起動した hook の終了コードだけが決める。
//
// ■ 引数はファイル名だけ（`guard-external-actions.mjs`）。パス区切り・`..` は受け付けない（任意のファイル実行を防ぐ）。
//   stdin・stdout・stderr・終了コードはそのまま通す。

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SIDECAR_NAME = 'web-ios-android-relay.json';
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

/** install.mjs --main-mirror が書いた記録の root（mirror: true のときだけ）。無い・壊れている・mirror でなければ null。 */
export function mirrorRoot(relayDir) {
  if (!relayDir) return null;
  try {
    const side = JSON.parse(readFileSync(join(relayDir, SIDECAR_NAME), 'utf8').replace(/^\uFEFF/, ''));
    return side?.mirror === true && typeof side.root === 'string' && side.root ? resolve(side.root) : null;
  } catch {
    return null;
  }
}

export const MIRROR_STAMP = 'web-ios-android-relay.mirror-fetched';
export const MIRROR_REFRESH_MS = 24 * 60 * 60 * 1000;
// 裏で走らせる更新（シェルを通さない）。失敗しても何もしない＝古い main のまま動き続ける。
// main-latest を合わせた後に毎回やること（2026-12-31 実損: 会社PCの片づけ役 %USERPROFILE%\\claude-ops\\disk-janitor.ps1 が
// 12/04 の写しのまま .keep-worktree を見ず、12/15 に main-latest を消した。写しを受け取る仕組みが無かった）。
// (1) .keep-worktree を置く (2) 登録済みの写しがあれば main の版で上書きする（無ければ何もしない＝登録は register-disk-janitor.ps1 の役）。
// (3) ~/.claude/hooks の relay 自身も main の版に合わせる（2026-12-31: 12/24 の写しのままで (2) が一度も走らなかった）。
const MIRROR_AFTER_CODE = (v, d) => [
  "const fs = require('node:fs'); const path = require('node:path');",
  `try { const k = path.join(${v}, '.keep-worktree'); if (fs.existsSync(path.join(${v}, '.git')) && !fs.existsSync(k)) fs.writeFileSync(k, 'used by hooks-relay (main-latest for hooks); disk-janitor keeps this folder\\n'); } catch {}`,
  `try { const ops = path.join(process.env.USERPROFILE || process.env.HOME || '', 'claude-ops', 'disk-janitor.ps1'); const src = path.join(${v}, 'templates', 'pc-janitor', 'disk-janitor.ps1'); if (fs.existsSync(ops) && fs.existsSync(src) && fs.readFileSync(ops, 'utf8') !== fs.readFileSync(src, 'utf8')) fs.copyFileSync(src, ops); } catch {}`,
  `try { const me = path.join(${d}, 'web-ios-android-relay.mjs'); const nx = path.join(${v}, 'templates', 'hooks-relay', 'web-ios-android-relay.mjs'); if (fs.existsSync(me) && fs.existsSync(nx) && fs.readFileSync(me, 'utf8') !== fs.readFileSync(nx, 'utf8')) { fs.copyFileSync(nx, me + '.tmp'); fs.renameSync(me + '.tmp', me); } } catch {}`,
].join('\n');

const MIRROR_REFRESH_CODE = [
  "const { execFileSync } = require('node:child_process');",
  'const [r, relayDir] = process.argv.slice(1);',
  "const g = (...a) => execFileSync('git', ['-C', r, ...a], { stdio: 'ignore', timeout: 120000, windowsHide: true });",
  "try { g('fetch', '--quiet', 'origin', 'main'); g('checkout', '--quiet', '--detach', 'origin/main'); } catch {}",
  MIRROR_AFTER_CODE('r', 'relayDir'),
].join('\n');

// 記録した main-latest が消えていたら、見つかった本体 checkout から作り直す（2026-12-31）。
// argv: [本体の checkout, 作り直す場所]
const MIRROR_RECREATE_CODE = [
  "const { execFileSync } = require('node:child_process');",
  'const [src, dst, relayDir] = process.argv.slice(1);',
  "const g = (...a) => execFileSync('git', ['-C', src, ...a], { stdio: 'ignore', timeout: 180000, windowsHide: true });",
  "try { g('worktree', 'prune'); g('fetch', '--quiet', 'origin', 'main'); g('worktree', 'add', '--detach', dst, 'origin/main'); } catch {}",
  MIRROR_AFTER_CODE('dst', 'relayDir'),
].join('\n');

/**
 * main-latest（mirror の root）を1日1回、裏で origin/main に合わせる（2026-12-05 #335 の決定4）。
 * ★hook を待たせない: 印のファイル（relay の隣）の時刻を見るだけで、git は切り離した別の node で走らせる。
 *   決定は「SessionStart で」だったが、relay 経由の SessionStart hook が無いので、どのイベントでも印で1日1回にしぼる。
 * @returns {boolean} 更新を起動したか
 */
export function refreshMirrorIfDue({ relayDir, now = Date.now(), spawnFn = spawn, env = process.env } = {}) {
  if (env.WIA_RELAY_NO_REFRESH === '1') return false;
  const root = mirrorRoot(relayDir);
  if (!root) return false;
  // ★2026-12-31 実損: 会社PCで main-latest が消え、relay は黙って 12/20 の古い本体 checkout の hook を使い続けた
  //   （#532・#537・#603 の hook が PC で1回も動かず、台帳も0件）。消えていたら作り直す（1日1回に絞るのは同じ印）。
  const missing = !existsSync(join(root, '.git'));
  const src = missing ? candidateRoots({ env, cwds: [normalizePath(env.CLAUDE_PROJECT_DIR), process.cwd()], relayDir }).find((r) => resolve(r) !== resolve(root) && isCheckout(r) && existsSync(join(r, '.git'))) : null;
  if (missing && !src) return false;
  const stamp = join(relayDir, MIRROR_STAMP);
  try {
    if (now - statSync(stamp).mtimeMs < MIRROR_REFRESH_MS) return false;
  } catch {
    // 印が無い＝まだ一度も更新していない
  }
  try {
    writeFileSync(stamp, `${new Date(now).toISOString()}\n`); // 先に印を書き、同時に動く他のセッションが重ねて起動しないようにする
    const args = missing ? ['-e', MIRROR_RECREATE_CODE, src, root, relayDir] : ['-e', MIRROR_REFRESH_CODE, root, relayDir];
    const child = spawnFn(process.execPath, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child?.on?.('error', () => {});
    child?.unref?.();
    return true;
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
  push(mirrorRoot(relayDir)); // main だけを置く専用の worktree（install --main-mirror）。作業フォルダの祖先より先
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

/** dir から上へたどって最初の git の最上位（.git がフォルダでもファイルでもよい）。無ければ null。 */
export function gitTop(dir) {
  if (!dir) return null;
  let d = resolve(dir);
  for (;;) {
    if (existsSync(join(d, '.git'))) return d;
    const up = dirname(d);
    if (up === d) return null;
    d = up;
  }
}

/** Claude Code の matcher（`Edit|Write` 等の正規表現・空や `*` は全部）が tool 名に当たるか。 */
export function matcherHits(matcher, toolName) {
  if (matcher === undefined || matcher === null || matcher === '' || matcher === '*') return true;
  if (!toolName) return true; // tool の無いイベント（UserPromptSubmit 等）は matcher を見ない
  try {
    return new RegExp(`^(?:${matcher})$`).test(toolName);
  } catch {
    return matcher === toolName;
  }
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * プロジェクトの settings が hookName を（relay を通さず）直接配線しているか。
 * @param {{ projectRoot: string, hookName: string, event?: string, toolName?: string }} p
 * @returns {string|null} 配線された hook ファイルのパス。無ければ null
 */
export function projectWiredHook({ projectRoot, hookName, event, toolName }) {
  if (!projectRoot || !isValidHookName(hookName)) return null;
  const file = join(projectRoot, '.claude', 'hooks', hookName);
  if (!existsSync(file)) return null;
  const re = new RegExp(`\\.claude[\\/\\\\]+hooks[\\/\\\\]+${escapeRe(hookName)}(?![A-Za-z0-9._-])`);
  for (const name of ['settings.json', 'settings.local.json']) {
    let settings;
    try {
      settings = JSON.parse(readFileSync(join(projectRoot, '.claude', name), 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      continue;
    }
    const hooks = settings?.hooks && typeof settings.hooks === 'object' ? settings.hooks : {};
    for (const [ev, groups] of Object.entries(hooks)) {
      if (event && ev !== event) continue;
      for (const g of Array.isArray(groups) ? groups : []) {
        if (!matcherHits(g?.matcher, toolName)) continue;
        for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
          const cmd = typeof h?.command === 'string' ? h.command : '';
          if (re.test(cmd) && !cmd.includes('web-ios-android-relay')) return file;
        }
      }
    }
  }
  return null;
}

function sameBytes(a, b) {
  try {
    return readFileSync(a).equals(readFileSync(b));
  } catch {
    return false;
  }
}

/**
 * relay が起動しようとしている hook を、いまのプロジェクトが自分で走らせるか（＝relay は黙って抜けてよいか）。
 * @param {{ projectRoot: string|null, found: {root:string,file:string}, hookName: string, event?: string, toolName?: string }} p
 */
export function projectRunsSameHook({ projectRoot, found, hookName, event, toolName }) {
  const wired = projectWiredHook({ projectRoot, hookName, event, toolName });
  if (!wired) return false;
  return isCheckout(projectRoot) || sameBytes(wired, found.file);
}

/** 候補のうち、指定の hook ファイルを持つ最初の checkout を返す。無ければ null。 */
export function findHook(hookName, opts) {
  for (const root of candidateRoots(opts)) {
    if (!isCheckout(root)) continue;
    const file = join(root, '.claude', 'hooks', hookName);
    if (existsSync(file)) return { root, file };
  }
  return null;
}

/**
 * hook を relay と同じ node の中で走らせてよいか（ソースの形だけで判定）。
 * 共通部品 lib/transcript-reads.mjs の readStdin で入力を読み、stdin を直接読まない hook だけ。
 * ★なぜ（2026-12-05 会社PC実測）: relay は hook ごとに node をもう1つ起動していた（Bash 1回で node 約10本・1本約243ms）。
 *   同じ node で走らせれば起動は半分になる。stdin を自分で読む hook は relay が読み切った後なので、従来どおり別の node で走らせる。
 */
export function canRunInProcess(src) {
  if (typeof src !== 'string') return false;
  return /\breadStdin\b/.test(src)
    && /lib\/transcript-reads\.mjs/.test(src)
    && !/readFileSync\(\s*0\b|process\.stdin|\/dev\/stdin/.test(src);
}

function note(msg) {
  process.stderr.write(`[web-ios-android-relay] ${msg}\n`);
}

export async function main({ relayDir = dirname(fileURLToPath(import.meta.url)) } = {}) {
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
  let input = {};
  try {
    input = JSON.parse(stdin.toString('utf8')) || {};
  } catch {
    // JSON でなければ cwd・イベント名は使わない
  }
  const inputCwd = normalizePath(input.cwd);
  refreshMirrorIfDue({ relayDir });
  const found = findHook(hookName, {
    cwds: [inputCwd, normalizePath(process.env.CLAUDE_PROJECT_DIR), process.cwd()],
    relayDir, // 写しから呼ばれたときは写しの隣の記録（web-ios-android-relay.json）を見る
  });
  if (!found) {
    note(`${hookName} を持つ web-ios-android の checkout が見つからないので素通しします（WEB_IOS_ANDROID_DIR で場所を指定できます）`);
    process.exit(0);
  }
  const projectRoot = normalizePath(process.env.CLAUDE_PROJECT_DIR) || gitTop(inputCwd || process.cwd());
  const event = typeof input.hook_event_name === 'string' ? input.hook_event_name : undefined;
  const toolName = typeof input.tool_name === 'string' ? input.tool_name : undefined;
  if (projectRunsSameHook({ projectRoot, found, hookName, event, toolName })) process.exit(0); // プロジェクト側が走らせる（二重に走らせない）
  if (pluginDuplicatesUserRelay({ relayDir, hookName, event })) process.exit(0); // PC では ~/.claude/settings.json の relay 行が走らせる（二重に走らせない）
  if (userRelayDuplicatesPlugin({ relayDir })) process.exit(0); // クラウドでプラグインが入っていれば、ユーザー設定の relay 行は走らせない（二重に走らせない）
  let src = '';
  try {
    src = readFileSync(found.file, 'utf8');
  } catch {
    // 読めなければ別の node で走らせる
  }
  if (process.env.WIA_RELAY_SPAWN !== '1' && canRunInProcess(src)) {
    globalThis.__WIA_RELAY_STDIN__ = stdin.toString('utf8');
    process.argv = [process.argv[0], found.file, ...rest]; // hook の「直接起動されたか」の判定を合わせる
    await import(pathToFileURL(found.file).href);
    return; // 終了コード・出力は hook 自身が出す
  }
  const r = spawnSync(process.execPath, [found.file, ...rest], { input: stdin, stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true });
  if (r.error) {
    note(`${hookName} を起動できませんでした: ${r.error.message}`);
    process.exit(0);
  }
  process.exit(typeof r.status === 'number' ? r.status : 1);
}

/**
 * claude.ai のプラグイン（plugins/web-ios-android-guards）から呼ばれたとき、同じ hook を ~/.claude/settings.json の
 * relay 行がもう走らせているか（2026-12-30）。
 * ★なぜ: クラウドのスレッドは ~/.claude/settings.json もリポの .claude/settings.json も読まない（公式: claude-projects
 *   「Hooks in .claude/settings.json: Not run」）。hook を届けられるのは claude.ai のアカウントに入れたプラグインだけ。
 *   ところがアカウントのプラグインは PC の Claude Code にも届くので、install.mjs の relay 行と二重に走る。
 *   PC（CLAUDE_CODE_REMOTE が true でない）で、ユーザー設定に同じイベント・同じ hook の relay 行があれば、プラグイン側は何もしない。
 *   クラウドでは setup.sh が書いたユーザー設定が残っていても読まれないので、プラグイン側が必ず走る。
 */
export function pluginDuplicatesUserRelay({ relayDir, hookName, event, env = process.env, home = homedir() } = {}) {
  try {
    if (!relayDir || !existsSync(join(relayDir, '.claude-plugin', 'plugin.json'))) return false; // プラグインから呼ばれていない
    if (env.CLAUDE_CODE_REMOTE === 'true') return false; // クラウドはユーザー設定を読まない
    const settingsPath = join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'settings.json');
    const settings = JSON.parse(readFileSync(settingsPath, 'utf8').replace(/^\uFEFF/, ''));
    const groups = event && Array.isArray(settings?.hooks?.[event]) ? settings.hooks[event] : [];
    return groups.some((g) => Array.isArray(g?.hooks) && g.hooks.some((h) => typeof h?.command === 'string'
      && h.command.includes('web-ios-android-relay.mjs') && new RegExp(`[\\s"'/\\\\]${escapeRe(hookName)}(?:\\s|$)`).test(h.command)));
  } catch {
    return false;
  }
}

/**
 * クラウドで、ユーザー設定（setup.sh が書いた ~/.claude/settings.json）の relay 行から呼ばれたが、同じ hook を
 * claude.ai のプラグイン web-ios-android-guards も届けているか（2026-12-30）。
 * ★なぜ: 12/30 のプロジェクトのスレッドではユーザー設定の hook は起動しなかったが、12/10・12/23 にはクラウドで起動した記録がある
 *   （セッションの種類や時期で違う）。両方が起動するセッションでは二重になるので、クラウドではプラグイン側だけを走らせる。
 *   プラグインは ~/.claude/plugins/ の下（synced/<組織>/<UUID>/ など）に置かれるので、名前で探す（深さ4まで）。
 */
export function userRelayDuplicatesPlugin({ relayDir, env = process.env, home = homedir() } = {}) {
  try {
    if (env.CLAUDE_CODE_REMOTE !== 'true') return false; // PC は pluginDuplicatesUserRelay がプラグイン側を止める
    if (relayDir && existsSync(join(relayDir, '.claude-plugin', 'plugin.json'))) return false; // 自分がプラグイン
    return findPluginDir(join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'plugins'), 4) !== null;
  } catch {
    return false;
  }
}

/** dir の下（深さ depth まで）に、名前が web-ios-android-guards のプラグインがあればその場所。無ければ null。 */
export function findPluginDir(dir, depth) {
  const manifest = join(dir, '.claude-plugin', 'plugin.json');
  if (existsSync(manifest)) {
    try {
      if (JSON.parse(readFileSync(manifest, 'utf8'))?.name === 'web-ios-android-guards' && existsSync(join(dir, 'relay.mjs'))) return dir;
    } catch {
      // 壊れた manifest は飛ばす
    }
  }
  if (depth <= 0) return null;
  let names = [];
  try {
    names = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.') && d.name !== 'node_modules').map((d) => d.name);
  } catch {
    return null;
  }
  for (const n of names) {
    const hit = findPluginDir(join(dir, n), depth - 1);
    if (hit) return hit;
  }
  return null;
}

/**
 * ~/.claude/hooks/ に置いた relay が、記録した checkout の中の relay（最新版）へ処理を渡す先。
 * ★なぜ（2026-12-05 Issue #335）: relay を直しても、各PCの ~/.claude/hooks/ の写しを書き換えないと効かない。
 *   その書き換えは auto mode が「見張りの書き換え」として AI に許さず、毎回りんくの手作業になった。
 *   hook 本体はもともと checkout から読んでいるので、relay も checkout の版を使えば、git pull だけで全PCに届く。
 * 渡す先を探す順: ①記録した checkout（web-ios-android-relay.json の root）②記録が無い・壊れている・先に relay が無いときは、
 *   hook を探すのと同じ順（candidateRoots。WEB_IOS_ANDROID_DIR・作業フォルダとその祖先・決まった置き場所）で最初に見つかった checkout。
 *   ②は Issue #335 本文の「root（無ければ今の探し方）」。stdin を読む前なので作業フォルダは CLAUDE_PROJECT_DIR と process.cwd() で見る。
 * 渡さないとき: 先が自分自身／どこにも見つからない／先が main を export していない（古い checkout）／WIA_RELAY_NO_DELEGATE=1。
 *   そのときは自分で動く。
 * @returns {string|null} 渡す先の relay のパス
 */
export function delegateTarget({ selfFile, relayDir, env = process.env, cwds, home } = {}) {
  if (env.WIA_RELAY_NO_DELEGATE === '1' || !selfFile) return null;
  const relayIn = (root) => join(resolve(root), 'templates', 'hooks-relay', 'web-ios-android-relay.mjs');
  const usable = (target) => resolve(target) !== resolve(selfFile) && existsSync(target);
  if (relayDir) {
    let root;
    try {
      root = JSON.parse(readFileSync(join(relayDir, SIDECAR_NAME), 'utf8'))?.root;
    } catch {
      // 記録が無い・壊れている → 今の探し方へ
    }
    if (typeof root === 'string' && root) {
      const target = relayIn(root);
      if (resolve(target) === resolve(selfFile)) return null; // 記録の先が自分＝最新の版で動いている
      if (existsSync(target)) return target;
    }
  }
  const starts = cwds ?? [normalizePath(env.CLAUDE_PROJECT_DIR), process.cwd()];
  for (const root of candidateRoots({ env, cwds: starts, ...(home ? { home } : {}) })) {
    if (!isCheckout(root)) continue;
    const target = relayIn(root);
    if (resolve(target) === resolve(selfFile)) return null; // 先に見つかったのが自分自身
    if (usable(target)) return target;
  }
  return null;
}

async function entry() {
  const selfFile = fileURLToPath(import.meta.url);
  const target = delegateTarget({ selfFile, relayDir: dirname(selfFile) });
  if (target) {
    let mod = null;
    try {
      mod = await import(pathToFileURL(target).href);
    } catch (e) {
      note(`checkout の relay を読めなかったので、この写しで動きます: ${e?.message ?? e}`);
    }
    if (mod && typeof mod.main === 'function') return mod.main({ relayDir: dirname(selfFile) });
  }
  return main();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  entry().catch((e) => {
    note(`hook の実行で例外が出たので素通しします: ${e?.message ?? e}`);
    process.exit(0);
  });
}
