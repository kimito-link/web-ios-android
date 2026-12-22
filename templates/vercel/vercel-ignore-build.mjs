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
//   --filter=scripts/<リポ固有>.mjs でリポ固有の「サイトが変わらない差分」を外せる(applyFilter の説明)。
//   ★既定で、プレビューは「頼まれたときだけ」作る(本番はいつもどおり)。頼み方は2つ:
//     コミットメッセージに [preview] を書く／ブランチ名を preview/ で始める。vercel.json・この判定が変わったときも作る。
//     毎回プレビューが要るリポだけ --preview=always を付ける(--preview=on-request は既定と同じ・残しても害は無い)。
//     理由: 2026-12-02 実測で 11/24〜12/2 のプレビュー 790 回の大半が AI の作業ブランチ・人が開いた形跡は無い。
//     付け忘れたリポで毎回作られ続けた(12/3 のビルド代の上位4リポ)ので、2026-12-05 に既定を頼まれたときだけに変えた。
//   ★自己点検: node templates/vercel/vercel-ignore-build.mjs --selftest
// ★分からないとき(前回の SHA が無い・git が使えない)は必ず「作る」に倒す。省きすぎて本番が古いままになる方が損が大きい。

import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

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

/** check-vercel-build-skip.mjs が「プレビュー既定=頼まれたときだけ」の版の写しかを見分ける印。消さない。 */
export const PREVIEW_DEFAULT = 'on-request';

/** プレビューを頼まれたときだけ作るとき(既定)、作ってよい合図。 */
const PREVIEW_REQUEST_MSG = /\[preview\]/i;
const PREVIEW_REQUEST_BRANCH = /^preview\//;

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
 * @param {boolean} [o.previewOnRequest] true ならプレビューは頼まれたときだけ作る(--preview=on-request)
 * @param {string} [o.message] VERCEL_GIT_COMMIT_MESSAGE(頼まれたかを見る)
 * @param {string} [o.unknownWhy] changed が null のとき、なぜ分からないか(ログ用。判定は変えない)
 * @returns {{build: boolean, reason: string}}
 */
export function decide({ env = '', ref = '', changed = null, ageDays = null, watch = [], onlyProjects = [], project = [], previewOnRequest = false, message = '', unknownWhy = 'no previous deploy sha' }) {
  // 1リポ1ブランチを2つの Vercel プロジェクトにつないだときの二重ビルドを止める(docs/ai-rules/16 §2-3)。
  // いまのプロジェクトが分からなければ判断しない(=作る側に倒す)。
  const known = project.filter(Boolean);
  if (onlyProjects.length > 0 && known.length > 0 && !known.some((p) => onlyProjects.includes(p))) {
    return { build: false, reason: `duplicate project (${known[0]} is not ${onlyProjects.join('/')})` };
  }
  const production = env === 'production';
  if (!production && BOT_BRANCH.test(ref)) return { build: false, reason: `bot branch (${ref})` };
  if (!production && previewOnRequest) {
    if (PREVIEW_REQUEST_MSG.test(message)) return { build: true, reason: 'preview requested ([preview] in commit message)' };
    if (PREVIEW_REQUEST_BRANCH.test(ref)) return { build: true, reason: `preview requested (branch ${ref})` };
    const cfg = (changed || []).map(norm).find((f) => ALWAYS_BUILD.some((re) => re.test(f)));
    if (cfg) return { build: true, reason: `vercel config changed (${cfg})` };
    return { build: false, reason: `preview on request only (${ref}). to build: add [preview] to the commit message or use a preview/ branch` };
  }
  if (!production && ageDays != null && ageDays > STALE_DAYS) {
    return { build: false, reason: `last commit is ${Math.floor(ageDays)} days old (${ref})` };
  }
  if (changed == null) return { build: true, reason: `changed files unknown (${unknownWhy}) -> build` };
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

/**
 * ブランチの最初のデプロイ(VERCEL_GIT_PREVIOUS_SHA が空)で、比べる相手=本番ブランチの先頭を探す。
 * なぜ要るか: Vercel の docs で PREVIOUS_SHA は「It's empty on a branch's first deployment」
 *   (https://vercel.com/docs/environment-variables/system-environment-variables)。
 *   2026-10-25〜11-24 の実測で、プレビューの3〜6割がブランチの最初のデプロイだった(claude/ は1PR1ブランチのため)。
 *   ここで比べられないと、その全部が「分からない→作る」に倒れて省けない。
 * 本番ブランチ(先頭か merge-base)と比べた差分は、ブランチで変えたファイルを必ず含む(=省きすぎる側には倒れない)。
 * 見つからなければ null(=作る)。本番ブランチ名が main/master 以外なら引数 --base=<名前> で渡す。
 */
// ブランチ最初のデプロイで本番ブランチが取れないとき、浅い clone の中から「本番に入った PR の commit」を探す。
// GitHub でマージした commit は committer が GitHub(noreply@github.com)で、件名の末尾が "(#123)"。
// HEAD から first-parent でさかのぼり、最初に見つかったものを本番側の分かれ目とみなす。
// 一番古い commit と比べると、その下の本番の変更まで差分に入り、作らなくてよいビルドを作っていた
// (2026-12-02 実測: 追憶の i5pp でブランチ最初のビルド 46 件中 15 件が、本番との共通祖先から比べれば省けた)。
// lines: `git log --first-parent --format=%H%x09%ce%x09%s` の各行。
export function pickMergedBase(lines) {
  for (const line of lines) {
    const [sha, email = '', ...rest] = String(line).split('\t');
    const subject = rest.join('\t');
    if (sha && /^noreply@github\.com$/i.test(email.trim()) && /\(#\d+\)\s*$/.test(subject)) return sha;
  }
  return null;
}

function firstDeployBase(baseArg) {
  const names = baseArg ? [baseArg] : ['main', 'master'];
  const head = git(['rev-parse', 'HEAD']);
  // ★ローカルのブランチ名(main/master)は見ない。Vercel の clone では、いまビルドする commit が
  //   ローカルの "master" として置かれている(2026-11-24 実測: "vs master merge-base" で差分0件になった)。
  //   リモートの origin/<name> だけを使い、HEAD と同じものは比べる相手にしない。
  for (const name of names) {
    const sha = git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${name}^{commit}`]);
    if (sha && sha !== head) return { sha, label: `origin/${name}` };
  }
  // Vercel は depth=10 の浅い clone で、本番ブランチを持っていないことがある。先頭だけ取ってくる。
  let fetchErr = '';
  for (const name of names) {
    try {
      execFileSync('git', ['fetch', '--quiet', '--no-tags', '--depth=1', 'origin', name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 });
      const sha = git(['rev-parse', '--verify', '--quiet', 'FETCH_HEAD^{commit}']);
      if (sha && sha !== head) return { sha, label: `origin/${name} (fetched)` };
    } catch (e) {
      // 原因をログに残す(URL の認証情報は伏せる)。2026-11-24 実測で Vercel 上の fetch は通らなかった。
      if (!fetchErr) fetchErr = String(e.stderr || e.message || '').split('\n').find((l) => l.trim()) || 'fetch failed';
    }
  }
  const merged = pickMergedBase((git(['log', '--first-parent', '--format=%H%x09%ce%x09%s', 'HEAD']) || '').split('\n').filter(Boolean));
  if (merged) {
    const why = fetchErr ? `; fetch: ${fetchErr.replace(/https?:\/\/[^@\s]*@/g, 'https://***@').slice(0, 120)}` : '';
    return { sha: merged, label: `last merged PR commit in shallow clone (${merged.slice(0, 7)})${why}` };
  }
  // 最後の手段: 浅い clone の中にある一番古い commit と比べる。差分は「ブランチの変更 ＋ その下の本番の変更」で、
  // ブランチの commit が clone の深さ(10)より多くなければ、ブランチの変更を全部含む。
  const roots = (git(['rev-list', '--max-parents=0', 'HEAD']) || '').split('\n').filter(Boolean);
  const n = Number(git(['rev-list', '--count', 'HEAD']));
  if (roots.length > 0 && roots[roots.length - 1] !== head) {
    const why = fetchErr ? `; fetch: ${fetchErr.replace(/https?:\/\/[^@\s]*@/g, 'https://***@').slice(0, 120)}` : '';
    return { sha: roots[roots.length - 1], label: `oldest commit in shallow clone (${n} commits)${why}` };
  }
  return null;
}

async function main(argv) {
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
  let baseSha = '';
  let unknownWhy = 'no previous deploy sha';
  if (prev) {
    // ★PREVIOUS_SHA は「このプロジェクト・ブランチで最後に成功したデプロイ」の SHA(Vercel docs)。
    //   本番を省いた(Canceled)後や、merge commit で多くの commit が入った後は、深さ10の浅い clone の外にあることがある。
    //   以前はそのとき git diff が黙って失敗し「no previous deploy sha」と同じ文になって、来ないのか clone に無いのか
    //   見分けられなかった(#196: reply-suggest-link・kimitolink-linktree の本番)。ここで分けて出す。
    //   clone に無いときは origin が無く取りにも行けない(#193)ので、分からない=作るのまま。
    if (git(['cat-file', '-e', `${prev}^{commit}`]) == null) {
      unknownWhy = `previous deploy sha ${prev.slice(0, 7)} is not in the clone`;
    } else {
      const out = git(['diff', '--name-only', prev, 'HEAD']);
      if (out != null) { changed = out.split('\n').filter(Boolean); from = `vs previous deploy ${prev.slice(0, 7)}`; baseSha = prev; }
      else unknownWhy = `git diff vs previous deploy ${prev.slice(0, 7)} failed`;
    }
  } else if (env !== 'production') {
    const base = firstDeployBase(baseArg);
    if (base) {
      const mb = git(['merge-base', base.sha, 'HEAD']);
      const out = git(['diff', '--name-only', mb || base.sha, 'HEAD']);
      if (out != null) { changed = out.split('\n').filter(Boolean); from = `first deploy of branch, vs ${base.label} ${mb ? 'merge-base' : 'tip'}`; baseSha = mb || base.sha; }
    }
  }
  const previewOnRequest = !argv.includes('--preview=always');
  const message = process.env.VERCEL_GIT_COMMIT_MESSAGE || '';
  const filterArg = (argv.find((a) => a.startsWith('--filter=')) || '').slice('--filter='.length);
  if (filterArg && changed && !(previewOnRequest && env !== 'production')) {
    const f = await applyFilter(filterArg, changed, { env, ref, base: baseSha, git });
    changed = f.changed;
    from += f.note;
  }
  const ct = Number(git(['log', '-1', '--format=%ct']));
  const ageDays = Number.isFinite(ct) && ct > 0 ? (Date.now() / 1000 - ct) / 86400 : null;
  const r = decide({ env, ref, changed, ageDays, watch, onlyProjects, project, previewOnRequest, message, unknownWhy });
  const who = onlyProjects.length ? ` project=${project.filter(Boolean).join('|') || '(unknown)'}` : '';
  console.log(`[vercel-ignore-build] ${r.build ? 'BUILD' : 'SKIP'}: ${r.reason} [${from}]${who}`);
  // 比べられなかったときだけ、原因を追うための事実を1行足す(秘密は出さない。SHA は先頭7文字)。
  if (changed == null) {
    const parents = (git(['rev-list', '--parents', '-n', '1', 'HEAD']) || '').split(' ').length - 1;
    const facts = [
      `env=${env || '-'}`,
      `ref=${ref || '-'}`,
      `previous_sha=${prev ? prev.slice(0, 7) : '(empty)'}`,
      `commits_in_clone=${git(['rev-list', '--count', 'HEAD']) ?? '?'}`,
      `shallow=${git(['rev-parse', '--is-shallow-repository']) ?? '?'}`,
      `head_parents=${parents}`,
      `provider=${process.env.VERCEL_GIT_PROVIDER || '-'}`,
    ];
    console.log(`[vercel-ignore-build] facts: ${facts.join(' ')}`);
  }
  return r.build ? 1 : 0;
}

/**
 * --filter=<モジュール>: リポ固有の「サイトの中身が変わらない差分」を changed から外す(任意)。
 *   モジュールは filterChanged(changed, { env, ref, base, git }) を export し、残すファイルの配列を返す。
 *   base は比べた相手の SHA、git は git(args) → 出力(失敗は null)。
 *   例: 版上げで書き換わるだけの生成物・サイトに入らないソース。
 * ★ビルドの決まり(ALWAYS_BUILD)に当たるファイルは、フィルタが外しても戻す。
 * ★読み込めない・投げた・配列でない → フィルタを使わない(多めに作る側)。
 */
export async function applyFilter(modPath, changed, ctx) {
  try {
    const mod = await import(pathToFileURL(resolve(modPath)).href);
    const out = await mod.filterChanged(changed.slice(), ctx);
    if (!Array.isArray(out)) throw new Error('filterChanged did not return an array');
    const kept = new Set(out.map(norm));
    for (const f of changed) if (ALWAYS_BUILD.some((re) => re.test(norm(f)))) kept.add(norm(f));
    const dropped = changed.length - kept.size;
    return { changed: [...kept], note: dropped > 0 ? `, filter dropped ${dropped}` : '' };
  } catch (e) {
    return { changed, note: `, filter ignored (${String(e && e.message).slice(0, 80)})` };
  }
}

async function selftestFilter() {
  const { tmpdir } = await import('node:os');
  const { writeFileSync, rmSync } = await import('node:fs');
  const ok = resolve(tmpdir(), `vib-filter-ok-${process.pid}.mjs`);
  const bad = resolve(tmpdir(), `vib-filter-bad-${process.pid}.mjs`);
  writeFileSync(ok, "export function filterChanged(c) { return c.filter((f) => !f.startsWith('gen/')); }\n");
  writeFileSync(bad, "export function filterChanged() { throw new Error('boom'); }\n");
  const t = [
    [await applyFilter(ok, ['gen/a.js', 'site/x.html'], {}), ['site/x.html']],
    [await applyFilter(ok, ['gen/vercel.json'], {}), ['gen/vercel.json']],
    [await applyFilter(bad, ['gen/a.js'], {}), ['gen/a.js']],
    [await applyFilter(resolve(tmpdir(), 'no-such-vib-filter.mjs'), ['gen/a.js'], {}), ['gen/a.js']],
  ];
  rmSync(ok, { force: true });
  rmSync(bad, { force: true });
  let ng = 0;
  for (const [got, want] of t) {
    if (JSON.stringify(got.changed) !== JSON.stringify(want)) { ng++; console.error('NG applyFilter', JSON.stringify(got), 'want', JSON.stringify(want)); }
  }
  return { ng, n: t.length };
}

async function selftest() {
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
    [{ env: 'preview', ref: 'claude/x', changed: ['site/index.html'], watch: ['site/'], previewOnRequest: true }, false],
    [{ env: 'preview', ref: 'claude/x', changed: null, previewOnRequest: true }, false],
    [{ env: 'preview', ref: 'claude/x', changed: ['site/a.html'], previewOnRequest: true, message: 'feat: LP [preview]' }, true],
    [{ env: 'preview', ref: 'preview/lp', changed: ['site/a.html'], previewOnRequest: true }, true],
    [{ env: 'preview', ref: 'claude/x', changed: ['vercel.json'], previewOnRequest: true }, true],
    [{ env: 'production', ref: 'main', changed: ['site/a.html'], watch: ['site/'], previewOnRequest: true }, true],
    [{ env: 'production', ref: 'main', changed: ['src/x.js'], watch: ['site/'], previewOnRequest: true }, false],
    [{ env: 'production', ref: 'main', changed: null, unknownWhy: 'previous deploy sha abc1234 is not in the clone' }, true],
  ];
  let ng = 0;
  const mb = [
    [['h1\tme@x.com\tfix: wip', 'm1\tnoreply@github.com\tfeat: a (#12)', 'm0\tnoreply@github.com\tfix: b (#11)'], 'm1'],
    [['h1\tnoreply@github.com\tUpdate README.md', 'm1\tnoreply@github.com\tfix: a (0.1.2) (#795)'], 'm1'],
    [['h1\tnoreply@github.com\tfix: c (#9)'], 'h1'],
    [['h1\tme@x.com\tfix: refs (#3) later', 'h0\tme@x.com\tfix: d (#4)'], null],
  ];
  for (const [lines, want] of mb) {
    const got = pickMergedBase(lines);
    if (got !== want) { ng++; console.error('NG pickMergedBase', JSON.stringify(lines), 'want', want, 'got', got); }
  }
  for (const [input, want] of cases) {
    const got = decide(input).build;
    if (got !== want) { ng++; console.error('NG', JSON.stringify(input), 'want', want, 'got', got); }
  }
  const why = decide({ env: 'production', changed: null, unknownWhy: 'previous deploy sha abc1234 is not in the clone' }).reason;
  if (!why.includes('not in the clone')) { ng++; console.error('NG unknownWhy not in reason:', why); }
  const sf = await selftestFilter();
  ng += sf.ng;
  console.log(ng ? `selftest: ${ng} NG` : `selftest: ${cases.length + mb.length + sf.n + 1} ok`);
  return ng ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  (args.includes('--selftest') ? selftest() : main(args)).then((code) => process.exit(code), (e) => {
    console.log(`[vercel-ignore-build] BUILD: unexpected error -> build (${e && e.message})`);
    process.exit(1);
  });
}
