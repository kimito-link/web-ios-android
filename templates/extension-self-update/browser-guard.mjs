// browser-guard.mjs — 展開した拡張を配布先フォルダへ入れ替える前に「いま止めるべきブラウザがあるか」を決める。
//
// なぜ要るか(2026-12-05・tsuioku-no-kirameki.com#867 / web-ios-android#344):
//   追憶の `copy:ext` は Chrome 系のプロセスが1つでも動いていれば止めていたため、
//   普段の Chrome の常駐・拡張の入っていない Brave・AI の試験用ブラウザ(Playwright・puppeteer)まで数え、
//   毎回「ブラウザを閉じて」と人に頼むことになった。
// 決めたこと(#344):
//   止めるのは「配布先フォルダ(例 C:\nicolive-ext)を読み込んでいるプロファイルのブラウザ」が動いているときだけ。
//   数えないもの: --user-data-dir が一時フォルダ・D:\ai-scratch・puppeteer/Playwright のもの、拡張の入っていないプロファイル。
//   常駐だけ(窓なし)の普段の Chrome は、入れ替えて版がそろうと確かめるまでは「止める」側に残す。
//   AI が普段の Chrome を閉じる(CDP の Browser.close)は採らない(11-verification-rules「AI は人の普段の Chrome に繋がない」)。
//
// 中身:
//   decideBrowserBusy(processes, opts) … プロセス一覧 → 止める/止めない。純粋な関数(ファイルもプロセスも触らない)。
//   readProfileHasExtension(userDataDir, extensionDir) … 各プロファイルの Preferences / Secure Preferences に拡張のパスがあるか。
//   listBrowserProcesses() … OS からブラウザのプロセス一覧(名前・引数)を取る。取れなければ例外(=止める)。
//   recordBusyStop(stateFile, entry) / summarizeBusyStops(state, now) … 人の手で止まった回数の記録と直近7日の集計。
// 判定しないこと: 窓があるか(常駐かどうか)・拡張が有効か無効か・プロファイルのロックファイル。
//
// 拡張のリポへは、このファイルと browser-guard.test.mjs を scripts/ へそのまま写す(配布境界をまたぐ意図的な複製)。
// 直すときはキット側を先に直す。

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

/** Chromium 系の実行ファイル名(拡張子なし・小文字)。 */
export const CHROMIUM_NAMES = ['chrome', 'chromium', 'msedge', 'brave', 'vivaldi', 'opera', 'headless_shell'];

/** --user-data-dir を付けずに起動したときの既定の場所(Windows の %LOCALAPPDATA% からの相対)。 */
const DEFAULT_USER_DATA = {
  chrome: 'Google\\Chrome\\User Data',
  chromium: 'Chromium\\User Data',
  msedge: 'Microsoft\\Edge\\User Data',
  brave: 'BraveSoftware\\Brave-Browser\\User Data',
  vivaldi: 'Vivaldi\\User Data',
};

/** パスの比較用: 引用符を外し、区切りを / に、小文字に、末尾の / を落とす。 */
export function normPath(p) {
  return String(p || '').trim().replace(/^"|"$/g, '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function baseName(name) {
  return String(name || '').replace(/\\/g, '/').split('/').pop().toLowerCase().replace(/\.exe$/, '');
}

/** コマンドラインから --name=value / --name="value" / "--name=value" を取り出す。無ければ null。 */
export function argValue(commandLine, name) {
  const cmd = String(commandLine || '');
  const key = `--${name}=`;
  const at = cmd.toLowerCase().indexOf(key.toLowerCase());
  if (at < 0) return null;
  const start = at + key.length;
  if (cmd[at - 1] === '"') { const end = cmd.indexOf('"', start); return cmd.slice(start, end < 0 ? undefined : end); }
  if (cmd[start] === '"') { const end = cmd.indexOf('"', start + 1); return cmd.slice(start + 1, end < 0 ? undefined : end); }
  return cmd.slice(start).split(/\s/)[0];
}

/** AI・自動化の使い捨てプロファイルか。理由(文字列)か null を返す。 */
export function throwawayProfileReason(userDataDir, { tempDirs = [] } = {}) {
  const p = normPath(userDataDir);
  if (!p) return null;
  if (/(^|\/)puppeteer_dev_(chrome_)?profile-/.test(p)) return 'puppeteer のプロファイル';
  if (/(^|\/)playwright[_-]/.test(p) || p.includes('/ms-playwright/')) return 'Playwright のプロファイル';
  if (/^d:\/ai-scratch(\/|$)/.test(p)) return 'AI の作業フォルダ(D:\\ai-scratch)';
  if (/\/appdata\/local\/temp(\/|$)/.test(p) || /^\/tmp(\/|$)/.test(p) || /^\/var\/folders\//.test(p)) return '一時フォルダ';
  for (const t of tempDirs) {
    const tp = normPath(t);
    if (tp && (p === tp || p.startsWith(`${tp}/`))) return '一時フォルダ';
  }
  return null;
}

/**
 * プロセス一覧から「配布を止めるか」を決める。分からないものは止める側に倒す。
 * @param {Array<{name:string, commandLine?:string, pid?:number}>} processes
 * @param {object} opts
 * @param {string} opts.extensionDir 配布先(拡張を読み込んでいるフォルダ)。例 'C:/nicolive-ext'
 * @param {(userDataDir:string) => boolean|null} opts.profileHasExtension そのプロファイルが拡張を読み込んでいるか(null=分からない)。
 * @param {string} [opts.localAppData] %LOCALAPPDATA%。--user-data-dir の無い起動の既定の場所を出すのに使う。
 * @param {string[]} [opts.tempDirs] 一時フォルダ(os.tmpdir() など)。
 */
export function decideBrowserBusy(processes, { extensionDir, profileHasExtension, localAppData = '', tempDirs = [] } = {}) {
  if (!Array.isArray(processes)) throw new Error('プロセス一覧が配列ではありません。');
  if (!extensionDir) throw new Error('extensionDir(配布先)が要ります。');
  if (typeof profileHasExtension !== 'function') throw new Error('profileHasExtension が要ります。');
  const ext = normPath(extensionDir);
  const blocking = [];
  const ignored = [];
  const cache = new Map();
  const hasExt = (dir) => {
    const key = normPath(dir);
    if (!cache.has(key)) {
      let v;
      try { v = profileHasExtension(dir); } catch { v = null; }
      cache.set(key, v);
    }
    return cache.get(key);
  };

  for (const proc of processes) {
    const name = baseName(proc?.name);
    if (!CHROMIUM_NAMES.includes(name)) continue;
    const cmd = String(proc.commandLine || '');
    const item = (reason) => ({ pid: proc.pid, name, reason });

    if (name === 'headless_shell') { ignored.push(item('Playwright の headless_shell')); continue; }
    // 子プロセス(renderer・gpu・crashpad など)は親のブラウザ本体で数える。
    if (/(^|\s|")--type=/.test(cmd)) { ignored.push(item('子プロセス(--type=)')); continue; }

    const loaded = argValue(cmd, 'load-extension');
    if (loaded && loaded.split(',').some((d) => normPath(d) === ext)) { blocking.push(item('--load-extension で配布先を読み込んでいる')); continue; }

    const explicitDir = argValue(cmd, 'user-data-dir');
    const throwaway = throwawayProfileReason(explicitDir, { tempDirs });
    if (throwaway) { ignored.push(item(throwaway)); continue; }

    let userDataDir = explicitDir;
    if (!userDataDir) {
      const rel = DEFAULT_USER_DATA[name];
      if (!rel || !localAppData) { blocking.push(item('プロファイルの場所が分からない(止める側に倒す)')); continue; }
      userDataDir = `${String(localAppData).replace(/[\\/]+$/, '')}\\${rel}`;
    }
    const has = hasExt(userDataDir);
    if (has === false) { ignored.push(item(`拡張の入っていないプロファイル: ${userDataDir}`)); continue; }
    blocking.push(item(has === true ? `配布先を読み込んでいるプロファイル: ${userDataDir}` : `プロファイルを読めない(止める側に倒す): ${userDataDir}`));
  }
  return { busy: blocking.length > 0, blocking, ignored };
}

/**
 * User Data の各プロファイルの Secure Preferences / Preferences に、拡張のパスがあるか。
 * true = ある / false = どのプロファイルにも無い / null = 読めない(止める側に倒すため)。
 * 展開して読み込んだ拡張は extensions.settings.<ID>.path に絶対パスで入る。
 */
export function readProfileHasExtension(userDataDir, extensionDir, fs = { existsSync, readdirSync, readFileSync }) {
  if (!userDataDir || !fs.existsSync(userDataDir)) return null;
  let entries;
  try { entries = fs.readdirSync(userDataDir, { withFileTypes: true }); } catch { return null; }
  const want = normPath(extensionDir);
  let readAny = false;
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    for (const file of ['Secure Preferences', 'Preferences']) {
      const path = join(userDataDir, e.name, file);
      if (!fs.existsSync(path)) continue;
      let json;
      try { json = JSON.parse(fs.readFileSync(path, 'utf8')); } catch { continue; }
      readAny = true;
      for (const s of Object.values(json?.extensions?.settings || {})) {
        if (s && typeof s.path === 'string' && normPath(s.path) === want) return true;
      }
    }
  }
  return readAny ? false : null;
}

/** OS からブラウザのプロセス一覧(名前・引数)を取る。取れなければ例外(呼び出し側は止める)。 */
export function listBrowserProcesses(platform = process.platform, run = spawnSync) {
  if (platform === 'win32') {
    const names = CHROMIUM_NAMES.map((n) => `'${n}.exe'`).join(',');
    const command = `$ErrorActionPreference='Stop'; ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object { $_.Name -in @(${names}) } | Select-Object ProcessId,Name,CommandLine)`;
    const r = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) throw new Error('ブラウザのプロセス一覧を取れません。配布しません。');
    const text = String(r.stdout || '').trim();
    if (!text) throw new Error('ブラウザのプロセス一覧が空の応答でした。配布しません。');
    const parsed = JSON.parse(text);
    return (Array.isArray(parsed) ? parsed : [parsed]).map((p) => ({ pid: p.ProcessId, name: p.Name, commandLine: p.CommandLine || '' }));
  }
  const r = run('ps', ['-A', '-o', 'pid=,args='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error('ブラウザのプロセス一覧を取れません。配布しません。');
  return String(r.stdout || '').split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
    const m = line.match(/^(\d+)\s+(\S+)(.*)$/);
    return m ? { pid: Number(m[1]), name: m[2], commandLine: `${m[2]}${m[3]}` } : null;
  }).filter(Boolean);
}

/** 人の手で止まった1回を状態ファイル(JSON)に足す。直近200件だけ残す。 */
export function recordBusyStop(stateFile, entry, fs = { existsSync, readFileSync, writeFileSync, mkdirSync }) {
  let state = { stops: [] };
  if (fs.existsSync(stateFile)) {
    try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { state = { stops: [] }; }
  }
  if (!Array.isArray(state.stops)) state.stops = [];
  state.stops.push({ at: entry.at, blocking: (entry.blocking || []).map((b) => b.reason) });
  state.stops = state.stops.slice(-200);
  fs.mkdirSync(dirname(stateFile), { recursive: true });
  fs.writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`);
  return state;
}

/** 直近7日に止まった回数。0 でなければ Issue に書く(書くのは呼び出し側)。 */
export function summarizeBusyStops(state, now = new Date()) {
  const since = now.getTime() - 7 * 24 * 60 * 60 * 1000;
  const recent = (state?.stops || []).filter((s) => Date.parse(s.at) >= since);
  return { count: recent.length, since: new Date(since).toISOString(), recent };
}
