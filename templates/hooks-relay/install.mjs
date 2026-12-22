#!/usr/bin/env node
// install.mjs — 新しい PC・クラウド環境の Claude Code の設定を、これ1本でそろえる入口（2026-12-05 一本化）。
//   PC は AI が Remote Control でこの1行を走らせる。クラウドは templates/cloud-env/setup.sh がリポを浅く clone してこれを呼ぶ。
//   hook を足したら、プロジェクトの .claude/settings.json に配線するだけで、PC にもクラウドにも同じものが届く（手書きの一覧は持たない）。
//
// やること（何度走らせても同じ結果。2回目は何も書かない）:
//   1. web-ios-android-relay.mjs を <~/.claude>/hooks/ へ置く（上書き）。隣に web-ios-android-relay.json（この checkout の場所）を書く
//   2. このリポの .claude/settings.json に配線されている hook を、relay 経由のコマンドにして ~/.claude/settings.json の hooks に足す
//      - 同じイベントで同じ hook 名を呼ぶ古い行（~/.claude/hooks/<名前>.mjs を直接呼ぶクラウドの旧 setup.sh の行・
//        別の場所の relay を呼ぶ PC の旧 relay 行など）は消してから、新しい relay 行を1本だけ足す（二重に走らせない）
//      - 同じ matcher のまとまりがあればそこへ、無ければまとまりを新しく作る。ほかの hook・設定には触らない
//   2.5 env の既定（ENV_DEFAULTS）と、auto mode の常設の許可（templates/auto-mode/rules.json → autoMode）を入れる
//   2.6 既定のモデル（MODEL_DEFAULT＝claude-opus-5-5）を、model が未設定の PC だけに入れる（2026-12-05。決定 opus-default-fable-plan）
//   3. 書き換えるときだけ、前の settings.json を settings.json.bak-hooks-relay-<日時> に残す
//   4. このリポの .claude/skills/<名前>/ を <~/.claude>/skills/<名前>/ へ丸ごと写す（2026-11-23）
//      - Personal スキルとして全プロジェクトで効かせるため。正本はリポ側（check-drift の PAIRS と同じ向き）なので上書きする
//      - リポに無い名前のスキル（その PC だけの個人スキル）には触らない。写す前にリポに無いファイルは消さない
//   5. 各AI（Claude・Codex・Gemini/Antigravity・Grok）の共通指示へ、無料リソースの手順の場所を配る（2026-12-20。agents-config --resources-global と同じ処理）
// 使い方:
//   node templates/hooks-relay/install.mjs            # 入れる
//   node templates/hooks-relay/install.mjs --dry-run  # 何を足す・置き換えるかだけ表示（何も書かない）
//   node templates/hooks-relay/install.mjs --claude-dir <dir>   # ~/.claude 以外へ（テスト用。CLAUDE_CONFIG_DIR も見る）
//   node templates/hooks-relay/install.mjs --main-mirror        # PC 用: hook を main だけを置く専用の worktree から読ませる（下の ensureMainMirror）
// ★PC では auto mode が「自分の設定を書き換える操作」として AI の実行を止めることがある（templates/auto-mode/README.md）。
import { readFileSync, writeFileSync, existsSync, copyFileSync, mkdirSync, readdirSync, cpSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { isCheckout, mirrorRoot, SIDECAR_NAME } from './web-ios-android-relay.mjs';
import { applyRules, loadRules } from '../auto-mode/install.mjs';
import { installResources } from '../agents-config/install.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '..', '..');
export const RELAY_FILE = 'web-ios-android-relay.mjs';
const HOOK_IN_PROJECT_RE = /\.claude\/hooks\/([A-Za-z0-9][A-Za-z0-9._-]*\.mjs)/;

/** プロジェクトの settings から [{event, matcher, hookName, timeout, statusMessage}] を取り出す（純関数）。 */
export function projectHookEntries(projectSettings) {
  const out = [];
  const hooks = projectSettings?.hooks || {};
  for (const [event, groups] of Object.entries(hooks)) {
    for (const g of Array.isArray(groups) ? groups : []) {
      for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
        const m = typeof h?.command === 'string' ? HOOK_IN_PROJECT_RE.exec(h.command) : null;
        if (!m) continue;
        const e = { event, matcher: g.matcher, hookName: m[1], timeout: h.timeout, statusMessage: h.statusMessage };
        if (typeof h.if === 'string' && h.if) e.if = h.if; // 関係あるコマンドのときだけ起動する条件（2026-12-05）。relay 行にも同じものを付ける
        out.push(e);
      }
    }
  }
  return out;
}

/** relay 経由で hookName を呼ぶコマンド。 */
export function relayCommand(relayPath, hookName) {
  return `node "${relayPath}" ${hookName}`;
}

function mentionsHook(command, hookName) {
  if (typeof command !== 'string') return false;
  const i = command.indexOf(hookName);
  if (i < 0) return false;
  const before = command[i - 1];
  return before === undefined || /[\s"'/\\]/.test(before);
}

/**
 * user settings に entries を relay 経由で入れた新しいオブジェクトと、足した/既にあった/置き換えた一覧を返す（純関数）。
 * 同じイベントで同じ hook 名を呼ぶ行のうち、いま入れたい relay 行（同じ matcher のまとまり・同じ command・同じ if）と
 * 完全に同じものを1本ずつだけ残し、ほかの行（古い直書き・旧 relay・if の無い古い relay 行）は消す。
 * ★2026-12-05: 1つの hook が if 違いで複数行になる（例: guard-external-actions は push・merge・… の行ごとに if を持つ）ので、
 *   「hook 名ごとに1本」ではなく「(matcher, if) ごとに1本」で数える。
 * replaced: [{ event, hookName, command }]（消した古い行。--dry-run の差分に出す）
 */
export function applyHooks(userSettings, entries, relayPath) {
  const s = structuredClone(userSettings && typeof userSettings === 'object' ? userSettings : {});
  s.hooks = s.hooks && typeof s.hooks === 'object' ? s.hooks : {};
  const added = [];
  const skipped = [];
  const replaced = [];
  const keyOf = (matcher, command, cond) => JSON.stringify([matcher ?? null, command, cond ?? null]);
  // (event, hookName) ごとに、入れたい行の集合
  const wanted = new Map();
  for (const e of entries) {
    const k = `${e.event}\u0000${e.hookName}`;
    if (!wanted.has(k)) wanted.set(k, { event: e.event, hookName: e.hookName, list: [] });
    wanted.get(k).list.push(e);
  }
  for (const { event, hookName, list } of wanted.values()) {
    const want = relayCommand(relayPath, hookName);
    const wantKeys = new Set(list.map((e) => keyOf(e.matcher, want, e.if)));
    const groups = (s.hooks[event] = Array.isArray(s.hooks[event]) ? s.hooks[event] : []);
    const kept = new Set();
    for (const g of groups) {
      if (!Array.isArray(g?.hooks)) continue;
      g.hooks = g.hooks.filter((h) => {
        if (!mentionsHook(h?.command, hookName)) return true;
        const k = keyOf(g.matcher, h.command, h.if);
        if (wantKeys.has(k) && !kept.has(k)) {
          kept.add(k);
          return true;
        }
        replaced.push({ event, hookName, command: h.command, if: h.if });
        return false;
      });
    }
    for (let i = groups.length - 1; i >= 0; i--) {
      if (Array.isArray(groups[i]?.hooks) && groups[i].hooks.length === 0) groups.splice(i, 1);
    }
    for (const e of list) {
      if (kept.has(keyOf(e.matcher, want, e.if))) {
        skipped.push(e);
        continue;
      }
      const hook = { type: 'command' };
      if (e.if !== undefined) hook.if = e.if;
      hook.command = want;
      if (e.timeout !== undefined) hook.timeout = e.timeout;
      if (e.statusMessage !== undefined) hook.statusMessage = e.statusMessage;
      let group = groups.find((g) => g && g.matcher === e.matcher && Array.isArray(g.hooks));
      if (!group) {
        group = e.matcher === undefined ? { hooks: [] } : { matcher: e.matcher, hooks: [] };
        groups.push(group);
      }
      group.hooks.push(hook);
      kept.add(keyOf(e.matcher, want, e.if));
      added.push(e);
    }
  }
  return { settings: s, added, skipped, replaced };
}

/**
 * settings の hooks のうち、呼んでいるスクリプトのファイルが無い行（毎回「見つからない」で失敗して起動の分だけ無駄になる）を返す（2026-12-05）。
 * 会社PCで、文字化けしたパスの hook が道具を使うたびに失敗していた（1回 379ms）。install のたびに知らせて、気づける形にする。
 * 見るのは `node "<絶対パス>.(mjs|cjs|js)"` の形だけ（${CLAUDE_PROJECT_DIR} 等の変数入り・相対パスはここでは判定しない）。
 * @returns {{ event: string, matcher?: string, command: string, file: string }[]}
 */
export function findBrokenHooks(settings, exists = existsSync) {
  const out = [];
  for (const [event, groups] of Object.entries(settings?.hooks || {})) {
    for (const g of Array.isArray(groups) ? groups : []) {
      for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
        const m = typeof h?.command === 'string' ? /^\s*node(?:\.exe)?\s+"([^"$%]+\.(?:mjs|cjs|js))"/.exec(h.command) : null;
        if (!m) continue;
        const file = m[1];
        if (!/^(?:[A-Za-z]:[\\/]|\/)/.test(file)) continue;
        if (!exists(file)) out.push({ event, matcher: g.matcher, command: h.command, file });
      }
    }
  }
  return out;
}

/**
 * 長いセッションの「毎ターン読み直す量」に上限をかける環境変数（2026-12-01）。
 * PC の Opus は 1M 窓のまま自動要約が ~95万トークンまで来ないため、動画制作の長いセッションが
 * 1ターンごとに平均 54万トークンを読み直し、週枠の大半（PC分の約9割がキャッシュ読み）を使っていた。
 * 30万窓にすると要約が ~24万で走り、読み直しが約3分の1になる。クラウドは同じ仕組みで 50万（環境の既定）。
 * 2026-12-08 さらに 20万へ（要約 ~18万。週95%の分析で、1呼び出しごとの読み直し ~25万が主因だった）。
 * ★2026-12-10 20万は逆効果だったので 30万へ戻した。毎回かならず入る土台（システム・道具の一覧・遅延ツール名・MCP の説明・
 * スキル一覧・CLAUDE.md の連鎖）だけで約16.6万トークンあり、20万窓（要約 ~17.1万）では要約しても空きが ~5K しか残らない。
 * 2ターンごとに要約→16.6万の書き直しになり、tsuioku の1会話で要約143回・使用クレジット $50 が約1.5時間で尽きた。
 * 窓を下げる前に BASELINE_CONTEXT_TOKENS との差（MIN_COMPACT_HEADROOM 以上）を確かめる。テストが止める。
 * 既に値がある PC は人の決めた値として上書きしない。ただし SUPERSEDED_ENV に載る「以前の既定値」は新しい既定へ置き換える。
 */
export const ENV_DEFAULTS = Object.freeze({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '300000' });
/** 以前このスクリプトが入れた既定値。これと同じ値は人の決めた値ではないので、新しい既定へ置き換える。 */
export const SUPERSEDED_ENV = Object.freeze({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: Object.freeze(['200000']) });
/** 要約の直後でも残る土台の大きさ（2026-12-10 会社PCの実測 164.6K〜168.0K）。道具やコネクタを足したら測り直す。 */
export const BASELINE_CONTEXT_TOKENS = 168000;
/** 要約が走る位置は窓の約 85.5%（20万窓で ~17.1万）。そこと土台の差がこれより小さい窓は、要約が空回りする。 */
export const COMPACT_TRIGGER_RATIO = 0.855;
export const MIN_COMPACT_HEADROOM = 60000;
/** 窓の値で、要約が走るまでに土台の上へ積める量（トークン）。 */
export function compactHeadroom(windowTokens, baseline = BASELINE_CONTEXT_TOKENS) {
  return Math.floor(Number(windowTokens) * COMPACT_TRIGGER_RATIO) - baseline;
}

/**
 * user settings の env に ENV_DEFAULTS の欠けている分だけ足す（純関数）。
 * 走らせている環境の変数に既に値があるもの（クラウドの環境の既定 500000 など）は、環境が決めた値として足さない
 * （settings.json の env はそれを上書きしてしまう。2026-12-05 クラウドへ同じ入口を使うようにしたときに追加）。
 */
export function applyEnv(userSettings, defaults = ENV_DEFAULTS, processEnv = {}) {
  const s = structuredClone(userSettings && typeof userSettings === 'object' ? userSettings : {});
  s.env = s.env && typeof s.env === 'object' ? s.env : {};
  const added = [];
  for (const [k, v] of Object.entries(defaults)) {
    // 走らせている Claude のセッションは settings.json の env を受け継ぐので、以前の既定値（200000 など）は環境が決めた値ではない（2026-12-13 会社PCで置き換わらなかった）
    const fromEnv = processEnv[k];
    if (fromEnv !== undefined && fromEnv !== '' && !(SUPERSEDED_ENV[k] || []).includes(String(fromEnv))) continue;
    if (s.env[k] === undefined || s.env[k] === '' || (SUPERSEDED_ENV[k] || []).includes(String(s.env[k]))) {
      s.env[k] = v;
      added.push(k);
    }
  }
  if (Object.keys(s.env).length === 0) delete s.env;
  return { settings: s, added };
}

/**
 * 既定のモデル（2026-11-11 りんく「全体採用に」: 既定は Opus、深い設計のときだけ同じ会話で Fable に切り替えて戻す）。
 * プロジェクトの .claude/settings.json の model と同じ値。templates/diagnostics/check-default-model.mjs が揃っているかを見る。
 */
export const MODEL_DEFAULT = 'claude-opus-5-5';

/**
 * user settings に model が無ければ MODEL_DEFAULT を足す（純関数）。
 * 足さないとき: 既に model がある（人が決めた値）／ANTHROPIC_MODEL が環境にある（起動側が決めた値）／
 * クラウドのセッション（CLAUDE_CODE_REMOTE=true。モデルは claude.ai の画面で選ぶので、設定で上書きしない）。
 */
export function applyModel(userSettings, model = MODEL_DEFAULT, processEnv = {}) {
  const s = structuredClone(userSettings && typeof userSettings === 'object' ? userSettings : {});
  const skip = (typeof s.model === 'string' && s.model) || processEnv.ANTHROPIC_MODEL || processEnv.CLAUDE_CODE_REMOTE === 'true';
  if (skip) return { settings: s, added: false };
  s.model = model;
  return { settings: s, added: true };
}

/** リポの .claude/skills/ 直下のスキル名（SKILL.md があるフォルダだけ）。 */
export function repoSkillNames(repoRoot) {
  const base = join(repoRoot, '.claude', 'skills');
  if (!existsSync(base)) return [];
  return readdirSync(base, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(base, d.name, 'SKILL.md')))
    .map((d) => d.name)
    .sort();
}

/** リポのスキルを <claudeDir>/skills/ へ写す。戻り値は写したスキル名。 */
export function syncSkills({ repoRoot, claudeDir, dryRun = false, log = console.log }) {
  const names = repoSkillNames(repoRoot);
  for (const name of names) {
    log(`[hooks-relay] スキル${dryRun ? '（写す予定）' : ''}: ${name} → ${join(claudeDir, 'skills', name)}`);
    if (dryRun) continue;
    cpSync(join(repoRoot, '.claude', 'skills', name), join(claudeDir, 'skills', name), { recursive: true, force: true });
  }
  return names;
}

/** バックアップの名前に付ける日時（ローカル時刻・YYYYMMDD-HHMMSS）。 */
export function backupStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function parseArgs(argv) {
  const o = { dryRun: false, claudeDir: null, mainMirror: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') o.dryRun = true;
    else if (argv[i] === '--main-mirror') o.mainMirror = true;
    else if (argv[i] === '--claude-dir') o.claudeDir = argv[++i];
  }
  return o;
}

/**
 * 書いた後に、入れた物が本当にその場所に在るかを確かめ、無ければ失敗させる（2026-12-05・Issue #353。
 * kimito-link-reply-suggest #796 で、日本語を含むパスが文字化けしたまま settings.json に書かれ、
 * hook が道具を使うたびに「見つからない」で失敗していた。同じ壊れ方を書いた直後に止める）。
 * 見るもの: relay の写し・checkout の記録・記録した checkout・settings.json の relay 行が指すファイル。
 */
export function verifyInstalled({ target, relayPath, repoRoot }, exists = existsSync) {
  const missing = [];
  if (!exists(relayPath)) missing.push(relayPath);
  const record = join(dirname(relayPath), 'web-ios-android-relay.json');
  if (!exists(record)) missing.push(record);
  else {
    const root = JSON.parse(readFileSync(record, 'utf8').replace(/^\uFEFF/, '')).root;
    if (!exists(join(root, '.claude', 'settings.json'))) missing.push(join(root, '.claude', 'settings.json'));
  }
  if (!exists(resolve(repoRoot))) missing.push(resolve(repoRoot));
  if (exists(target)) {
    const written = JSON.parse(readFileSync(target, 'utf8').replace(/^\uFEFF/, ''));
    for (const b of findBrokenHooks(written, exists)) {
      if (b.command.includes(RELAY_FILE)) missing.push(b.file);
    }
  }
  if (missing.length) {
    throw new Error(`書いた後の確かめで、在るはずのファイルが無い（パスの文字化け等）: ${[...new Set(missing)].join(' / ')}`);
  }
}

/**
 * main だけを置く専用の worktree（<github>/_worktrees/web-ios-android/main-latest、HEAD は切り離し）を作るか、origin/main に合わせる。
 * ★なぜ（#292・Issue #335 の決定 2026-12-05）: relay が作業中の本体 checkout から hook を読むと、本体が作業ブランチにいる間は
 *   main に入った hook が効かず、書きかけの hook が全プロジェクトに効く（12/15 も本体が main より8コミット遅れで #451 が効かなかった）。
 *   origin/main をキャッシュへ展開する案（#293）は採らない: hook が lib/ を相対 import するので worktree の方が単純で壊れにくい。
 * 置き場所は github 直下の決まり（_worktrees）に従い、.keep-worktree を置いて disk-janitor の片づけから外す（#450）。
 * @returns {string} worktree の場所
 */
export function ensureMainMirror({ repoRoot = REPO_ROOT, git = (cwd, args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180000 }).trim(), log = console.log } = {}) {
  const common = resolve(repoRoot, git(repoRoot, ['rev-parse', '--git-common-dir']));
  const mainTree = dirname(common); // 本体の作業ツリー（repoRoot が worktree でも本体の場所を出す）
  const mirror = join(dirname(mainTree), '_worktrees', 'web-ios-android', 'main-latest');
  git(repoRoot, ['fetch', '--quiet', 'origin', 'main']);
  if (existsSync(join(mirror, '.git'))) {
    git(mirror, ['checkout', '--quiet', '--detach', 'origin/main']);
    log(`[hooks-relay] main-latest を origin/main に合わせた: ${mirror}`);
  } else {
    mkdirSync(dirname(mirror), { recursive: true });
    git(repoRoot, ['worktree', 'add', '--detach', mirror, 'origin/main']);
    log(`[hooks-relay] main-latest を作った（HEAD は切り離し）: ${mirror}`);
  }
  const keep = join(mirror, '.keep-worktree');
  if (!existsSync(keep)) writeFileSync(keep, 'used by hooks-relay (main-latest for hooks); disk-janitor keeps this folder\n');
  return mirror;
}

/** 実際に入れる（テストからも呼ぶ）。戻り値は結果の要約。 */
export function install({ claudeDir, dryRun = false, repoRoot = REPO_ROOT, log = console.log, processEnv = process.env, resources = !claudeDir && !process.env.CLAUDE_CONFIG_DIR, mainMirror = false, mirrorFn = ensureMainMirror } = {}) {
  const dir = resolve(claudeDir || process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'));
  const hooksDir = join(dir, 'hooks');
  const relayPath = join(hooksDir, RELAY_FILE);
  const target = join(dir, 'settings.json');

  const projectSettings = JSON.parse(readFileSync(join(repoRoot, '.claude', 'settings.json'), 'utf8'));
  const entries = projectHookEntries(projectSettings);

  let userSettings = {};
  if (existsSync(target)) {
    try {
      // 先頭の BOM（PowerShell の Set-Content/Out-File で書いた settings.json に付く）を外してから読む。Claude Code 本体は BOM 付きでも読める。
      userSettings = JSON.parse(readFileSync(target, 'utf8').replace(/^﻿/, ''));
    } catch (e) {
      throw new Error(`${target} が JSON として読めないので触りません: ${e.message}`);
    }
  }
  const hooked = applyHooks(userSettings, entries, relayPath);
  const { added, skipped, replaced } = hooked;
  const enved = applyEnv(hooked.settings, ENV_DEFAULTS, processEnv);
  const envAdded = enved.added;
  const modeled = applyModel(enved.settings, MODEL_DEFAULT, processEnv);
  if (modeled.added) log(`[hooks-relay] 既定のモデルを入れる: model=${MODEL_DEFAULT}`);
  const settings = applyRules(modeled.settings, loadRules());
  const autoModeChanged = JSON.stringify(settings.autoMode) !== JSON.stringify(modeled.settings.autoMode);
  for (const k of envAdded) log(`[hooks-relay] env を足す: ${k}=${settings.env[k]}`);

  for (const r of replaced) log(`[hooks-relay] 古い行を消す: ${r.event} ${r.hookName} ← ${r.command}`);
  for (const e of added) log(`[hooks-relay] 足す: ${e.event} ${e.matcher ?? '(全て)'}${e.if ? ` if ${e.if}` : ''} → ${relayCommand(relayPath, e.hookName)}`);
  for (const e of skipped) log(`[hooks-relay] 既にある: ${e.event} ${e.matcher ?? '(全て)'} → ${e.hookName}`);
  if (autoModeChanged) log('[hooks-relay] autoMode に常設の許可を入れる（templates/auto-mode/rules.json・既定の $defaults は残す）');
  for (const b of findBrokenHooks(settings)) {
    log(`[hooks-relay] ★注意: 呼んでいるファイルが無い hook（道具を使うたびに失敗して重くなる。直すか消す）: ${b.event} ${b.matcher ?? '(全て)'} → ${b.file}`);
  }
  const changed = JSON.stringify(settings) !== JSON.stringify(userSettings);
  const skills = syncSkills({ repoRoot, claudeDir: dir, dryRun, log });
  // 新しい PC でもこの1本で、どの AI にも無料リソースの入口が届くようにする（別の場所を指す --claude-dir のテストでは本物のホームに触らない）
  if (resources) installResources({ kit: resolve(repoRoot), dryRun, log, env: processEnv });
  const summary = { target, relayPath, added, skipped, replaced, envAdded, modelAdded: modeled.added, autoModeChanged, skills };
  if (dryRun) {
    log(`[hooks-relay] --dry-run: 何も書いていません（足す ${added.length} 件・古い行を消す ${replaced.length} 件・既にある ${skipped.length} 件・settings.json は${changed ? '変わる' : '変わらない'}・relay の置き場所 ${relayPath}）`);
    return { ...summary, wrote: false, backup: null };
  }

  mkdirSync(hooksDir, { recursive: true });
  copyFileSync(join(HERE, RELAY_FILE), relayPath);
  // 記録: --main-mirror なら main-latest を mirror として書く。付けずに走らせ直しても、既にある mirror の記録は外さない
  //   （外すと本体の作業ブランチの hook に戻る＝#292 の再発）。
  const existingMirror = mirrorRoot(hooksDir);
  let record = { root: resolve(repoRoot) };
  if (mainMirror) record = { root: mirrorFn({ repoRoot, log }), mirror: true };
  else if (existingMirror && isCheckout(existingMirror)) {
    record = { root: existingMirror, mirror: true };
    log(`[hooks-relay] 記録は main-latest のまま（${existingMirror}）`);
  }
  writeFileSync(join(hooksDir, SIDECAR_NAME), JSON.stringify(record, null, 2) + '\n');
  let backup = null;
  if (changed) {
    if (existsSync(target)) {
      backup = `${target}.bak-hooks-relay-${backupStamp()}`;
      copyFileSync(target, backup);
    }
    mkdirSync(dir, { recursive: true });
    writeFileSync(target, JSON.stringify(settings, null, 2) + '\n');
  }
  verifyInstalled({ target, relayPath, repoRoot });
  log(`[hooks-relay] OK: relay を ${relayPath} に置き、${target} に ${added.length} 件足し・古い行 ${replaced.length} 件を消し・env ${envAdded.length} 件・autoMode ${autoModeChanged ? '更新' : 'そのまま'}（既にある ${skipped.length} 件はそのまま${backup ? `・前の設定は ${backup}` : changed ? '・settings.json を新しく作成' : '・書き換えなし'}）`);
  return { ...summary, wrote: changed, backup };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    install(parseArgs(process.argv.slice(2)));
  } catch (e) {
    console.error(`[hooks-relay] ${e.message}`);
    process.exit(1);
  }
}
