#!/usr/bin/env node
/**
 * deploy-cloudflare-pages.mjs — Cloudflare Pagesへデプロイする（web-ios-android キット）
 *
 * 背景（LP先行→ドメイン接続 MVP の一部）:
 *   `npx wrangler pages deploy` の薄いラップ。認証は先に cloudflare-auth.mjs で確立済みの
 *   Wranglerセッション（ローカル）または CLOUDFLARE_API_TOKEN 環境変数（CI）に委ねる。
 *   このスクリプト自身は認証を行わない（責務を分離する）。
 *
 *   設計: _docs/DESIGN-lp-first-domain-connect-2026-07-13.md
 *
 * 使い方:
 *   node templates/scripts/deploy-cloudflare-pages.mjs --dir <出力ディレクトリ>
 *   node templates/scripts/deploy-cloudflare-pages.mjs --dry-run   # 何もしない・設定確認のみ
 *
 * オプション:
 *   --dir <path>          デプロイするビルド出力ディレクトリ（既定: './dist'）
 *   --project <name>      Cloudflare Pagesのプロジェクト名（既定: app.config.json の web.deploy.projectName）
 *   --dry-run             実際にはデプロイしない（コマンドの組み立てだけ確認）
 *   --verify-path <path>  デプロイ後の反映確認に使う相対パス（既定: 'index.html'）
 *   --no-verify           デプロイ後の反映確認をスキップする（既定は確認する）
 *
 * ★デプロイ後の反映確認（2026-09-10追加）:
 *   line-botセッションからの報告（2026-09-09実損）を受けて追加した。
 *   `wrangler pages deploy` は成功終了するが、実際にはpreview環境にしか
 *   アップロードされておらず、本番（カスタムドメイン）は古いバージョンを
 *   配信し続けるケースが2種類確認されている:
 *     ①ブランチ不一致（--branch未指定でwranglerがgitからmasterを推測した等）
 *     ②CDNエッジキャッシュ（本キット自身で2026-09-10実測。--branch一致でも
 *       カスタムドメインだけ古いレスポンスをキャッシュし続けた）
 *   どちらも「デプロイ成功ログ」だけでは判別できない（★基準③「完膚なきまでの
 *   裏取り」の実践）。wranglerの直接デプロイURL（*.pages.dev、preview扱いにならず
 *   常に最新）と、カスタムドメイン（あれば）から同じファイルを取得し、
 *   中身が一致するかをSHA-256で比較する。不一致ならexit 1（fail-closed）。
 *   直接デプロイURLが取得できない・カスタムドメイン未設定の場合は検証をスキップし、
 *   その旨を明示する（測れなかったことを緑にしない）。
 *
 * ★公開後の全ページ確かめ＋自動で戻す（2026-12-05追加）:
 *   index.html 1枚の一致だけでは、ほかのページが「未収集」の空ページに置き換わった公開を通してしまった
 *   （kimito-skill.link の /hub/status/・/hub/revenue/ 事故）。公開後は
 *     ①公開フォルダの全 HTML（上限 --verify-max-pages、既定 300）が、カスタムドメインで成果物と一致する
 *       （Cloudflare がカスタムドメインでだけ行うメール難読化は、両方をそろえてから比べる）
 *     ②リポ直下の features.json の smoke（notContains も）が本番で全部通る
 *   を確かめ、1つでも外れたら Cloudflare Pages API で**公開前に控えた直前の本番デプロイへ自動ロールバック**して exit 1。
 *   ロールバックには CLOUDFLARE_API_TOKEN（Pages 編集権限）が要る。CLOUDFLARE_ACCOUNT_ID は無ければトークンから引く。
 *   トークンが無い・API が失敗したときは、その旨と手で戻す画面の URL を出して exit 1（黙って緑にしない）。
 *   API: POST /accounts/{account_id}/pages/projects/{project_name}/deployments/{deployment_id}/rollback
 *   （https://developers.cloudflare.com/api/resources/pages/subresources/projects/subresources/deployments/methods/rollback/
 *    ・対象は成功した本番デプロイのみ。2026-12-05 WebFetch で確認）
 *   全ページ確かめの部品は templates/deploy-guard/compare-production.mjs（配布先で見つからなければ従来の1枚比較に戻り、その旨を出す）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { cfg, getProjectRoot } from './lib/app-config.mjs';

const ROOT = getProjectRoot();
const CF_API = 'https://api.cloudflare.com/client/v4';
const isMain = Boolean(process.argv[1]) && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

const { values } = isMain ? parseArgs({
  options: {
    dir: { type: 'string' },
    project: { type: 'string' },
    branch: { type: 'string' },
    'dry-run': { type: 'boolean' },
    'verify-path': { type: 'string' },
    'no-verify': { type: 'boolean' },
    'verify-max-pages': { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
  strict: true,
}) : { values: {} };

if (isMain && values.help) {
  console.log(
    [
      'deploy-cloudflare-pages: `npx wrangler pages deploy` のラップ。',
      '',
      '  認証はしない（先に cloudflare-auth.mjs を実行しておくこと）。',
      '',
      'オプション: --dir <path> / --project <name> / --branch <name> / --dry-run /',
      '           --verify-path <path> / --no-verify / --verify-max-pages <n>',
      '',
      '  --branch は既定 main。Pages の本番ブランチと一致させること。',
      '  一致しないと preview 扱いになり、成功ログが出るのに本番が更新されない。',
      '',
      '  デプロイ後、直接デプロイURL(*.pages.dev)とカスタムドメインから',
      '  --verify-path（既定 index.html）を取得し、中身が一致するか確認する。',
      '  一致しない場合はexit 1（成功ログが出ていても本番未反映を検出する）。',
      '  --no-verify でスキップできる。',
      '',
      '  さらに公開フォルダの全 HTML と features.json の smoke を本番で確かめ、外れたら',
      '  直前の本番デプロイへ自動ロールバックして exit 1（CLOUDFLARE_API_TOKEN が要る）。',
    ].join('\n'),
  );
  process.exit(0);
}

function header(t) { const b = '='.repeat(64); console.log(`\n${b}\n  ${t}\n${b}`); }

async function main() {
  const projectName = values.project || cfg('web.deploy.projectName');
  const dir = path.resolve(ROOT, values.dir || './dist');
  const dryRun = !!values['dry-run'];

  header(`deploy-cloudflare-pages ${dryRun ? '(DRY-RUN)' : ''}`);

  if (!projectName) {
    console.error('  FAIL  Cloudflare Pagesのプロジェクト名が不明です。');
    console.error('        app.config.json の web.deploy.projectName を設定するか --project を指定してください。');
    process.exit(1);
  }

  console.log(`  プロジェクト: ${projectName}`);
  console.log(`  出力ディレクトリ: ${dir}`);

  if (!dryRun && !fs.existsSync(dir)) {
    console.error(`  FAIL  出力ディレクトリが存在しません: ${dir}`);
    console.error('        先にビルドを実行してください。');
    process.exit(1);
  }

  // ★--branch は必ず明示する（2026-09-09 追加）。
  //
  //   付けないと wrangler がローカルの git からブランチ名を推測する。
  //   CI では 'master' が送られることがあり、Cloudflare Pages の本番ブランチ
  //   （通常 main）と一致しないと **プレビュー扱い** になる。
  //
  //   このとき wrangler は成功終了するため、
  //   「デプロイは success なのに本番URLが更新されない」という、
  //   原因の分かりにくい形で現れる。
  //   実例: line-bot の管理画面が数時間これに費やした（本番は古いチャンクを
  //   配信し続け、新しいビルドは 404 だった）。
  //
  //   既定は 'main'。本番ブランチが違うプロジェクトは --branch で上書きする。
  const branch = values.branch || 'main';
  const args = [
    'wrangler', 'pages', 'deploy', dir,
    '--project-name', projectName,
    '--branch', branch,
  ];
  console.log(`  ブランチ: ${branch}`);
  console.log(`  実行コマンド: npx ${args.join(' ')}`);

  if (dryRun) {
    console.log('  DRY   実際のデプロイは行いません。');
    return;
  }

  // ★公開前に「戻す先」（今の本番デプロイ）を控える。控えられなくても公開は止めないが、はっきり出す。
  const rollback = await prepareRollback({ projectName });
  if (rollback.previousId) console.log(`  控え  失敗時の戻し先: 今の本番デプロイ ${rollback.previousId}`);
  else console.log(`  !     失敗しても自動では戻せません: ${rollback.reason}`);

  const { ok, deployUrl } = await runWrangler(args);
  if (!ok) {
    console.error('  FAIL  デプロイに失敗しました。');
    console.error('        認証切れの場合は cloudflare-auth.mjs を再実行してください。');
    process.exit(1);
  }
  console.log('  OK    デプロイが完了しました。');

  if (values['no-verify']) {
    console.log('  SKIP  --no-verify のため反映確認は行いません。');
    return;
  }

  const customDomain = cfg('web.deploy.customDomain');
  const verifyPath = values['verify-path'] || 'index.html';
  console.log(`\n  反映確認: ${verifyPath} を直接デプロイURLとカスタムドメインから取得して比較します…`);
  const verify = await verifyDeployment({ deployUrl, customDomain, verifyPath });
  const failures = [];
  if (verify.verdict === 'pass') {
    console.log(`  OK    ${verify.detail}`);
  } else if (verify.verdict === 'inconclusive') {
    console.log(`  ?     測れませんでした: ${verify.detail}`);
  } else {
    console.error(`  FAIL  ${verify.detail}`);
    failures.push(verify.detail);
  }

  if (customDomain) {
    console.log(`\n  全ページ確かめ: 公開フォルダの全 HTML がカスタムドメインで成果物と一致するか、features.json の smoke が通るかを見ます…`);
    const all = await verifyAllPages({ dir, baseUrl: `https://${customDomain}`, maxPages: Number(values['verify-max-pages'] || 300) });
    for (const line of all.lines) console.log(line);
    if (all.verdict === 'fail') failures.push(...all.failures);
  }

  if (failures.length) {
    console.error(`\n  FAIL  公開後の確かめで ${failures.length} 件外れました。直前の本番デプロイへ戻します。`);
    const rb = await rollbackToDeployment({ ...rollback, projectName });
    if (rb.ok) console.error(`  戻した  ${rb.detail}`);
    else console.error(`  FAIL  自動ロールバックできませんでした: ${rb.detail}`);
    process.exit(1);
  }
}

/**
 * 公開フォルダの全 HTML が本番（カスタムドメイン）で成果物と一致し、features.json の smoke が通るか。
 * 部品（templates/deploy-guard/compare-production.mjs・templates/diagnostics/check-features-alive.mjs）は
 * キットの並びと、配布先で scripts/ に同居させた並びの両方から探す。
 * @returns {Promise<{verdict:'pass'|'fail'|'inconclusive', failures:string[], lines:string[]}>}
 */
export async function verifyAllPages({ dir, baseUrl, maxPages = 300, retries = 3, retryDelayMs = 5000, fetcher = fetch, root = ROOT }) {
  const lines = [];
  const failures = [];
  const guard = await importFirst(['../deploy-guard/compare-production.mjs', './compare-production.mjs']);
  if (!guard) {
    lines.push('  ?     全ページ確かめの部品（compare-production.mjs）が見つからないため、上の1枚比較だけです（測れなかった）。');
    return { verdict: 'inconclusive', failures, lines };
  }
  const hash = (s) => createHash('sha256').update(guard.normalizeEdgeRewrites(s)).digest('hex');
  let pages = guard.listLocalPages(dir);
  if (pages.length > maxPages) {
    lines.push(`  !     HTML が ${pages.length} 枚あるため、先頭 ${maxPages} 枚だけ確かめます（--verify-max-pages で変えられる）。`);
    pages = pages.slice(0, maxPages);
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let pending = pages.map((p) => ({ ...p, want: hash(fs.readFileSync(p.file, 'utf8')) }));
  let lastReason = new Map();
  for (let attempt = 1; attempt <= retries && pending.length; attempt += 1) {
    const still = [];
    await Promise.all(pending.map(async (p) => {
      try {
        const res = await fetcher(`${baseUrl}${p.served}`, { cache: 'no-store', redirect: 'follow' });
        const body = await res.text();
        if (!res.ok) { lastReason.set(p.key, `HTTP ${res.status}`); still.push(p); return; }
        if (hash(body) !== p.want) { lastReason.set(p.key, '中身が成果物と違う'); still.push(p); return; }
      } catch (e) { lastReason.set(p.key, `繋がらない（${e.message}）`); still.push(p); }
    }));
    pending = still;
    if (pending.length && attempt < retries) {
      lines.push(`  ...   ${pending.length} ページが未一致（${attempt}/${retries}回目）。CDN 伝播待ちの可能性があるため ${retryDelayMs / 1000}秒待って再確認します。`);
      await sleep(retryDelayMs);
    }
  }
  for (const p of pending) failures.push(`${p.served}: ${lastReason.get(p.key)}`);
  if (pending.length) {
    lines.push(`  FAIL  ${pending.length}/${pages.length} ページが本番で成果物と一致しません:`);
    for (const p of pending.slice(0, 20)) lines.push(`          - ${p.served}: ${lastReason.get(p.key)}`);
  } else {
    lines.push(`  OK    全 ${pages.length} ページが本番で成果物と一致しました`);
  }

  const featuresPath = path.join(root, 'features.json');
  if (fs.existsSync(featuresPath)) {
    const alive = await importFirst(['../diagnostics/check-features-alive.mjs', './check-features-alive.mjs']);
    if (!alive) {
      lines.push('  FAIL  features.json はあるが check-features-alive.mjs が見つからず、smoke を確かめられません。');
      failures.push('features.json の smoke を確かめられない');
    } else {
      const registry = JSON.parse(fs.readFileSync(featuresPath, 'utf8'));
      const s = await alive.checkSmoke(registry, baseUrl, async (url) => {
        const res = await fetcher(url, { cache: 'no-store', redirect: 'follow' });
        return { status: res.status, text: await res.text() };
      });
      if (s.checked === 0) lines.push('  -     features.json に smoke がありません（ページの一致だけ確かめた）');
      else if (s.missing.length) {
        lines.push(`  FAIL  features.json の smoke ${s.missing.length}/${s.checked} 件が通りません:`);
        for (const m of s.missing) lines.push(`          - ${m}`);
        failures.push(...s.missing);
      } else lines.push(`  OK    features.json の smoke ${s.checked} 件が本番で全部通りました`);
    }
  }
  return { verdict: failures.length ? 'fail' : 'pass', failures, lines };
}

async function importFirst(candidates) {
  for (const rel of candidates) {
    const url = new URL(rel, import.meta.url);
    if (fs.existsSync(url)) return import(url.href);
  }
  return null;
}

// ── Cloudflare Pages API（ロールバック） ────────────────────────────────

async function cfApi(pathname, { token, method = 'GET', fetcher = fetch } = {}) {
  const res = await fetcher(`${CF_API}${pathname}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } });
  let json = null;
  try { json = await res.json(); } catch { /* 本文が JSON でない */ }
  if (!res.ok || !json || json.success === false) {
    const msg = json?.errors?.map((e) => `${e.code}: ${e.message}`).join(' / ') || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return json;
}

/**
 * 公開前に、今の本番デプロイ（成功したものの最新）を控える。
 * @returns {Promise<{token?:string, accountId?:string, previousId?:string, reason?:string}>}
 */
export async function prepareRollback({ projectName, env = process.env, fetcher = fetch }) {
  const token = env.CLOUDFLARE_API_TOKEN;
  if (!token) return { reason: 'CLOUDFLARE_API_TOKEN が未設定（Pages の編集権限つきトークンがあれば、公開後の確かめに外れたとき自動で戻せる）' };
  let accountId = env.CLOUDFLARE_ACCOUNT_ID;
  try {
    if (!accountId) {
      const acc = await cfApi('/accounts?per_page=50', { token, fetcher });
      if (acc.result?.length !== 1) return { token, reason: `CLOUDFLARE_ACCOUNT_ID が未設定で、トークンから引けるアカウントが ${acc.result?.length ?? 0} 件（1件に決まらない）` };
      accountId = acc.result[0].id;
    }
    // ★「今の本番」はプロジェクトの canonical_deployment（ロールバック後は最新と限らない）。無ければ一覧から選ぶ。
    //   2026-12-05 kimito-skill で実測: canonical_deployment.environment=production・latest_stage.status=success が返る。
    const proj = await cfApi(`/accounts/${accountId}/pages/projects/${encodeURIComponent(projectName)}`, { token, fetcher });
    let prev = pickCurrentProduction([proj.result?.canonical_deployment].filter(Boolean));
    if (!prev) {
      const list = await cfApi(`/accounts/${accountId}/pages/projects/${encodeURIComponent(projectName)}/deployments?env=production&per_page=25`, { token, fetcher });
      prev = pickCurrentProduction(list.result || []);
    }
    if (!prev) return { token, accountId, reason: '成功した本番デプロイが見つからない（初回公開）' };
    return { token, accountId, previousId: prev.id };
  } catch (e) {
    return { token, accountId, reason: `Cloudflare API で本番デプロイの一覧を読めなかった（${e.message}）` };
  }
}

/** 一覧から「成功した本番デプロイの最新」を選ぶ（API は並び順を約束していないので自分で並べる）。 */
export function pickCurrentProduction(deployments) {
  return [...deployments]
    .filter((d) => d && d.environment === 'production' && !d.is_skipped && d.latest_stage?.status === 'success')
    .sort((a, b) => String(b.created_on).localeCompare(String(a.created_on)))[0] || null;
}

/** 控えた本番デプロイへ戻す。 */
export async function rollbackToDeployment({ token, accountId, previousId, reason, projectName, fetcher = fetch }) {
  const dash = `https://dash.cloudflare.com/${accountId ? `${accountId}/` : '?to=/:account/'}pages/view/${projectName}`;
  if (!token || !accountId || !previousId) {
    return { ok: false, detail: `${reason || '戻し先を控えられていない'}。手で戻す: ${dash} の Deployments で直前の本番の「Rollback to this deployment」` };
  }
  try {
    const r = await cfApi(`/accounts/${accountId}/pages/projects/${encodeURIComponent(projectName)}/deployments/${previousId}/rollback`, { token, method: 'POST', fetcher });
    return { ok: true, detail: `本番を ${previousId} に戻しました（新しい本番: ${r.result?.id || '?'}）。${dash}` };
  } catch (e) {
    return { ok: false, detail: `ロールバック API が失敗（${e.message}）。手で戻す: ${dash}` };
  }
}

/**
 * @returns {Promise<{ok: boolean, deployUrl: string|null}>}
 *   deployUrl は wrangler の出力から抽出した直接デプロイURL（*.pages.dev）。
 *   見つからなければnull（古いwranglerバージョン等で出力形式が変わった場合、
 *   反映確認を測れなかった扱いにするための目印）。
 */
function runWrangler(args) {
  return new Promise((resolve) => {
    // ★2026-08-26修正: Windowsでは npx は npx.cmd(バッチファイル)であり、
    //   shell:true 無しの spawn('npx', ...) は ENOENT で即失敗する(実機で発見。
    //   デプロイ失敗の実エラーではなく、コマンドが起動すらしていなかった)。
    //   argsは固定パターン(wrangler pages deploy <dir> --project-name <name>)のみで
    //   ユーザー入力を直接シェル解釈させる経路にはならないため、shell:trueで許容する。
    //
    // ★出力はリアルタイム表示しつつキャプチャする（2026-09-10追加）。
    //   stdio:'inherit'のままだと反映確認用の直接デプロイURLを取得できないため、
    //   pipeへ変更し、受け取った断片をprocess.stdout/stderrへ即座に書き戻す
    //   （ユーザーから見える出力の体験は変えない）。
    const child = spawn('npx', args, { shell: process.platform === 'win32' });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; process.stdout.write(chunk); });
    child.stderr.on('data', (chunk) => { out += chunk; process.stderr.write(chunk); });
    child.on('close', (code) => {
      const m = out.match(/https:\/\/[a-z0-9]+\.[a-z0-9-]+\.pages\.dev/i);
      resolve({ ok: code === 0, deployUrl: m ? m[0] : null });
    });
    child.on('error', () => resolve({ ok: false, deployUrl: null }));
  });
}

/**
 * デプロイ後の反映確認。直接デプロイURL（常に最新・preview扱いにならない）と
 * カスタムドメインから同じ相対パスを取得し、SHA-256で中身が一致するか比較する。
 *
 * ★リトライする理由（2026-09-10実測）: CDNエッジキャッシュの伝播には一過性の
 *   遅延があり、デプロイ直後の1回だけの比較では「まだ伝播していないだけ」を
 *   「本当に未反映」と誤検知しうる。本キット自身の実測では15秒待っても
 *   直らなかった例（＝キャッシュバスターが無いのが根本原因で、待っても
 *   直らないケース）と、10秒程度で伝播したケースの両方があるため、
 *   一定回数リトライしてから確定するfail-closed設計にする。
 *
 * @returns {Promise<{verdict: 'pass'|'fail'|'inconclusive', detail: string}>}
 */
export async function verifyDeployment({ deployUrl, customDomain, verifyPath, retries = 3, retryDelayMs = 5000 }) {
  if (!deployUrl) {
    return { verdict: 'inconclusive', detail: '直接デプロイURLをwranglerの出力から取得できませんでした（出力形式が変わった可能性）' };
  }
  if (!customDomain) {
    return { verdict: 'inconclusive', detail: 'app.config.json の web.deploy.customDomain が未設定のため、カスタムドメインとの比較をスキップしました' };
  }

  const hash = (buf) => createHash('sha256').update(buf).digest('hex');
  const fetchBody = async (url) => {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return { ok: false, status: res.status };
    return { ok: true, buf: Buffer.from(await res.arrayBuffer()) };
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const deployRes = await fetchBody(`${deployUrl.replace(/\/$/, '')}/${verifyPath}`);
  if (!deployRes.ok) {
    return { verdict: 'inconclusive', detail: `直接デプロイURLから ${verifyPath} を取得できませんでした（HTTP ${deployRes.status}）` };
  }
  const deployHash = hash(deployRes.buf);

  let lastCustomHash = null;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    const customRes = await fetchBody(`https://${customDomain}/${verifyPath}`);
    if (!customRes.ok) {
      return { verdict: 'inconclusive', detail: `カスタムドメインから ${verifyPath} を取得できませんでした（HTTP ${customRes.status}）` };
    }
    lastCustomHash = hash(customRes.buf);
    if (lastCustomHash === deployHash) {
      return { verdict: 'pass', detail: `${verifyPath} の中身が一致しました（${deployHash.slice(0, 12)}…、${attempt}回目で確認）` };
    }
    if (attempt < retries) {
      console.log(`  ...   不一致（${attempt}/${retries}回目）。CDN伝播待ちの可能性があるため ${retryDelayMs / 1000}秒待って再確認します。`);
      await sleep(retryDelayMs);
    }
  }

  return {
    verdict: 'fail',
    detail: `${verifyPath} の中身が一致しません（直接デプロイURL: ${deployHash.slice(0, 12)}… / カスタムドメイン: ${lastCustomHash?.slice(0, 12)}…、${retries}回リトライ後も不一致）。デプロイは成功したが本番(${customDomain})に未反映です。CDNキャッシュ（クエリ無しURLに長時間TTLが付いていないか）かブランチ不一致を疑ってください。`,
  };
}

if (isMain) main();
