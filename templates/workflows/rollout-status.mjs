#!/usr/bin/env node
/**
 * rollout-status.mjs — 各リポで「壊さない・忘れない」守りがどこまで効いているかを表にする（見るだけ・AI が走らせる道具）。
 *
 * ■ なぜ要るか（2026-12-23・Issue #329 の段2〜4）
 *   入口1段の no-regression.yml は 35 リポに届いた（rollout-no-regression.mjs）。残りは
 *     2. 本番へ公開する道があるリポで、公開前に本番と比べているか（compare-production）／Vercel は公開後の smoke が回るか
 *     3. テストがあるリポで、CI が必ずテストを走らせているか（check-tests-are-run と同じ判定）
 *     4. main に必須チェック no-regression が付いているか（赤のままマージできないか）
 *   で、これはリポごとに見ないと分からない。人が数えず、この道具が GitHub の API で読んで表にする。
 *
 * ■ 使い方（gh が全リポを読めるところ＝会社PC などで。書き込みはしない）
 *   node templates/workflows/rollout-status.mjs                # 表を出す
 *   node templates/workflows/rollout-status.mjs --json out.json
 *   --owner kimito-link（既定） --only repo1,repo2
 *
 * ■ 判定しないこと
 *   CI のその段が実際に起動するか・テストの中身・公開スクリプトが本当に compare-production の結果で止まるか（文字で探すだけ）。
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ciRunsVitest, judge as judgeTests } from '../diagnostics/check-tests-are-run.mjs';

const WF_DIR = '.github/workflows';

/** 公開の道を文字から見分ける（純関数）。 */
export function detectDeploy({ files, workflowsText, pkg, hasProdDeployments }) {
  const set = new Set(files);
  const scripts = Object.values(pkg?.scripts ?? {}).join('\n');
  const all = `${workflowsText}\n${scripts}`;
  const ways = [];
  if (/wrangler(\.cmd)?\s+pages\s+deploy|cloudflare\/pages-action|cloudflare\/wrangler-action[\s\S]{0,400}pages\s+deploy|deploy-cloudflare-pages\.mjs/.test(all)) ways.push('Cloudflare Pages');
  else if (set.has('wrangler.toml') || set.has('wrangler.jsonc') || set.has('wrangler.json') || /\bwrangler(\.cmd)?\s+deploy\b/.test(all)) ways.push('Cloudflare Workers');
  if (set.has('vercel.json') || hasProdDeployments || /\bvercel\b[^\n]*--prod/.test(all)) ways.push('Vercel');
  return ways;
}

/** 段2: 公開の守りが入っているか（純関数）。 */
export function judgeDeployGuard({ ways, workflowsText, pkg, noRegressionText, smokeCount = 0 }) {
  if (!ways.length) return { status: 'skip', note: '本番へ公開する道が見つからない' };
  const scripts = Object.values(pkg?.scripts ?? {}).join('\n');
  const notes = [];
  let ok = true;
  const staticWay = ways.some((w) => w === 'Cloudflare Pages');
  if (staticWay) {
    if (/compare-production\.mjs|deploy-cloudflare-pages\.mjs/.test(`${workflowsText}\n${scripts}`)) notes.push('公開前に本番と比べる');
    else { ok = false; notes.push('公開前の本番比べ（compare-production）が無い'); }
  }
  const smoke = /^\s*SMOKE_URL:\s*'([^']*)'/m.exec(noRegressionText || '');
  const smokeUrl = smoke ? smoke[1] : '';
  if (ways.includes('Vercel') || ways.includes('Cloudflare Workers')) {
    if (!noRegressionText) { ok = false; notes.push('no-regression.yml が無い'); }
    else if (!smokeUrl) { ok = false; notes.push('SMOKE_URL が空（公開後の smoke が回らない）'); }
    // ★SMOKE_URL があっても features.json に smoke が1件も無いと「本番 0 ページ」で緑になり、何も見ていない（12/23 pincers・rolex で実測）
    else if (!smokeCount) { ok = false; notes.push(`SMOKE_URL ${smokeUrl} はあるが features.json に smoke が0件（本番を1ページも開いていない）`); }
    else notes.push(`公開後の smoke ${smokeUrl}（${smokeCount} ページ）`);
  }
  return { status: ok ? 'pass' : 'fail', note: notes.join('・') };
}

/** 段4: 必須チェックに no-regression が入っているか（純関数）。protection / rules は API の生の結果（読めなければ {error}）。 */
/** 休眠の線: 60日で PR がこれ未満のリポは、必須チェックが無くても今は×にしない（12/23: 社内12リポは全部この形で、
 *  PR は全リポ一斉の手入れ1本だけだった。動かないリポに CI を足すと非公開リポの Actions 代だけがかかる）。動き出せば×に戻る。 */
export const ACTIVE_PRS_60D = 2;

export function judgeRequired({ protection, rules, recentPrs = Infinity }) {
  // recentPrs: 60日の PR 数。null は「一覧を読めなかった」（休眠にはしない）
  const contexts = new Set();
  if (protection && !protection.error) {
    for (const c of protection.contexts ?? []) contexts.add(c);
    for (const c of protection.checks ?? []) contexts.add(c.context);
  }
  for (const r of Array.isArray(rules) ? rules : []) {
    if (r.type === 'required_status_checks') for (const c of r.parameters?.required_status_checks ?? []) contexts.add(c.context);
  }
  if (contexts.has('no-regression')) return { status: 'pass', note: `必須: ${[...contexts].join(', ')}` };
  const err = protection?.error || '';
  const rulesErr = rules?.error || '';
  if (/Upgrade to GitHub Pro|make this repository public/i.test(err)) return { status: 'blocked', note: '非公開リポの必須チェックは有料プランが要る' };
  if (/not accessible by integration|Must have admin|HTTP 403/i.test(err)) return { status: 'unmeasured', note: `保護設定を読めない（${err.slice(0, 60)}）。管理者の gh で走らせる` };
  // 「保護なし」以外の読めなかった理由（リポ・ブランチ違いの 404・5xx・知らない文）は、片方の結果だけで決めない
  // 保護なし: 「Branch not protected」（保護の設定が無い）と「Required status checks not enabled」（保護はあるが必須チェックが無い。12/23 best-trust で実測）
  if (err && !/Branch not protected|Required status checks not enabled/i.test(err)) return { status: 'unmeasured', note: `保護設定を読めない（${err.slice(0, 60)}）` };
  // 無料の非公開リポは ruleset 自体が使えない（有料プランの文）＝必須の置き場が無いだけなので、読めない扱いにしない
  if (rulesErr && !/Upgrade to GitHub Pro|make this repository public/i.test(rulesErr)) return { status: 'unmeasured', note: `ruleset を読めない（${rulesErr.slice(0, 60)}）` };
  // ほかの必須チェックがあるなら、休眠でも「無い」とは言わない（事実と違う文を出さない）
  if (contexts.size) return { status: 'fail', note: `必須に no-regression が無い（今: ${[...contexts].join(', ')}）` };
  const prsKnown = typeof recentPrs === 'number' && Number.isFinite(recentPrs);
  if (prsKnown && recentPrs < ACTIVE_PRS_60D) return { status: 'skip', note: `休眠（60日で PR ${recentPrs} 本）。必須チェックは無いが、PR が ${ACTIVE_PRS_60D} 本以上に増えたら×に戻る` };
  return { status: 'fail', note: `必須チェックが1つも無い${recentPrs === null ? '（PR 一覧を読めず、休眠かは見ていない）' : ''}` };
}

/** テスト（vitest 以外も）の有無と CI で走るか（純関数）。vitest は check-tests-are-run の判定をそのまま使う。 */
export function judgeTestsRun(input) {
  const t = judgeTests(input);
  if (t.status === 'unmeasured') {
    // 設定が .ts などで読めない／include を変えている: 除外の宣言は確かめられないが、CI が vitest を走らせているかは分かる
    const runs = ciRunsVitest(input.workflowsText, input.pkg);
    return { status: runs ? 'pass' : 'fail', note: runs ? `CI で vitest が走る（除外の宣言は未確認: ${t.problems[0]}）` : `CI(.github/workflows)のどこも vitest を走らせていない（${t.problems[0]}）` };
  }
  if (t.status !== 'skip') return { status: t.status, note: t.status === 'pass' ? `vitest ${t.tests} 本が CI で走る` : t.problems.join(' / ') };
  const testScript = String(input.pkg?.scripts?.test ?? '');
  const hasPy = input.files.some((f) => /(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(f));
  if (!testScript && !hasPy) return { status: 'skip', note: 'テストが無い' };
  if (/no test specified/.test(testScript) && !hasPy) return { status: 'skip', note: 'テストが無い（npm 既定の test）' };
  const runs = (testScript && /\b(npm|pnpm|yarn)\s+(run\s+)?test\b/.test(input.workflowsText))
    || (hasPy && /\b(pytest|python3?\s+-m\s+(unittest|pytest))\b/.test(input.workflowsText));
  return { status: runs ? 'pass' : 'fail', note: runs ? 'CI でテストが走る' : `テスト（${testScript ? `npm test: ${testScript.slice(0, 40)}` : 'Python'}）が CI で走っていない` };
}

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}
function ghJson(path) {
  try { return JSON.parse(gh(['api', path]) || 'null'); }
  catch (e) { return { error: String(e.stderr || e.message).split('\n').find((l) => l.trim()) || 'error' }; }
}
function text(repo, path, ref) {
  const r = ghJson(`repos/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`);
  return r && !r.error && r.content ? Buffer.from(r.content, 'base64').toString('utf8') : null;
}

function listRepos(owner) {
  const me = ghJson('user');
  const out = [];
  for (let page = 1; page < 20; page++) {
    const path = me?.login === owner ? `user/repos?affiliation=owner&per_page=100&page=${page}` : `users/${owner}/repos?per_page=100&type=owner&page=${page}`;
    const r = ghJson(path);
    if (!Array.isArray(r) || !r.length) break;
    out.push(...r.filter((x) => !x.archived && !x.fork).map((x) => ({ name: x.full_name, def: x.default_branch, priv: x.private })));
  }
  return out;
}

/** vitest.config.{mjs,js} を一時フォルダで読む。読めなければ unreadable 扱い（判定は「測れない」になる）。 */
async function loadConfig(src) {
  const dir = mkdtempSync(join(tmpdir(), 'rollout-status-'));
  try {
    const f = join(dir, 'vitest.config.mjs');
    writeFileSync(f, src);
    const mod = await import(pathToFileURL(f).href);
    return { config: { ...(mod.default ?? {}), NOT_RUN_BY_VITEST: mod.NOT_RUN_BY_VITEST }, error: null };
  } catch (e) { return { config: null, error: String(e.message).split('\n')[0] }; }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

export async function inspect(repo, def) {
  const tree = ghJson(`repos/${repo}/git/trees/${encodeURIComponent(def)}?recursive=1`);
  const files = Array.isArray(tree?.tree) ? tree.tree.filter((x) => x.type === 'blob').map((x) => x.path) : [];
  const pkgText = files.includes('package.json') ? text(repo, 'package.json', def) : null;
  let pkg = {};
  try { pkg = pkgText ? JSON.parse(pkgText) : {}; } catch { pkg = {}; }
  const wfFiles = files.filter((f) => f.startsWith(`${WF_DIR}/`) && /\.ya?ml$/.test(f));
  const wfTexts = Object.fromEntries(wfFiles.map((f) => [f, text(repo, f, def) || '']));
  const workflowsText = Object.values(wfTexts).join('\n');
  const configName = ['vitest.config.mjs', 'vitest.config.js'].find((n) => files.includes(n)) ?? null;
  const unreadable0 = configName ? null : (['vitest.config.ts', 'vitest.config.mts', 'vitest.config.cts', 'vitest.config.cjs'].find((n) => files.includes(n)) ?? null);
  let config = null; let unreadableConfig = unreadable0;
  if (configName) {
    const r = await loadConfig(text(repo, configName, def) || '');
    if (r.error) unreadableConfig = `${configName}（${r.error}）`; else config = r.config;
  }
  const verifyAllSrc = files.includes('scripts/verify-all.mjs') ? (text(repo, 'scripts/verify-all.mjs', def) || '') : '';
  const deps = ghJson(`repos/${repo}/deployments?environment=Production&per_page=1`);
  const hasProdDeployments = Array.isArray(deps) && deps.length > 0;
  const ways = detectDeploy({ files, workflowsText, pkg, hasProdDeployments });
  const noRegressionText = wfTexts[`${WF_DIR}/no-regression.yml`] || null;
  let smokeCount = 0;
  try { smokeCount = (JSON.parse(text(repo, 'features.json', def) || '{}').features || []).reduce((n, f) => n + (Array.isArray(f.smoke) ? f.smoke.length : 0), 0); } catch { smokeCount = 0; }
  return {
    repo,
    deploy: { ways, ...judgeDeployGuard({ ways, workflowsText, pkg, noRegressionText, smokeCount }) },
    tests: judgeTestsRun({ files, pkg, config, configName: config ? configName : null, unreadableConfig: config ? null : unreadableConfig, workflowsText, verifyAllSrc }),
    required: judgeRequired({
      recentPrs: (() => {
        const prs = ghJson(`repos/${repo}/pulls?state=all&per_page=30&sort=created&direction=desc`);
        const since = Date.now() - 60 * 86400_000;
        return Array.isArray(prs) ? prs.filter((p) => Date.parse(p.created_at) >= since).length : null;
      })(),
      protection: ghJson(`repos/${repo}/branches/${encodeURIComponent(def)}/protection/required_status_checks`),
      rules: ghJson(`repos/${repo}/rules/branches/${encodeURIComponent(def)}`),
    }),
  };
}

const MARK = { pass: '○', fail: '×', skip: '－', blocked: '△', unmeasured: '？' };

export async function main(argv) {
  const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const owner = opt('--owner') || 'kimito-link';
  const only = (opt('--only') || '').split(',').filter(Boolean);
  const rows = [];
  // --only のときは一覧を取らず、名指しのリポだけ読む（一覧を取れない所＝クラウドのスレッドでも、付けたリポなら回せる）
  const targets = only.length
    ? only.map((n) => { const r = ghJson(`repos/${owner}/${n}`); return { name: `${owner}/${n}`, def: r?.default_branch || 'main', priv: Boolean(r?.private) }; })
    : listRepos(owner);
  for (const { name, def, priv } of targets) {
    const r = await inspect(name, def);
    r.private = priv;
    rows.push(r);
    console.log(`${name}${priv ? '（非公開）' : ''}\n  公開の守り ${MARK[r.deploy.status]} ${r.deploy.ways.join('+') || ''} ${r.deploy.note}\n  テスト必走 ${MARK[r.tests.status]} ${r.tests.note}\n  必須チェック ${MARK[r.required.status]} ${r.required.note}`);
  }
  const count = (k) => ['pass', 'fail', 'skip', 'blocked', 'unmeasured'].map((s) => `${MARK[s]}${rows.filter((r) => r[k].status === s).length}`).join(' ');
  console.log(`\n合計 ${rows.length} リポ\n  公開の守り ${count('deploy')}\n  テスト必走 ${count('tests')}\n  必須チェック ${count('required')}`);
  const out = opt('--json');
  if (out) writeFileSync(out, JSON.stringify({ checkedAt: new Date().toISOString(), rows }, null, 2));
  return rows;
}

const isMain = Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) await main(process.argv.slice(2));
