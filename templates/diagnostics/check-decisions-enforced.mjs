#!/usr/bin/env node
/**
 * check-decisions-enforced.mjs — ★持ち主（りんく）が決めたことを「止める検査」に結び付けた台帳 decisions.json の門。
 *
 * ───────────────────────────────────────────────────────────────────────────
 * ■ なぜ要るか（2026-12-05）
 *   本人が決めたことは CLAUDE.md の核やメモリの「文章」にしか無く、別のセッションの AI が同じ決まりを
 *   繰り返し破った。注意だけの hook は 13 日出続けても行動を変えなかった（DESIGN-claude-md-decay の実測）。
 *   ⟹ 決定は機械が読める台帳（リポ直下の decisions.json）に1件ずつ書き、各件を
 *      「実際に拒否する hook／赤にする検査」に結び付ける。止める検査が無い件は、理由（unenforced）を書かせて数え、
 *      その数を増やさない（ラチェット）。
 *
 * ■ 赤にする条件（どれか1つで exit 1）
 *   1. 件に enforcedBy も unenforced も無い（または両方ある。どちらか一方）
 *   2. enforcedBy の path が無い／配線されていない／その hook が拒否を返さない（注意だけ）
 *        hook       … .claude/settings.json から呼ばれ、中に deny（permissionDecision 'deny' か exit 2）がある。mode は deny
 *        diagnostic … templates/diagnostics/run.mjs の CHECKS か scripts/verify-all.mjs から呼ばれる。mode は gate
 *        ci         … .github/workflows/*.yml そのものか、workflow から呼ばれるスクリプト。mode は gate
 *        lint       … templates/scripts/lint-pre-submission.mjs から呼ばれる。mode は gate
 *   3. unenforced の件数が比較元（--base、既定 origin/main の decisions.json）より増えた。減るのはよい
 *   4. CLAUDE.md の核（冒頭〜core:end）にある日付つきの本人決定が、台帳のどの件からも指されていない
 *   4b. 核の「作業別の決まり」の表（見出しに「正本」と「止める検査」がある表）の行の正本が、台帳のどの件の source にも無い
 *       （2026-12-05: 「（2026-12-01・12-05）」のように本人印の無い行は 4 の目印で拾えず、Play 事業者・EU 製造物責任が
 *        台帳に無いまま緑だった。表に載る＝決まりなので、目印の有無ではなく行そのものを台帳と突き合わせる）
 *   5. 比較元にある id が消えたのに、コミット文／PR 本文に `消してよい: <id>（理由）` が無い
 *      （宣言の読み方は check-unrequested-removal.mjs の parseDeclarations を再利用）
 *   6. 件に triggers（差し込む条件）か triggersNone（差し込まない理由）のどちらか一方が無い・正規表現が壊れている（2026-12-24）
 *
 * ■ 核の「日付つきの本人決定」と台帳の結び方（壊れにくさ優先）
 *   核の中で「YYYY-MM-DD（12字以内）本人|りんく」を見つけ、直後（指示・指定・決定のあと）に「…」があれば
 *   その先頭 6 字を鍵にする。台帳の件は date が同じで、quote がその 6 字を含めば「指している」。
 *   引用の無い決定（例「2026-11-16 りんく指定」）は、件の marker に核の文字そのもの（日付から）を書いて結ぶ。
 *   ★文の言い換え・行の移動では切れない。日付か引用の頭を書き換えたときだけ切れる（＝台帳も直すべきとき）。
 *
 * ■ ★この検査が判定しないこと
 *   ・hook が「その決定を」止めているか（中身の意味）は見ない。拒否を返す道があり配線されている、まで。
 *   ・unenforced に書いた理由が本当かは見ない。書いた事実と件数が履歴に残る、まで。
 *   ・核の外（docs/ やメモリ）の決定は拾わない。核から外へ移した決定は台帳に残したままでよい。
 *
 * ■ 使い方
 *   node templates/diagnostics/check-decisions-enforced.mjs [対象ディレクトリ]
 *   node templates/diagnostics/check-decisions-enforced.mjs . --base origin/main --declare-env PR_BODY
 *   node templates/diagnostics/check-decisions-enforced.mjs --selftest
 *
 * ■ 終了コード
 *   0 = 合格、または decisions.json が無いリポ（skip。配布先で赤にしない） / 1 = 赤 / 2 = ★測れなかった（台帳が読めない）
 *
 * 正本の説明: docs/ai-rules/11_NO_REGRESSION.md「決めたこと台帳」。
 * ───────────────────────────────────────────────────────────────────────────
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseDeclarations } from './check-unrequested-removal.mjs';

export const EXIT = Object.freeze({ PASS: 0, FAIL: 1, INCONCLUSIVE: 2 });
export const LEDGER_FILE = 'decisions.json';
const KINDS = Object.freeze({ hook: 'deny', diagnostic: 'gate', ci: 'gate', lint: 'gate' });
/** 引用の先頭何字で結ぶか。短いと別の決定と取り違え、長いと言い回しの手直しで切れる。 */
export const QUOTE_KEY_LEN = 6;

// ── 核の本人決定 ──────────────────────────────────────────────────────────

const MARKER_RE = /(\d{4}-\d{2}-\d{2})[^（）()「」\n]{0,12}?(本人|りんく)/g;

/** CLAUDE.md の核（冒頭〜core:end）を返す。マーカーが無ければ null（核の宣言が無いリポは対象外）。 */
export function coreOf(claudeMd) {
  const s = String(claudeMd || '');
  const i = s.indexOf('<!-- core:end');
  return i < 0 ? null : s.slice(0, i);
}

/**
 * 核から日付つきの本人決定を拾う。
 * @returns {Array<{line:number, date:string, who:string, quote:string|null, raw:string}>}
 */
export function extractCoreMarkers(coreText) {
  const out = [];
  String(coreText || '').split('\n').forEach((line, idx) => {
    MARKER_RE.lastIndex = 0;
    let m;
    while ((m = MARKER_RE.exec(line)) !== null) {
      const after = line.slice(m.index + m[0].length);
      const q = after.match(/^(?:指示|指定|決定)?「([^」]+)」/);
      out.push({ line: idx + 1, date: m[1], who: m[2], quote: q ? q[1] : null, raw: line.slice(m.index, m.index + 40) });
    }
  });
  return out;
}

/**
 * 核の「作業別の決まり」の表（見出し行に「正本」と「止める検査」を含む表）から、行ごとの正本のパスを拾う。
 * 本人印（本人／りんく）の無い行も漏らさないための、目印に頼らない拾い方（4b）。
 * @returns {Array<{line:number, paths:string[], raw:string}>}
 */
export function extractCoreTableRows(coreText) {
  const out = [];
  const lines = String(coreText || '').split('\n');
  let col = -1;
  lines.forEach((line, idx) => {
    if (!/^\s*\|/.test(line)) { col = -1; return; }
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    if (col < 0) {
      const i = cells.findIndex((c) => c === '正本');
      if (i >= 0 && cells.some((c) => c.includes('止める検査'))) col = i;
      return;
    }
    if (cells.every((c) => /^:?-+:?$/.test(c))) return;
    const paths = [...String(cells[col] || '').matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)].map((m) => m[1].replace(/^\.\//, ''));
    if (paths.length) out.push({ line: idx + 1, paths, raw: cells[0].slice(0, 30) });
  });
  return out;
}

/** 台帳の件が核の決定を指しているか。 */
export function markerMatches(entry, marker) {
  if (!entry || entry.date !== marker.date) return false;
  if (marker.quote && typeof entry.quote === 'string' && entry.quote.includes(marker.quote.slice(0, QUOTE_KEY_LEN))) return true;
  if (typeof entry.marker === 'string' && entry.marker && marker.raw.startsWith(entry.marker)) return true;
  return false;
}

// ── 1件ずつの検査 ─────────────────────────────────────────────────────────

const DENY_RE = /permissionDecision\s*:\s*['"]deny['"]|['"]deny['"]|process\.exit\(\s*2\s*\)/;

/**
 * @param {object} e 台帳の1件
 * @param {{exists:(p:string)=>boolean, read:(p:string)=>string, workflows:()=>string[]}} fs 対象リポからの相対パスで読む
 * @returns {string[]} 問題（空なら合格）
 */
export function problemsOf(e, fs) {
  const p = [];
  const tag = `[${e && e.id ? e.id : '(id なし)'}]`;
  if (!e || typeof e !== 'object') return [`${tag} 件が object ではない`];
  for (const k of ['id', 'date', 'rule', 'source']) if (typeof e[k] !== 'string' || !e[k].trim()) p.push(`${tag} ${k} が無い`);
  if (typeof e.quote !== 'string' && typeof e.marker !== 'string') p.push(`${tag} quote（本人の言葉）か marker（核の文字）のどちらかが要る`);
  if (typeof e.source === 'string' && e.source && !fs.exists(e.source.split('#')[0])) p.push(`${tag} source が無い: ${e.source}`);
  const enf = Array.isArray(e.enforcedBy) ? e.enforcedBy : [];
  const hasUn = typeof e.unenforced === 'string' && e.unenforced.trim().length > 0;
  if (enf.length === 0 && !hasUn) p.push(`${tag} ★止める検査（enforcedBy）も、止められない理由（unenforced）も無い`);
  if (enf.length > 0 && hasUn) p.push(`${tag} enforcedBy と unenforced の両方がある（止めているなら unenforced を消す。足りないなら enforcedBy を外して理由を書く）`);
  p.push(...triggerProblemsOf(e, tag));
  for (const b of enf) {
    const where = `${tag} ${b && b.path}`;
    if (!b || !Object.hasOwn(KINDS, b.kind)) { p.push(`${where}: kind は ${Object.keys(KINDS).join('/')} のどれか`); continue; }
    if (b.mode !== KINDS[b.kind]) { p.push(`${where}: ${b.kind} の mode は ${KINDS[b.kind]}（warn・inject は止める検査に数えない）`); continue; }
    if (typeof b.path !== 'string' || !fs.exists(b.path)) { p.push(`${where}: ファイルが無い`); continue; }
    const name = basename(b.path);
    const has = (file) => fs.exists(file) && fs.read(file).includes(name);
    if (b.kind === 'hook') {
      if (!has('.claude/settings.json')) p.push(`${where}: .claude/settings.json から呼ばれていない`);
      if (!DENY_RE.test(fs.read(b.path))) p.push(`${where}: ★拒否（deny）を返す道が無い＝注意だけの hook`);
    } else if (b.kind === 'diagnostic') {
      if (!has('templates/diagnostics/run.mjs') && !has('scripts/verify-all.mjs')) p.push(`${where}: run.mjs にも verify-all.mjs にも配線されていない`);
    } else if (b.kind === 'ci') {
      const isWorkflow = /^\.github\/workflows\/[^/]+\.ya?ml$/.test(b.path);
      // ★workflow が入口 no-regression-all.mjs を呼ぶなら、入口の表に載っている検査も呼ばれている（2026-12-07、写しに段を並べない形）
      const ENTRY = 'templates/diagnostics/no-regression-all.mjs';
      const wfText = (w) => { const s = fs.read(w); return s.includes('no-regression-all.mjs') && fs.exists(ENTRY) ? s + '\n' + fs.read(ENTRY) : s; };
      if (!isWorkflow && !fs.workflows().some((w) => wfText(w).includes(name))) p.push(`${where}: どの workflow からも呼ばれていない`);
    } else if (b.kind === 'lint') {
      if (!has('templates/scripts/lint-pre-submission.mjs')) p.push(`${where}: lint-pre-submission.mjs から呼ばれていない`);
    }
  }
  return p;
}

/**
 * 6. 件に triggers（どの作業のとき差し込むか）か triggersNone（差し込まない理由）のどちらか一方が要る（2026-12-24）。
 *   忘れの指摘24件のうち13件は「書いてあったのに、その作業のときに目の前に無かった」。hook inject-decisions-for-task が
 *   triggers に当たった件だけを差し込むので、triggers の無い件は書いてあっても出てこない。
 */
export const TRIGGER_KEYS = Object.freeze(['prompt', 'path', 'command']);
export function triggerProblemsOf(e, tag) {
  const p = [];
  const t = e.triggers;
  const hasNone = typeof e.triggersNone === 'string' && e.triggersNone.trim().length > 0;
  if (t === undefined && !hasNone) return [`${tag} ★triggers（どの言葉・ファイル・コマンドのとき差し込むか）も triggersNone（差し込まない理由）も無い＝書いてあっても作業のときに出てこない`];
  if (t !== undefined && hasNone) return [`${tag} triggers と triggersNone の両方がある（どちらか一方）`];
  if (t === undefined) return p;
  if (!t || typeof t !== 'object' || Array.isArray(t)) return [`${tag} triggers は { prompt, path, command } の object`];
  let n = 0;
  for (const [k, v] of Object.entries(t)) {
    if (!TRIGGER_KEYS.includes(k)) { p.push(`${tag} triggers の ${k} は使えない（${TRIGGER_KEYS.join('/')} のどれか）`); continue; }
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x)) { p.push(`${tag} triggers.${k} は空でない文字列の配列`); continue; }
    for (const re of v) {
      try { new RegExp(re, 'i'); n++; } catch { p.push(`${tag} triggers.${k} の正規表現が壊れている: ${re}`); }
    }
  }
  if (n === 0 && p.length === 0) p.push(`${tag} triggers に1つも当てる条件が無い`);
  return p;
}

/** 止める検査の無い件の数（ラチェットの対象）。 */
export const countUnenforced = (ledger) => (ledger?.decisions || []).filter((e) => typeof e?.unenforced === 'string' && e.unenforced.trim()).length;

/**
 * 台帳全体の判定（純関数）。
 * @param {{ledger:object, baseLedger:object|null, coreText:string|null, declText:string, fs:object}} o
 */
export function judgeLedger(o) {
  const problems = [];
  const decisions = Array.isArray(o.ledger?.decisions) ? o.ledger.decisions : null;
  if (!decisions) return { exit: EXIT.INCONCLUSIVE, problems: ['decisions.json に decisions（配列）が無い'], unenforced: 0, total: 0 };
  if (decisions.length === 0) return { exit: EXIT.INCONCLUSIVE, problems: ['decisions が 0 件（空の台帳を緑にしない）'], unenforced: 0, total: 0 };
  const seen = new Set();
  for (const e of decisions) {
    if (e?.id && seen.has(e.id)) problems.push(`[${e.id}] id が重複している`);
    if (e?.id) seen.add(e.id);
    problems.push(...problemsOf(e, o.fs));
  }
  const unenforced = countUnenforced(o.ledger);
  if (o.baseLedger) {
    const before = countUnenforced(o.baseLedger);
    if (unenforced > before) problems.push(`★止める検査の無い件（unenforced）が ${before} → ${unenforced} に増えた。新しい決定には止める検査を作って enforcedBy に書く`);
    const decls = parseDeclarations(o.declText || '');
    for (const old of o.baseLedger.decisions || []) {
      if (!old?.id || seen.has(old.id)) continue;
      if (!decls.some((d) => d.includes(old.id))) problems.push(`[${old.id}] ★台帳から消えた。頼まれて消すならコミット文か PR 本文に「消してよい: ${old.id}（理由）」を書く`);
    }
  }
  let markers = [];
  if (o.coreText != null) {
    markers = extractCoreMarkers(o.coreText);
    for (const m of markers) {
      if (!decisions.some((e) => markerMatches(e, m))) {
        problems.push(`★核 ${m.line} 行の本人決定「${m.raw}…」を指す件が台帳に無い（date と quote の頭 ${QUOTE_KEY_LEN} 字、引用が無ければ marker で結ぶ）`);
      }
    }
  }
  if (o.coreText != null) {
    const sources = new Set(decisions.map((e) => (typeof e?.source === 'string' ? e.source.split('#')[0] : '')));
    for (const row of extractCoreTableRows(o.coreText)) {
      for (const path of row.paths) {
        if (!sources.has(path)) problems.push(`★核 ${row.line} 行の作業別の決まり「${row.raw}…」の正本 ${path} を source にする件が台帳に無い（本人印の無い行も台帳に載せる）`);
      }
    }
  }
  return { exit: problems.length ? EXIT.FAIL : EXIT.PASS, problems, unenforced, total: decisions.length, markers: markers.length };
}

// ── 実ファイルとの接続 ────────────────────────────────────────────────────

function git(root, args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
}

function realFs(root) {
  const abs = (p) => join(root, p);
  return {
    exists: (p) => existsSync(abs(p)),
    read: (p) => { try { return readFileSync(abs(p), 'utf8'); } catch { return ''; } },
    workflows: () => {
      try { return git(root, ['ls-files', '.github/workflows']).split('\n').filter((f) => /\.ya?ml$/.test(f)); } catch { return []; }
    },
  };
}

/** @param {{root:string, base?:string, message?:string, declareEnv?:string}} o */
export function run(o) {
  const root = o.root || '.';
  const ledgerPath = join(root, LEDGER_FILE);
  if (!existsSync(ledgerPath)) return { exit: EXIT.PASS, text: `[check-decisions-enforced] ${LEDGER_FILE} が無いので対象外です(skip)。` };
  let ledger;
  try { ledger = JSON.parse(readFileSync(ledgerPath, 'utf8')); } catch (e) {
    return { exit: EXIT.INCONCLUSIVE, text: `[check-decisions-enforced] 🟡 測れませんでした（${LEDGER_FILE} が読めない: ${e.message}）` };
  }
  const baseRef = o.base || 'origin/main';
  let baseLedger = null;
  let baseNote = '';
  let declText = String(o.message || '');
  // ★比較元は baseRef の先端ではなく、このブランチが分かれた点（merge-base）。
  //   先端と比べると、main に後から足された決定を「このブランチが消した」と読み、main より遅れているだけの
  //   PR が毎回赤になった（2026-12-05 PR #332・#383 で2回。push で走る CI はブランチの先端を検査する）。
  let mb = null;
  try { mb = git(root, ['merge-base', baseRef, 'HEAD']).trim() || null; } catch { /* 分かれた点が無い（浅い clone 等） */ }
  try {
    baseLedger = JSON.parse(git(root, ['show', `${mb || baseRef}:${LEDGER_FILE}`]));
  } catch { baseNote = `（比較元 ${mb || baseRef} に ${LEDGER_FILE} が無い／読めないので、今の値を基準にした）`; }
  if (mb) {
    try { declText += '\n' + git(root, ['log', '--format=%B', `${mb}..HEAD`]); } catch { /* 宣言は message / env だけで読む */ }
  }
  if (o.declareEnv && process.env[o.declareEnv]) declText += '\n' + process.env[o.declareEnv];
  const claudeMd = join(root, 'CLAUDE.md');
  const coreText = existsSync(claudeMd) ? coreOf(readFileSync(claudeMd, 'utf8')) : null;
  const r = judgeLedger({ ledger, baseLedger, coreText, declText, fs: realFs(root) });
  const head = `[check-decisions-enforced] 台帳 ${r.total} 件・止める検査あり ${r.total - r.unenforced} 件・無し（unenforced）${r.unenforced} 件・核の本人決定 ${r.markers ?? 0} か所${baseNote}`;
  if (r.exit === EXIT.PASS) return { exit: r.exit, text: `${head}\n[check-decisions-enforced] ✅ 合格（全件に止める検査か理由があり、配線・拒否の道を確かめた）`, result: r };
  const mark = r.exit === EXIT.FAIL ? '🔴' : '🟡';
  return {
    exit: r.exit,
    text: `${head}\n${r.problems.map((x) => `  ${mark} ${x}`).join('\n')}\n  → 正本: docs/ai-rules/11_NO_REGRESSION.md「決めたこと台帳」。★止める検査が書けない決定は unenforced に理由を書く（嘘の enforcedBy を書かない）`,
    result: r,
  };
}

// ── selftest（★毒→赤） ──────────────────────────────────────────────────

export function runSelftest() {
  const files = {
    '.claude/settings.json': '{"command":"node guard-x.mjs"} {"command":"node warn-y.mjs"}',
    '.claude/hooks/guard-x.mjs': "out({ permissionDecision: 'deny' })",
    '.claude/hooks/warn-y.mjs': "out({ permissionDecision: 'allow' })",
    '.claude/hooks/unwired.mjs': "out({ permissionDecision: 'deny' })",
    'templates/diagnostics/run.mjs': "{ name: 'check-a', path: 'check-a.mjs' }",
    'templates/diagnostics/check-a.mjs': '',
    'templates/scripts/lint-pre-submission.mjs': "import x from './check-l.mjs'",
    'templates/scripts/check-l.mjs': '',
    '.github/workflows/w.yml': 'run: node scripts/check-c.mjs',
    '.github/workflows/nr.yml': 'run: node templates/diagnostics/no-regression-all.mjs .',
    'templates/diagnostics/no-regression-all.mjs': "steps.push({ file: 'check-e.mjs' })",
    'templates/diagnostics/check-e.mjs': '',
    'templates/diagnostics/check-f.mjs': '',
    'scripts/check-c.mjs': '',
    'CLAUDE.md': '',
    'docs/r/18.md': '',
    'docs/r/19.md': '',
  };
  const fs = { exists: (p) => Object.hasOwn(files, p), read: (p) => files[p] || '', workflows: () => ['.github/workflows/w.yml', '.github/workflows/nr.yml'] };
  const ok = (over = {}) => ({ id: 'd1', date: '2026-11-16', quote: '全体設定として人間に確認をもとめさせない', rule: 'r', source: 'CLAUDE.md',
    enforcedBy: [{ kind: 'hook', path: '.claude/hooks/guard-x.mjs', mode: 'deny' }], triggersNone: '返事の形', ...over });
  const L = (...d) => ({ schemaVersion: 1, decisions: d });
  const core = '…（2026-11-16 本人「人間に確認をもとめさせない」）。\n★★（2026-11-16 りんく指定）。';
  const un = (id) => ok({ id, enforcedBy: [], unenforced: '意味判断' });
  const table = '| いつ | 決まり | 正本 | 止める検査 |\n|---|---|---|---|\n| ストア・EU（2026-12-01・12-05） | x | [`18`](docs/r/18.md)・[`19`](./docs/r/19.md#a) | lint |';
  const J = (o) => judgeLedger({ baseLedger: null, coreText: null, declText: '', fs, ...o });
  const cases = [
    { name: '平常（hook deny・配線あり）は緑', ok: () => J({ ledger: L(ok()) }).exit === EXIT.PASS },
    { name: '★enforcedBy も unenforced も無ければ赤', ok: () => J({ ledger: L(ok({ enforcedBy: [] })) }).exit === EXIT.FAIL },
    { name: '★注意だけの hook を止める検査に数えたら赤', ok: () => J({ ledger: L(ok({ enforcedBy: [{ kind: 'hook', path: '.claude/hooks/warn-y.mjs', mode: 'deny' }] })) }).exit === EXIT.FAIL },
    { name: '★配線されていない hook は赤', ok: () => J({ ledger: L(ok({ enforcedBy: [{ kind: 'hook', path: '.claude/hooks/unwired.mjs', mode: 'deny' }] })) }).exit === EXIT.FAIL },
    { name: '★無いファイルは赤', ok: () => J({ ledger: L(ok({ enforcedBy: [{ kind: 'diagnostic', path: 'templates/diagnostics/nope.mjs', mode: 'gate' }] })) }).exit === EXIT.FAIL },
    { name: '★mode warn は赤', ok: () => J({ ledger: L(ok({ enforcedBy: [{ kind: 'hook', path: '.claude/hooks/guard-x.mjs', mode: 'warn' }] })) }).exit === EXIT.FAIL },
    { name: 'diagnostic・lint・ci（workflow から呼ばれる）は緑', ok: () => J({ ledger: L(ok({ enforcedBy: [
      { kind: 'diagnostic', path: 'templates/diagnostics/check-a.mjs', mode: 'gate' },
      { kind: 'lint', path: 'templates/scripts/check-l.mjs', mode: 'gate' },
      { kind: 'ci', path: 'scripts/check-c.mjs', mode: 'gate' },
      { kind: 'ci', path: '.github/workflows/w.yml', mode: 'gate' }] })) }).exit === EXIT.PASS },
    { name: '入口 no-regression-all.mjs の表に載った ci は緑', ok: () => J({ ledger: L(ok({ enforcedBy: [{ kind: 'ci', path: 'templates/diagnostics/check-e.mjs', mode: 'gate' }] })) }).exit === EXIT.PASS },
    { name: '★入口の表にも載っていない ci は赤', ok: () => J({ ledger: L(ok({ enforcedBy: [{ kind: 'ci', path: 'templates/diagnostics/check-f.mjs', mode: 'gate' }] })) }).exit === EXIT.FAIL },
    { name: '★workflow から呼ばれない ci は赤', ok: () => J({ ledger: L(ok({ enforcedBy: [{ kind: 'ci', path: 'templates/diagnostics/check-a.mjs', mode: 'gate' }] })) }).exit === EXIT.FAIL },
    { name: 'unenforced（理由つき）は緑', ok: () => J({ ledger: L(un('d2')) }).exit === EXIT.PASS },
    { name: '★unenforced が比較元より増えたら赤', ok: () => J({ ledger: L(un('d1'), un('d2')), baseLedger: L(un('d1')) }).exit === EXIT.FAIL },
    { name: 'unenforced が減るのは緑', ok: () => J({ ledger: L(ok({ id: 'd1' })), baseLedger: L(un('d1')) }).exit === EXIT.PASS },
    { name: '★件を宣言なしで消したら赤', ok: () => J({ ledger: L(ok()), baseLedger: L(ok(), ok({ id: 'gone' })) }).exit === EXIT.FAIL },
    { name: '「消してよい: gone（理由）」があれば緑', ok: () => J({ ledger: L(ok()), baseLedger: L(ok(), ok({ id: 'gone' })), declText: '消してよい: gone（統合した）' }).exit === EXIT.PASS },
    { name: '★核の本人決定を指す件が無ければ赤', ok: () => J({ ledger: L(ok()), coreText: core }).exit === EXIT.FAIL },
    { name: '核の決定を quote の頭と marker で全部指せば緑', ok: () => J({ ledger: L(ok(), ok({ id: 'd3', quote: undefined, marker: '2026-11-16 りんく指定' })), coreText: core }).exit === EXIT.PASS },
    { name: '★日付が違えば指していない（赤）', ok: () => J({ ledger: L(ok({ date: '2026-11-17' })), coreText: '（2026-11-16 本人「人間に確認をもとめさせない」）' }).exit === EXIT.FAIL },
    { name: '★空の台帳を緑にしない', ok: () => J({ ledger: L() }).exit === EXIT.INCONCLUSIVE },
    { name: '★id の重複は赤', ok: () => J({ ledger: L(ok(), ok()) }).exit === EXIT.FAIL },
    { name: '★本人印の無い作業別の表の行の正本が台帳に無ければ赤', ok: () => J({ ledger: L(ok()), coreText: table }).exit === EXIT.FAIL },
    { name: '作業別の表の行の正本を source で全部指せば緑', ok: () => J({ ledger: L(ok(), ok({ id: 'r18', source: 'docs/r/18.md' }), ok({ id: 'r19', source: 'docs/r/19.md' })), coreText: table }).exit === EXIT.PASS },
    { name: '★表の1行に正本が2つあり片方だけ台帳にあっても赤', ok: () => J({ ledger: L(ok(), ok({ id: 'r18', source: 'docs/r/18.md' })), coreText: table }).exit === EXIT.FAIL },
    { name: '★triggers も triggersNone も無ければ赤', ok: () => J({ ledger: L(ok({ triggersNone: undefined })) }).exit === EXIT.FAIL },
    { name: 'triggers（正しい正規表現）は緑', ok: () => J({ ledger: L(ok({ triggersNone: undefined, triggers: { prompt: ['ログイン'], path: ['(auth|login)'] } })) }).exit === EXIT.PASS },
    { name: '★triggers と triggersNone の両方は赤', ok: () => J({ ledger: L(ok({ triggers: { prompt: ['x'] } })) }).exit === EXIT.FAIL },
    { name: '★壊れた正規表現は赤', ok: () => J({ ledger: L(ok({ triggersNone: undefined, triggers: { path: ['(auth'] } })) }).exit === EXIT.FAIL },
    { name: '★知らない鍵・空の triggers は赤', ok: () => J({ ledger: L(ok({ triggersNone: undefined, triggers: { tool: ['x'] } })) }).exit === EXIT.FAIL && J({ ledger: L(ok({ triggersNone: undefined, triggers: {} })) }).exit === EXIT.FAIL },
    { name: '「止める検査」の列が無い表は見ない', ok: () => J({ ledger: L(ok()), coreText: '| 種類 | 正本 |\n|---|---|\n| x | [a](docs/zz.md) |' }).exit === EXIT.PASS },
  ];
  const failed = cases.filter((c) => { try { return !c.ok(); } catch { return true; } });
  if (failed.length) {
    console.error('[check-decisions-enforced] ★selftest 失敗（検知器が効いていません）:');
    for (const f of failed) console.error(`  ✗ ${f.name}`);
    process.exit(EXIT.FAIL);
  }
  console.log(`[check-decisions-enforced] ✅ selftest 合格（${cases.length}件: 止める検査なし・注意だけの hook・未配線・unenforced の増加・宣言なしの削除・核から指されない決定は赤）`);
  process.exit(EXIT.PASS);
}

// ── 実行 ──────────────────────────────────────────────────────────────────

const isMain = Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const argv = process.argv.slice(2);
  if (argv.includes('--selftest')) runSelftest();
  const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const valueFlags = new Set(['--base', '--message', '--declare-env']);
  const positional = argv.filter((a, i) => !a.startsWith('--') && !valueFlags.has(argv[i - 1]));
  const r = run({ root: positional[0] || '.', base: opt('--base'), message: opt('--message'), declareEnv: opt('--declare-env') });
  (r.exit === EXIT.PASS ? console.log : console.error)(r.text);
  process.exit(r.exit);
}
