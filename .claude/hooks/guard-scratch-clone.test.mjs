import { describe, it, expect } from 'vitest';
import { decide, worktreeDest } from './guard-scratch-clone.mjs';

const bash = (command) => decide('Bash', { command });
const ps = (command) => decide('PowerShell', { command });

describe('guard-scratch-clone', () => {
  it.each([
    'git clone https://github.com/kimito-link/tsuioku-no-kirameki.com C:\\tmp\\nl-2306',
    'git clone https://github.com/kimito-link/x.git C:/tmp/review',
    'git clone --depth 1 https://github.com/kimito-link/x /c/tmp/x',
    'git clone https://github.com/kimito-link/x /tmp/x',
    'cd C:\\tmp && git clone https://github.com/kimito-link/x codex-fix-1',
    'git -C tsuioku-no-kirameki.com worktree add C:\\tmp\\tsuioku-2306 -b claude/x origin/master',
    'git -c core.longpaths=true clone https://github.com/kimito-link/x "C:\\tmp\\pr 12"',
    'cd /tmp\ngit clone https://github.com/kimito-link/x x',
  ])('止める: %s', (c) => {
    expect(bash(c)).toMatch(/止めました/);
    expect(ps(c)).toMatch(/_worktrees/);
  });

  it.each([
    'git -C line-bot worktree add ../_worktrees/line-bot/consult -b claude/consult origin/main',
    'git clone https://github.com/kimito-link/x C:\\Users\\info\\OneDrive\\github\\x',
    'npm run update:ext -- --dest C:/tmp/kirameki-local',
    'ls C:\\tmp',
    'git worktree list',
    'git clone https://github.com/kimito-link/x foo/tmp/x',
    'git status',
    // 2026-12-31 #613: 別の行に /tmp があるだけの複数行コマンド（ヒアドキュメントの中の文字）は止めない
    "cat > /tmp/hk/cases.py <<'EOF'\ncmd = 'git clone https://github.com/x/y copy'\nEOF\npython3 /tmp/hk/cases.py",
  ])('通す: %s', (c) => {
    expect(bash(c)).toBeNull();
  });

  it.each([
    'git -C line-bot worktree add ../line-bot-wt-consult -b claude/consult origin/main',
    'git worktree add -b claude/x ../_wt-x origin/main',
    'git -C web-ios-android worktree add "C:\\Users\\info\\github\\web-ios-android-wt-fix" origin/main',
  ])('止める（_worktrees の外の worktree・2026-11-16 りんく）: %s', (c) => {
    expect(bash(c)).toMatch(/_worktrees の外/);
  });

  it('worktree の行き先を読む', () => {
    expect(worktreeDest('git worktree add -b claude/x ../_worktrees/r/x origin/main')).toBe('../_worktrees/r/x');
    expect(worktreeDest('git worktree add --detach "D:/a b/_worktrees/r/x"')).toBe('D:/a b/_worktrees/r/x');
    expect(worktreeDest('git worktree list')).toBeNull();
  });

  it('他のツールは見ない', () => {
    expect(decide('Read', { command: 'git clone x C:\\tmp\\x' })).toBeNull();
    expect(decide('Bash', null)).toBeNull();
  });
});
