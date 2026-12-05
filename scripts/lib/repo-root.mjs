import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';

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
 * 探す順: <リポ>/../ai-hub → <リポ>/../../ai-hub → … → ドライブの根
 *   → 無ければ git の共有 .git（本体の作業ツリー）の親/ai-hub（findAncestorWithMarker の2段目）。
 * 見つからなければ dir=null と探した場所の一覧を返す（呼び出し側で fail-closed にする）。
 *
 * ★templates/scripts/move-doc.mjs の findGithubRoot も同じ探し方をするが、配布物は
 * 自己完結が必須のためここからは import しない（意図的な重複）。
 *
 * @param {string} startDir  リポ内のどこか（--root の値など）
 * @returns {{ dir: string|null, searched: string[] }}
 */
export function findGithubRootWithAiHub(startDir) {
  return findAncestorWithMarker(startDir, join('ai-hub', 'index.json'));
}

/**
 * ★リポの親から祖先へ1段ずつさかのぼり、`marker`（相対パス）を持つ最初の階層を返す一般形。
 * findGithubRootWithAiHub（目印 ai-hub/index.json）と、revenue/status の収集（目印
 * best-trust/data/repositories.json）が使う。
 *
 * ★目印は「_worktrees/<リポ名>/ の箱」と取り違えない深さのファイルにする
 * （`_worktrees/best-trust/` という箱はあり得るので、`best-trust` だけでは誤検出する）。
 *
 * ★探す順は2段（探し方はこの1か所だけ。呼び出し側で別の探し方を足さない）:
 *   1. 祖先をさかのぼる（決まりどおりの github/_worktrees/<リポ>/<作業名> はここで見つかる）
 *   2. 無ければ git の共有 .git が指す本体の作業ツリーの親（worktree が github/ の外にあるとき）
 * ★2026-12-05、同じ「worktree から ai-hub が見つからない」を PR #324（共有 .git から引く）と
 * このブランチ（祖先をさかのぼる）が別々に直したのを、ここへ1つにまとめた。
 *
 * @param {string} startDir
 * @param {string} marker  例: 'ai-hub/index.json'
 * @returns {{ dir: string|null, searched: string[] }}
 */
export function findAncestorWithMarker(startDir, marker) {
  const kitRoot = findRepoRoot(resolve(startDir));
  const searched = [];
  let dir = dirname(kitRoot);
  for (let i = 0; i < 64; i++) {
    const p = join(dir, marker);
    searched.push(p);
    if (existsSync(p)) return { dir, searched };
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const main = findMainWorktreeRoot(kitRoot);
  if (main) {
    const mainParent = dirname(resolve(main));
    const p = join(mainParent, marker);
    if (!searched.includes(p)) {
      searched.push(p);
      if (existsSync(p)) return { dir: mainParent, searched };
    }
  }
  return { dir: null, searched };
}

/**
 * ★同じリポの「本体の作業ツリー」（linked worktree ではない方）の根を返す。
 * `git rev-parse --git-common-dir` が `<本体>/.git` を指すのでその親。
 * bare 等で親が決まらなければ `git worktree list --porcelain` の先頭を使う。
 * git が呼べない・リポでなければ null。
 *
 * @param {string} startDir
 * @returns {string|null}
 */
export function findMainWorktreeRoot(startDir) {
  const run = (args) => execFileSync('git', ['-C', resolve(startDir), ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000,
  }).trim();
  try {
    const common = resolve(startDir, run(['rev-parse', '--git-common-dir']));
    if (basename(common) === '.git' && existsSync(dirname(common))) return dirname(common);
  } catch { /* 次の手へ */ }
  try {
    const first = run(['worktree', 'list', '--porcelain']).split(/\r?\n/).find((l) => l.startsWith('worktree '));
    if (first) return resolve(first.slice('worktree '.length));
  } catch { /* git が無い・リポでない */ }
  return null;
}

/**
 * ★gitignore 対象のローカル状態ファイル（.revenue-snapshot.json 等）を探す順の一覧。
 * 1. 今の作業ツリーの根  2. 同じリポの本体の作業ツリーの根（今と違うときだけ）
 *
 * ★2026-12-05、`github/_worktrees/web-ios-android/main-latest` から `npm run deploy:site` を
 * 走らせると、gitignore 対象のスナップショットが worktree に無く「未収集」ページで
 * 本番 /hub/revenue・/hub/status を上書きしかけた（前作業者の指摘）のを受けて追加。
 *
 * @param {string} name   リポの根からの相対パス
 * @param {string} startDir
 * @returns {string[]} 絶対パスの候補（重複なし）
 */
export function localStateFileCandidates(name, startDir) {
  const here = findRepoRoot(resolve(startDir));
  const roots = [here];
  const main = findMainWorktreeRoot(here);
  if (main && resolve(main) !== resolve(here)) roots.push(main);
  return roots.map((r) => join(r, name));
}

/**
 * ★ローカル状態ファイルを、今の worktree → 本体の作業ツリーの順で探す。無ければ null。
 * @param {string} name
 * @param {string} startDir
 * @returns {string|null}
 */
export function resolveLocalStateFile(name, startDir) {
  return localStateFileCandidates(name, startDir).find((p) => existsSync(p)) ?? null;
}
