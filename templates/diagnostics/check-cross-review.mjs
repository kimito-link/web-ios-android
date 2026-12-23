#!/usr/bin/env node
/**
 * check-cross-review.mjs — 直したコードを、直した AI とは別の AI がレビューした記録があるかを見る門（配布用）。
 *
 * ■ なぜ要るか（2026-12-23 りんく「直しのレビューは、使える AI を全部使う」）
 *   直した AI が自分の直しを読み直しても、同じ思い込みで同じ穴を見落とす。本番に出す前に、別の AI（Antigravity の
 *   neon を中心に Codex・Grok）に読ませる。呼び出しは docs/ai-workflows/tools/cross_review.py の1本だけで、
 *   レビュー役が見た結果は `.cross-review/<日付>-<sha8>.json` に残る。この門はその記録を読む。
 *   決まりの正本: docs/ai-rules/24_CROSS_AI_REVIEW.md
 *
 * ■ 赤にする条件（文書だけ・生成物だけの変更は見ない。決まりが入る前（2026-12-24 より前）のコミットも出す前の検査では見ない）
 *   C1 変わったコードのファイルが、どのレビュー記録の files にも入っていない
 *      （PR は base...HEAD の差分のファイル、出す前は前のタグからの差分のファイル（タグが無ければ 2026-12-24 以降のコミットが触った今もあるファイル）。
 *       レビュー後に指摘を直したコミットは、見たファイルの中なら入っている扱い。新しいファイルを足したら頼み直す。
 *       ファイル単位で見るので、squash でマージしても記録は効く）
 *   C2 記録の中身がおかしい: レビュー役が0人／直した AI (fixedBy) が無い／「使えず」に理由が無い／状態が ran・unavailable・violated 以外
 *   ★数える記録は、見る範囲で足された・変えられた .cross-review/*.json だけ（前の PR の記録で今回の直しが緑にならないように）
 *   C3 直した AI と同じ系統の AI だけがレビューした（fixedBy と同じ系統の ran は数えない）
 *   C4 指摘に対応が書かれていない（handled が「直した: …」か「見送り: <理由>」で始まらない。決まり4「直さないものは理由を残す」）
 *   注意（赤にしない）: 使えたレビュー役が1つも無い＝決まり7（どれが使えなかったかを報告に書き、使えるもので進める）
 *
 * ■ ★この検査が判定しないこと（過信を防ぐ）
 *   ・レビューが本当に行われたか（記録は cross_review.py が書くが、手で書いても形は作れる）。
 *   ・指摘をコードで確かめてから直したか（決まり4）。数えるのは handled の形だけ。
 *   ・記録の後で、見たファイルに指摘と関係ない大きな変更を足したか（ファイル単位なので通る。PR ごとに頼み直すのが決まり）。
 *   ・レビューの質。テスト・画面の検査の代わりにはしない（決まり5。それは check-real-verification・各リポのテスト）。
 *
 * ■ 使い方
 *   node check-cross-review.mjs [対象] --base origin/main [--declare-env PR_BODY]   # PR（no-regression-all から）
 *   node check-cross-review.mjs [対象]                                              # 出す前（前のタグから HEAD まで。lint CHECK 43）
 *   node check-cross-review.mjs --selftest
 *   終了コード: 0=合格 / 1=赤 / 2=測れない（git が使えない）
 *
 * ★templates/scripts/check-cross-review.mjs はこのファイルの意図的な写し（lint CHECK 43 用。配布先の scripts/ からは
 *   diagnostics を import できないため）。_docs/instruments/check-drift.mjs の PAIRS で一致を見ている。直すときは両方。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const EXIT = Object.freeze({ PASS: 0, FAIL: 1, INCONCLUSIVE: 2 });
export const RULE_START = '2026-12-24'; // この決まりが入った次の日から（その前のコミットは見ない）
export const RECORD_DIR = '.cross-review';
const NAME = '別の AI のレビュー';

// 文書・生成物・レビュー記録そのものはコードに数えない
const DOC_ONLY_RE = /\.(md|txt)$|(^|\/)(LICENSE|CHANGELOG)(\.\w+)?$/i;
const GENERATED_RE = /(^|\/)(dist|build|\.next|\.vercel|out|prerendered)\//;
const RECORD_RE = /(^|\/)\.cross-review\//;
export const isCodeFile = (p) => Boolean(p) && !DOC_ONLY_RE.test(p) && !GENERATED_RE.test(p) && !RECORD_RE.test(p);

/** AI の名前を系統にまとめる（同じ系統どうしのレビューは数えない） */
export function family(name = '') {
  const s = String(name).toLowerCase();
  if (/claude|opus|sonnet|haiku|fable|anthropic/.test(s)) return 'claude';
  if (/codex|gpt|openai|chatgpt|\bdot\b/.test(s)) return 'openai';
  if (/neon|gemini|antigravity|\bagy\b|argon|carbon|hydrogen|google/.test(s)) return 'google';
  if (/grok|xai/.test(s)) return 'xai';
  return s.trim() || 'unknown';
}

const STATUSES = new Set(['ran', 'unavailable', 'violated']);
const HANDLED_RE = /^\s*(直した|見送り)\s*[:：]?\s*(.*)$/;

/** 記録1つの中身を見る（C2・C3・C4）。@returns {{problems:{id,msg}[], notes:string[], ran:string[]}} */
export function judgeRecord(rec, file = '') {
  const problems = [];
  const notes = [];
  const where = file || rec?.reviewedSha || '記録';
  const reviewers = Array.isArray(rec?.reviewers) ? rec.reviewers : [];
  if (!rec || !rec.reviewedSha) problems.push({ id: 'C2', msg: `${where}: reviewedSha が無い` });
  if (!reviewers.length) problems.push({ id: 'C2', msg: `${where}: レビュー役が1つも書かれていない` });
  if (!rec?.fixedBy || !String(rec.fixedBy).trim()) problems.push({ id: 'C2', msg: `${where}: 直した AI (fixedBy) が無い（同じ系統かを見られない）。cross_review.py --fixed-by <直した AI> で頼み直す` });
  const fixer = rec?.fixedBy ? family(rec.fixedBy) : null;
  const ran = [];
  const sameAsFixer = [];
  for (const r of reviewers) {
    const label = r?.name || '(名前なし)';
    if (!STATUSES.has(r?.status)) { problems.push({ id: 'C2', msg: `${where}: ${label} の状態「${r?.status}」は ran・unavailable・violated のどれでもない` }); continue; }
    if (r.status === 'unavailable') {
      if (!r.reason || String(r.reason).trim().length < 2) problems.push({ id: 'C2', msg: `${where}: ${label} が「使えず」なのに理由が無い（決まり7）` });
      continue;
    }
    if (r.status === 'violated') { notes.push(`${where}: ${label} は読むだけの約束を破った（${r.reason || 'ファイルを変えた'}）ので指摘を数えない`); continue; }
    if (fixer && family(r.name) === fixer) { sameAsFixer.push(label); continue; }
    ran.push(label);
    for (const f of Array.isArray(r.findings) ? r.findings : []) {
      const m = HANDLED_RE.exec(String(f?.handled || ''));
      const at = `${f?.file || '?'}:${f?.line ?? '?'}`;
      if (!m) problems.push({ id: 'C4', msg: `${where}: ${label} の指摘 ${at}（${f?.severity || ''}）に対応が無い。コードで確かめて「直した: …」か「見送り: <理由>」を書く` });
      else if (m[1] === '見送り' && m[2].trim().length < 4) problems.push({ id: 'C4', msg: `${where}: ${label} の指摘 ${at} を見送った理由が無い（決まり4）` });
    }
  }
  if (sameAsFixer.length && !ran.length) problems.push({ id: 'C3', msg: `${where}: レビューしたのが直した AI（${rec.fixedBy}）と同じ系統だけ（${sameAsFixer.join('・')}）。別の AI に頼む` });
  else if (sameAsFixer.length) notes.push(`${where}: ${sameAsFixer.join('・')} は直した AI と同じ系統なので数えない`);
  if (reviewers.length && !ran.length && !sameAsFixer.length) {
    notes.push(`${where}: 使えたレビュー役が無い（${reviewers.map((r) => `${r.name}: ${r.reason || r.status}`).join(' / ')}）。決まり7どおり報告に書いて進める`);
  }
  return { problems, notes, ran };
}

/**
 * ★純粋な判定。files は「見る範囲で変わったファイル」（PR は base...HEAD の差分、出す前は前のタグからの差分）。
 * レビュー後に直した分も、レビューで見たファイルの中なら入っている扱い（決まり4の直しで毎回頼み直しにならないように）。
 * @param {{files:string[], records:{file:string, rec:object}[]}} o
 */
export function judge({ files = [], records = [] }) {
  const problems = [];
  const notes = [];
  const code = [...new Set(files.filter(isCodeFile))];
  if (!code.length) return { exit: EXIT.PASS, problems, notes: ['コードの変更なし（文書・生成物・記録だけ）'], checked: 0 };
  const reviewed = new Set();
  const changed = new Set(files);
  for (const { file, rec } of records.filter((x) => changed.has(x.file))) {
    const r = judgeRecord(rec, file);
    problems.push(...r.problems);
    notes.push(...r.notes);
    if (!r.problems.length) for (const f of rec.files || []) reviewed.add(f);
  }
  const uncovered = code.filter((f) => !reviewed.has(f));
  if (uncovered.length) {
    problems.push({
      id: 'C1',
      msg: `別の AI のレビューに入っていないコードの変更がある: ${uncovered.slice(0, 8).join('・')}${uncovered.length > 8 ? ` ほか${uncovered.length - 8}件` : ''}。`
        + 'python docs/ai-workflows/tools/cross_review.py --cwd <リポ> --what "<何を>" --why "<なぜ>" で頼み、できた .cross-review/*.json に対応を書いて commit する',
    });
  }
  return { exit: problems.length ? EXIT.FAIL : EXIT.PASS, problems, notes, checked: code.length };
}

// ── git から材料を集める ───────────────────────────────────────────────

function git(root, args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
}

function mergeBase(root, base) {
  return git(root, ['merge-base', base, 'HEAD']).trim();
}

function lastTag(root) {
  try { return git(root, ['describe', '--tags', '--abbrev=0']).trim() || null; } catch { return null; }
}

/** 出す前: range の各コミット（merge は除く・RULE_START より後）が触ったファイル */
export function touchedSince(root, range) {
  const out = git(root, ['log', '--no-merges', `--since=${RULE_START}T00:00:00`, '--format=', '--name-only', ...(range ? [range] : ['HEAD'])]);
  return out.split('\n').map((l) => l.trim()).filter(Boolean);
}

export function readRecords(root) {
  const dir = join(root, RECORD_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => {
    try { return { file: `${RECORD_DIR}/${f}`, rec: JSON.parse(readFileSync(join(dir, f), 'utf8')) }; } catch (e) {
      return { file: `${RECORD_DIR}/${f}`, rec: { reviewers: [], _broken: String(e.message) } };
    }
  });
}

export function run({ root = '.', base } = {}) {
  let files;
  let records;
  try {
    if (base) files = git(root, ['diff', '--name-only', '-M', `${mergeBase(root, base)}...HEAD`]).split('\n').map((l) => l.trim()).filter(Boolean);
    else {
      // 出す前: 前のタグがあればタグからの差分。無ければ RULE_START より後のコミットが触った、今もあるファイル
      const tag = lastTag(root);
      // どちらも RULE_START より後のコミットが触ったものに絞る（決まりが入る前の直しは見ない）
      const touched = new Set(touchedSince(root, tag ? `${tag}..HEAD` : null));
      files = (tag ? git(root, ['diff', '--name-only', '-M', `${tag}...HEAD`]).split('\n').map((l) => l.trim()).filter(Boolean)
        : [...touched].filter((f) => existsSync(join(root, f)))).filter((f) => touched.has(f));
    }
    records = readRecords(root);
  } catch (e) {
    return { exit: EXIT.INCONCLUSIVE, text: `[check-cross-review] 🟡 測れませんでした（git: ${String(e.message).split('\n')[0]}）` };
  }
  const r = judge({ files, records });
  return { exit: r.exit, text: format(r, base ? 'PR' : '出す前'), result: r };
}

export function format(r, mode) {
  const lines = [];
  if (r.exit === EXIT.PASS) lines.push(`[check-cross-review] ✅ ${mode}: ${r.checked ? `コードの変更 ${r.checked} 件はどれも別の AI のレビュー済み` : r.notes[0]}`);
  else lines.push(`[check-cross-review] ❌ ${mode}: 直したコードを別の AI がレビューした記録が足りない（docs/ai-rules/24_CROSS_AI_REVIEW.md）`);
  for (const p of r.problems) lines.push(`  ${p.id} ${p.msg}`);
  for (const n of r.notes.slice(r.checked ? 0 : 1)) lines.push(`  注意: ${n}`);
  return lines.join('\n');
}

/** lint-pre-submission の CHECK 43 用（出す前＝前のタグから HEAD まで） */
export function crossReviewReport(root) {
  const guideline = '別の AI のレビュー（docs/ai-rules/24_CROSS_AI_REVIEW.md）';
  if (!existsSync(join(root, '.git'))) return { name: NAME, status: 'skip', guideline, detail: 'git のリポではない' };
  const r = run({ root });
  if (r.exit === EXIT.INCONCLUSIVE) return { name: NAME, status: 'fail', guideline, detail: `${r.text}（測れないまま出さない）` };
  const res = r.result;
  if (res.exit === EXIT.PASS) {
    const warn = res.notes.find((n) => n.includes('使えたレビュー役が無い'));
    return { name: NAME, status: warn ? 'warn' : 'ok', guideline, detail: warn || r.text.split('\n')[0] };
  }
  return { name: NAME, status: 'fail', guideline, detail: res.problems.map((p) => `${p.id} ${p.msg}`).join(' / ') };
}

// ── selftest（★毒→赤・良い記録→緑） ──────────────────────────────────

export function runSelftest() {
  const rec = (o = {}) => ({ reviewedSha: 'r1', fixedBy: 'Claude Opus 5.5', files: ['src/login.ts'], reviewers: [
    { name: 'neon', status: 'ran', findings: [{ severity: '高', file: 'src/login.ts', line: 10, reason: '戻り先', handled: '直した: 戻り先を固定' }] },
    { name: 'codex', status: 'unavailable', reason: '枠切れ（2h後）' },
  ], ...o });
  const R = (r) => [{ file: '.cross-review/a.json', rec: r }];
  const ids = (r) => r.problems.map((p) => p.id);
  const c1 = ['src/login.ts', '.cross-review/a.json']; // 記録も同じ範囲で足された
  const cases = [
    ['文書だけは見ない', () => judge({ files: ['docs/a.md'] }).exit === EXIT.PASS],
    ['記録ファイルだけのコミットは見ない', () => judge({ files: ['.cross-review/a.json'] }).exit === EXIT.PASS],
    ['C1 記録が無いコードの変更は赤', () => ids(judge({ files: c1 })).includes('C1')],
    ['記録の files に入っている変更は緑', () => judge({ files: c1, records: R(rec()) }).exit === EXIT.PASS],
    ['C1 範囲で変わっていない (前の PR の) 記録は数えない', () => ids(judge({ files: c1, records: [{ file: '.cross-review/old.json', rec: rec() }] })).includes('C1')],
    ['C2 直した AI が無い記録は赤', () => ids(judge({ files: c1, records: R(rec({ fixedBy: '' })) })).includes('C2')],
    ['C1 見ていないファイルを足したのは赤', () => ids(judge({ files: ['src/login.ts', 'src/pay.ts'], records: R(rec()) })).includes('C1')],
    ['C1 記録の中身がおかしければ、その記録のファイルも見ていない扱い', () => ids(judge({ files: c1, records: R(rec({ reviewers: [] })) })).includes('C1')],
    ['C2 使えずに理由が無いのは赤', () => ids(judge({ files: c1, records: R(rec({ reviewers: [{ name: 'neon', status: 'unavailable' }] })) })).includes('C2')],
    ['C2 レビュー役0人は赤', () => ids(judge({ files: c1, records: R(rec({ reviewers: [] })) })).includes('C2')],
    ['C3 直した AI と同じ系統だけのレビューは赤', () => ids(judge({ files: c1, records: R(rec({ fixedBy: 'Codex', reviewers: [{ name: 'codex', status: 'ran', findings: [] }] })) })).includes('C3')],
    ['C4 対応の無い指摘は赤', () => ids(judge({ files: c1, records: R(rec({ reviewers: [{ name: 'neon', status: 'ran', findings: [{ file: 'a', line: 1, handled: '' }] }] })) })).includes('C4')],
    ['C4 理由の無い見送りは赤', () => ids(judge({ files: c1, records: R(rec({ reviewers: [{ name: 'neon', status: 'ran', findings: [{ file: 'a', line: 1, handled: '見送り:' }] }] })) })).includes('C4')],
    ['理由つきの見送りは緑', () => judge({ files: c1, records: R(rec({ reviewers: [{ name: 'neon', status: 'ran', findings: [{ file: 'a', line: 1, handled: '見送り: コードで確かめたら呼ばれない道だった' }] }] })) }).exit === EXIT.PASS],
    ['全員使えずは緑だが注意を出す（決まり7）', () => { const r = judge({ files: c1, records: R(rec({ reviewers: [{ name: 'neon', status: 'unavailable', reason: 'PC が切れている' }] })) }); return r.exit === EXIT.PASS && r.notes.some((n) => n.includes('使えたレビュー役が無い')); }],
    ['約束を破った役の指摘は数えない（対応が無くても赤にしない）', () => judge({ files: c1, records: R(rec({ reviewers: [{ name: 'grok', status: 'violated', reason: 'ファイルを変えた', findings: [{ file: 'a', line: 1 }] }, { name: 'neon', status: 'ran', findings: [] }] })) }).exit === EXIT.PASS],
    ['系統: neon と Antigravity は同じ・Claude と Codex は別', () => family('neon') === family('Antigravity') && family('Claude Opus 5.5') !== family('codex')],
  ];
  const failed = cases.filter(([, ok]) => { try { return !ok(); } catch { return true; } }).map(([n]) => n);
  if (failed.length) {
    console.error('[check-cross-review] ★selftest 失敗（検知器が効いていません）:');
    for (const n of failed) console.error(`  - ${n}`);
    process.exit(EXIT.FAIL);
  }
  console.log(`[check-cross-review] ✅ selftest 合格（${cases.length}件: レビューの無い変更・理由の無い使えず/見送り・同じ AI だけは赤 / 記録どおりは緑）`);
  process.exit(EXIT.PASS);
}

const isMain = Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const argv = process.argv.slice(2);
  if (argv.includes('--selftest')) runSelftest();
  const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const valueFlags = new Set(['--base', '--declare-env']);
  const positional = argv.filter((a, i) => !a.startsWith('--') && !valueFlags.has(argv[i - 1]));
  const r = run({ root: positional[0] || '.', base: opt('--base') });
  (r.exit === EXIT.PASS ? console.log : console.error)(r.text);
  process.exit(r.exit);
}
