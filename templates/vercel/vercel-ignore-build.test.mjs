// 役割: templates/vercel/vercel-ignore-build.mjs の統合テスト(一時 git リポで実測)。
// なぜ要るか: ブランチ最初のデプロイ(VERCEL_GIT_PREVIOUS_SHA が空)で、ほかの人が main に入れた変更を
//   差分に入れて余計なビルドを起こさないこと、浅い clone で fetch を深くして共通祖先(merge-base)を
//   取れること、共通祖先が取れないときは安全側(BUILD)に倒れることを実 git コマンドで保証する(#270)。
// 実行: node --test templates/vercel/vercel-ignore-build.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_PATH = fileURLToPath(new URL('./vercel-ignore-build.mjs', import.meta.url));

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function writeAndCommit(cwd, relPath, content, message) {
  const full = join(cwd, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
  git(cwd, ['add', relPath]);
  git(cwd, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message]);
}

function initOriginRepo(baseDir) {
  const originDir = join(baseDir, 'origin');
  mkdirSync(originDir, { recursive: true });
  git(originDir, ['init', '-q', '-b', 'main']);
  git(originDir, ['config', 'user.name', 'Test User']);
  git(originDir, ['config', 'user.email', 'test@example.com']);
  git(originDir, ['config', 'commit.gpgsign', 'false']);
  writeAndCommit(originDir, 'site/index.html', '<h1>v0</h1>\n', 'init site');
  writeAndCommit(originDir, 'src/ext.js', 'export const v = 0;\n', 'init ext');
  return originDir;
}

function runIgnoreBuild(cwd, args = [], envOverrides = {}) {
  const env = { ...process.env };
  delete env.VERCEL_ENV;
  delete env.VERCEL_GIT_COMMIT_REF;
  delete env.VERCEL_GIT_PREVIOUS_SHA;
  delete env.VERCEL_PROJECT_ID;
  delete env.VERCEL_PROJECT_PRODUCTION_URL;
  Object.assign(env, envOverrides);
  const res = spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    cwd,
    env,
    encoding: 'utf8',
  });
  return {
    status: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
  };
}

test('ブランチ最初のデプロイで、ほかの人が main に入れた変更は差分に入らず SKIP になる', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'vercel-ignore-build-'));
  try {
    const origin = initOriginRepo(tmp);
    // feature ブランチを分岐してサイト外だけ変更
    git(origin, ['checkout', '-q', '-b', 'feature/ext-only']);
    writeAndCommit(origin, 'src/ext.js', 'export const v = 1;\n', 'ext change on feature');
    // ほかの人が main に site/ の変更を入れる
    git(origin, ['checkout', '-q', 'main']);
    writeAndCommit(origin, 'site/index.html', '<h1>other person main change</h1>\n', 'main site change');

    const work = join(tmp, 'work');
    git(tmp, ['clone', '-q', '--branch', 'feature/ext-only', pathToFileURL(origin).href, work]);

    const r = runIgnoreBuild(work, ['site/'], {
      VERCEL_ENV: 'preview',
      VERCEL_GIT_COMMIT_REF: 'feature/ext-only',
      VERCEL_GIT_PREVIOUS_SHA: '',
    });
    assert.equal(r.status, 0, `expected SKIP (exit 0), got ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
    assert.match(r.stdout, /\[vercel-ignore-build\] SKIP:/);
    assert.match(r.stdout, /origin\/main merge-base/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('浅い clone でも必要なだけ fetch を深くして merge-base を取り、main の変更を差分に入れず SKIP になる', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'vercel-ignore-build-'));
  try {
    const origin = initOriginRepo(tmp);
    // feature ブランチに 12 コミット(初期 depth=10 を超える深さ)積むが site/ は触らない
    git(origin, ['checkout', '-q', '-b', 'feature/deep']);
    for (let i = 1; i <= 12; i++) {
      writeAndCommit(origin, 'src/ext.js', `export const v = ${i};\n`, `feature ext commit ${i}`);
    }
    // main 側にも 12 コミット(site/ の変更を含む)積む
    git(origin, ['checkout', '-q', 'main']);
    for (let i = 1; i <= 12; i++) {
      writeAndCommit(origin, 'site/index.html', `<h1>main v${i}</h1>\n`, `main site commit ${i}`);
    }

    const work = join(tmp, 'work');
    git(tmp, ['clone', '-q', '--depth=1', '--single-branch', '--branch', 'feature/deep', pathToFileURL(origin).href, work]);
    assert.equal(git(work, ['rev-parse', '--is-shallow-repository']), 'true');

    const r = runIgnoreBuild(work, ['site/'], {
      VERCEL_ENV: 'preview',
      VERCEL_GIT_COMMIT_REF: 'feature/deep',
      VERCEL_GIT_PREVIOUS_SHA: '',
    });
    assert.equal(r.status, 0, `expected SKIP (exit 0), got ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
    assert.match(r.stdout, /\[vercel-ignore-build\] SKIP:/);
    assert.match(r.stdout, /origin\/main \(fetched depth=50\) merge-base/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('浅い clone からの最初のデプロイでブランチ自身が site/ を変更していれば BUILD になる', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'vercel-ignore-build-'));
  try {
    const origin = initOriginRepo(tmp);
    git(origin, ['checkout', '-q', '-b', 'feature/site-edit']);
    writeAndCommit(origin, 'site/page.html', '<p>new page</p>\n', 'add site page');
    git(origin, ['checkout', '-q', 'main']);
    writeAndCommit(origin, 'docs/readme.md', '# doc\n', 'main doc change');

    const work = join(tmp, 'work');
    git(tmp, ['clone', '-q', '--depth=1', '--single-branch', '--branch', 'feature/site-edit', pathToFileURL(origin).href, work]);
    assert.equal(git(work, ['rev-parse', '--is-shallow-repository']), 'true');

    const r = runIgnoreBuild(work, ['site/'], {
      VERCEL_ENV: 'preview',
      VERCEL_GIT_COMMIT_REF: 'feature/site-edit',
      VERCEL_GIT_PREVIOUS_SHA: '',
    });
    assert.equal(r.status, 1, `expected BUILD (exit 1), got ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
    assert.match(r.stdout, /\[vercel-ignore-build\] BUILD:/);
    assert.match(r.stdout, /site\/page\.html/);
    assert.match(r.stdout, /origin\/main \(fetched depth=10\) merge-base/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('共通祖先が取れないとき(fetch 不可の浅い clone)は、浅い clone の一番古いコミットと比べ、そのことをログに出す', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'vercel-ignore-build-'));
  try {
    const origin = initOriginRepo(tmp);
    git(origin, ['checkout', '-q', '-b', 'feature/no-remote']);
    writeAndCommit(origin, 'src/ext.js', 'export const v = 1;\n', 'ext 1');
    writeAndCommit(origin, 'src/ext.js', 'export const v = 2;\n', 'ext 2');

    const work = join(tmp, 'work');
    git(tmp, ['clone', '-q', '--depth=2', '--single-branch', '--branch', 'feature/no-remote', pathToFileURL(origin).href, work]);
    // リモートを外して fetch できない状態を再現(Vercel 上の実態。2026-11-24 実測)。ここで「作る」に倒すとブランチ最初のデプロイが全部ビルドになる
    git(work, ['remote', 'remove', 'origin']);

    const r = runIgnoreBuild(work, ['site/'], {
      VERCEL_ENV: 'preview',
      VERCEL_GIT_COMMIT_REF: 'feature/no-remote',
      VERCEL_GIT_PREVIOUS_SHA: '',
    });
    assert.equal(r.status, 0, `expected SKIP (exit 0), got ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
    assert.match(r.stdout, /\[vercel-ignore-build\] SKIP:/);
    assert.match(r.stdout, /oldest commit in shallow clone .*merge-base unavailable/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('共通祖先が存在しない無関係な履歴のブランチでも BUILD になる', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'vercel-ignore-build-'));
  try {
    const origin = initOriginRepo(tmp);
    git(origin, ['checkout', '-q', '--orphan', 'feature/orphan']);
    git(origin, ['rm', '-rf', '-q', '.']);
    writeAndCommit(origin, 'docs/note.md', '# orphan\n', 'orphan doc commit');

    const work = join(tmp, 'work');
    git(tmp, ['clone', '-q', '--branch', 'feature/orphan', pathToFileURL(origin).href, work]);

    const r = runIgnoreBuild(work, ['site/'], {
      VERCEL_ENV: 'preview',
      VERCEL_GIT_COMMIT_REF: 'feature/orphan',
      VERCEL_GIT_PREVIOUS_SHA: '',
    });
    assert.equal(r.status, 1, `expected BUILD (exit 1), got ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
    assert.match(r.stdout, /\[vercel-ignore-build\] BUILD:/);
    assert.match(r.stdout, /merge-base unavailable/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ローカルブランチ名が master でも origin/main との merge-base で正しく判定する', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'vercel-ignore-build-'));
  try {
    const origin = initOriginRepo(tmp);
    git(origin, ['checkout', '-q', '-b', 'feature/vercel-master']);
    writeAndCommit(origin, 'docs/note.md', '# doc only\n', 'doc only on feature');
    git(origin, ['checkout', '-q', 'main']);
    writeAndCommit(origin, 'site/index.html', '<h1>other main change</h1>\n', 'main site change');

    const work = join(tmp, 'work');
    git(tmp, ['clone', '-q', '--depth=1', '--single-branch', '--branch', 'feature/vercel-master', pathToFileURL(origin).href, work]);
    // Vercel の clone と同様に、現在のブランチをローカル "master" へリネームする
    git(work, ['branch', '-m', 'master']);

    const r = runIgnoreBuild(work, ['site/'], {
      VERCEL_ENV: 'preview',
      VERCEL_GIT_COMMIT_REF: 'feature/vercel-master',
      VERCEL_GIT_PREVIOUS_SHA: '',
    });
    assert.equal(r.status, 0, `expected SKIP (exit 0), got ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
    assert.match(r.stdout, /\[vercel-ignore-build\] SKIP:/);
    assert.match(r.stdout, /origin\/main \(fetched depth=10\) merge-base/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
