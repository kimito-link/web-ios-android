// browser-guard.test.mjs — browser-guard.mjs の試験。拡張のリポへ写すときは import 先のパスだけ直す。
// 入力は tsuioku-no-kirameki.com#867 で実際に止まったプロセス(2026-12-05: 常駐 Chrome・Brave・Playwright・puppeteer)を元にした。
import { describe, expect, test } from 'vitest';
import { argValue, decideBrowserBusy, listBrowserProcesses, readProfileHasExtension, summarizeBusyStops, throwawayProfileReason } from './browser-guard.mjs';

const LOCAL = 'C:\\Users\\rink\\AppData\\Local';
const CHROME_UD = `${LOCAL}\\Google\\Chrome\\User Data`;
const BRAVE_UD = `${LOCAL}\\BraveSoftware\\Brave-Browser\\User Data`;
const opts = (has) => ({
  extensionDir: 'C:/nicolive-ext',
  localAppData: LOCAL,
  tempDirs: [`${LOCAL}\\Temp`],
  profileHasExtension: (dir) => has[dir] ?? null,
});

const resident = { pid: 10, name: 'chrome.exe', commandLine: '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --no-startup-window /prefetch:5' };
const residentChild = { pid: 11, name: 'chrome.exe', commandLine: '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --type=crashpad-handler "--user-data-dir=C:\\Users\\rink\\AppData\\Local\\Google\\Chrome\\User Data"' };
const brave = { pid: 20, name: 'brave.exe', commandLine: '"C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe"' };
const playwright = { pid: 30, name: 'chrome.exe', commandLine: 'C:\\Users\\rink\\AppData\\Local\\ms-playwright\\chromium-1200\\chrome-win\\chrome.exe --enable-automation --user-data-dir=D:\\ai-scratch\\verify-ext\\profile --remote-debugging-pipe' };
const puppeteer = { pid: 40, name: 'chrome.exe', commandLine: 'chrome.exe --headless=new "--user-data-dir=C:\\Users\\rink\\AppData\\Local\\Temp\\puppeteer_dev_chrome_profile-AbC123"' };
const headless = { pid: 50, name: 'headless_shell.exe', commandLine: 'headless_shell.exe --user-data-dir=C:\\x' };
const notepad = { pid: 60, name: 'notepad.exe', commandLine: 'notepad.exe' };

describe('decideBrowserBusy — #867 の実例', () => {
  test('Brave(拡張なし)・Playwright・puppeteer・headless_shell・子プロセス・関係ないプロセスでは止めない', () => {
    const r = decideBrowserBusy([brave, playwright, puppeteer, headless, notepad, residentChild], opts({ [BRAVE_UD]: false }));
    expect(r.busy).toBe(false);
    expect(r.blocking).toEqual([]);
    expect(r.ignored.map((i) => i.pid).sort()).toEqual([11, 20, 30, 40, 50]);
  });

  test('拡張を読み込んでいる普段の Chrome の常駐は止める(入れ替えで版がそろうと確かめるまで)', () => {
    const r = decideBrowserBusy([resident, brave, playwright], opts({ [CHROME_UD]: true, [BRAVE_UD]: false }));
    expect(r.busy).toBe(true);
    expect(r.blocking.map((b) => b.pid)).toEqual([10]);
  });

  test('拡張の入っていない普段の Chrome は止めない', () => {
    expect(decideBrowserBusy([resident], opts({ [CHROME_UD]: false })).busy).toBe(false);
  });

  test('プロファイルを読めない・判定で例外のときは止める側に倒す', () => {
    expect(decideBrowserBusy([resident], opts({})).busy).toBe(true);
    expect(decideBrowserBusy([resident], { ...opts({}), profileHasExtension: () => { throw new Error('x'); } }).busy).toBe(true);
  });

  test('--load-extension で配布先を読み込んでいれば、AI 用のフォルダでも止める', () => {
    const p = { pid: 70, name: 'chrome.exe', commandLine: 'chrome.exe --user-data-dir=D:\\ai-scratch\\x --load-extension=C:\\nicolive-ext' };
    expect(decideBrowserBusy([p], opts({})).busy).toBe(true);
  });

  test('既定の場所が分からないブラウザ(Opera・LOCALAPPDATA なし)は止める', () => {
    expect(decideBrowserBusy([{ pid: 80, name: 'opera.exe', commandLine: 'opera.exe' }], opts({})).busy).toBe(true);
    expect(decideBrowserBusy([resident], { ...opts({ [CHROME_UD]: false }), localAppData: '' }).busy).toBe(true);
  });

  test('入力が壊れていれば例外(呼び出し側は止める)', () => {
    expect(() => decideBrowserBusy(null, opts({}))).toThrow();
    expect(() => decideBrowserBusy([], { profileHasExtension: () => false })).toThrow();
  });
});

describe('部品', () => {
  test('argValue は引用符の付け方3通りを取る', () => {
    expect(argValue('x "--user-data-dir=C:\\a b\\c" --y', 'user-data-dir')).toBe('C:\\a b\\c');
    expect(argValue('x --user-data-dir="C:\\a b" --y', 'user-data-dir')).toBe('C:\\a b');
    expect(argValue('x --user-data-dir=C:\\ab --y', 'user-data-dir')).toBe('C:\\ab');
    expect(argValue('--foo', 'user-data-dir')).toBeNull();
  });

  test('throwawayProfileReason', () => {
    expect(throwawayProfileReason('D:\\ai-scratch\\x')).toMatch(/ai-scratch/);
    expect(throwawayProfileReason('/tmp/playwright_chromiumdev_profile-x')).toBeTruthy();
    expect(throwawayProfileReason(CHROME_UD)).toBeNull();
    expect(throwawayProfileReason(null)).toBeNull();
  });

  test('readProfileHasExtension は各プロファイルの extensions.settings.*.path を見る', () => {
    const files = {
      'U/Default/Secure Preferences': JSON.stringify({ extensions: { settings: { abc: { path: 'C:\\nicolive-ext\\' } } } }),
      'U/Profile 1/Preferences': JSON.stringify({ extensions: { settings: {} } }),
    };
    const dirs = { U: ['Default', 'Profile 1', 'Crashpad'] };
    const fs = {
      existsSync: (p) => p in dirs || p.replace(/\\/g, '/') in files,
      readdirSync: (p) => dirs[p].map((name) => ({ name, isDirectory: () => true })),
      readFileSync: (p) => files[p.replace(/\\/g, '/')],
    };
    expect(readProfileHasExtension('U', 'C:/nicolive-ext', fs)).toBe(true);
    expect(readProfileHasExtension('U', 'C:/other-ext', fs)).toBe(false);
    expect(readProfileHasExtension('missing', 'C:/nicolive-ext', fs)).toBeNull();
  });

  test('listBrowserProcesses: Windows は JSON、失敗は例外', () => {
    const ok = () => ({ status: 0, stdout: JSON.stringify([{ ProcessId: 1, Name: 'chrome.exe', CommandLine: 'chrome.exe' }]) });
    expect(listBrowserProcesses('win32', ok)).toEqual([{ pid: 1, name: 'chrome.exe', commandLine: 'chrome.exe' }]);
    expect(listBrowserProcesses('win32', () => ({ status: 0, stdout: '[]' }))).toEqual([]);
    expect(() => listBrowserProcesses('win32', () => ({ status: 1, stdout: '' }))).toThrow();
    expect(listBrowserProcesses('linux', () => ({ status: 0, stdout: '  42 /usr/bin/chromium --user-data-dir=/tmp/x\n' }))).toEqual([
      { pid: 42, name: '/usr/bin/chromium', commandLine: '/usr/bin/chromium --user-data-dir=/tmp/x' },
    ]);
  });

  test('summarizeBusyStops は直近7日だけ数える', () => {
    const now = new Date('2026-12-05T00:00:00Z');
    const state = { stops: [{ at: '2026-12-04T00:00:00Z' }, { at: '2026-11-20T00:00:00Z' }] };
    expect(summarizeBusyStops(state, now).count).toBe(1);
  });
});
