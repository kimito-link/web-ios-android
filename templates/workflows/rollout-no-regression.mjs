#!/usr/bin/env node
/**
 * rollout-no-regression.mjs — 各リポの .github/workflows/no-regression.yml（写し）を、今の雛形に差し替える PR を出す（AI が走らせる道具）。
 *
 * ■ なぜ要るか（2026-12-07）
 *   雛形に検査の段を足しても、各リポの写しは古いままだった（実地:・AIスロップの段が web-ios-android 以外に1つも届いていなかった）。
 *   写しを入口 no-regression-all.mjs を呼ぶ1段だけにしたので、差し替えは今回1回で済む（以後は正本の表に1行足せば全リポに届く）。
 *   それでも雛形の yml 自体を変えたときのために、差し替えを道具にして残す（決まった処理はプログラムへ）。
 *
 * ■ 使い方（gh が全リポに書けるところ＝会社PC などで）
 *   node templates/workflows/rollout-no-regression.mjs                 # 見るだけ（どのリポが古いか）
 *   node templates/workflows/rollout-no-regression.mjs --apply         # 古い写しに差し替えの PR を出す
 *   node templates/workflows/rollout-no-regression.mjs --merge         # 出した PR のうちチェックが全部緑のものをマージ
 *   --owner kimito-link（既定） --only repo1,repo2
 *
 * ■ 守ること
 *   各リポの SMOKE_URL の値は引き継ぐ。features.json が写しの文字を目印にしているリポは差し替えず「要手当て」と出す。
 *   既定ブランチへ直接は書かない（PR だけ）。チェックが赤・実行中の PR はマージしない。
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WF = '.github/workflows/no-regression.yml';
const BRANCH = 'claude/no-regression-entry';

export function buildCopy(template, oldCopy) {
  const m = /^\s*SMOKE_URL:\s*'([^']*)'/m.exec(String(oldCopy || ''));
  const url = m ? m[1] : '';
  return template.replace(/^(\s*SMOKE_URL:\s*)'[^']*'/m, `$1'${url}'`);
}

export function anchorsOnCopy(featuresText) {
  try {
    const reg = JSON.parse(featuresText);
    return (reg.features || []).flatMap((f) => (f.anchors || []).filter((a) => a && a.file === WF).map((a) => `${f.name}: ${a.contains}`));
  } catch { return []; }
}

function gh(args, input) {
  return execFileSync('gh', args, { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
}
const ghJson = (args, input) => JSON.parse(gh(args, input) || 'null');
function content(repo, path, ref) {
  try {
    const r = ghJson(['api', `repos/${repo}/contents/${path}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`]);
    return { sha: r.sha, text: Buffer.from(r.content, 'base64').toString('utf8') };
  } catch { return null; }
}

function listRepos(owner) {
  const out = [];
  let self = '';
  try { self = ghJson(['api', 'user']).login; } catch { /* 読めなければ公開だけ */ }
  for (let page = 1; page < 20; page++) {
    // ★users/<owner>/repos は公開リポしか返さない（12/7 の初回は private の返信サジェスト等が抜け、30本中13本しか出なかった）。
    //   gh のログインが owner 本人なら user/repos（private も含む）を使う。
    const path = self === owner ? `user/repos?affiliation=owner&per_page=100&page=${page}` : `users/${owner}/repos?per_page=100&type=owner&page=${page}`;
    const r = ghJson(['api', path]);
    if (!r.length) break;
    out.push(...r.filter((x) => !x.archived && !x.fork).map((x) => ({ name: x.full_name, def: x.default_branch })));
  }
  return out;
}

const PR_BODY = (repo) => `担当AI: Claude（web-ios-android の差し替え道具 templates/workflows/rollout-no-regression.mjs）
目的: 必須チェック no-regression の写しを、検査の入口 no-regression-all.mjs を呼ぶ1段だけの形に差し替える
状態: 完了（チェックが緑ならマージ）
次にすること: チェックが緑ならマージする

## なぜ
写しに検査の段を並べていたため、web-ios-android で足した検査（PR 本文の「実地:」・AIスロップ・触った機能の動きの前後比べ）がこのリポに届いていませんでした（2026-12-07、りんく「元から動いていたものを壊すというるーるもやぶっている」）。
入口1段にすると、以後は web-ios-android の表に足した検査がそのままこのリポでも走ります。SMOKE_URL の値は引き継いでいます。古い写しのままだと check-features-alive が赤にします。

実地: GitHub の API で ${repo} の .github/workflows/no-regression.yml を雛形に差し替え、この PR 自身の no-regression の実行で入口 no-regression-all.mjs が全部の段を走らせるかを確かめる → 結果はこの PR の検査欄（緑のものだけマージ）

危険な場所を変える: .github/workflows/no-regression.yml（壊れ止めの検査を入口1本に差し替えるため。Gate1 diff-check があるリポ（doin・romi）はこの宣言が無いと赤になる）

🤖 Generated with [Claude Code](https://claude.com/claude-code)`;

export async function main(argv) {
  const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const owner = opt('--owner') || 'kimito-link';
  const only = (opt('--only') || '').split(',').filter(Boolean);
  const apply = argv.includes('--apply'); const merge = argv.includes('--merge');
  const template = readFileSync(join(HERE, 'no-regression.yml'), 'utf8');
  const rows = [];
  for (const { name, def } of listRepos(owner)) {
    if (name.endsWith('/web-ios-android')) continue;
    if (only.length && !only.includes(name.split('/')[1])) continue;
    if (merge) {
      const prs = ghJson(['api', `repos/${name}/pulls?state=open&head=${owner}:${BRANCH}`]);
      for (const pr of prs) {
        const runs = ghJson(['api', `repos/${name}/commits/${pr.head.sha}/check-runs?per_page=100`]).check_runs;
        const bad = runs.filter((c) => c.status !== 'completed' || !['success', 'skipped', 'neutral'].includes(c.conclusion));
        if (!runs.length || bad.length) { rows.push(`${name} #${pr.number}: 待つ／直す（${bad.map((c) => `${c.name}=${c.conclusion || c.status}`).join(', ') || 'チェックがまだ無い'}）`); continue; }
        try { gh(['api', '-X', 'PUT', `repos/${name}/pulls/${pr.number}/merge`, '-f', 'merge_method=squash']); rows.push(`${name} #${pr.number}: マージした`); }
        catch (e) { rows.push(`${name} #${pr.number}: マージできない（${String(e.stderr || e.message).split('\n')[0]}）`); }
      }
      continue;
    }
    const cur = content(name, WF);
    if (!cur) continue;
    if (/no-regression-all\.mjs/.test(cur.text)) { rows.push(`${name}: 新しい形（何もしない）`); continue; }
    const feat = content(name, 'features.json');
    const anchored = feat ? anchorsOnCopy(feat.text) : [];
    if (anchored.length) { rows.push(`${name}: 要手当て（features.json が写しの文字を目印にしている: ${anchored.join(' / ')}）`); continue; }
    if (!apply) { rows.push(`${name}: 古い写し（--apply で差し替える）`); continue; }
    const head = ghJson(['api', `repos/${name}/git/ref/heads/${def}`]).object.sha;
    try { gh(['api', '-X', 'POST', `repos/${name}/git/refs`, '-f', `ref=refs/heads/${BRANCH}`, '-f', `sha=${head}`]); } catch { /* 前回の枝があれば使う */ }
    const onBranch = content(name, WF, BRANCH) || cur;
    const next = buildCopy(template, cur.text);
    gh(['api', '-X', 'PUT', `repos/${name}/contents/${WF}`, '--input', '-'], JSON.stringify({
      message: 'ci(no-regression): 写しを検査の入口 no-regression-all.mjs を呼ぶ1段にする\n\n足した検査（実地:・AIスロップ・触った機能の動きの前後比べ）がこのリポに届くようにする（web-ios-android の rollout-no-regression.mjs）。',
      content: Buffer.from(next).toString('base64'), branch: BRANCH, sha: onBranch.sha,
    }));
    let pr;
    try { pr = ghJson(['api', '-X', 'POST', `repos/${name}/pulls`, '--input', '-'], JSON.stringify({ title: 'ci(no-regression): 写しを検査の入口1段にする（足した検査が届くように）', head: BRANCH, base: def, body: PR_BODY(name) })); }
    catch { pr = (ghJson(['api', `repos/${name}/pulls?state=open&head=${owner}:${BRANCH}`]) || [])[0]; }
    rows.push(`${name}: PR を出した ${pr ? pr.html_url : '(PR が見つからない)'}`);
  }
  console.log(rows.join('\n') || '対象なし');
}

const isMain = Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) await main(process.argv.slice(2));
