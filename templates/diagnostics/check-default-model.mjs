#!/usr/bin/env node
// check-default-model.mjs — 既定のモデルが、本人の決定（decisions.json の opus-default-fable-plan）と同じ値で入るかを見る。
//
// なぜ要るか（2026-12-05 監査）:
//   「既定は claude-opus-5-5、深い設計のときだけ同じ会話で Fable に切り替えて戻す」（2026-11-11 りんく「全体採用に」）は
//   台帳で unenforced（機械で止められない）だった。会話のモデルを hook で切り替えることはできないが、
//   「起動時の既定がその値になる設定が入っているか」は事実で確かめられる。設定がずれると、全セッションが黙って別のモデルで始まる。
// 見るもの（キットのルート。kitRoot で呼ぶ）:
//   1. decisions.json の opus-default-fable-plan の rule に書かれたモデル名（claude-…）＝正本
//   2. .claude/settings.json の model がそれと同じ
//   3. templates/hooks-relay/install.mjs の MODEL_DEFAULT がそれと同じ（PC の ~/.claude/settings.json に入る値）
//   4. templates/cloud-env/setup.sh が hooks-relay/install.mjs を呼び、別のモデル（--model・ANTHROPIC_MODEL・"model":）を入れていない
// 判定しないこと: 会話の途中で人や AI が /model で切り替えたか・いつ Fable に切り替えるべきか（意味判断）。
//   クラウドは install.mjs が model を入れない（画面で選ぶ）ので、クラウドのセッションのモデルそのものは見ない。
// 使い方:
//   node templates/diagnostics/check-default-model.mjs [キットのルート]   (既定: cwd)
//   node templates/diagnostics/check-default-model.mjs --selftest
// 終了コード: 0 = 揃っている／対象外（decisions.json に決定が無い） / 1 = ずれている / 2 = 測れない（正本のモデル名が読めない）

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DECISION_ID = 'opus-default-fable-plan';
const MODEL_RE = /claude-[a-z]+-\d+(?:-\d+)*/;

/** 決定の rule から正本のモデル名を取る。無ければ null。 */
export function canonicalModel(ledger) {
  const e = (ledger?.decisions || []).find((d) => d && d.id === DECISION_ID);
  if (!e) return undefined;
  const m = MODEL_RE.exec(String(e.rule || ''));
  return m ? m[0] : null;
}

/**
 * 純関数。files は キットのルートからの相対パス → 中身（無いファイルは undefined）。
 * @returns {{status:'ok'|'fail'|'skip'|'inconclusive', problems:string[], model?:string}}
 */
export function judge(files) {
  let ledger;
  try { ledger = JSON.parse(files['decisions.json'] ?? 'null'); } catch { return { status: 'inconclusive', problems: ['decisions.json が JSON として読めない'] }; }
  if (!ledger) return { status: 'skip', problems: ['decisions.json が無い（対象外）'] };
  const model = canonicalModel(ledger);
  if (model === undefined) return { status: 'skip', problems: [`decisions.json に ${DECISION_ID} が無い（対象外）`] };
  if (!model) return { status: 'inconclusive', problems: [`${DECISION_ID} の rule にモデル名（claude-…）が無い`] };
  const problems = [];
  const settingsText = files['.claude/settings.json'];
  if (settingsText === undefined) problems.push('.claude/settings.json が無い');
  else {
    let got;
    try { got = JSON.parse(settingsText).model; } catch { got = '(JSON として読めない)'; }
    if (got !== model) problems.push(`.claude/settings.json の model が ${JSON.stringify(got)}（決定は ${model}）`);
  }
  const install = files['templates/hooks-relay/install.mjs'];
  if (install === undefined) problems.push('templates/hooks-relay/install.mjs が無い');
  else {
    const m = /export const MODEL_DEFAULT\s*=\s*['"]([^'"]+)['"]/.exec(install);
    if (!m) problems.push('templates/hooks-relay/install.mjs に MODEL_DEFAULT が無い（PC に既定のモデルが入らない）');
    else if (m[1] !== model) problems.push(`templates/hooks-relay/install.mjs の MODEL_DEFAULT が ${m[1]}（決定は ${model}）`);
  }
  const setup = files['templates/cloud-env/setup.sh'];
  if (setup !== undefined) {
    if (!setup.includes('hooks-relay/install.mjs')) problems.push('templates/cloud-env/setup.sh が hooks-relay/install.mjs を呼んでいない（PC と同じ入口でない）');
    const other = [...setup.matchAll(/(?:--model[\s=]+|ANTHROPIC_MODEL=|"model"\s*:\s*)["']?([A-Za-z0-9._-]+)/g)].map((x) => x[1]).filter((x) => x !== model);
    if (other.length) problems.push(`templates/cloud-env/setup.sh が別のモデルを入れている: ${other.join(', ')}`);
  }
  return { status: problems.length ? 'fail' : 'ok', problems, model };
}

function readFiles(root) {
  const out = {};
  for (const p of ['decisions.json', '.claude/settings.json', 'templates/hooks-relay/install.mjs', 'templates/cloud-env/setup.sh']) {
    const f = join(root, p);
    if (existsSync(f)) out[p] = readFileSync(f, 'utf8');
  }
  return out;
}

function selftest() {
  const ledger = JSON.stringify({ decisions: [{ id: DECISION_ID, rule: '既定のモデルは claude-opus-5-5。深い設計のときだけ Fable' }] });
  const good = {
    'decisions.json': ledger,
    '.claude/settings.json': '{"model":"claude-opus-5-5"}',
    'templates/hooks-relay/install.mjs': "export const MODEL_DEFAULT = 'claude-opus-5-5';",
    'templates/cloud-env/setup.sh': 'node "$D/templates/hooks-relay/install.mjs"',
  };
  const cases = [
    ['揃っていれば ok', judge(good).status === 'ok'],
    ['正本のモデル名を決定から取る', judge(good).model === 'claude-opus-5-5'],
    ['★settings.json が別のモデルなら fail(毒)', judge({ ...good, '.claude/settings.json': '{"model":"claude-fable-5-2"}' }).status === 'fail'],
    ['★settings.json に model が無ければ fail(毒)', judge({ ...good, '.claude/settings.json': '{}' }).status === 'fail'],
    ['★install.mjs に MODEL_DEFAULT が無ければ fail(毒)', judge({ ...good, 'templates/hooks-relay/install.mjs': '' }).status === 'fail'],
    ['★install.mjs が別のモデルなら fail(毒)', judge({ ...good, 'templates/hooks-relay/install.mjs': "export const MODEL_DEFAULT = 'claude-sonnet-5';" }).status === 'fail'],
    ['★setup.sh が別のモデルを入れたら fail(毒)', judge({ ...good, 'templates/cloud-env/setup.sh': good['templates/cloud-env/setup.sh'] + '\nexport ANTHROPIC_MODEL=claude-sonnet-5' }).status === 'fail'],
    ['★setup.sh が入口を呼ばなければ fail(毒)', judge({ ...good, 'templates/cloud-env/setup.sh': 'echo hi' }).status === 'fail'],
    ['決定が無いリポは skip', judge({ 'decisions.json': '{"decisions":[]}' }).status === 'skip'],
    ['台帳が無いリポは skip', judge({}).status === 'skip'],
    ['★決定にモデル名が無ければ測れない', judge({ 'decisions.json': JSON.stringify({ decisions: [{ id: DECISION_ID, rule: 'Opus' }] }) }).status === 'inconclusive'],
  ];
  let bad = 0;
  for (const [name, pass] of cases) {
    console.log(`${pass ? 'OK ' : 'NG '} ${name}`);
    if (!pass) bad++;
  }
  console.log(bad ? `[check-default-model] ★selftest 失敗 ${bad}件` : `[check-default-model] selftest OK（${cases.length}件）`);
  process.exit(bad ? 1 : 0);
}

const isMain = Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  if (process.argv.includes('--selftest')) selftest();
  const arg = process.argv.slice(2).find((a) => !a.startsWith('--'));
  const r = judge(readFiles(resolve(arg || process.cwd())));
  if (r.status === 'skip') {
    console.log(`[check-default-model] SKIP: ${r.problems.join(' / ')} (skip)`);
    process.exit(0);
  }
  if (r.status === 'inconclusive') {
    console.error(`[check-default-model] ★測れませんでした: ${r.problems.join(' / ')}`);
    process.exit(2);
  }
  if (r.status === 'fail') {
    console.error(`[check-default-model] 🔴 既定のモデルが決定（${r.model}）とずれています:`);
    for (const p of r.problems) console.error(`  - ${p}`);
    console.error('  → 正本: decisions.json の opus-default-fable-plan。値を変えるなら台帳・.claude/settings.json・hooks-relay/install.mjs を一緒に直す');
    process.exit(1);
  }
  console.log(`[check-default-model] OK: 既定のモデル ${r.model} が .claude/settings.json・hooks-relay/install.mjs で揃い、cloud-env は同じ入口を呼ぶ`);
}
