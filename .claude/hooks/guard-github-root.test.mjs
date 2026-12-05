import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { decide, notice, writeTargets } from './guard-github-root.mjs';
import { strayEntries, isRealRepo } from './lib/github-root-layout.mjs';

// 仮の github 直下: CLAUDE.md・web-ios-android（本物の git）・偽の .git・リポ1つ・散らかり1つ
let root;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'ghroot-'));
  writeFileSync(join(root, 'CLAUDE.md'), '# x');
  for (const repo of ['web-ios-android', 'line-bot']) {
    mkdirSync(join(root, repo, '.git'), { recursive: true });
    writeFileSync(join(root, repo, '.git', 'HEAD'), 'ref: refs/heads/main');
  }
  writeFileSync(join(root, 'web-ios-android', 'CLAUDE.md'), '# kit');
  mkdirSync(join(root, '.git', 'info'), { recursive: true }); // 偽の .git（info/exclude だけ）
  mkdirSync(join(root, '_outputs', 'council'), { recursive: true });
  mkdirSync(join(root, '_old-stray'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const bash = (command, cwd = root) => decide('Bash', { command }, cwd);
const write = (file_path, cwd = root) => decide('Write', { file_path }, cwd);

describe('guard-github-root', () => {
  it('偽の .git は本物のリポと数えない', () => {
    expect(isRealRepo(root)).toBe(false);
    expect(isRealRepo(join(root, 'line-bot'))).toBe(true);
  });

  it('散らかりを数える', () => {
    expect(strayEntries(root)).toEqual(['_old-stray']);
    expect(notice(root)).toMatch(/_old-stray/);
  });

  it.each([
    ['_council-outputs/2026-12-05/a.md'],
    ['_scratch_build.log'],
    ['_old-stray/x.txt'],
  ])('Write を止める: %s', (p) => {
    expect(write(join(root, p))).toMatch(/止めました/);
  });

  it.each([['_outputs/council/a.md'], ['_scratch/x/a.log'], ['line-bot/src/a.js'], ['CLAUDE.md']])(
    'Write を通す: %s',
    (p) => {
      expect(write(join(root, p))).toBeNull();
    }
  );

  it('リポの中から ../ で直下へ出るのを止める', () => {
    expect(bash('python media.py > ../_audio-affiliate/log.txt', join(root, 'line-bot'))).toMatch(/_audio-affiliate/);
    expect(bash('node council.mjs --out ../_council-outputs/x.md', join(root, 'line-bot'))).toMatch(/止めました/);
    expect(bash('mkdir ../_tmp_check', join(root, 'line-bot'))).toMatch(/止めました/);
  });

  it.each([
    'mkdir _row-contract-2026-11-15',
    'npm run build > _scratch_build.log 2>&1',
    'cp a.zip _dl.zip',
    'New-Item -ItemType Directory -Path _new-out',
  ])('直下で新しい名前を作るのを止める: %s', (c) => {
    expect(bash(c)).toMatch(/止めました/);
  });

  it.each([
    'mkdir -p _outputs/council/2026-12-05',
    'npm run build > _scratch/build.log 2>&1',
    'git clone https://github.com/kimito-link/new-repo',
    'gh repo clone kimito-link/new-repo',
    'grep -rn "foo/bar" line-bot',
    'ls _old-stray',
    'echo hi 2>&1',
  ])('通す: %s', (c) => {
    expect(bash(c)).toBeNull();
  });

  it('リポの中の作業は見ない', () => {
    expect(bash('mkdir newdir', join(root, 'line-bot'))).toBeNull();
  });

  it('github 直下の外では何もしない', () => {
    const other = mkdtempSync(join(tmpdir(), 'nogh-'));
    try {
      expect(bash('mkdir _x', other)).toBeNull();
      expect(notice(other)).toBeNull();
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('書き出し先を拾う', () => {
    expect(writeTargets('a > b.log 2>&1 | tee c.txt')).toEqual(['b.log', 'c.txt']);
    expect(writeTargets('node x --out=d/e.md')).toEqual(['d/e.md']);
    expect(writeTargets('mv a.txt "x y/z"')).toEqual(['x y/z']);
  });
});
