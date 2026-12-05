/**
 * git-worktree-fixture.mjs — selftest 専用の一時フィクスチャ（本体の作業ツリー＋linked worktree）。
 *
 * 役割: gitignore 対象のローカル状態ファイル（スナップショット等）を linked worktree から
 * 本体まで探せるか・どこにも無いとき止まるか、を本物の git で確かめるための部品。
 * 使い方: const fx = makeLinkedWorktreeFixture('prefix-'); … fx.cleanup();（null なら未検証と明示）
 * 使う所: generate-revenue-dashboard / generate-service-status-dashboard / generate-hub-dashboard の --selftest。
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * ★selftest 用: 一時フォルダに「本体の作業ツリー＋本物の `git worktree add` で作った linked worktree」を作る。
 * 決まりどおりの置き場所（github/_worktrees/<リポ名>/<作業名>）を再現する。
 *
 * ★2026-12-05、gitignore 対象のスナップショットが linked worktree に無く、deploy:site が
 * 「未収集」ページで本番を上書きしかけた件の検査で使う（revenue:page・status:page の selftest）。
 * `.git` を手で書いた偽物ではなく本物の git で作る（git rev-parse の答えまで含めて確かめるため）。
 *
 * git が呼べない環境では null を返す（呼び出し側は「測れなかった」と明示する。緑にしない）。
 *
 * @param {string} prefix  一時フォルダ名の頭
 * @param {{ worktreeRel?: string[] }} [opts]  worktree の置き場所（base からの相対。既定は決まりどおりの場所）
 * @returns {{ base: string, main: string, worktree: string, cleanup: () => void } | null}
 */
export function makeLinkedWorktreeFixture(prefix, opts = {}) {
  const base = mkdtempSync(join(tmpdir(), prefix));
  const cleanup = () => { try { rmSync(base, { recursive: true, force: true }); } catch { /* OS temp */ } };
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  try {
    const main = join(base, 'github', 'web-ios-android');
    const worktree = join(base, ...(opts.worktreeRel ?? ['github', '_worktrees', 'web-ios-android', 'main-latest']));
    execFileSync('git', ['init', '-q', main], { stdio: 'ignore' });
    writeFileSync(join(main, 'README.md'), 'fixture\n', 'utf8');
    git(main, 'add', 'README.md');
    git(main, '-c', 'user.email=selftest@example.invalid', '-c', 'user.name=selftest', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'fixture');
    git(main, 'worktree', 'add', '-q', '--detach', worktree);
    return { base, main, worktree, cleanup };
  } catch {
    cleanup();
    return null;
  }
}
