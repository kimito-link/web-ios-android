import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/**
 * ★.gitを遡ってリポジトリルートを探す。見つからなければ startDir の1つ上へfallback。
 *
 * ★2026-09-02、generate-architecture-map.mjs / generate-hub-dashboard.mjs に完全同一の
 * この関数を重複実装してしまった実損（CLAUDE.md基準⑥）を受けて切り出した。
 *
 * ★templates/scripts/配下の同名関数（配布物・PAIRSの正本）はここからimportしない。
 * 配布先で自己完結が必須のため、意図的な重複を維持する（templates/scripts/check-instrument-ran.mjs・
 * templates/scripts/check-instrument-proof.mjs・_docs/instruments/check-drift.mjs参照）。
 *
 * @param {string} startDir
 * @returns {string}
 */
export function findRepoRoot(startDir) {
  let dir = startDir;
  for (let i = 0; i < 10; i++) {
    if (existsSync(join(dir, '.git'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return resolve(startDir, '..');
}

/**
 * ★ai-hub/index.json を持つ github/ 階層を、祖先を1段ずつさかのぼって探す。
 *
 * ★2026-12-05、決まりどおりの置き場所 `github/_worktrees/web-ios-android/<作業名>` の
 * worktree から `npm run deploy:site` を走らせると、「リポの親＝github/」の決め打ちで
 * `_worktrees/web-ios-android/ai-hub/index.json` を探して止まった実損を受けて追加。
 * 本体（github/web-ios-android）からは従来どおり最初の1段目（../ai-hub）で見つかる。
 *
 * 探す順: <リポ>/../ai-hub → <リポ>/../../ai-hub → … → ドライブの根。
 * 見つからなければ dir=null と探した場所の一覧を返す（呼び出し側で fail-closed にする）。
 *
 * ★templates/scripts/move-doc.mjs の findGithubRoot も同じ探し方をするが、配布物は
 * 自己完結が必須のためここからは import しない（意図的な重複）。
 *
 * @param {string} startDir  リポ内のどこか（--root の値など）
 * @returns {{ dir: string|null, searched: string[] }}
 */
export function findGithubRootWithAiHub(startDir) {
  const kitRoot = findRepoRoot(resolve(startDir));
  const searched = [];
  let dir = dirname(kitRoot);
  for (let i = 0; i < 64; i++) {
    const indexPath = join(dir, 'ai-hub', 'index.json');
    searched.push(indexPath);
    if (existsSync(indexPath)) return { dir, searched };
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return { dir: null, searched };
}
