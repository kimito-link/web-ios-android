// vitest.config.mjs — このリポの vitest の対象（include/exclude）と、「vitest では走らせないテスト」の理由つき一覧。
//
// ■ なぜ要るか（2026-12-05・Issue #309）
//   vitest のテスト 72 ファイルが CI のどこでも走っておらず、7 ファイルが壊れたまま誰も気づかなかった。
//   うち 5 ファイルは node:test／素の node で走る試験（vitest の形ではない）で、vitest が拾うと
//   「No test suite found」で赤になる。1 ファイルは配布先アプリのルートで走る雛形だった。
//   ⟹ vitest で走らせないものは、ここに「何で走るか・なぜか」を書いて除く。黙って除かない。
//
// ■ 守り
//   templates/diagnostics/check-tests-are-run.mjs が、テストらしきファイルが vitest の対象か
//   この一覧（runBy が実在して CI から呼ばれる）のどちらかに入っているかを数え、漏れたら赤にする。
//   exclude にこの一覧以外の除外を足すと、それも赤になる（理由なしの除外を作らない）。
//
// ★`vitest/config` を import しない: vitest は devDependencies に入れず npx（版を固定）で呼ぶため、
//   ここからは解決できない。素のオブジェクトで書く（defineConfig は型の補助だけで中身は同じ）。

/** vitest 5 の既定の include（vitest/dist/chunks/defaults の defaultInclude と同じ）。 */
export const VITEST_INCLUDE = ['**/*.{test,spec}.?(c|m)[jt]s?(x)'];
/** vitest 5 の既定の exclude（同 defaultExclude と同じ）。上書きすると既定が消えるので書き写す。 */
export const VITEST_BASE_EXCLUDE = ['**/node_modules/**', '**/.git/**'];

/**
 * vitest では走らせないテスト。runBy は「代わりに何が走らせるか」。
 *   'npm run <名前>' … package.json の scripts。名前が :selftest で終わるものは npm run verify（CI の verify.yml）が全部拾う。
 *   '配布先'         … 配布先のリポに写して、そこで走る雛形（このキットには対象のファイルが無い）。
 */
export const NOT_RUN_BY_VITEST = [
  {
    file: 'templates/auto-debug/lib.test.mjs',
    runBy: 'npm run auto-debug:selftest',
    why: 'node:test で書かれている（auto-debug-watch.yml も node --test で走らせる）',
  },
  {
    file: 'templates/diagnostics/check-real-verification-records.test.mjs',
    runBy: 'npm run real-verification-records:selftest',
    why: 'node:test で書かれている（check-shift-left の検出コマンドで node --test として走らせる）',
  },
  {
    file: 'templates/diagnosis-shell/diagnosis-shell.test.mjs',
    runBy: 'npm run diagnosis-shell:selftest',
    why: 'node:test で書かれている',
  },
  {
    file: 'templates/shared/ai-triage/ai-triage.test.mjs',
    runBy: 'npm run ai-triage:selftest',
    why: 'node:test で書かれている',
  },
  {
    file: 'templates/hands-free-runner/runner.test.mjs',
    runBy: 'npm run hands-free-runner:selftest',
    why: '素の node で走る試験（assert だけ。README の使い方も node runner.test.mjs）',
  },
  {
    file: 'templates/extension-self-update/self-update.test.mjs',
    runBy: 'npm run extension-self-update:selftest',
    why: '素の node で走る試験。拡張の test/ へ写して vitest の無いリポでも node で走らせる前提（README 手順4）',
  },
  {
    file: 'templates/claude-desktop-folders/folders.test.mjs',
    runBy: 'npm run claude-desktop-folders:selftest',
    why: '素の node で走る試験（assert だけ。PC で Remote Control から node folders.test.mjs でも走らせる）',
  },
  {
    file: 'templates/expo-native/asset-name-collision.test.ts',
    runBy: '配布先',
    why: 'Expo アプリの __tests__/ へ無改変で写して走る雛形。cwd/assets を見るので、assets/ の無いキットのルートでは測れない（README の「CI に入れておくこと」は配布先の話）',
  },
];

export default {
  test: {
    include: VITEST_INCLUDE,
    exclude: [...VITEST_BASE_EXCLUDE, ...NOT_RUN_BY_VITEST.map((t) => t.file)],
  },
};
