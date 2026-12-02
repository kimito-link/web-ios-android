#!/usr/bin/env node
// 役割: Vercel の「Ignored Build Step」(vercel.json の ignoreCommand)から呼ばれ、ビルドが要るかを決める。
//   終了コード 0 = このビルドを作らない / 1 = いつもどおり作る(Vercel の決まり。逆に見えるので注意)。
// なぜ要るか: 2026-10-20〜11-23 の Vercel 請求 $99.58 のうち $77.70(78%)がビルド代だった。
//   ビルド代は「1回ごとに分を切り上げ × 4 vCPU」で、数秒で終わる静的サイトでも1回約 $0.014 かかる＝**回数**で決まる。
//   拡張機能やアプリのリポに LP を同居させたプロジェクトでは、サイトに関係ない変更(拡張のコード・docs・dependabot)の
//   PR でも毎回プレビューが作られ、reply-suggest-link だけで1か月1401回・$17.82 になっていた。
//   ルール本文: docs/ai-rules/16_VERCEL_BUILD_COST.md
// 使い方(各リポ。手で実行しない。Vercel がビルドの前に自動で実行する):
//   vercel.json に "ignoreCommand": "node scripts/vercel-ignore-build.mjs"                  # docs だけの変更・dependabot・古いブランチを省く
//   vercel.json に "ignoreCommand": "node scripts/vercel-ignore-build.mjs site/ package.json" # 引数=サイトに効くパス。ここが変わらない変更は本番もプレビューも省く
//   Root Directory を設定したプロジェクトで引数を省くと、その Root Directory をサイトのパスとみなす。
//   ★自己点検: node templates/vercel/vercel-ignore-build.mjs --selftest
// ★分からないとき(前回の SHA が無い・git が使えない)は必ず「作る」に倒す。省きすぎて本番が古いままになる方が損が大きい。

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const STALE_DAYS = 14;

/** これだけが変わったなら、サイトの中身は変わらない(リポ直下からのパス)。 */
const DOC_ONLY = [
  /^[^/]+\.md$/i,            // README.md・handoff.md・CLAUDE.md など直下の md
  /^(docs|_docs)\//,
  /^\.github\//,
  /^\.claude\//,
  /^\.agent\//,
  /^AGENTS\.md$/,
  /^LICENSE/i,
];

/** どのパスを見張っていても、これが変わったらビルドする(ビルドの決まりそのものが変わった)。 */
const ALWAYS_BUILD = [/^vercel\.json$/, /(^|\/)vercel\.json$/, /(^|\/)vercel-ignore-build\.mjs$/];

const BOT_BRANCH = /^(dependabot|renovate)\//;

const norm = (p) => p.replace(/\\/g, '/').replace(/^\.\//, '');

/**
 * ビルドを作るかを決める(副作用なし)。
 * @param {object} o
 * @param {string} [o.env] VERCEL_ENV(production / preview)
 * @param {string} [o.ref] VERCEL_GIT_COMMIT_REF(ブランチ名)
 * @param {string[]|null} o.changed 前回のデプロイから変わったファイル(リポ直下から)。分からなければ null
 * @param {number|null} [o.ageDays] 最後のコミットから何日たったか。分からなければ null
 * @param {string[]} [o.watch] サイトに効くパス(前方一致)。空なら「docs だけの変更」だけを省く
 * @param {string[]} [o.onlyProjects] このリポの正本の Vercel プロジェクト(prj_ID か本番ドメイン)。空なら判定しない
 * @param {string[]} [o.project] いまビルドしているプロジェクトの識別子(VERCEL_PROJECT_ID・VERCEL_PROJECT_PRODUCTION_URL のうち取れたもの)
 * @returns {{build: boolean, reason: string}}
 */
export function decide({ env = '', ref = '', changed = null, ageDays = null, watch = [], onlyProjects = [], project = [] }) {
  // 1リポ1ブランチを2つの Vercel プロジェクトにつないだときの二重ビルドを止める(docs/ai-rules/16 §2-3)。
  // いまのプロジェクトが分からなければ判断しない(=作る側に倒す)。
  const known = project.filter(Boolean);
  if (onlyProjects.length > 0 && known.length > 0 && !known.some((p) => onlyProjects.includes(p))) {
    return { build: false, reason: `duplicate project (${known[0]} is not ${onlyProjects.join('/')})` };
  }
  const production = env === 'production';
  if (!production && BOT_BRANCH.test(ref)) return { build: false, reason: `bot branch (${ref})` };
  if (!production && ageDays != null && ageDays > STALE_DAYS) {
    return { build: false, reason: `last commit is ${Math.floor(ageDays)} days old (${ref})` };
  }
  if (changed == null) return { build: true, reason: 'changed files unknown (no previous deploy sha) -> build' };
  const files = changed.map(norm).filter(Boolean);
  if (files.length === 0) return { build: true, reason: 'no diff info -> build' };
  if (files.some((f) => ALWAYS_BUILD.some((re) => re.test(f)))) return { build: true, reason: 'vercel config changed' };
  const w = watch.map(norm).filter(Boolean);
  if (w.length > 0) {
    const hit = files.find((f) => w.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p || f.startsWith(`${p}/`))));
    return hit
      ? { build: true, reason: `site file changed (${hit})` }
      : { build: false, reason: `no change under ${w.join(', ')} (${files.length} files changed elsewhere)` };
  }
  if (files.every((f) => DOC_ONLY.some((re) => re.test(f)))) return { build: false, reason: `docs only (${files.length} files)` };
  return { build: true, reason: 'site may be affected' };
}

function git(args, timeout = 20000) {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout }).trim();
  } catch {
    return null;
  }
}

const FETCH_DEPTHS = [10, 50, 200];

function sanitizeErr(e) {
  const line = String(e.stderr || e.message || '').split('\n').find((l) => l.trim()) || 'fetch failed';
  return line.replace(/https?:\/\/[^@\s]*@/g, 'https://***@').slice(0, 120);
}

function tryFetch(args) {
  try {
    execFileSync('git', ['fetch', '--quiet', '--no-tags', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 20000,
    });
    return { ok: true, err: '' };
  } catch (e) {
    return { ok: false, err: sanitizeErr(e) };
  }
}

/**
 * ブランチの最初のデプロイ(VERCEL_GIT_PREVIOUS_SHA が空)で、比べる相手=本番ブランチとの共通祖先(merge-base)を探す。
 * なぜ要るか: Vercel の docs で PREVIOUS_SHA は「It's empty on a branch's first deployment」
 *   (https://vercel.com/docs/environment-variables/system-environment-variables)。
 *   2026-10-25〜11-24 の実測で、プレビューの3〜6割がブランチの最初のデプロイだった(claude/ は1PR1ブランチのため)。
 *   ここで比べられないと、その全部が「分からない→作る」に倒れて省けない。
 * ★本番ブランチの先頭(tip)や浅い clone の一番古い commit とは比べない。ほかの人が main に入れた変更まで
 *   差分に入って余計なビルドになるため(2026-12-02 #270)。必ず共通祖先(merge-base)を使い、
 *   浅い clone で取れなければ必要なだけ fetch を深くする。それでも取れなければ null(=作る)。
 * 本番ブランチ名が main/master 以外なら引数 --base=<名前> で渡す。
 */
export function firstDeployBase(baseArg, ref = '') {
  const names = baseArg ? [baseArg] : ['main', 'master'];
  const head = git(['rev-parse', 'HEAD']);
  if (!head) return { sha: null, label: '', reason: 'HEAD unknown' };
  // ★ローカルのブランチ名(main/master)は見ない。Vercel の clone では、いまビルドする commit が
  //   ローカルの "master" として置かれている(2026-11-24 実測: "vs master merge-base" で差分0件になった)。
  //   リモートの origin/<name> だけを使い、HEAD と同じものは比べる相手にしない。
  for (const name of names) {
    const sha = git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${name}^{commit}`]);
    if (sha && sha !== head) {
      const mb = git(['merge-base', sha, 'HEAD']);
      if (mb) return { sha: mb, label: `origin/${name} merge-base` };
    }
  }
  // Vercel は depth=10 の浅い clone で、本番ブランチを持っていない・履歴が足りないことがある。
  // 共通祖先が取れるまで必要なだけ fetch を深くする。
  let fetchErr = '';
  for (const name of names) {
    for (const depth of FETCH_DEPTHS) {
      const fetched = tryFetch([`--depth=${depth}`, 'origin', name]);
      if (!fetched.ok) {
        if (!fetchErr) fetchErr = fetched.err;
        break;
      }
      const baseSha = git(['rev-parse', '--verify', '--quiet', 'FETCH_HEAD^{commit}']);
      if (!baseSha || baseSha === head) break;
      let mb = git(['merge-base', baseSha, 'HEAD']);
      if (mb) return { sha: mb, label: `origin/${name} (fetched depth=${depth}) merge-base` };
      // HEAD 側も浅い clone の場合は、HEAD 側も深くして共通祖先を探す。
      if (git(['rev-parse', '--is-shallow-repository']) === 'true') {
        const headFetched = ref ? tryFetch([`--depth=${depth}`, 'origin', ref]) : { ok: false };
        if (!headFetched.ok) tryFetch([`--deepen=${depth}`, 'origin']);
        mb = git(['merge-base', baseSha, 'HEAD']);
        if (mb) return { sha: mb, label: `origin/${name} (fetched depth=${depth}) merge-base` };
      }
      // 浅い clone でなければ、これ以上深くしても共通祖先は見つからない(無関係な履歴など)。
      if (git(['rev-parse', '--is-shallow-repository']) !== 'true') break;
    }
  }
  const why = fetchErr ? ` (fetch: ${fetchErr})` : '';
  // 最後の手段: 浅い clone の中の一番古い commit と比べる。2026-11-24 の実測では Vercel 上の fetch は通らず、
  // 12/2 の集計でもブランチ最初のデプロイの多く(i5pp 51回・reply-suggest 25回)がここに来ていた。ここを無くすと
  // その全部が「作る」になり、ビルド代を減らすという目的(16_VERCEL_BUILD_COST)に反する。プレビューだけの判定なので、
  // 比較元が広すぎて余計に作る側のずれは許し、比べた相手はログに必ず出す。本番(production)はここを通らない。
  const roots = (git(['rev-list', '--max-parents=0', 'HEAD']) || '').split('\n').filter(Boolean);
  const n = Number(git(['rev-list', '--count', 'HEAD']));
  if (roots.length > 0 && roots[roots.length - 1] !== head) {
    return { sha: roots[roots.length - 1], label: `oldest commit in shallow clone (${n} commits), merge-base unavailable${why}` };
  }
  return { sha: null, label: '', reason: `merge-base unavailable${why}` };
}

function main(argv) {
  const env = process.env.VERCEL_ENV || '';
  const ref = process.env.VERCEL_GIT_COMMIT_REF || '';
  const prev = process.env.VERCEL_GIT_PREVIOUS_SHA || '';
  const baseArg = (argv.find((a) => a.startsWith('--base=')) || '').slice('--base='.length);
  const onlyProjects = argv.filter((a) => a.startsWith('--only-project=')).flatMap((a) => a.slice('--only-project='.length).split(',')).filter(Boolean);
  const project = [process.env.VERCEL_PROJECT_ID || '', process.env.VERCEL_PROJECT_PRODUCTION_URL || ''];
  let watch = argv.filter((a) => !a.startsWith('--'));
  if (watch.length === 0) {
    const prefix = git(['rev-parse', '--show-prefix']);
    if (prefix) watch = [prefix];
  }
  let changed = null;
  let from = 'no base';
  if (prev) {
    const out = git(['diff', '--name-only', prev, 'HEAD']);
    if (out != null) { changed = out.split('\n').filter(Boolean); from = `vs previous deploy ${prev.slice(0, 7)}`; }
  } else if (env !== 'production') {
    const base = firstDeployBase(baseArg, ref);
    if (base?.sha) {
      const out = git(['diff', '--name-only', base.sha, 'HEAD']);
      if (out != null) { changed = out.split('\n').filter(Boolean); from = `first deploy of branch, vs ${base.label}`; }
    } else if (base?.reason) {
      from = `first deploy of branch, ${base.reason}`;
    }
  }
  const ct = Number(git(['log', '-1', '--format=%ct']));
  const ageDays = Number.isFinite(ct) && ct > 0 ? (Date.now() / 1000 - ct) / 86400 : null;
  const r = decide({ env, ref, changed, ageDays, watch, onlyProjects, project });
  const who = onlyProjects.length ? ` project=${project.filter(Boolean).join('|') || '(unknown)'}` : '';
  console.log(`[vercel-ignore-build] ${r.build ? 'BUILD' : 'SKIP'}: ${r.reason} [${from}]${who}`);
  return r.build ? 1 : 0;
}

function selftest() {
  const cases = [
    [{ env: 'production', ref: 'dependabot/npm/x', changed: ['package.json'] }, true],
    [{ env: 'preview', ref: 'dependabot/npm/x', changed: ['package.json'] }, false],
    [{ env: 'preview', ref: 'claude/x', changed: ['README.md', 'docs/a.md'] }, false],
    [{ env: 'production', ref: 'main', changed: ['README.md'] }, false],
    [{ env: 'preview', ref: 'claude/x', changed: null }, true],
    [{ env: 'preview', ref: 'claude/x', changed: ['src/ext.js'], watch: ['site/'] }, false],
    [{ env: 'preview', ref: 'claude/x', changed: ['site/index.html'], watch: ['site/'] }, true],
    [{ env: 'preview', ref: 'claude/x', changed: ['vercel.json'], watch: ['site/'] }, true],
    [{ env: 'preview', ref: 'old', changed: ['a.js'], ageDays: 30 }, false],
    [{ env: 'production', ref: 'main', changed: ['a.js'], ageDays: 30 }, true],
    [{ env: 'production', ref: 'main', changed: ['vercel.json'], onlyProjects: ['prj_A'], project: ['prj_B', 'b.vercel.app'] }, false],
    [{ env: 'production', ref: 'main', changed: ['a.js'], onlyProjects: ['prj_A'], project: ['prj_A', 'a.com'] }, true],
    [{ env: 'production', ref: 'main', changed: ['a.js'], onlyProjects: ['prj_A', 'a.com'], project: ['', 'a.com'] }, true],
    [{ env: 'production', ref: 'main', changed: ['a.js'], onlyProjects: ['prj_A'], project: ['', ''] }, true],
  ];
  let ng = 0;
  for (const [input, want] of cases) {
    const got = decide(input).build;
    if (got !== want) { ng++; console.error('NG', JSON.stringify(input), 'want', want, 'got', got); }
  }
  console.log(ng ? `selftest: ${ng} NG` : `selftest: ${cases.length} ok`);
  return ng ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  process.exit(args.includes('--selftest') ? selftest() : main(args));
}
