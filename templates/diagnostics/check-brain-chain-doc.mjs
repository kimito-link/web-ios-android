#!/usr/bin/env node
// check-brain-chain-doc.mjs — 頭脳の自動の順番(dispatch.py の AUTO_CHAIN)と、手順書・指示書の書き写しがずれていないかを見る。
//
// なぜ要るか(2026-12-05): CLAUDE.md の核に「Codex 先頭→次に Grok Build→予備 AWS Kiro Free→Ollama」「--brain <codex|grok|qwen|oc|cf|local>」が
//   残り、実物(codex→neon→claude-api→sakura→grok→…→local)と食い違っていた。MULTI-BRAIN-HOWTO の表も claude-api が抜けていた。
//   順番の正本は dispatch.py の AUTO_CHAIN だけ。書き写しは「1か所(HOWTO のマーカー内)だけ・ずれたら赤」にする。
// 何を見るか:
//   1. docs/ai-workflows/MULTI-BRAIN-HOWTO.md の <!-- auto-chain:begin --> 〜 <!-- auto-chain:end --> の中にある最初の
//      「名前→名前→…」の並びが、dispatch.py の AUTO_CHAIN と同じ順・同じ数か。マーカーが無い・並びが無いのも赤。
//   2. CLAUDE.md の核(<!-- core:end まで)に、AUTO_CHAIN の名前が3つ以上「→ / -> / |」でつながった並びが無いか(核には順番を写さない)。
// 判定しないこと: マーカーの外の歴史の記述(「当時の順」)・文の中で名前を1つ2つ挙げること・順番が良いかどうか。
//
// 使い方:
//   node check-brain-chain-doc.mjs [キットのルート]   (既定: cwd)
//   node check-brain-chain-doc.mjs --selftest
// 終了コード: 0 = 合格 / 1 = ずれている / 2 = 測れなかった(dispatch.py から AUTO_CHAIN を読めない)
// dispatch.py が無いリポ(キットの外)は対象外として (skip) を出して 0。

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DISPATCH = 'docs/ai-workflows/tools/dispatch.py';
export const HOWTO = 'docs/ai-workflows/MULTI-BRAIN-HOWTO.md';
const BEGIN = '<!-- auto-chain:begin -->';
const END = '<!-- auto-chain:end -->';
const CORE_END_RE = /^<!--\s*core:end\b/m;
const ARROW = '\\s*(?:→|->|⇒|\\|)\\s*';

// dispatch.py の `AUTO_CHAIN = [...]` を読む(scripts/lib/dispatch-runs.mjs と同じ読み方。
// diagnostics は配布されるので scripts/ を import できない＝意図的な複製)。
export function parseAutoChain(pySrc) {
  const m = /^AUTO_CHAIN\s*=\s*\[([\s\S]*?)\]/m.exec(String(pySrc ?? ''));
  return m ? [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]) : [];
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 文章から「名前(矢印)名前(矢印)…」の並びを全部取り出す。名前は chain に出てくるものだけ(大文字小文字は問わない)。
export function findSequences(text, names, min = 2) {
  const list = [...new Set(names)].sort((a, b) => b.length - a.length).map(esc);
  if (list.length === 0) return [];
  const name = `\`?(?:${list.join('|')})\`?`;
  const re = new RegExp(`(?<![A-Za-z0-9_-])${name}(?:${ARROW}${name})+(?![A-Za-z0-9_-])`, 'gi');
  const out = [];
  for (const m of String(text ?? '').matchAll(re)) {
    const seq = m[0].split(new RegExp(ARROW)).map((s) => s.replace(/`/g, '').trim().toLowerCase());
    if (seq.length >= min) out.push(seq);
  }
  return out;
}

export function judge({ pySrc, howtoSrc, claudeSrc }) {
  const chain = parseAutoChain(pySrc);
  if (chain.length === 0) return { status: 'unmeasured', problems: ['dispatch.py から AUTO_CHAIN を読めない'] };
  const problems = [];
  const h = String(howtoSrc ?? '');
  const b = h.indexOf(BEGIN);
  const e = h.indexOf(END);
  if (b < 0 || e < 0 || e < b) {
    problems.push(`${HOWTO} に ${BEGIN} 〜 ${END} が無い(AUTO_CHAIN の書き写しはこのマーカーの中に1か所だけ置く)`);
  } else {
    const seq = findSequences(h.slice(b + BEGIN.length, e), chain)[0];
    if (!seq) problems.push(`${HOWTO} のマーカーの中に「名前→名前→…」の並びが無い`);
    else if (seq.join('→') !== chain.join('→')) {
      problems.push(`${HOWTO} の並びが dispatch.py とずれている\n    手順書: ${seq.join('→')}\n    実物  : ${chain.join('→')}`);
    }
  }
  if (typeof claudeSrc === 'string') {
    const m = CORE_END_RE.exec(claudeSrc);
    const core = m ? claudeSrc.slice(0, m.index) : claudeSrc;
    for (const seq of findSequences(core, chain, 3)) {
      problems.push(`CLAUDE.md の核に頭脳の順番らしき並び「${seq.join('→')}」がある(核には順番を写さず、dispatch.py の AUTO_CHAIN を指す)`);
    }
  }
  return { status: problems.length ? 'fail' : 'ok', problems, chain };
}

function selftest() {
  const py = 'X = 1\nAUTO_CHAIN = ["codex", "neon", "claude-api", "grok", "local"]\nTEXT_CHAIN = ["gemini"]\n';
  const doc = (line) => `前\n${BEGIN}\n${line}\n${END}\n後`;
  const good = doc('auto は `AUTO_CHAIN`（codex→neon→claude-api→grok→local）');
  const cases = [
    ['AUTO_CHAIN を読める', parseAutoChain(py).join() === 'codex,neon,claude-api,grok,local'],
    ['一致は ok', judge({ pySrc: py, howtoSrc: good, claudeSrc: '核\n<!-- core:end -->' }).status === 'ok'],
    ['1つ抜けは fail(毒: claude-api 抜け)', judge({ pySrc: py, howtoSrc: doc('codex→neon→grok→local') }).status === 'fail'],
    ['順番違いは fail', judge({ pySrc: py, howtoSrc: doc('codex→claude-api→neon→grok→local') }).status === 'fail'],
    ['マーカー無しは fail', judge({ pySrc: py, howtoSrc: 'codex→neon→claude-api→grok→local' }).status === 'fail'],
    ['AUTO_CHAIN が読めないと unmeasured', judge({ pySrc: 'nothing', howtoSrc: good }).status === 'unmeasured'],
    ['核に矢印の並びがあると fail', judge({ pySrc: py, howtoSrc: good, claudeSrc: '順は Codex → Grok → local\n<!-- core:end -->' }).status === 'fail'],
    ['核に --brain <a|b|c> があると fail', judge({ pySrc: py, howtoSrc: good, claudeSrc: '`--brain <codex|grok|local>`\n<!-- core:end -->' }).status === 'fail'],
    ['核の外の並びは見ない', judge({ pySrc: py, howtoSrc: good, claudeSrc: '核\n<!-- core:end -->\ncodex→grok→local' }).status === 'ok'],
    ['核で名前を2つ挙げるだけは ok', judge({ pySrc: py, howtoSrc: good, claudeSrc: 'codex→neon の順\n<!-- core:end -->' }).status === 'ok'],
    ['長い名前の一部に当てない(claude-api を claude と読まない)', findSequences('x-codex→neon', ['codex', 'neon']).length === 0],
  ];
  let bad = 0;
  for (const [name, pass] of cases) {
    console.log(`${pass ? 'OK ' : 'NG '} ${name}`);
    if (!pass) bad++;
  }
  console.log(bad ? `[check-brain-chain-doc] ★selftest 失敗 ${bad}件` : `[check-brain-chain-doc] selftest OK（${cases.length}件）`);
  process.exit(bad ? 1 : 0);
}

const isMain = Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  if (process.argv.includes('--selftest')) selftest();
  const root = resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : process.cwd());
  const py = join(root, DISPATCH);
  if (!existsSync(py)) {
    console.log(`[check-brain-chain-doc] ${DISPATCH} が無い(対象外) (skip)`);
    process.exit(0);
  }
  const read = (p) => (existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : '');
  const r = judge({ pySrc: read(DISPATCH), howtoSrc: read(HOWTO), claudeSrc: existsSync(join(root, 'CLAUDE.md')) ? read('CLAUDE.md') : undefined });
  if (r.status === 'unmeasured') {
    console.error(`[check-brain-chain-doc] ★測れませんでした: ${r.problems.join(' / ')}`);
    process.exit(2);
  }
  if (r.status === 'fail') {
    console.error('[check-brain-chain-doc] 🔴 頭脳の順番の書き写しがずれています:');
    for (const p of r.problems) console.error(`  - ${p}`);
    console.error(`  → 直し方: 順番は ${DISPATCH} の AUTO_CHAIN だけを直し、${HOWTO} のマーカー内の1行をそれに合わせる。核には順番を書かない。`);
    process.exit(1);
  }
  console.log(`[check-brain-chain-doc] OK: AUTO_CHAIN ${r.chain.length} 個と手順書の並びが一致・核に順番の書き写し無し`);
}
