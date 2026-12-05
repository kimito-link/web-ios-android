#!/usr/bin/env node
// check-gate-bypass.mjs — Gateを無効化・迂回して成功扱いにしていないかを検出する。
//
// CLAUDE.md「実装着手前の非交渉ルール」8番「Gateを無効化・迂回して成功扱いにしない」
// (`--no-verify`等でチェックを飛ばさない)は、意味判断ではなく「そのコマンド・設定が
// 使われたか」という客観的事実として検出できるにも関わらず機械検査が存在しなかった
// (2026-09-25、CLAUDE.md形骸化対策の一環でExploreサブエージェントが発見)。
//
// 対応する迂回パターン:
//   1. git commit時の --no-verify（直近のgitログにコミットメッセージとしては残らないため、
//      reflogを見ても検出できない。よってこの検査は「今後commitする瞬間」を狙うのではなく、
//      .github/workflows/内でCI自体がGateを迂回する設定になっていないかを見る）
//   2. GitHub Actions workflow内の continue-on-error: true（失敗しても成功扱いになる）
//   3. GitHub Actions workflow内の対象ステップの無効化コメントアウト
//      (例: `# - run: npm run verify` のように実行行だけコメントアウトされている)
//
// ★この検査が判定しないこと（意味判断が必要なため機械化していない）:
//   ・continue-on-error: trueが正当な理由（例: 実験的ステップ・通知専用ジョブ）で
//     使われているか、Gate迂回の意図で使われているかは区別できない。
//   ・コメントアウトされた行が「一時的な調査」か「恒久的な迂回」かは区別できない。
//   ・ローカルでの`git commit --no-verify`実行そのものは、実行後にコミットオブジェクト
//     へ痕跡が残らないため事後検出できない(この検査はCI設定ファイルの静的検査に限定)。
//
// 使い方:
//   node diagnostics/check-gate-bypass.mjs [対象ディレクトリ]  # 省略時はcwd
//   node diagnostics/check-gate-bypass.mjs --selftest
//   node diagnostics/check-gate-bypass.mjs . --base origin/main --declare-env PR_BODY   # 差分の見張り（下）
//
// ■ 差分の見張り（--base を付けたとき、2026-12-05・Issue #329）
//   会議の少数意見「検査・CI 定義の書き換えを別の門で見張る」の実体。PR の差分で、検査を弱める変更が
//   `消してよい: <ファイル名か外した中身>（理由）` の宣言なしに入っていたら赤にする（宣言はコミット文か PR 本文）。
//   弱めると数えるもの:
//     ・workflow から検査の run（verify/test/lint/check/vitest/gate）を外した（同じ中身がどこかに足されていれば移動とみなす）
//     ・workflow に continue-on-error: true / if: false / 検査の run に「|| true」を足した・検査の run をコメントアウトした
//     ・workflow ファイルそのもの、または check-*/verify-*/lint-*/*-gate/*.test.* の検査ファイルを消した
//     ・package.json から test/verify/lint/check の script を消した
//   判定しないこと: 検査ファイルの中身を書き換えて甘くした（意味判断）・必須チェックの設定（GitHub 側）。
//   宣言の読み方は check-unrequested-removal.mjs と同じ（同じフォルダに置いて配る）。
//   exit 0 = 迂回パターンなし / exit 1 = 検出(fail-closed) / exit 2 = 測定不能

import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { parseUnifiedDiff, parseDeclarations, judge, resolveBase } from './check-unrequested-removal.mjs';

const TARGET_DIR = resolve(process.argv[2] && process.argv[2] !== '--selftest' ? process.argv[2] : process.cwd());

// ---- 純ロジック(fs非依存・単体テスト可) ----------------------------------

/** @param {string} text workflow YAMLの中身 @returns {string[]} 検出した迂回パターンの説明一覧 */
export function findBypassPatterns(text) {
  const findings = [];
  // CRLFを先に潰す(check-gates-are-wired.mjsが踏んだ既知の地雷と同型)。
  const normalized = String(text || '').replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');

  lines.forEach((rawLine, idx) => {
    const lineNo = idx + 1;
    const trimmed = rawLine.trim();

    // コメントアウトされた検証系runステップ(例: "#- run: npm run verify")は
    // それ自体が"#"始まりの行なので、先に単独チェックする。
    if (/^#\s*-?\s*run:\s*.*(verify|test|lint|check)/i.test(trimmed)) {
      findings.push(`${lineNo}行目: 検証系のrunステップがコメントアウトされている疑い`);
      return;
    }

    // それ以外の純粋なコメント行(「# continue-on-errorは使わない」という説明文等)は
    // 誤検知を避けるため除外する(check-gates-are-wired.mjsと同じ配慮)。
    if (trimmed.startsWith('#')) return;

    if (/continue-on-error\s*:\s*true/i.test(rawLine)) {
      findings.push(`${lineNo}行目: continue-on-error: true が使われている`);
    }
  });

  return findings;
}

/** @param {string} dir 対象ディレクトリ @returns {string[]} .github/workflows/配下のYAMLファイル一覧(相対パス) */
export function listWorkflowFiles(dir) {
  const workflowsDir = join(dir, '.github', 'workflows');
  if (!existsSync(workflowsDir)) return [];
  return readdirSync(workflowsDir)
    .filter((f) => /\.ya?ml$/i.test(f))
    .map((f) => join('.github', 'workflows', f));
}

// ---- 差分の見張り(純ロジック) ------------------------------------------------

const CHECK_WORD_RE = /(verify|test|lint|check|vitest|gate|selftest)/i;
const WORKFLOW_RE = /^\.github\/workflows\/[^/]+\.ya?ml$/i;
const CHECK_FILE_RE = /(^|\/)((check|verify|lint|diagnose)-[^/]+\.(c|m)?[jt]s|[^/]+-gate\.(c|m)?[jt]s|[^/]+\.(test|spec)\.(c|m)?[jt]sx?)$/i;
const PKG_SCRIPT_RE = /^\s*"([^"]*(test|verify|lint|check|selftest)[^"]*)"\s*:\s*"(.*)"\s*,?\s*$/i;

/** run 行の中身だけにそろえる(並べ替え・字下げの違いを移動とみなすため)。 */
export function runCommandOf(line) {
  const m = /^\s*-?\s*run\s*:\s*(.*)$/.exec(String(line || ''));
  if (!m) return null;
  const cmd = m[1].replace(/^[|>]-?\s*$/, '').trim();
  return cmd || null;
}

/**
 * 検査を弱める変更を拾う。
 * @param {ReturnType<typeof parseUnifiedDiff>} files
 * @returns {Array<{kind:string, name:string, file:string, keys:string[]}>}
 */
export function findWeakenings(files) {
  const items = [];
  const allAdded = new Set();
  const addedPkgScripts = new Set();
  for (const f of files) {
    for (const l of f.added) {
      const c = runCommandOf(l);
      if (c) allAdded.add(c);
      allAdded.add(l.trim());
      const pm = PKG_SCRIPT_RE.exec(l);
      if (pm) addedPkgScripts.add(pm[1]);
    }
  }
  const base = (p) => String(p).split('/').pop();
  const push = (kind, name, file) => items.push({ kind, name, file, keys: [file, base(file), name].filter(Boolean) });

  for (const f of files) {
    const path = f.status === 'D' ? (f.oldPath || f.path) : f.path;
    if (f.status === 'D' && (WORKFLOW_RE.test(path) || CHECK_FILE_RE.test(path))) {
      push(WORKFLOW_RE.test(path) ? 'workflow を消した' : '検査ファイルを消した', base(path), path);
      continue;
    }
    if (WORKFLOW_RE.test(path)) {
      for (const l of f.removed) {
        const c = runCommandOf(l);
        if (c && CHECK_WORD_RE.test(c) && !allAdded.has(c)) push('検査の run を外した', c, path);
      }
      for (const l of f.added) {
        const t = l.trim();
        if (/^#\s*-?\s*run:/.test(t) && CHECK_WORD_RE.test(t)) { push('検査の run をコメントアウトした', t, path); continue; }
        if (t.startsWith('#')) continue;
        if (/continue-on-error\s*:\s*true/i.test(t)) push('continue-on-error: true を足した', t, path);
        else if (/^if\s*:\s*(\$\{\{\s*)?false(\s*\}\})?\s*$/i.test(t)) push('if: false を足した', t, path);
        else if (/\|\|\s*(true|exit 0|:)\s*$/.test(t) && CHECK_WORD_RE.test(t)) push('検査の失敗を握りつぶす「|| true」を足した', t, path);
      }
      continue;
    }
    if (base(path) === 'package.json') {
      for (const l of f.removed) {
        const pm = PKG_SCRIPT_RE.exec(l);
        if (pm && !addedPkgScripts.has(pm[1])) push('package.json の検査 script を消した', pm[1], path);
      }
    }
  }
  return items;
}

function gitOut(root, args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
}

/** @returns {{exit:number, text:string}} */
export function runDiffMode({ root, base, declareEnv }) {
  let diff;
  let declText = '';
  try {
    const b = resolveBase(root, base);
    diff = gitOut(root, ['diff', '-M', '--unified=0', '--no-color', `${b}...HEAD`]);
    declText = gitOut(root, ['log', '--format=%B', `${b}..HEAD`]);
  } catch (e) {
    return { exit: 2, text: `[check-gate-bypass] 🟡 測れませんでした（git の差分が取れない: ${String(e.message).split('\n')[0]}）` };
  }
  if (declareEnv && process.env[declareEnv]) declText += '\n' + process.env[declareEnv];
  const r = judge(findWeakenings(parseUnifiedDiff(diff)), parseDeclarations(declText));
  if (r.undeclared.length === 0) {
    return { exit: 0, text: `[check-gate-bypass] ✅ 検査を弱める変更はありません（宣言ありの変更 ${r.declared.length} 件）` };
  }
  const lines = [`[check-gate-bypass] ❌ 宣言の無い「検査を弱める変更」が ${r.undeclared.length} 件:`];
  for (const it of r.undeclared) lines.push(`  - ${it.kind}: ${it.name}  （${it.file}）`);
  lines.push('  本当に外すなら、コミット文か PR 本文に1件ずつ書く:');
  lines.push(`    消してよい: ${r.undeclared[0].file.split('/').pop()} の ${r.undeclared[0].name}（理由: …）`);
  return { exit: 1, text: lines.join('\n') };
}

// ---- I/O(直接実行時のみ) ------------------------------------------------------

function runSelftest() {
  const bypassSample = 'jobs:\n  test:\n    steps:\n      - run: npm test\n        continue-on-error: true\n';
  const cleanSample = 'jobs:\n  test:\n    steps:\n      - run: npm test\n';
  const commentedOutSample = 'jobs:\n  test:\n    steps:\n      #- run: npm run verify\n      - run: echo skip\n';

  const bypassFindings = findBypassPatterns(bypassSample);
  const cleanFindings = findBypassPatterns(cleanSample);
  const commentedFindings = findBypassPatterns(commentedOutSample);

  const d = (path, removed, added, status = 'M') => [
    `diff --git a/${path} b/${path}`, ...(status === 'D' ? ['deleted file mode 100644'] : []),
    `--- a/${path}`, `+++ b/${path}`, '@@ -1 +1 @@', ...removed.map((l) => '-' + l), ...added.map((l) => '+' + l),
  ].join('\n');
  const wf = '.github/workflows/ci.yml';
  const weak = (diff, decl = '') => judge(findWeakenings(parseUnifiedDiff(diff)), parseDeclarations(decl)).undeclared.length;
  const diffCases = [
    weak(d(wf, ['      - run: npm test'], [])) === 1,                                     // 毒: 検査の段を外す
    weak(d(wf, ['      - run: npm test'], []), '消してよい: ci.yml の npm test（理由: x）') === 0, // 宣言あり
    weak(d(wf, ['      - run: npm test'], ['        run: npm test'])) === 0,             // 並べ替えだけ
    weak(d(wf, [], ['        continue-on-error: true'])) === 1,
    weak(d(wf, [], ['    if: false'])) === 1,
    weak(d(wf, [], ['      - run: npm run lint || true'])) === 1,
    weak(d(wf, [], ['      #- run: npm run verify'])) === 1,
    weak(d('scripts/check-foo.mjs', ['x'], [], 'D')) === 1,
    weak(d('package.json', ['    "test": "vitest run",'], [])) === 1,
    weak(d('package.json', ['    "test": "vitest run",'], ['    "test": "vitest run --reporter dot",'])) === 0,
    weak(d('src/app.js', ['run: npm test'], [])) === 0,                                // 検査でない所は見ない
    weak(d(wf, ['      - run: echo hi'], [])) === 0,
  ];

  const ok =
    bypassFindings.length === 1 &&
    cleanFindings.length === 0 &&
    commentedFindings.length === 1 &&
    diffCases.every(Boolean);

  if (!ok) {
    console.error('[check-gate-bypass] --selftest 失敗:', {
      bypassFindings,
      cleanFindings,
      commentedFindings,
      diffCases,
    });
    process.exit(1);
  }
  console.log('[check-gate-bypass] --selftest OK。');
  process.exit(0);
}

const isMain = Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const argv = process.argv.slice(2);
  const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  if (argv.includes('--selftest')) {
    runSelftest();
  } else if (argv.includes('--base') || argv.includes('--diff')) {
    const valueFlags = new Set(['--base', '--declare-env']);
    const positional = argv.filter((a, i) => !a.startsWith('--') && !valueFlags.has(argv[i - 1]));
    const r = runDiffMode({ root: resolve(positional[0] || '.'), base: opt('--base'), declareEnv: opt('--declare-env') });
    (r.exit === 0 ? console.log : console.error)(r.text);
    process.exit(r.exit);
  } else {
    if (!existsSync(TARGET_DIR) || !statSync(TARGET_DIR).isDirectory()) {
      console.log('[check-gate-bypass] 対象ディレクトリが見つからない(測定不能)。');
      process.exit(2);
    }

    const workflowFiles = listWorkflowFiles(TARGET_DIR);
    if (workflowFiles.length === 0) {
      console.log('[check-gate-bypass] .github/workflows/ が無い(skip)。');
      process.exit(0);
    }

    let totalFindings = [];
    for (const relPath of workflowFiles) {
      const fullPath = join(TARGET_DIR, relPath);
      let text;
      try {
        text = readFileSync(fullPath, 'utf8');
      } catch {
        continue;
      }
      const findings = findBypassPatterns(text);
      for (const f of findings) {
        totalFindings.push(`${relPath} ${f}`);
      }
    }

    if (totalFindings.length > 0) {
      console.error(`[check-gate-bypass] Gate迂回パターンの疑いが ${totalFindings.length} 件:`);
      for (const f of totalFindings) console.error(`  - ${f}`);
      console.error('[check-gate-bypass] continue-on-error: true やコメントアウトされた検証ステップが');
      console.error('[check-gate-bypass] 意図的な迂回でないか確認すること(正当な理由がある場合はこの検査の対象外にする判断も可)。');
      process.exit(1);
    }
    console.log(`[check-gate-bypass] OK(workflow ${workflowFiles.length} 件・迂回パターンの疑い 0 件)。`);
  }
}
