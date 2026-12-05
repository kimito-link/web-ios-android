#!/usr/bin/env node
/**
 * generate-architecture-map.mjs — 「今あるコードの現在地」をgithub/配下から機械生成する。
 *
 * ───────────────────────────────────────────────────────────────────────────
 * ■ 何をするか
 *   github/ 配下の全リポジトリ（隠しディレクトリを除く）を解析し、
 *   ①各リポのgit snapshot（HEAD/dirty） ②templates/scripts/等のimport関係
 *   ③PAIRS（正本/コピー） ④ai-hub登録有無 ⑤Gate（check-系/verify-系ファイル）の有無
 *   を集めた internal-map-data.json（全リポジトリ・非公開）を書く。
 *
 *   さらに、GitHub上でPUBLICと確認できたリポジトリだけに絞った
 *   site/hub/architecture-map/map-data.json（公開・kimito-skill.link用）を書く。
 *
 * ■ ★v1の思想（README/CLAUDE.mdの議論を踏まえた設計判断）
 *   - 解析対象と公開対象を分離する（internal-map-data.jsonは全リポ、公開データはallowlistのみ）
 *   - 類似コード・共通化候補の自動判定はしない（import構造が似ているだけを「類似」と
 *     表示すると誤判定で人間・AIを迷わせる）
 *   - PAIRSのcanonicalは「正本」であって「共通コンポーネント」とは呼ばない
 *   - github/配下全体を1枚の依存グラフにしない。progressive disclosure用に
 *     Level1(リポ一覧)/Level2(ディレクトリ)/Level3(ファイル詳細)へ集約したビューも書き出す
 *   - ai-hubはローカル専用（remote無し）のため、Architecture Map生成自体を
 *     deploy:siteの必須依存にしない。npm run hub:architecture-map で明示的に実行する
 *
 * ■ 車輪の再発明をしない
 *   1リポジトリ内のfs walk・除外ディレクトリ: scripts/lib/hub-kit-matrix.mjs（walkFiles/EXCLUDED_DIRS）
 *   Gate判定: templates/diagnostics/check-gates-are-wired.mjs（GATE_RE、そのままimport）
 *   ファイル収集・import解析: scripts/lib/architecture-map-core.mjs（今回新規）
 *   公開可否判定: scripts/lib/architecture-map-visibility.mjs（今回新規、ghのvisibilityをそのまま使う）
 *   ★github/直下のプロジェクト一覧選定（EXCLUDED_PROJECTS等）は再利用しない。
 *   hub-kit-matrix.mjs側の除外は出荷ゲートマトリクス固有の事情であり、Architecture Mapの
 *   目的（github/配下全体の俯瞰）とは意味が異なるため（2026-09-02、web-ios-android自身が
 *   誤って除外されていた反省を踏まえた設計判断）。
 *
 * ■ 使い方
 *   node scripts/generate-architecture-map.mjs
 *   node scripts/generate-architecture-map.mjs --skip-visibility-fetch   # ghを呼ばずキャッシュのみ使う
 *   node scripts/generate-architecture-map.mjs --selftest
 * ───────────────────────────────────────────────────────────────────────────
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { classifyGate } from './lib/architecture-map-core.mjs';
import { fetchVisibilityFromGitHub, readVisibilityCache, writeVisibilityCache, isPublishable } from './lib/architecture-map-visibility.mjs';
import { TREE_VIEW_CSS, buildTree } from './lib/tree-view-component.mjs';
import { findGithubRootWithAiHub, findMainWorktreeRoot, findRepoRoot } from './lib/repo-root.mjs';
import { buildArchitectureMap, annotateNodes, summarizeSharedParts } from './lib/architecture-map-aggregate.mjs';
import { buildPublicView } from './lib/architecture-map-public-view.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const isMain = Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;
const argv = process.argv.slice(2);
const SKIP_VISIBILITY_FETCH = argv.includes('--skip-visibility-fetch');

/* ── --selftest ─────────────────────────────────────────────── */
if (isMain && argv.includes('--selftest')) {
  const fails = [];
  // isPublishable: allowlistに無ければfalse(fail-closed)
  if (isPublishable({ a: 'PUBLIC' }, 'b') !== false) fails.push('未知リポを公開扱いにした');
  if (isPublishable({ a: 'PUBLIC' }, 'a') !== true) fails.push('PUBLICなリポを公開扱いにできない');
  if (isPublishable({ a: 'PRIVATE' }, 'a') !== false) fails.push('PRIVATEなリポを公開扱いにした');
  // buildPublicView: allowlist外のリポの名前が公開データに一切現れない
  {
    const internal = {
      repos: [{
        name: 'secret-client', head: 'a', dirty: false, fileCount: 1, gateCount: 0,
        directories: [], nodes: [], edges: [], trackedFiles: []
      }]
    };
    const pub = buildPublicView(internal, {});
    if (JSON.stringify(pub).includes('secret-client')) fails.push('非公開リポ名が公開データに漏れた');
    if (pub.excludedCount !== 1) fails.push('除外件数が正しく数えられていない');
  }
  // buildPublicView: ローカルディレクトリ名とGitHub上の実際のリポジトリ名が食い違う場合、
  // githubRepoNameでvisibility判定する（2026-09-02、公開リポ未反映問題の根治。
  // 実例: ローカル'Exosome' -> GitHub上'yukkuri-exosome.link'）。
  {
    const internal = {
      repos: [{
        name: 'Exosome', githubRepoName: 'yukkuri-exosome.link', head: 'a', dirty: false,
        fileCount: 1, gateCount: 0, directories: [],
        nodes: [{ path: 'a.mjs', name: 'a.mjs', isGate: false }], edges: [],
        trackedFiles: ['a.mjs']
      }]
    };
    // ★visibilityMapのキーはローカル名'Exosome'ではなくGitHub上の名前'yukkuri-exosome.link'
    const pub = buildPublicView(internal, { 'yukkuri-exosome.link': 'PUBLIC' });
    if (pub.repos.length !== 1) fails.push('★ローカル名≠GitHub名のリポがPUBLICなのに公開されなかった（名前不一致問題の再発）');
    if (pub.repos[0]?.name !== 'Exosome') fails.push('表示名がローカル名から変わってしまった');
  }
  // buildPublicView: dirty(未コミット変更あり)なリポでも、HEADコミット時点のtrackedFiles
  // に絞れば公開する（2026-09-02、恒常除外問題の根治。dirtyだけを理由に丸ごと除外しない）。
  {
    const internal = {
      repos: [{
        name: 'public-but-dirty', head: 'a', dirty: true, fileCount: 1, gateCount: 0,
        directories: [], nodes: [{ path: 'a.mjs', name: 'a.mjs', isGate: false }], edges: [],
        trackedFiles: ['a.mjs'] // ★git ls-tree HEAD由来=HEADコミット時点の安全な一覧
      }]
    };
    const pub = buildPublicView(internal, { 'public-but-dirty': 'PUBLIC' });
    if (pub.repos.length !== 1) fails.push('★dirtyなリポがHEAD追跡ファイルありなのに公開されなかった（恒常除外の再発）');
    if (pub.repos[0]?.dirty !== true) fails.push('dirtyフラグが公開データに正しく残っていない（UI側の注記に必要）');
  }
  // buildPublicView: untrackedファイルは公開データのnodes/edgesに一切現れない
  {
    const internal = {
      repos: [{
        name: 'clean-repo', head: 'a', dirty: false, fileCount: 2, gateCount: 0,
        directories: [],
        nodes: [
          { path: 'tracked.mjs', name: 'tracked.mjs', isGate: false },
          { path: 'secret-untracked.mjs', name: 'secret-untracked.mjs', isGate: false }
        ],
        edges: [{ from: 'tracked.mjs', to: 'secret-untracked.mjs' }],
        trackedFiles: ['tracked.mjs'] // ★secret-untracked.mjsはtrackedFilesに含まれない=untracked
      }]
    };
    const pub = buildPublicView(internal, { 'clean-repo': 'PUBLIC' });
    const asStr = JSON.stringify(pub);
    if (asStr.includes('secret-untracked')) fails.push('★untrackedファイル名が公開データに漏れた');
    if (pub.repos[0]?.nodes.length !== 1) fails.push('trackedFilesでの絞り込みが効いていない');
    if (pub.repos[0]?.edges.length !== 0) fails.push('untrackedファイルを含む辺が公開データに残った');
  }
  // buildPublicView: HEADコミット時点のtrackedFilesが測れなかった(null)リポは安全側に倒して除外する
  {
    const internal = {
      repos: [{
        name: 'unknown-tracked', head: null, dirty: null, fileCount: 1, gateCount: 0,
        directories: [], nodes: [], edges: [], trackedFiles: null
      }]
    };
    const pub = buildPublicView(internal, { 'unknown-tracked': 'PUBLIC' });
    if (pub.repos.length !== 0) fails.push('★trackedFiles不明(null)のリポを公開してしまった');
    if (pub.excludedTrackedFilesUnknownCount !== 1) fails.push('trackedFiles不明の除外件数が正しく数えられていない');
  }
  // classifyGate: 正本GATE_RE一致(事実)とファイル名heuristic一致(推測)を混同しない
  {
    const fact = classifyGate('check-improvement.mjs');
    if (!fact.isGate || fact.gateCandidate || fact.classification !== 'fact') {
      fails.push('★正本GATE_RE一致(.mjs)をisGate:true/factとして扱えていない');
    }
    const heuristic = classifyGate('check-improvement.js');
    if (heuristic.isGate || !heuristic.gateCandidate || heuristic.classification !== 'heuristic') {
      fails.push('★.js命名規則一致をisGate:trueに昇格させてしまっている（事実と推測の混同）');
    }
    const neither = classifyGate('random-utils.mjs');
    if (neither.isGate || neither.gateCandidate || neither.classification !== null) {
      fails.push('★Gateでもcandidateでもないファイルを誤検知した');
    }
  }
  // buildTree: 中間ディレクトリの欠落を検知する（実データでapp/apiがdirectoriesから
  // 欠けていた実損の再発防止。directoriesではなくnodesから組む設計の根拠）。
  {
    const nodes = [
      { path: 'app/api/lookup/route.ts', name: 'route.ts', isGate: false, gateCandidate: false, pairs: null, aiHubRegistered: null },
      { path: 'app/page.tsx', name: 'page.tsx', isGate: false, gateCandidate: false, pairs: null, aiHubRegistered: null },
      { path: 'next.config.mjs', name: 'next.config.mjs', isGate: false, gateCandidate: false, pairs: null, aiHubRegistered: null }
    ];
    const tree = buildTree(nodes);
    const app = tree.dirs.get('app');
    const api = app && app.dirs.get('api');
    const lookup = api && api.dirs.get('lookup');
    if (!app) fails.push('★buildTree: appディレクトリが組み立てられていない');
    else if (!api) fails.push('★buildTree: 中間ディレクトリ(app/api)が欠落した(実損の再発)');
    else if (!lookup) fails.push('★buildTree: app/api/lookupが欠落した');
    if (tree.files.length !== 1) fails.push('★buildTree: ルート直下ファイル(next.config.mjs)の数が正しくない');
    if (tree.agg.files !== 3) fails.push('★buildTree: ルートの集計files数が3件になっていない（集計の合算漏れ）');
  }
  // buildTree: 事実(isGate)と推測(gateCandidate)の集計を混同しない
  {
    const nodes = [
      { path: 'src/check-a.mjs', name: 'check-a.mjs', isGate: true, gateCandidate: false, pairs: null, aiHubRegistered: null },
      { path: 'src/check-b.js', name: 'check-b.js', isGate: false, gateCandidate: true, pairs: null, aiHubRegistered: null }
    ];
    const tree = buildTree(nodes);
    const src = tree.dirs.get('src');
    if (!src || src.agg.gate !== 1) fails.push('★buildTree: Gate(事実)の集計が正しくない');
    if (!src || src.agg.gateCandidate !== 1) fails.push('★buildTree: Gate候補(推測)の集計が正しくない');
  }
  // ★毒テスト: buildTreeはHTMLへ toString() で文字列埋め込みされる自己完結関数。
  // lib/tree-view-component.mjsへ切り出した後もこの制約が壊れていないことを機械的に確認する
  // （importやモジュールスコープ変数への参照が紛れ込むと埋め込み先でReferenceErrorになる）。
  {
    const src = buildTree.toString();
    if (!src.startsWith('function buildTree(')) fails.push('★buildTree: 関数宣言の形が変わった(toString埋め込みの前提が崩れる)');
    if (/\bimport\s/.test(src)) fails.push('★buildTree: import文を含んでいる(埋め込み先でSyntaxErrorになる)');
    if (/\brequire\(/.test(src)) fails.push('★buildTree: require(を含んでいる(埋め込み先でReferenceErrorになる)');
    if (/\bTREE_VIEW_CSS\b/.test(src)) fails.push('★buildTree: モジュールスコープの変数(TREE_VIEW_CSS)を参照している');
  }

  if (fails.length) {
    console.error('[generate-architecture-map] ★selftest 失敗:');
    for (const f of fails) console.error('  - ' + f);
    process.exit(1);
  }
  // summarizeSharedParts: identical/differentを正しく集計し、pairs宣言済み複製も数える
  {
    const internal = {
      repos: [{
        name: 'shared-parts-demo',
        nodes: [
          { path: 'scripts/lib/render.mjs', sharedRole: 'shared', sharedDuplicates: [], pairs: null },
          {
            path: 'popup/a.mjs', sharedRole: 'consumer', pairs: null,
            sharedDuplicates: [{ name: 'escapeHtml', sharedAt: 'scripts/lib/render.mjs', bodyMatch: 'identical' }]
          },
          {
            path: 'popup/b.mjs', sharedRole: 'consumer', pairs: null,
            sharedDuplicates: [{ name: 'fmtTime', sharedAt: 'scripts/lib/render.mjs', bodyMatch: 'different' }]
          },
          {
            path: 'templates/scripts/lib/render.mjs', sharedRole: null,
            sharedDuplicates: [], pairs: { role: 'copy', label: 'render' }
          }
        ]
      }]
    };
    const summary = summarizeSharedParts(internal);
    const r = summary.repos[0];
    if (!r) fails.push('★共有部品サマリーが1リポも返らない');
    if (r?.identicalCount !== 1) fails.push('★identical件数を正しく数えられない');
    if (r?.differentCount !== 1) fails.push('★different件数を正しく数えられない（ラチェット対象外のはずが混ざっている）');
    if (r?.pairsDeclaredCount !== 1) fails.push('★PAIRS宣言済み複製を正しく数えられない');
    if (r?.measured !== true) fails.push('★sharedRoleがあるのにmeasuredがfalseになっている');
  }
  // summarizeSharedParts: sharedRoleが1件も無いリポは「測っていない」(measured:false)
  {
    const internal = { repos: [{ name: 'no-shared-declared', nodes: [{ path: 'a.mjs', sharedRole: null, sharedDuplicates: [] }] }] };
    const summary = summarizeSharedParts(internal);
    if (summary.repos[0]?.measured !== false) fails.push('★sharedDir宣言が無いリポをmeasured:trueにしている（宣言なし=測っていないと区別できない）');
  }

  console.log('[generate-architecture-map] selftest OK（未知リポ・PRIVATE・HEAD一覧不明のリポを公開しない / dirtyでもHEADコミット時点なら公開する / untrackedファイルを漏らさない / 中間ディレクトリを欠落させない / 事実推測の集計を混同しない / buildTreeの自己完結性 / 共有部品サマリーのidentical・different・PAIRS集計）');
  process.exit(0);
}

/* ── 実行 ────────────────────────────────────────────────────── */
if (isMain && !argv.includes('--selftest')) {
  // ★「リポの親＝github/」と決め打ちしない（github/_worktrees/<リポ>/<作業名> から走らせると
  // _worktrees/<リポ>/ を解析してしまう、2026-12-05）。ai-hub を祖先へさかのぼって探し、
  // 無ければ同じリポの本体の作業ツリーの親、それも無ければ従来どおりリポの親。
  const githubRoot = findGithubRootWithAiHub(HERE).dir
    ?? resolve(findMainWorktreeRoot(HERE) ?? findRepoRoot(HERE), '..');
  console.log(`[generate-architecture-map] 解析対象: ${githubRoot}`);

  const t0 = Date.now();
  const internalData = await buildArchitectureMap(githubRoot);
  const elapsedMs = Date.now() - t0;

  const webIosAndroidRoot = join(githubRoot, 'web-ios-android');
  const internalOutPath = join(webIosAndroidRoot, '.architecture-map-internal.json');
  writeFileSync(internalOutPath, JSON.stringify({
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    generationMs: elapsedMs,
    pairsAvailable: internalData.pairsAvailable,
    aiHubAvailable: internalData.aiHubAvailable,
    skippedReparsePoints: internalData.skippedReparsePoints,
    repos: internalData.repos
  }, null, 2) + '\n');
  console.log(`[generate-architecture-map] 内部データ(全${internalData.repos.length}リポ): ${internalOutPath}`);
  if (internalData.skippedReparsePoints.length) {
    console.log(`[generate-architecture-map] 🟡 シンボリックリンク/ジャンクションのため未解析: ${internalData.skippedReparsePoints.join(', ')}`);
  }

  // ★共有部品サマリー（軽量・件数のみ）を別ファイルへ書く。88MB級のinternalData全体を
  //   generate-hub-dashboard.mjsに読ませないため（`_docs/DESIGN-shared-parts-baseline-2026-09-02.md`手順4）。
  const sharedPartsSummaryPath = join(webIosAndroidRoot, '.architecture-map-shared-parts-summary.json');
  const sharedPartsSummary = summarizeSharedParts(internalData);
  writeFileSync(sharedPartsSummaryPath, JSON.stringify({
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    ...sharedPartsSummary
  }, null, 2) + '\n');
  console.log(`[generate-architecture-map] 共有部品サマリー(全${sharedPartsSummary.repos.length}リポ): ${sharedPartsSummaryPath}`);

  // ★visibility取得: --skip-visibility-fetchなら既存キャッシュのみ使う(gh未認証環境向け)。
  const visibilityCachePath = join(webIosAndroidRoot, '.architecture-map-visibility-cache.json');
  let visibilityMap = readVisibilityCache(visibilityCachePath);
  if (!SKIP_VISIBILITY_FETCH) {
    const fetched = fetchVisibilityFromGitHub('kimito-link');
    if (fetched) {
      visibilityMap = fetched;
      writeVisibilityCache(visibilityCachePath, visibilityMap);
    } else {
      console.log('[generate-architecture-map] 🟡 GitHub visibility取得に失敗。既存キャッシュを使います（無ければ全リポ非公開扱い）');
    }
  }

  const publicView = buildPublicView(internalData, visibilityMap);
  const publicOutDir = join(webIosAndroidRoot, 'site', 'hub', 'architecture-map');
  mkdirSync(publicOutDir, { recursive: true });
  const publicOutPath = join(publicOutDir, 'map-data.json');
  writeFileSync(publicOutPath, JSON.stringify({
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    generationMs: elapsedMs,
    note: '解析対象はgithub/配下の全リポジトリだが、ここにはGitHub上でPUBLICと確認できたリポジトリのうち、'
      + 'HEADコミット時点でGit管理下にあるファイル（git ls-tree HEAD）のみに絞って含む。'
      + '未コミットの変更（working treeの差分）は一切含まれない',
    ...publicView
  }, null, 2) + '\n');

  const publicHtmlPath = join(publicOutDir, 'index.html');
  writeFileSync(publicHtmlPath, renderHtml());

  console.log(
    `[generate-architecture-map] 公開データ: PUBLIC候補${publicView.publicCandidateCount}件`
    + ` → 公開${publicView.repos.length}件`
    + `（PUBLICでないため除外${publicView.excludedNotPublicCount}件`
    + ` / HEADコミット時点の一覧が測れず除外${publicView.excludedTrackedFilesUnknownCount}件）: ${publicOutPath}`
  );
  console.log(`[generate-architecture-map] 公開ページ: ${publicHtmlPath}`);
  console.log(`[generate-architecture-map] 生成時間: ${elapsedMs}ms`);
}

/**
 * ★公開データを読み込むだけの静的HTML（フォルダツリー表示 UI）を生成する。
 * データ本体はmap-data.jsonから取得し、HTML自身には解析結果の値を埋め込まない
 * （生成のたびに差分が肥大化しない・「生成物・手編集禁止」という既存パターンに合わせる）。
 */
function renderHtml() {
  return `<!-- 生成物・手編集禁止。正本はgithub/配下の実コード。再生成は npm run hub:architecture-map -->
<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="robots" content="noindex, nofollow" />
<title>Architecture Map — 今あるコードの現在地</title>
<link rel="stylesheet" href="../../assets/css/common.css?v=2" />
<link rel="stylesheet" href="../../scripts/site-chrome.css">
<link rel="stylesheet" href="../../scripts/site-chrome.theme.css">
<link rel="stylesheet" href="../../scripts/site-chrome.layout.css">
<link rel="stylesheet" href="../../scripts/site-chrome.local.css">
<style>
${TREE_VIEW_CSS}
  body { font-family: system-ui, sans-serif; max-width: 1000px; margin: 2rem auto; padding: 0 1rem; color: #222; background: #fff; }
  h1 { font-size: 1.4rem; }
  .intro { color: #444; font-size: 0.92rem; line-height: 1.7; margin: 0.6rem 0 1rem; }
  .meta { color: #666; font-size: 0.85rem; margin-bottom: 1.2rem; }
  .meta.stale { color: #b00; font-weight: bold; }
  .toolbar { display: flex; gap: 0.6rem; margin-bottom: 0.8rem; }
  .toolbar button { font-size: 0.82rem; padding: 0.3rem 0.7rem; border: 1px solid #ccc; border-radius: 5px;
    background: #fafafa; cursor: pointer; }
  .toolbar button:hover { background: #eee; }
  .legend { display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 0.8rem 0 1.5rem; font-size: 0.8rem; }
  .legend .chip { margin-left: 0; }
  .legend-note { color: #666; }
  .empty-note { color: #888; font-style: italic; font-size: 0.85rem; }
  .disclaimer { color: #888; font-size: 0.78rem; margin-top: 2rem; border-top: 1px solid #eee; padding-top: 0.8rem; line-height: 1.6; }

  /* --- Architecture Map固有: リポ単位のラッパー・チップの色・ファイル詳細 --- */
  .repo { margin-bottom: 1.6rem; border: 1px solid #e2e2e2; border-radius: 8px; padding: 0.8rem 1rem; overflow-x: auto; }
  .repo-head { font-size: 1rem; font-weight: 700; margin-bottom: 0.3rem; }
  .repo-head .count { font-weight: normal; color: #888; font-size: 0.82rem; }
  .chip-gate { color: #6a1b9a; border-color: #6a1b9a; background: #f3e5f5; }
  .chip-canonical { color: #1b5e20; border-color: #1b5e20; background: #e8f5e9; }
  .chip-copy { color: #a05a00; border-color: #a05a00; background: #fff3e0; }
  .chip-aihub { color: #0d47a1; border-color: #0d47a1; background: #e3f2fd; }
  .chip-guess-gate, .chip-platform { color: #6a4b7c; border-color: #6a4b7c; }

  .file-detail { background: #fafafa; border: 1px solid #e0e0e0; border-radius: 8px; padding: 0.8rem 1rem; margin: 0.3rem 0 0.6rem 1.6rem; white-space: normal; }
  .file-detail dt { font-weight: 600; margin-top: 0.5rem; font-size: 0.82rem; color: #555; }
  .file-detail dd { margin: 0.15rem 0 0; font-size: 0.86rem; }

  /* --- ソース中身プレビュー: 読み取り専用（GitHub raw URLへの遅延fetch、編集機能は無い） --- */
  .file-preview { margin-top: 0.8rem; border-top: 1px solid #e0e0e0; padding-top: 0.6rem; }
  .preview-head { font-size: 0.78rem; color: #666; margin-bottom: 0.3rem; }
  .preview-body { background: #282c34; color: #dcdcdc; font-size: 0.78rem; line-height: 1.5; padding: 0.7rem 0.9rem;
    border-radius: 6px; overflow-x: auto; max-height: 420px; overflow-y: auto; white-space: pre; }

  @media (max-width: 600px) {
    .repo { padding: 0.6rem 0.7rem; }
  }
</style>
</head>
<body>
<div id="site-header"></div>
<h1>🗺 Architecture Map — 今あるコードの現在地</h1>
<p class="intro">
  コードの構造を変えるための図ではありません。<b>今のコードから機械的に生成した「現在地」</b>です。
  図とコードが食い違ったら、正しいのはコードです。この図は毎回コードから作り直します。
</p>
<div id="meta" class="meta">読み込み中…</div>

<div class="toolbar">
  <button type="button" id="expand-all">すべて開く</button>
  <button type="button" id="collapse-all">すべて閉じる</button>
</div>

<div class="legend">
  <span class="chip fact chip-canonical">正本</span><span class="legend-note">PAIRS canonical・同期関係の基準（再利用推奨の意味ではありません）</span>
  <span class="chip fact chip-copy">同期対象</span><span class="legend-note">PAIRS copy</span>
  <span class="chip fact chip-aihub">ai-hub</span><span class="legend-note">ai-hub登録済み</span>
  <span class="chip fact chip-gate">Gate</span><span class="legend-note">事実（正本 check-gates-are-wired.mjs の判定基準に一致）</span>
  <span class="chip guess chip-guess-gate">Gate候補(推測)</span><span class="legend-note">ファイル名の命名規則のみ・確定情報ではありません</span>
</div>
<p class="legend-note" style="font-size:0.78rem;margin-top:-0.6rem">実線・塗り＝事実（機械的に確認済み） ／ 破線・白抜き＝推測（heuristic、断定ではありません）</p>

<div id="content"></div>

<p class="disclaimer">
  ここに表示されるのはGitHub上で公開（Public）と確認できたリポジトリの、<b>最後にpushした
  コミット（HEAD）時点の内容</b>です。working treeがdirty（未コミット変更あり）なリポも表示
  対象ですが、表示されるファイル一覧・中身プレビューは常にHEADコミット時点のもので、
  <code>git ls-tree HEAD</code>で確認できるファイルだけに絞っています。untrackedファイル・
  未コミットの変更内容・非公開リポジトリの名前や構造は一切この画面に出しません。
  「似ているから同じ部品」という自動判定はしていません（v1では意図的に
  入れていません）。<b>Gate・platform固有は「事実（正本の判定基準に一致）」と「推測（ファイル名からの
  heuristic）」を明確に分けて表示しています</b>。正本の色分けは正しさの保証ではなく、既存データからの
  機械的な事実表示です。
</p>

<script>
(function () {
  const contentEl = document.getElementById('content');
  const metaEl = document.getElementById('meta');

  // ★buildTree: scripts/lib/tree-view-component.mjs の同名関数をそのまま文字列埋め込みしたもの。
  // 表示用データ整形のみ（isGate/gateCandidate/pairs等の判定・変更・推測は一切しない）。
  ${buildTree.toString()}

  fetch('./map-data.json', { cache: 'no-store' })
    .then((r) => r.json())
    .then((data) => {
      renderMeta(data);
      renderRepos(data);
    })
    .catch((e) => {
      contentEl.innerHTML = '<p class="empty-note">map-data.json を読み込めませんでした: ' + escapeHtml(String(e)) + '</p>';
    });

  document.getElementById('expand-all').addEventListener('click', () => {
    contentEl.querySelectorAll('details').forEach((d) => { d.open = true; });
  });
  document.getElementById('collapse-all').addEventListener('click', () => {
    contentEl.querySelectorAll('details').forEach((d, i) => { d.open = i === 0; }); // ルートだけ残す
  });

  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function renderMeta(data) {
    const genAt = data.generatedAt ? new Date(data.generatedAt) : null;
    const genStr = genAt ? genAt.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' }) + ' (JST)' : '不明';
    const ageDays = genAt ? Math.floor((Date.now() - genAt.getTime()) / 86400000) : null;
    const stale = ageDays !== null && ageDays > 30;
    metaEl.className = 'meta' + (stale ? ' stale' : '');
    metaEl.innerHTML =
      '最終更新: <b>' + genStr + '</b>' +
      (ageDays !== null ? '（' + ageDays + '日前' + (stale ? ' — 30日超・古い可能性があります' : '') + '）' : '') +
      ' / 生成時間: ' + (data.generationMs ?? '不明') + 'ms' +
      ' / 公開リポ ' + (data.repos ? data.repos.length : 0) + '件' +
      '（PUBLIC候補 ' + (data.publicCandidateCount ?? '不明') + '件 のうち、' +
      'HEADコミット時点の一覧が測れず除外 ' + (data.excludedTrackedFilesUnknownCount ?? 0) + '件。' +
      '表示は常にHEADコミット時点の内容、未コミットの変更は含みません）';
  }

  /** ★事実/推測チップを組み立てる。1つの要素に混同させない（属性ごとに別チップ）。 */
  function nodeChips(n) {
    const chips = [];
    if (n.pairs && n.pairs.role === 'canonical') chips.push('<span class="chip fact chip-canonical">正本</span>');
    if (n.pairs && n.pairs.role === 'copy') chips.push('<span class="chip fact chip-copy">同期対象</span>');
    if (n.aiHubRegistered === true) chips.push('<span class="chip fact chip-aihub">ai-hub</span>');
    if (n.isGate) chips.push('<span class="chip fact chip-gate">Gate</span>');
    if (n.gateCandidate) chips.push('<span class="chip guess chip-guess-gate">Gate候補(推測)</span>');
    if (n.platformHint) chips.push('<span class="chip guess chip-platform">' + escapeHtml(n.platformHint) + '(推測)</span>');
    return chips.join('');
  }

  /** ★ディレクトリの部分木集計チップ（0件は出さない）。 */
  function dirChips(agg) {
    const chips = [];
    if (agg.gate) chips.push('<span class="chip fact chip-gate">Gate ' + agg.gate + '</span>');
    if (agg.gateCandidate) chips.push('<span class="chip guess chip-guess-gate">Gate候補 ' + agg.gateCandidate + '(推測)</span>');
    if (agg.pairs) chips.push('<span class="chip fact chip-canonical">PAIRS ' + agg.pairs + '</span>');
    if (agg.aiHub) chips.push('<span class="chip fact chip-aihub">ai-hub ' + agg.aiHub + '</span>');
    return chips.join('');
  }

  const AUTO_EXPAND_MAX_FILES = 300;

  function renderDirNode(dir, depth, autoOpen) {
    const openAttr = autoOpen ? ' open' : '';
    const childDirs = [...dir.dirs.values()].map((d) => '<li class="dir">' + renderDirNode(d, depth + 1, autoOpen) + '</li>').join('');
    const childFiles = dir.files.map((f) => renderFileNode(f)).join('');
    return '<details' + openAttr + '><summary><span class="fold"></span>' + escapeHtml(dir.name) +
      '<span class="dircount">(' + dir.agg.files + ')</span>' + dirChips(dir.agg) + '</summary>' +
      '<ul>' + childDirs + childFiles + '</ul></details>';
  }

  function renderFileNode(n) {
    return '<li class="file"><span class="file-row" data-file="' + escapeHtml(n.path) + '">📄 ' +
      escapeHtml(n.name) + nodeChips(n) + '</span><div class="file-detail-slot"></div></li>';
  }

  function renderRepos(data) {
    if (!data.repos || data.repos.length === 0) {
      contentEl.innerHTML = '<p class="empty-note">公開対象のリポジトリがありません。</p>';
      return;
    }
    contentEl.innerHTML = data.repos.map((repo) => {
      const tree = buildTree(repo.nodes || []);
      const autoOpen = repo.fileCount <= AUTO_EXPAND_MAX_FILES;
      const headStr = repo.head ? repo.head.slice(0, 8) : '不明';
      const dirtyNote = repo.dirty === true ? ' <span class="chip guess chip-platform">未コミット変更あり</span>' : '';
      // ★ルートdirノード自体は描画せず、直下の子(ディレクトリ・ファイル)だけを並べる。
      //   repo-headの見出しとツリールートが「rolex」を二重表示するのを避けるため。
      const childDirs = [...tree.dirs.values()].map((d) => '<li class="dir">' + renderDirNode(d, 1, autoOpen) + '</li>').join('');
      const childFiles = tree.files.map((f) => renderFileNode(f)).join('');
      return '<section class="repo" data-repo="' + escapeHtml(repo.name) + '">' +
        '<div class="repo-head">📦 ' + escapeHtml(repo.name) +
        '<span class="count"> ' + repo.fileCount + 'ファイル / HEAD ' + headStr + '</span>' + dirtyNote + '</div>' +
        '<div class="tree"><ul>' + childDirs + childFiles + '</ul></div>' +
        '</section>';
    }).join('');

    contentEl.querySelectorAll('.file-row').forEach((row) => {
      row.addEventListener('click', () => {
        const repoName = row.closest('.repo').dataset.repo;
        const repo = data.repos.find((r) => r.name === repoName);
        renderFileDetail(repo, row.dataset.file, row);
      });
    });
  }

  // ★ソース中身プレビュー: GitHub raw URLへ遅延fetchするだけで、書き込み・編集は一切しない
  // （2026-09-02、ユーザー要望「ページ内で中身を見せたい」。編集機能は今回のスコープ外と明示された）。
  const PREVIEW_MAX_BYTES = 200 * 1024; // ★これを超えるサイズはfetch自体せず案内のみ表示
  const BINARY_EXT_RE = /\.(png|jpg|jpeg|gif|webp|ico|svg|pdf|zip|gz|woff2?|ttf|eot|mp3|mp4|mov|db|sqlite)$/i;

  function rawGithubUrl(repoName, head, filePath) {
    return 'https://raw.githubusercontent.com/kimito-link/' + encodeURIComponent(repoName) + '/' + head + '/' +
      filePath.split('/').map(encodeURIComponent).join('/');
  }

  function renderFileDetail(repo, filePath, rowEl) {
    // ★同時に開く詳細は1件だけ（多重展開の防止）。
    contentEl.querySelectorAll('.file-detail-slot').forEach((slot) => { slot.innerHTML = ''; });
    const node = repo.nodes.find((n) => n.path === filePath);
    const slot = rowEl.nextElementSibling;
    if (!node || !slot) return;
    const dependsOn = repo.edges.filter((e) => e.from === filePath).map((e) => e.to);
    const referencedBy = repo.edges.filter((e) => e.to === filePath).map((e) => e.from);
    const previewId = 'preview-' + Math.random().toString(36).slice(2);
    slot.innerHTML =
      '<div class="file-detail"><dl>' +
      '<dt>パス</dt><dd>' + escapeHtml(node.path) + '</dd>' +
      '<dt>Gate（事実）</dt><dd>' + (node.isGate ? 'はい（正本 check-gates-are-wired.mjs の判定基準に一致）' : 'いいえ') + '</dd>' +
      '<dt>Gate候補（推測）</dt><dd>' + (node.gateCandidate ? 'check-*.js / verify-*.js の命名規則のみ一致。実際にGateとして配線されているかは未確認' : 'なし') + '</dd>' +
      '<dt>PAIRS</dt><dd>' + (node.pairs ? escapeHtml(node.pairs.role) + '（' + escapeHtml(node.pairs.label) + '）' : 'なし') + '</dd>' +
      '<dt>ai-hub登録</dt><dd>' + (node.aiHubRegistered === true ? 'あり' : (node.aiHubRegistered === false ? 'なし' : '未計測（ai-hub不在で生成）')) + '</dd>' +
      '<dt>platform推測</dt><dd>' + (node.platformHint ? escapeHtml(node.platformHint) + '（ファイル名からの推測）' : 'なし') + '</dd>' +
      '<dt>依存先（import）</dt><dd>' + (dependsOn.length ? dependsOn.map(escapeHtml).join('<br>') : 'なし') + '</dd>' +
      '<dt>参照元（このファイルをimportしている）</dt><dd>' + (referencedBy.length ? referencedBy.map(escapeHtml).join('<br>') : 'なし') + '</dd>' +
      '</dl>' +
      '<div class="file-preview" id="' + previewId + '">読み込み中…</div>' +
      '</div>';
    loadFilePreview(repo, node, document.getElementById(previewId));
  }

  /** ★中身プレビュー: GitHub raw URLから取得して表示するだけ（書き込み・編集はしない）。 */
  function loadFilePreview(repo, node, previewEl) {
    if (!previewEl) return;
    if (BINARY_EXT_RE.test(node.name)) {
      previewEl.innerHTML = '<p class="empty-note">バイナリ/画像系ファイルのためプレビューは表示しません。</p>';
      return;
    }
    if (!repo.head) {
      previewEl.innerHTML = '<p class="empty-note">HEADが不明なためプレビューできません。</p>';
      return;
    }
    // ★githubRepoName優先: ローカル名とGitHub上の実際のリポ名が食い違うケースがあるため
    // （2026-09-02、名前不一致問題の根治）、URLの組み立てには必ずこちらを使う。
    const repoNameForUrl = repo.githubRepoName || repo.name;
    const url = rawGithubUrl(repoNameForUrl, repo.head, node.path);
    const githubUrl = 'https://github.com/kimito-link/' + encodeURIComponent(repoNameForUrl) + '/blob/' + repo.head + '/' +
      node.path.split('/').map(encodeURIComponent).join('/');
    fetch(url, { cache: 'no-store' })
      .then((r) => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const len = Number(r.headers.get('content-length') || 0);
        if (len > PREVIEW_MAX_BYTES) throw new Error('ファイルが大きすぎます（' + Math.round(len / 1024) + 'KB）');
        return r.text();
      })
      .then((text) => {
        previewEl.innerHTML =
          '<div class="preview-head">中身プレビュー（<a href="' + escapeHtml(githubUrl) + '" target="_blank" rel="noopener">GitHubで開く</a>・読み取り専用）</div>' +
          '<pre class="preview-body">' + escapeHtml(text.length > PREVIEW_MAX_BYTES ? text.slice(0, PREVIEW_MAX_BYTES) + '\\n…（以下省略）' : text) + '</pre>';
      })
      .catch((e) => {
        previewEl.innerHTML = '<p class="empty-note">プレビューを読み込めませんでした（' + escapeHtml(String(e.message || e)) +
          '）。<a href="' + escapeHtml(githubUrl) + '" target="_blank" rel="noopener">GitHubで開く</a></p>';
      });
  }
})();
</script>
<div id="site-footer"></div>
<script src="../../scripts/site-chrome.config.js"></script>
<script src="../../scripts/site-chrome.js"></script>
<script src="../../scripts/site-chrome.local.js"></script>
</body>
</html>
`;
}

export { buildArchitectureMap, buildPublicView, annotateNodes, renderHtml };
