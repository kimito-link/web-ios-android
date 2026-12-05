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
//   3. 書き換えるときだけ、前の settings.json を settings.json.bak-hooks-relay-<日時> に残す
//   4. このリポの .claude/skills/<名前>/ を <~/.claude>/skills/<名前>/ へ丸ごと写す（2026-11-23）
//      - Personal スキルとして全プロジェクトで効かせるため。正本はリポ側（check-drift の PAIRS と同じ向き）なので上書きする
//      - リポに無い名前のスキル（その PC だけの個人スキル）には触らない。写す前にリポに無いファイルは消さない
// 使い方:
//   node templates/hooks-relay/install.mjs            # 入れる
//   node templates/hooks-relay/install.mjs --dry-run  # 何を足す・置き換えるかだけ表示（何も書かない）
//   node templates/hooks-relay/install.mjs --claude-dir <dir>   # ~/.claude 以外へ（テスト用。CLAUDE_CONFIG_DIR も見る）
// ★PC では auto mode が「自分の設定を書き換える操作」として AI の実行を止めることがある（templates/auto-mode/README.md）。
import { readFileSync, writeFileSync, existsSync, copyFileSync, mkdirSync, readdirSync, cpSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { applyRules, loadRules } from '../auto-mode/install.mjs';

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
        out.push({ event, matcher: g.matcher, hookName: m[1], timeout: h.timeout, statusMessage: h.statusMessage });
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
 * 同じイベントで同じ hook 名を呼ぶ行のうち、いまの relay 行と完全に同じもの1本だけを残し、ほかの行（古い直書き・旧 relay）は消す。
 * replaced: [{ event, hookName, command }]（消した古い行。--dry-run の差分に出す）
 */
export function applyHooks(userSettings, entries, relayPath) {
  const s = structuredClone(userSettings && typeof userSettings === 'object' ? userSettings : {});
  s.hooks = s.hooks && typeof s.hooks === 'object' ? s.hooks : {};
  const added = [];
  const skipped = [];
  const replaced = [];
  for (const e of entries) {
    const want = relayCommand(relayPath, e.hookName);
    const groups = (s.hooks[e.event] = Array.isArray(s.hooks[e.event]) ? s.hooks[e.event] : []);
    let kept = false;
    for (const g of groups) {
      if (!Array.isArray(g?.hooks)) continue;
      g.hooks = g.hooks.filter((h) => {
        if (!mentionsHook(h?.command, e.hookName)) return true;
        if (h.command === want && !kept) {
          kept = true;
          return true;
        }
        replaced.push({ event: e.event, hookName: e.hookName, command: h.command });
        return false;
      });
    }
    for (let i = groups.length - 1; i >= 0; i--) {
      if (Array.isArray(groups[i]?.hooks) && groups[i].hooks.length === 0) groups.splice(i, 1);
    }
    if (kept) {
      skipped.push(e);
      continue;
    }
    const hook = { type: 'command', command: want };
    if (e.timeout !== undefined) hook.timeout = e.timeout;
    if (e.statusMessage !== undefined) hook.statusMessage = e.statusMessage;
    let group = groups.find((g) => g && g.matcher === e.matcher && Array.isArray(g.hooks));
    if (!group) {
      group = e.matcher === undefined ? { hooks: [] } : { matcher: e.matcher, hooks: [] };
      groups.push(group);
    }
    group.hooks.push(hook);
    added.push(e);
  }
  return { settings: s, added, skipped, replaced };
}

/**
 * 長いセッションの「毎ターン読み直す量」に上限をかける環境変数（2026-12-01）。
 * PC の Opus は 1M 窓のまま自動要約が ~95万トークンまで来ないため、動画制作の長いセッションが
 * 1ターンごとに平均 54万トークンを読み直し、週枠の大半（PC分の約9割がキャッシュ読み）を使っていた。
 * 30万窓にすると要約が ~24万で走り、読み直しが約3分の1になる。クラウドは同じ仕組みで 50万（環境の既定）。
 * 既に値がある PC は人の決めた値として上書きしない。
 */
export const ENV_DEFAULTS = Object.freeze({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '300000' });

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
    if (processEnv[k] !== undefined && processEnv[k] !== '') continue;
    if (s.env[k] === undefined || s.env[k] === '') {
      s.env[k] = v;
      added.push(k);
    }
  }
  if (Object.keys(s.env).length === 0) delete s.env;
  return { settings: s, added };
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
  const o = { dryRun: false, claudeDir: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') o.dryRun = true;
    else if (argv[i] === '--claude-dir') o.claudeDir = argv[++i];
  }
  return o;
}

/** 実際に入れる（テストからも呼ぶ）。戻り値は結果の要約。 */
export function install({ claudeDir, dryRun = false, repoRoot = REPO_ROOT, log = console.log, processEnv = process.env } = {}) {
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
  const settings = applyRules(enved.settings, loadRules());
  const autoModeChanged = JSON.stringify(settings.autoMode) !== JSON.stringify(enved.settings.autoMode);
  for (const k of envAdded) log(`[hooks-relay] env を足す: ${k}=${settings.env[k]}`);

  for (const r of replaced) log(`[hooks-relay] 古い行を消す: ${r.event} ${r.hookName} ← ${r.command}`);
  for (const e of added) log(`[hooks-relay] 足す: ${e.event} ${e.matcher ?? '(全て)'} → ${relayCommand(relayPath, e.hookName)}`);
  for (const e of skipped) log(`[hooks-relay] 既にある: ${e.event} ${e.matcher ?? '(全て)'} → ${e.hookName}`);
  if (autoModeChanged) log('[hooks-relay] autoMode に常設の許可を入れる（templates/auto-mode/rules.json・既定の $defaults は残す）');
  const changed = JSON.stringify(settings) !== JSON.stringify(userSettings);
  const skills = syncSkills({ repoRoot, claudeDir: dir, dryRun, log });
  const summary = { target, relayPath, added, skipped, replaced, envAdded, autoModeChanged, skills };
  if (dryRun) {
    log(`[hooks-relay] --dry-run: 何も書いていません（足す ${added.length} 件・古い行を消す ${replaced.length} 件・既にある ${skipped.length} 件・settings.json は${changed ? '変わる' : '変わらない'}・relay の置き場所 ${relayPath}）`);
    return { ...summary, wrote: false, backup: null };
  }

  mkdirSync(hooksDir, { recursive: true });
  copyFileSync(join(HERE, RELAY_FILE), relayPath);
  writeFileSync(join(hooksDir, 'web-ios-android-relay.json'), JSON.stringify({ root: resolve(repoRoot) }, null, 2) + '\n');
  let backup = null;
  if (changed) {
    if (existsSync(target)) {
      backup = `${target}.bak-hooks-relay-${backupStamp()}`;
      copyFileSync(target, backup);
    }
    mkdirSync(dir, { recursive: true });
    writeFileSync(target, JSON.stringify(settings, null, 2) + '\n');
  }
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
