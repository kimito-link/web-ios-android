#!/usr/bin/env node
/**
 * generate-hub-dashboard.mjs
 *
 * ../ai-hub/index.json + `node ../ai-hub/bin/hub.mjs doctor --json` を読み、
 * （ai-hub は祖先を順にさかのぼって探す。github/_worktrees/<リポ>/<作業名> の worktree からも届く）
 * kimito-skill.link/hub/ 用の静的ページ(index.html + hub-data.json)を生成する。
 *
 * 設計: _docs/DESIGN-ai-hub-consolidation-2026-08-26.md
 * ハンドオフ: _docs/IMPLEMENTATION-HANDOFF-ai-hub-consolidation-2026-08-26.md
 *
 * ★このページは公開LP(kimito-skill.link)配下に同居する内部ダッシュボード。
 *   KB本文・エラー実文言・triggersは出力しない(パスと件数のみ)。
 *   site/_headers で /hub/* に noindex を付けるが、本丸はCloudflare Accessの
 *   手動設定(GUI操作のため自動化不可)。
 *
 * ai-hubが見つからない/壊れている場合は exit 1 で止まる(fail-closed。空ページを作らない)。
 *
 * Usage:
 *   node scripts/generate-hub-dashboard.mjs
 *   node scripts/generate-hub-dashboard.mjs --root . --out site/hub
 *   node scripts/generate-hub-dashboard.mjs --selftest
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, mkdtempSync, rmSync as rmSyncFs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { scanKitMatrix, scanProjectGates, detectProfile, loadOverrides } from './lib/hub-kit-matrix.mjs';
import { TREE_VIEW_CSS } from './lib/tree-view-component.mjs';
import { MATRIX_TABLE_CSS } from './lib/matrix-table-component.mjs';
import { findGithubRootWithAiHub, resolveLocalStateFile } from './lib/repo-root.mjs';
import { makeLinkedWorktreeFixture } from './lib/git-worktree-fixture.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);

function option(name, fallback = null) {
  const at = argv.lastIndexOf(name);
  return at >= 0 && at + 1 < argv.length ? argv[at + 1] : fallback;
}
function has(name) { return argv.includes(name); }

const SHARED_PARTS_SUMMARY = '.architecture-map-shared-parts-summary.json';
/**
 * ★共有部品サマリー（`.architecture-map-shared-parts-summary.json`）を読む。
 * `npm run hub:architecture-map` が先に生成する軽量ファイル。無ければ
 * `available: false`（fail-closed。無いことを「重複0」の緑と混同しない）。
 * ★gitignore 対象なので linked worktree には無い。呼び出し側が resolveLocalStateFile で
 * 今の worktree → 本体の作業ツリーの順に探したパス（無ければ null）を渡す（2026-12-05）。
 * @param {string|null} p
 * @returns {{available: boolean, repos?: object[], error?: string}}
 */
function loadSharedPartsSummary(p) {
  if (!p || !existsSync(p)) {
    return { available: false, error: '.architecture-map-shared-parts-summary.json が見つかりません（先に npm run hub:architecture-map を実行してください）' };
  }
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8'));
    if (!Array.isArray(parsed.repos)) return { available: false, error: 'repos配列がありません' };
    return { available: true, repos: parsed.repos, generatedAt: parsed.generatedAt };
  } catch (e) {
    return { available: false, error: `JSONとして読めません: ${e.message}` };
  }
}
function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

/** タグ→棚のマッピング。DESIGN.md C-1準拠。順序が表示順。 */
const SHELVES = [
  { id: 'shipping', title: 'アプリ提出', tags: ['ios', 'android', 'store-review', 'shipping'] },
  { id: 'line', title: 'LINE bot', tags: ['line'] },
  { id: 'video', title: '動画・SNS', tags: ['video', 'sns'] },
  { id: 'local-llm', title: 'ローカルLLM', tags: ['local-llm'] },
  { id: 'gate', title: '計器・出荷ゲート', tags: ['gate', 'verify'] },
  { id: 'council', title: '会議・設計ハーネス', tags: ['council', 'llm', 'fable'] },
];

/**
 * ai-hub/index.json と doctor --json を読み、棚ごとにグルーピングしたデータを返す。
 * ai-hubが見つからない・壊れている場合は例外を投げる(呼び出し側でfail-closed処理)。
 */
function loadHubData(githubRoot) {
  const aiHubDir = join(githubRoot, 'ai-hub');
  const indexPath = join(aiHubDir, 'index.json');
  const hubBin = join(aiHubDir, 'bin', 'hub.mjs');

  if (!existsSync(indexPath)) {
    throw new Error(`ai-hub/index.json が見つかりません: ${indexPath}`);
  }
  if (!existsSync(hubBin)) {
    throw new Error(`ai-hub/bin/hub.mjs が見つかりません: ${hubBin}`);
  }

  let index;
  try {
    index = JSON.parse(readFileSync(indexPath, 'utf8'));
  } catch (e) {
    throw new Error(`ai-hub/index.json のJSONが壊れています: ${e.message}`);
  }
  if (!Array.isArray(index.entries)) {
    throw new Error('ai-hub/index.json の entries が配列ではありません');
  }

  let doctorRaw;
  try {
    doctorRaw = execFileSync('node', [hubBin, 'doctor', '--json'], {
      cwd: githubRoot, encoding: 'utf8', timeout: 60000
    });
  } catch (e) {
    // doctorはproblemsがあるとexit 1になるが、それでもJSON出力自体は読みたい。
    doctorRaw = e.stdout ? String(e.stdout) : null;
    if (!doctorRaw) throw new Error(`hub.mjs doctor の実行に失敗しました: ${e.message}`);
  }
  let doctor;
  try {
    doctor = JSON.parse(doctorRaw);
  } catch (e) {
    throw new Error(`hub.mjs doctor --json の出力がJSONとして壊れています: ${e.message}`);
  }

  const entries = index.entries;
  const shelves = SHELVES.map((shelf) => ({
    id: shelf.id,
    title: shelf.title,
    entries: entries.filter((e) => (e.tags || []).some((t) => shelf.tags.includes(t))),
  }));

  const shelvedIds = new Set(shelves.flatMap((s) => s.entries.map((e) => e.id)));
  const other = entries.filter((e) => !shelvedIds.has(e.id));
  shelves.push({ id: 'other', title: '横断知見・その他', entries: other });

  return {
    generatedFrom: 'ai-hub/index.json',
    generatedAt: new Date(0).toISOString(), // 呼び出し側で実時刻に差し替え
    entryCount: entries.length,
    doctorOk: !!doctor.ok,
    doctorProblems: doctor.problems || [],
    doctorWarnings: doctor.warnings || [],
    doctorProblemCount: (doctor.problems || []).length,
    doctorWarningCount: (doctor.warnings || []).length,
    shelves: shelves.filter((s) => s.entries.length > 0),
    emptyShelves: shelves.filter((s) => s.entries.length === 0).map((s) => s.title),
  };
}

/**
 * 「次にやるべきこと」を機械的に導出する。
 * ★doctorのproblems/warnings・空棚から自動生成する分と、この生成器が知っている
 *   既知の手動タスク(TODO_SOURCE)を合わせて優先度順に並べる。
 *   固定文言の羅列にならないよう、根拠(evidence)を必ず添える。
 */
// ★優先順位の軸（2026-08-26 ユーザー方針）: 「全ての根本は資金が要るので、マネタイズに
//   近いものを最優先する」。ここに並べる項目は実際に調査・裏取りした事実のみ（推測や
//   一般論のタスクを機械的に量産しない）。
const TODO_SOURCE = [
  {
    priority: 1,
    title: 'sakkino.link（課金機能はもう作ってある）を、次はどう前に進めるか決める',
    reason: 'お金を生む仕組みが一番できているアプリなのに、まだこの一覧に載せていなかった。まず現状を見直して、公開までの残り障害を洗い出す',
    evidence: '2026-08-26調査: 「用途不明5リポジトリ」判定でIAP・独自iOSキーボード/共有拡張を実装済みと確認',
  },
];

function deriveTodos(data) {
  const todos = TODO_SOURCE.map((t) => ({ ...t }));

  if (data.doctorProblemCount > 0) {
    // ★doctorのproblemsは「地図そのものが壊れている」状態。マネタイズより優先する
    //   (壊れた地図の上で優先順位を議論しても意味が無いため、priority 0で最上位に割り込む)。
    todos.push({
      priority: 0,
      title: `この一覧表そのものにエラーが${data.doctorProblemCount}件ある。まずこれを直す`,
      reason: data.doctorProblems.slice(0, 3).join(' / '),
      evidence: 'node ai-hub/bin/hub.mjs doctor',
    });
  }
  if (data.matrix && data.matrix.available) {
    const zeroGateProjects = data.matrix.projects.filter(
      (p) => !p.rowNote && p.profile.isKitTarget && p.score.applicable > 0 && p.score.ok === 0
    );
    if (zeroGateProjects.length) {
      const names = zeroGateProjects.map((p) => p.name);
      todos.push({
        priority: 3,
        title: `安全チェックが1つも入っていないアプリが${names.length}件ある（${names.slice(0, 3).join('・')}${names.length > 3 ? '…' : ''}）`,
        reason: '審査に出せる状態のアプリなのに、うっかりミスを防ぐ仕組みが何も入っていない。よくある事故（初期状態のままの画像を出してしまう等）を素通ししてしまう',
        evidence: 'site/hub/matrix.json（generate-hub-dashboard.mjs 実スキャン）',
      });
    }
  }
  if (data.emptyShelves.length) {
    todos.push({
      priority: 4,
      title: `まだ何も登録していないテーマ（${data.emptyShelves.join('・')}）がある`,
      reason: 'このテーマに当てはまる「作ったもの」がまだ1件も記録されていない。心当たりがあれば登録する',
      evidence: 'ai-hub/index.json',
    });
  }
  if (data.doctorWarningCount > 0) {
    todos.push({
      priority: 5,
      title: `一覧表にまだ載せていないファイルが${data.doctorWarningCount}件ある。急がなくてよい`,
      reason: '緊急ではないが、増えるほど後で探しにくくなる',
      evidence: 'node ai-hub/bin/hub.mjs doctor',
    });
  }
  return todos.sort((a, b) => a.priority - b.priority);
}

function renderTodos(todos) {
  if (!todos.length) {
    return '<p class="todo-empty">✅ 今のところ、機械が見つけた「次にやるべきこと」はありません。一息ついて大丈夫です。</p>';
  }
  const items = todos.map((t) => `        <li class="todo priority-${t.priority}">
          <div class="todo-title">${escapeHtml(t.title)}</div>
          <div class="todo-reason">${escapeHtml(t.reason)}</div>
          <div class="todo-evidence">出典: ${escapeHtml(t.evidence)}</div>
        </li>`).join('\n');
  return `      <ol class="todo-list">
${items}
      </ol>`;
}

const STATE_LABEL = { ok: '導入済', missing: '未導入', na: '対象外', unknown: '計測不能' };
const STATE_SYMBOL = { ok: '✓', missing: '✗', na: '—', unknown: '?' };

function renderMatrixHtml(matrix) {
  if (!matrix || !matrix.available) {
    const msg = matrix ? matrix.error : '不明なエラー';
    return `<div class="doctor ng">
  🟡 自動チェックの導入状況が今回は数えられませんでした（${escapeHtml(msg)}）— 「問題なし」ではなく「確認できていない」状態です
</div>`;
  }

  const gateHeaders = matrix.gates
    .map((g) => `          <th scope="col"><abbr title="${escapeHtml(g.file || 'instrument-core.mjs のimport実測')}">${escapeHtml(g.label)}</abbr></th>`)
    .join('\n');

  const rows = matrix.projects.map((p) => {
    const cells = matrix.gates.map((g) => {
      const cell = p.cells[g.id] || { state: 'unknown' };
      const state = cell.state;
      const overridden = cell.provenance === 'override';
      const titleAttr = overridden && cell.reason ? ` title="${escapeHtml(cell.reason)}"` : '';
      const overriddenAttr = overridden ? ' data-overridden="true"' : '';
      return `          <td class="cell" data-state="${state}"${overriddenAttr}${titleAttr}><span aria-hidden="true">${STATE_SYMBOL[state] || '?'}</span><span class="sr-only">${STATE_LABEL[state] || '不明'}</span></td>`;
    }).join('\n');
    const noteHtml = p.rowNote
      ? `<br><span class="row-note-inline">${escapeHtml(p.rowNote)}</span>`
      : '';
    const scoreText = p.score.applicable > 0 ? `${p.score.ok}/${p.score.applicable}` : '—';
    // ★導入率を横棒として視覚化（一目で「多いか少ないか」が分かるように。
    //   2026-09-02、Architecture Mapと同じ「事実を視覚的に一目で見せる」思想を反映。
    //   既存のscore.ok/score.applicable(事実の集計)を表示するだけで、新しい判定は増やさない）。
    const ratio = p.score.applicable > 0 ? Math.round((p.score.ok / p.score.applicable) * 100) : null;
    const barHtml = ratio === null ? '' :
      `<div class="score-bar" title="${ratio}%"><div class="score-bar-fill" style="width:${ratio}%"></div></div>`;
    return `        <tr${p.rowNote ? ' class="row-na"' : ''}>
          <th scope="row" class="proj-col"><code>${escapeHtml(p.name)}</code>${noteHtml}</th>
${cells}
          <td class="score-col">${scoreText}${barHtml}</td>
        </tr>`;
  }).join('\n');

  const footCells = matrix.gates.map((g) => {
    const t = matrix.totals[g.id] || { ok: 0, applicable: 0 };
    return `          <td>${t.ok}/${t.applicable}</td>`;
  }).join('\n');

  const applicableCount = matrix.projects.length;

  return `<section class="matrix-section" id="kit-matrix">
  <h2>🚦 うっかりミスを防ぐ自動チェック、どのアプリに入っているか <span class="count">(対象${applicableCount}アプリ × ${matrix.gates.length}種類)</span></h2>
  <p class="section-lead">
    アプリを審査に出す前に「よくある失敗（設定忘れ・署名ミス等）」を機械が自動で
    見つけてくれる仕組みがあります。これを1つのアプリだけで使っていても仕方ないので、
    育てている全アプリに配りたい。でも実際どこまで配れているかは数えないと分からない
    ——それをこの表がやってくれます。
  </p>
  <p class="matrix-meta">
    最終確認: ${escapeHtml(matrix.generatedAt)}（すべて実際のファイルを機械が数えた結果で、人の申告ではありません）
    <!-- 出典: 各プロジェクトディレクトリのfs walk実測。matrix.json参照 -->
  </p>
  <p class="matrix-legend" aria-hidden="true">
    <span class="cell" data-state="ok">✓ 入っている</span>
    <span class="cell" data-state="missing">✗ まだ入っていない</span>
    <span class="cell" data-state="na">— このアプリには関係ない</span>
    <span class="cell" data-state="unknown">? 確認できなかった</span>
  </p>
  ${renderMatrixTree(matrix)}
  <details class="matrix-table-toggle">
    <summary>アプリ×ゲートを横並びで比較する表を開く（全項目を1画面で見比べたいとき用）</summary>
  <div class="matrix-scroll" tabindex="0" role="region" aria-label="アプリごとの自動チェック導入状況（横スクロール可）">
    <table class="kit-matrix">
      <caption class="sr-only">プロジェクトごとの出荷事故ゲート${matrix.gates.length}項目の導入状況</caption>
      <thead>
        <tr>
          <th scope="col" class="proj-col">プロジェクト</th>
${gateHeaders}
          <th scope="col" class="score-col">導入数</th>
        </tr>
      </thead>
      <tbody>
${rows}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row" class="proj-col">列合計（導入/対象）</th>
${footCells}
          <td class="score-col"></td>
        </tr>
      </tfoot>
    </table>
  </div>
  </details>
</section>
<script type="application/json" id="kit-matrix-json">
${JSON.stringify(matrix).replaceAll('</', '<\\/')}
</script>`;
}

/**
 * ★「共有部品」表（`_docs/DESIGN-shared-parts-baseline-2026-09-02.md`手順4）。
 * 1行目は web-ios-android 固定、2行目以降はArchitecture Mapの解析対象リポ。
 * ★「基準値」という語は使わない（ゼロが正解ではない。配布境界がある限り
 * PAIRS宣言済み複製は残る）。「見本（このキット自身）」と書く（設計書G-8）。
 */
function renderSharedPartsHtml(summary) {
  if (!summary.available) {
    return `<section class="matrix-section" id="shared-parts">
  <h2>🧩 共有部品が「あるのに使われていない」か</h2>
  <p class="section-lead">🟡 測れませんでした: ${escapeHtml(summary.error || '不明なエラー')}</p>
</section>`;
  }

  const kitName = 'web-ios-android';
  const kitRow = summary.repos.find((r) => r.name === kitName);
  const otherRows = summary.repos.filter((r) => r.name !== kitName)
    .slice().sort((a, b) => a.name.localeCompare(b.name));
  const orderedRows = kitRow ? [kitRow, ...otherRows] : otherRows;

  const renderRow = (r, isKit) => {
    const measuredCell = r.measured
      ? `<td>✓ 測定済み</td>`
      : `<td>? 未宣言（diagnostics.jsonにsharedDirが無い）</td>`;
    return `        <tr class="${isKit ? 'shared-parts-kit-row' : ''}">
          <th scope="row">${escapeHtml(r.name)}${isKit ? ' <span class="count">(見本・このキット自身)</span>' : ''}</th>
          <td>${r.sharedDirCount}</td>
          <td>${r.identicalCount}</td>
          <td>${r.differentCount}</td>
          <td>${r.pairsDeclaredCount}</td>
          ${measuredCell}
        </tr>`;
  };

  const rows = orderedRows.map((r) => renderRow(r, r.name === kitName)).join('\n');

  return `<section class="matrix-section" id="shared-parts">
  <h2>🧩 共有部品が「あるのに使われていない」か</h2>
  <p class="section-lead">
    同じ関数を2箇所目に書いていないか（本体まで一致する重複だけを数える。
    名前が違う同目的の関数や、内容が違う同名関数は拾いません）。
    見本行（このキット自身）と見比べると、自分のプロジェクトで何が未宣言・未測定かが分かります。
    <!-- 出典: templates/diagnostics/check-shared-parts-used.mjs の実測（Architecture Map生成時に集計） -->
  </p>
  <div class="matrix-scroll" tabindex="0" role="region" aria-label="共有部品の宣言・重複状況（横スクロール可）">
    <table class="kit-matrix">
      <caption class="sr-only">プロジェクトごとの共有部品の宣言・重複状況</caption>
      <thead>
        <tr>
          <th scope="col" class="proj-col">プロジェクト</th>
          <th scope="col">宣言置き場数</th>
          <th scope="col">未宣言の同一実装重複(identical)</th>
          <th scope="col">同名別実装(different)</th>
          <th scope="col">PAIRS宣言済み複製</th>
          <th scope="col">測定状態</th>
        </tr>
      </thead>
      <tbody>
${rows}
      </tbody>
    </table>
  </div>
</section>`;
}

/**
 * ★アプリ→ゲートのツリーサマリー（フォルダアイコン＋接続線）。
 * 2026-09-02、Architecture Mapと同じ視覚言語に統一する作業で追加。
 * 120マス(12アプリ×12ゲート)のテーブルは全体比較に有用なので残すが、
 * 「まずどこが弱いか一目で分かる」導線としてこちらを先に見せる。
 * 表示するのは既存のcells(state)をそのまま集計するだけ。新しい判定は増やさない。
 */
function renderMatrixTree(matrix) {
  const items = matrix.projects.map((p) => {
    const gateItems = matrix.gates.map((g) => {
      const cell = p.cells[g.id] || { state: 'unknown' };
      const state = cell.state;
      if (state === 'na') return null; // 対象外は行を増やすだけなので出さない
      // ★ok/missingは実際にファイルをスキャンして確認した事実（fact＝実線）。
      //   unknownだけが「測れなかった」（guess＝破線）。Architecture Mapと同じ
      //   「事実／推測」の分離思想（missingを推測扱いにしない）。
      const cls = state === 'ok' ? 'fact chip-ok' : state === 'missing' ? 'fact chip-missing' : 'guess chip-unknown';
      const sym = STATE_SYMBOL[state] || '?';
      return `<li class="file"><span class="file-row">${sym} ${escapeHtml(g.label)} <span class="chip ${cls}">${STATE_LABEL[state] || '不明'}</span></span></li>`;
    }).filter(Boolean).join('');
    const missingCount = matrix.gates.filter((g) => (p.cells[g.id] || {}).state === 'missing').length;
    const scoreText = p.score.applicable > 0 ? `${p.score.ok}/${p.score.applicable}` : '—';
    const noteHtml = p.rowNote ? ` <span class="chip guess chip-unknown">${escapeHtml(p.rowNote)}</span>` : '';
    return `<li class="dir"><details${missingCount > 0 ? '' : ''}><summary><span class="fold"></span>${escapeHtml(p.name)}` +
      `<span class="dircount">(導入 ${scoreText})</span>${noteHtml}</summary><ul>${gateItems}</ul></details></li>`;
  }).join('');

  return `<div class="tree matrix-tree"><ul>${items}</ul></div>`;
}

function renderHtml(data) {
  const shelvesHtml = data.shelves.map((shelf) => {
    const rows = shelf.entries
      .slice().sort((a, b) => a.path.localeCompare(b.path))
      .map((e) => `        <li><code>${escapeHtml(e.path)}</code> <span class="kind">${escapeHtml(e.kind)}</span></li>`)
      .join('\n');
    return `      <section class="shelf">
        <h2>${escapeHtml(shelf.title)} <span class="count">(${shelf.entries.length})</span></h2>
        <ul>
${rows}
        </ul>
      </section>`;
  }).join('\n');

  const emptyNote = data.emptyShelves.length
    ? `<p class="empty-note">整理中（まだ登録資産なし）: ${data.emptyShelves.map(escapeHtml).join(' / ')}</p>`
    : '';

  return `<!-- 生成物・手編集禁止。正本は ai-hub/index.json。再生成は npm run hub:page -->
<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="robots" content="noindex, nofollow" />
<title>次にやることリスト（作業台）</title>
<link rel="stylesheet" href="../assets/css/common.css?v=2" />
<link rel="stylesheet" href="../scripts/site-chrome.css">
<link rel="stylesheet" href="../scripts/site-chrome.theme.css">
<link rel="stylesheet" href="../scripts/site-chrome.layout.css">
<link rel="stylesheet" href="../scripts/site-chrome.local.css">
<style>
${TREE_VIEW_CSS}
  body { font-family: system-ui, sans-serif; max-width: 900px; margin: 2rem auto; padding: 0 1rem; color: #222; background: #fff; }
  h1 { font-size: 1.4rem; }
  .intro { color: #444; font-size: 0.95rem; line-height: 1.7; margin: 0.6rem 0; }
  .intro--honest { color: #666; font-size: 0.85rem; font-style: italic; }
  .section-lead { color: #555; font-size: 0.88rem; line-height: 1.6; margin: 0.3rem 0 0.8rem; }
  .shelf-intro { margin: 2rem 0 0.5rem; }
  .shelf-intro h2 { font-size: 1.15rem; border-bottom: 1px solid #ddd; padding-bottom: 0.3rem; }
  .meta { color: #666; font-size: 0.9rem; margin-bottom: 1.5rem; }
  .meta.stale { color: #b00; font-weight: bold; }
  .shelf { margin-bottom: 1.5rem; }
  .shelf h2 { font-size: 1.05rem; border-bottom: 1px solid #ddd; padding-bottom: 0.3rem; }
  .count { color: #888; font-weight: normal; font-size: 0.9rem; }
  ul { list-style: none; padding: 0; }
  li { padding: 0.2rem 0; font-size: 0.9rem; }
  code { background: #f4f4f4; padding: 0.1rem 0.3rem; border-radius: 3px; }
  .kind { color: #888; font-size: 0.8rem; }
  .empty-note { color: #888; font-style: italic; font-size: 0.85rem; }
  .doctor { padding: 0.6rem 1rem; border-radius: 6px; margin-bottom: 1.5rem; }
  .doctor.ok { background: #e8f5e9; }
  .doctor.ng { background: #ffebee; }
  .todo-section { background: #fff8e1; border: 1px solid #ffe0a3; border-radius: 8px; padding: 1rem 1.2rem; margin-bottom: 1.5rem; }
  .todo-section h2 { margin-top: 0; font-size: 1.1rem; }
  .todo-list { padding-left: 1.3rem; margin: 0; }
  .todo { margin-bottom: 0.8rem; }
  .todo-title { font-weight: 600; }
  .todo-reason { color: #555; font-size: 0.88rem; }
  .todo-evidence { color: #999; font-size: 0.78rem; }
  .todo-empty { color: #2e7d32; }
  /* --- kit matrix --- */
  /* --- /hub/固有のチップ色（ツリー本体の.tree/.chipはlib/tree-view-component.mjs由来） --- */
  .chip-ok { color: #1b5e20; border-color: #1b5e20; background: #e8f5e9; }
  .chip-missing { color: #b00020; border-color: #b00020; background: #ffebee; }
  .chip-unknown { color: #8a6d00; border-color: #8a6d00; background: #fff8e1; }
  .matrix-table-toggle { margin-top: 0.4rem; }
  .matrix-table-toggle summary { cursor: pointer; font-size: 0.85rem; color: #1a73e8; margin-bottom: 0.6rem; }
  .shared-parts-kit-row { background: #fff8e1; }
  ${MATRIX_TABLE_CSS}
</style>
</head>
<body>
<div id="site-header"></div>
<h1>今、何から手をつけるべきか（自分専用メモ）</h1>
<p class="intro">
  これは私（開発者）が自分のために作った作業台です。育てているアプリやサイトが
  いくつもあるので、「次に何をやればいいか」と「どのアプリにどんな安全チェックが
  入っているか」を、人が見て回らなくても機械が毎回数えて教えてくれるようにしました。
</p>
<p class="intro intro--honest">
  正直に言うと、専門用語もそのまま出てきます（内部の作業メモを兼ねているためです）。
  分からない言葉があれば、各見出しの下にある一言メモを読めば流れは追えるはずです。
</p>
<p class="meta" id="freshness-note" data-generated-at="${escapeHtml(data.generatedAt)}">
  最終更新: ${escapeHtml(data.generatedAt)}（登録している資産: ${data.entryCount}件）
  <!-- 出典: ai-hub/bin/hub.mjs doctor --json 実行結果、生成時刻はこのスクリプト実行時刻 -->
</p>
<div class="doctor ${data.doctorOk ? 'ok' : 'ng'}">
  この一覧表自体が壊れていないかの自己点検: ${data.doctorOk ? '✓ 問題なし' : '✗ 問題あり'}（問題${data.doctorProblemCount}件・気になる点${data.doctorWarningCount}件）
  <!-- 出典: ai-hub/bin/hub.mjs doctor --json -->
</div>
<p class="intro">
  🗺 <a href="/hub/architecture-map/">Architecture Map（今あるコードの現在地・フォルダツリーで見る）</a>
  も参照。github/配下の公開リポジトリを実ファイルから機械生成したツリー表示です。
  💰 <a href="/hub/revenue/">売上・DLボトルネック</a>
  も参照。複数プロダクトを横に並べ、DL→課金のどこで詰まっているかを見る非公開ページです。
  🩺 <a href="/hub/status/">サービス稼働状態</a>
  も参照。GitHub Actions・Vercel・Cloudflare・Stripe・SNSの一元監視ページです。
</p>
<section class="todo-section">
  <h2>🎯 次にやることリスト（優先順の高い順に、機械が毎回洗い出した分だけ）</h2>
  <p class="section-lead">人が「次はこれ」と決めたのではなく、下の一覧表やチェック結果から自動で見つかったものです。</p>
${renderTodos(data.todos)}
</section>
${renderMatrixHtml(data.matrix)}
${renderSharedPartsHtml(data.sharedPartsSummary)}
<p class="intro">
  🗺 <a href="/hub/architecture-map/">Architecture Map（今あるコードの現在地・フォルダツリーで見る）</a>
  も参照。github/配下の公開リポジトリを実ファイルから機械生成したツリー表示です。
  💰 <a href="/hub/revenue/">売上・DLボトルネック</a>
  も参照。複数プロダクトを横に並べ、DL→課金のどこで詰まっているかを見る非公開ページです。
  🩺 <a href="/hub/status/">サービス稼働状態</a>
  も参照。GitHub Actions・Vercel・Cloudflare・Stripe・SNSの一元監視ページです。
</p>
${emptyNote}
<section class="shelf-intro">
  <h2>📚 これまでに作った資産の一覧</h2>
  <p class="section-lead">
    ここから下は、テーマごとに整理した「作ったもの・分かったこと」の目録です。
    ファイルの置き場所と種類（ノウハウ・自動化担当者・チェックの仕組み）だけを並べています。
  </p>
</section>
${shelvesHtml}
<div id="site-footer"></div>
<script src="../scripts/site-chrome.config.js"></script>
<script src="../scripts/site-chrome.js"></script>
<script src="../scripts/site-chrome.local.js"></script>
</body>
</html>
`;
}

function main() {
  if (has('--selftest')) {
    process.exit(runSelfTest());
  }

  const root = resolve(option('--root', '.'));
  const outDir = resolve(root, option('--out', 'site/hub'));
  const found = findGithubRootWithAiHub(root);
  if (!found.dir) {
    console.error('[generate-hub-dashboard] FAIL  ai-hub/index.json が見つかりません。祖先を順に探した場所:');
    for (const p of found.searched) console.error(`          - ${p}`);
    console.error('        ai-hub/index.json またはhub.mjsが見つからない/壊れています(fail-closed)。');
    process.exit(1);
  }
  const githubRoot = found.dir;

  let data;
  try {
    data = loadHubData(githubRoot);
  } catch (e) {
    console.error(`[generate-hub-dashboard] FAIL  ${e.message}`);
    console.error('        ai-hub/index.json またはhub.mjsが見つからない/壊れています(fail-closed)。');
    process.exit(1);
  }
  data.generatedAt = new Date().toISOString();

  let matrix;
  try {
    matrix = scanKitMatrix(githubRoot, join(HERE, 'hub-matrix-overrides.json'));
    matrix.generatedAt = data.generatedAt;
  } catch (e) {
    if (e.overrideConfigBroken) {
      console.error(`[generate-hub-dashboard] FAIL  ${e.message}`);
      process.exit(1);
    }
    matrix = { available: false, error: e.message };
    console.error(`[generate-hub-dashboard] 🟡 マトリクスは計測できませんでした: ${e.message}`);
  }
  data.matrix = matrix;
  data.sharedPartsSummary = loadSharedPartsSummary(resolveLocalStateFile(SHARED_PARTS_SUMMARY, root));
  data.todos = deriveTodos(data);

  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'index.html'), renderHtml(data), 'utf8');
  writeFileSync(join(outDir, 'matrix.json'), JSON.stringify(matrix, null, 2), 'utf8');
  const matrixSummary = matrix.available
    ? {
        available: true,
        projectCount: matrix.projects.length,
        fullOkCount: matrix.projects.filter((p) => !p.rowNote && p.score.applicable > 0 && p.score.ok === p.score.applicable).length,
        worstGateId: Object.entries(matrix.totals).sort((a, b) => (a[1].ok / (a[1].applicable || 1)) - (b[1].ok / (b[1].applicable || 1)))[0]?.[0] || null,
      }
    : { available: false, error: matrix.error };
  writeFileSync(
    join(outDir, 'hub-data.json'),
    JSON.stringify({ generatedFrom: data.generatedFrom, generatedAt: data.generatedAt, ...data, matrixSummary }, null, 2),
    'utf8'
  );
  console.log(`[generate-hub-dashboard] OK    ${outDir} を生成しました（entries=${data.entryCount}）`);
  if (data.emptyShelves.length) {
    console.log(`        整理中（未登録）の棚: ${data.emptyShelves.join(' / ')}`);
  }
}


/** --selftest: 毒(ai-hub不在を模した一時パス)を与えてfail-closedになるか確認する。 */
function runSelfTest() {
  const fails = [];

  // 毒1: 存在しないgithubRootでloadHubDataを呼ぶ → 例外を投げるか
  try {
    loadHubData(join(HERE, '__does-not-exist__'));
    fails.push('poison(no ai-hub): 例外が投げられなかった(fail-closedが効いていない)');
  } catch (e) {
    if (!/index\.json|hub\.mjs/.test(e.message)) {
      fails.push(`poison(no ai-hub): 想定外のエラーメッセージ: ${e.message}`);
    }
  }

  /*
   * 対照: 実際のgithub/ai-hubに対しては正常に読めること。
   *
   * ★隣のリポ(ai-hub)が【無い環境】ではこの対照は測れない。
   *   CI はこのリポだけを checkout するので、実際に測れない
   *   （2026-08-29 に隔離環境で実測して踏んだ）。
   *
   * ★そこを「赤」にすると CI が常時赤になり、本物の赤が埋もれる。
   *   かといって黙って飛ばすと★対照なしの selftest を緑と読ませることになる
   *   ＝毒だけ見て実データを見ない検査になり、偽陽性に気づけない。
   *   ⟹ 【測れなかった】と明示して、この対照だけを外す（exit 2 相当）。
   */
  const realGithubRoot = findGithubRootWithAiHub(resolve(HERE, '..')).dir;
  const siblingsAbsent = process.env.VERIFY_SIBLING_REPOS === 'absent' || !realGithubRoot;
  if (siblingsAbsent) {
    console.log('[generate-hub-dashboard] 🟡 対照(実 ai-hub)は測れませんでした'
      + '(★隣のリポが無い環境です。緑ではなく「この1件は未検証」です)');
    console.log('  → 手元では隣に ai-hub があるので測れます。CI では測れません。');
  }
  try {
    if (siblingsAbsent) throw { __skip: true };
    const data = loadHubData(realGithubRoot);
    if (!Array.isArray(data.shelves)) fails.push('real ai-hub: shelvesが配列ではない');
    if (typeof data.entryCount !== 'number' || data.entryCount <= 0) {
      fails.push('real ai-hub: entryCountが0以下(実データを読めていない)');
    }
    const todos = deriveTodos(data);
    if (!Array.isArray(todos) || todos.length === 0) {
      fails.push('deriveTodos: 常に最低1件(TODO_SOURCE分)は返すはずが0件だった');
    }
    if (todos.some((t, i) => i > 0 && t.priority < todos[i - 1].priority)) {
      fails.push('deriveTodos: priority昇順にソートされていない');
    }
  } catch (e) {
    // ★測れないときの意図的な離脱は失敗に数えない（上で🟡として告知済み）。
    if (!e || !e.__skip) fails.push(`real ai-hub: 正常系で例外が発生: ${e.message}`);
  }

  // 毒2: doctorProblemCount>0を模したデータでpriority0のTODOが先頭に来るか
  {
    const poisoned = {
      doctorProblemCount: 1, doctorProblems: ['dummy problem'],
      doctorWarningCount: 0, doctorWarnings: [], emptyShelves: [],
    };
    const todos = deriveTodos(poisoned);
    if (!todos.length || todos[0].priority !== 0) {
      fails.push('poison(doctor problem): 問題ありのTODOが最優先(priority 0)にならなかった');
    }
  }

  // 毒6・対照: ai-hub を祖先へさかのぼって探せるか（2026-12-05、worktree から deploy:site が止まった実損）
  {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'hub-root-selftest-'));
    try {
      const gh = join(tmpRoot, 'github');
      // 対照A: 決まりどおりの worktree（github/_worktrees/<リポ>/<作業名>、.git はファイル）から見つかる
      mkdirSync(join(gh, 'ai-hub'), { recursive: true });
      writeFileSync(join(gh, 'ai-hub', 'index.json'), '{"entries":[]}', 'utf8');
      const wt = join(gh, '_worktrees', 'x', 'y');
      mkdirSync(join(wt, 'scripts'), { recursive: true });
      writeFileSync(join(wt, '.git'), 'gitdir: ../../../x/.git/worktrees/y\n', 'utf8');
      const a = findGithubRootWithAiHub(join(wt, 'scripts'));
      if (a.dir !== gh) fails.push(`ancestor(worktree): github/ を見つけられなかった (got ${a.dir})`);
      if (a.searched[0] !== join(gh, '_worktrees', 'x', 'ai-hub', 'index.json')) {
        fails.push(`ancestor(worktree): 最初に探す場所がリポの親(../ai-hub)ではない (got ${a.searched[0]})`);
      }
      // 対照B: 本体（github/<リポ>）からは1段目で見つかる
      const main = join(gh, 'web-ios-android');
      mkdirSync(join(main, '.git'), { recursive: true });
      const b = findGithubRootWithAiHub(main);
      if (b.dir !== gh || b.searched.length !== 1) fails.push(`ancestor(本体): 1段目で見つからなかった (got ${b.dir}, 探した数=${b.searched.length})`);
      // 毒6: ai-hub が祖先のどこにも無い → dir=null（fail-closed）で、探した場所を全部返す
      rmSync(join(gh, 'ai-hub'), { recursive: true, force: true });
      const c = findGithubRootWithAiHub(wt);
      if (c.dir !== null) fails.push(`poison(ancestor no ai-hub): 無いのに見つかったことになった (got ${c.dir})`);
      if (c.searched.length < 4 || !c.searched.includes(join(gh, 'ai-hub', 'index.json'))) {
        fails.push(`poison(ancestor no ai-hub): 探した場所の一覧が足りない (${c.searched.length}件)`);
      }
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  }

  // 対照C・毒7: worktree が github/ の外にあっても、git の共有 .git（本体）の親から見つかる（PR #324 の意図）
  {
    const fx = makeLinkedWorktreeFixture('hub-root-common-', { worktreeRel: ['elsewhere', 'wt'] });
    if (!fx) {
      console.log('[generate-hub-dashboard] 🟡 共有 .git からの探索は測れませんでした(git が呼べない環境。緑ではなく未検証)');
    } else {
      try {
        const gh = dirname(fx.main);
        mkdirSync(join(gh, 'ai-hub'), { recursive: true });
        writeFileSync(join(gh, 'ai-hub', 'index.json'), '{"entries":[]}', 'utf8');
        const d = findGithubRootWithAiHub(fx.worktree);
        if (d.dir !== gh) fails.push(`common-dir(外の worktree): 本体の親 github/ を見つけられなかった (got ${d.dir})`);
        if (d.searched[d.searched.length - 1] !== join(gh, 'ai-hub', 'index.json')) {
          fails.push('common-dir(外の worktree): 祖先を探し終えてから本体の親を見る順になっていない');
        }
        // 毒7: 本体の親にも無い → fail-closed で、祖先＋本体の親を全部返す
        rmSync(join(gh, 'ai-hub'), { recursive: true, force: true });
        const e = findGithubRootWithAiHub(fx.worktree);
        if (e.dir !== null) fails.push(`poison(common-dir no ai-hub): 無いのに見つかったことになった (got ${e.dir})`);
        if (!e.searched.includes(join(gh, 'ai-hub', 'index.json')) || !e.searched.includes(join(fx.base, 'ai-hub', 'index.json'))) {
          fails.push(`poison(common-dir no ai-hub): 探した場所の一覧に祖先か本体の親が無い (${e.searched.length}件)`);
        }
      } finally {
        fx.cleanup();
      }
    }
  }

  // 毒3〜5: kit-matrixの検知が効いているか（一時ディレクトリに毒フィクスチャを作る）
  {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'hub-matrix-selftest-'));
    try {
      // 毒3: .claude/worktrees/配下だけにゲートファイルがある偽プロジェクト
      //      （worktree除外が効いていなければ誤って ok になる）
      const fakeApp1 = join(tmpRoot, 'fake-app-1');
      mkdirSync(join(fakeApp1, '.claude', 'worktrees', 'x', 'scripts'), { recursive: true });
      writeFileSync(join(fakeApp1, '.claude', 'worktrees', 'x', 'scripts', 'verify-webdir-consistency.mjs'), '// dummy', 'utf8');
      writeFileSync(join(fakeApp1, 'capacitor.config.ts'), 'export default {};', 'utf8');
      const profile1 = detectProfile(fakeApp1);
      const { cells: cells1 } = scanProjectGates(fakeApp1, profile1);
      if (cells1.webdir.state !== 'missing') {
        fails.push('poison(worktree重複): .claude/worktrees配下のファイルを誤ってokと判定した(worktree除外が効いていない)');
      }

      // 毒4: instrument-core.mjsをコピーしただけ(import文なし)の偽プロジェクト
      //      （死蔵ファイルの存在だけでokにしてはいけない）
      const fakeApp2 = join(tmpRoot, 'fake-app-2');
      mkdirSync(join(fakeApp2, 'scripts'), { recursive: true });
      writeFileSync(join(fakeApp2, 'scripts', 'other.mjs'), 'export const x = 1;', 'utf8');
      writeFileSync(join(fakeApp2, 'capacitor.config.ts'), 'export default {};', 'utf8');
      const profile2 = detectProfile(fakeApp2);
      const { cells: cells2 } = scanProjectGates(fakeApp2, profile2);
      if (cells2['instrument-core'].state !== 'missing') {
        fails.push('poison(死蔵ファイル): import文の無いinstrument-core言及を誤ってokと判定した');
      }

      // 毒5: reason/evidence欠落のoverridesを読ませて例外(fail-closed)になるか
      const badOverridesPath = join(tmpRoot, 'bad-overrides.json');
      writeFileSync(badOverridesPath, JSON.stringify({
        include: [], exclude: [],
        cells: [{ project: 'x', gate: 'webdir', state: 'na' }], // reason/evidence欠落
      }), 'utf8');
      try {
        loadOverrides(badOverridesPath);
        fails.push('poison(overrides欠落): reason/evidence無しのoverridesがthrowされなかった(fail-closedが効いていない)');
      } catch (e) {
        if (!e.overrideConfigBroken) {
          fails.push(`poison(overrides欠落): 想定外のエラー種別: ${e.message}`);
        }
      }
    } finally {
      try { rmSyncFs(tmpRoot, { recursive: true, force: true }); } catch { /* 復帰失敗は致命ではない(OS temp) */ }
    }
  }

  // 毒6: 共有部品サマリーが無いディレクトリを読んだら available:false（fail-closed）になるか
  {
    const noSummary = loadSharedPartsSummary(join(HERE, '__no-summary-here__', SHARED_PARTS_SUMMARY));
    if (noSummary.available !== false || loadSharedPartsSummary(null).available !== false) {
      fails.push('poison(共有部品サマリー不在): available:falseにならない(fail-closedが効いていない)');
    }
  }
  // 対照: 共有部品サマリー（gitignore 対象）を linked worktree から本体の作業ツリーまで探せるか（2026-12-05）
  {
    const fx = makeLinkedWorktreeFixture('hub-summary-wt-');
    if (!fx) {
      console.log('[generate-hub-dashboard] 🟡 worktree の検査は測れませんでした（git が呼べない環境。緑ではなく未検証）');
    } else {
      try {
        if (resolveLocalStateFile(SHARED_PARTS_SUMMARY, fx.worktree) !== null) fails.push('worktree: どこにも無いのに見つかったことになった');
        writeFileSync(join(fx.main, SHARED_PARTS_SUMMARY), '{"repos":[]}', 'utf8');
        const got = resolveLocalStateFile(SHARED_PARTS_SUMMARY, fx.worktree);
        if (got !== join(fx.main, SHARED_PARTS_SUMMARY)) fails.push(`worktree: 本体の共有部品サマリーを見つけられなかった (got ${got})`);
        else if (loadSharedPartsSummary(got).available !== true) fails.push('worktree: 見つけた共有部品サマリーを読めなかった');
      } finally {
        fx.cleanup();
      }
    }
  }
  // 毒7: renderSharedPartsHtmlが未測定時に「基準値」という語を出さないこと（G-8）
  {
    const html = renderSharedPartsHtml({ available: false, error: 'test' });
    if (html.includes('基準値')) fails.push('poison(表示文言): 「基準値」という語を使ってしまっている（G-8違反、見本と書くべき）');
  }
  // 毒8: renderSharedPartsHtmlはweb-ios-androidを先頭行に固定する
  {
    const html = renderSharedPartsHtml({
      available: true,
      repos: [
        { name: 'zzz-later-alphabetically', sharedDirCount: 1, identicalCount: 0, differentCount: 0, pairsDeclaredCount: 0, measured: true },
        { name: 'web-ios-android', sharedDirCount: 2, identicalCount: 1, differentCount: 0, pairsDeclaredCount: 0, measured: true },
      ],
    });
    const kitIndex = html.indexOf('web-ios-android');
    const otherIndex = html.indexOf('zzz-later-alphabetically');
    if (kitIndex === -1 || otherIndex === -1 || kitIndex > otherIndex) {
      fails.push('poison(表示順): web-ios-androidが先頭行に固定されていない');
    }
  }

  if (fails.length) {
    console.error('[generate-hub-dashboard] --selftest FAIL');
    for (const f of fails) console.error(`  - ${f}`);
    return 1;
  }
  console.log('[generate-hub-dashboard] --selftest OK');
  return 0;
}

main();
