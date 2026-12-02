import { describe, it, expect } from 'vitest';
import { decide } from './guard-scratch-clone.mjs';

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
  ])('通す: %s', (c) => {
    expect(bash(c)).toBeNull();
  });

  it('他のツールは見ない', () => {
    expect(decide('Read', { command: 'git clone x C:\\tmp\\x' })).toBeNull();
    expect(decide('Bash', null)).toBeNull();
  });
});
