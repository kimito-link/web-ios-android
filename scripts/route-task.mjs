#!/usr/bin/env node
/**
 * route-task.mjs — 作業を「誰がやるか」に振り分ける、開発側専用の小さな入口。
 *
 *   existing-script … レジストリの既存スクリプトを実行する
 *   muse            … 小さくて作業がはっきりしたコーディング → Muse
 *   codex           … それ以外のコーディング → Codex
 *   other-agent     … 大きな設計、原因のわからない難しいバグ → 別のエージェント
 *
 * 既定はキーワード規則（scripts/lib/task-route-core.mjs）。
 * 任意: JEFF_ENDPOINT にローカルの Jeff があれば、Jeff に4つのどれかを選ばせる。
 *       届かない・確信が低いときは黙ってキーワード規則に戻る。
 * 出力の decided_by に、どちらで決めたかを出す（jeff / keyword）。
 *
 * 何もしないこと: 作業を実際に渡さない（どこにも送らない）。dispatch.py の代わりにはならない。
 * 製品・拡張・ストア提出物には入れない。
 * 使い方の正本: _docs/SCRIPT-REGISTRY-LOOP.md
 *
 *   node scripts/route-task.mjs "トップの文言をちょっと直して"
 *   node scripts/route-task.mjs --json "決済全体の大きな設計をして"
 *   node scripts/route-task.mjs --selftest
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseRegistryText } from './lib/script-registry-core.mjs';
import { ROUTE, routeByRules, routeState } from './lib/task-route-core.mjs';
import {
  ROUTE_OPTIONS,
  ROUTE_QUESTION_INSTRUCTIONS,
  askJeffChoice,
  readJeffConfig
} from './lib/jeff-judge.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REGISTRY = join(HERE, 'registry.json');

const NEXT = Object.freeze({
  [ROUTE.EXISTING]: '表示された既存スクリプトを実行してください（承認が要るものは承認まで実行しない）。',
  [ROUTE.MUSE]: 'Muse に、この小さい作業を頼んでください。',
  [ROUTE.CODEX]: 'Codex に、この作業を頼んでください。定型になるなら、書いたスクリプトを registry.json に足してください。',
  [ROUTE.OTHER]: '大きな設計・難しいバグとして、別のエージェントで進めてください。'
});

/**
 * @returns {Promise<{ route: string, reason: string, decidedBy: 'jeff' | 'keyword', jeff?: object, lookup: object | null }>}
 */
export async function decideRoute(registry, task, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const rules = routeByRules(registry, task);
  const base = { route: rules.route, reason: rules.reason, decidedBy: 'keyword', lookup: rules.lookup };
  const config = readJeffConfig(env);
  if (!config.enabled || !String(task ?? '').trim()) return base;
  const jeff = await askJeffChoice({
    config,
    state: routeState(task, rules),
    questionKey: 'route',
    instructions: ROUTE_QUESTION_INSTRUCTIONS,
    options: ROUTE_OPTIONS,
    fetchImpl
  });
  if (!jeff.ok) {
    return { ...base, jeff: { used: false, reason: jeff.reason } };
  }
  return {
    route: jeff.choice,
    reason: `Jeff が「${jeff.choice}」を選びました`,
    decidedBy: 'jeff',
    jeff: { used: true, choice: jeff.choice, confidence: jeff.confidence },
    lookup: rules.lookup
  };
}

function toPayload(d) {
  const payload = {
    decided_by: d.decidedBy,
    route: d.route,
    reason: d.reason,
    next: NEXT[d.route]
  };
  if (d.lookup) {
    payload.registry_lookup = {
      status: d.lookup.status,
      matches: d.lookup.matches.map((e) => ({ name: e.name, command: e.command, requiresApproval: !!e.requiresApproval }))
    };
  }
  if (d.jeff) payload.jeff = d.jeff;
  return payload;
}

function printResult(d, jsonMode) {
  const payload = toPayload(d);
  if (jsonMode) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }
  console.log(`decided_by: ${payload.decided_by}`);
  console.log(`route: ${payload.route}`);
  console.log(payload.reason);
  if (payload.registry_lookup && d.route === ROUTE.EXISTING) {
    for (const m of payload.registry_lookup.matches) {
      console.log(`- ${m.name}: ${m.command}${m.requiresApproval ? '  [承認が必要]' : ''}`);
    }
  }
  console.log(`次: ${payload.next}`);
}

async function selftest() {
  const fails = [];
  const check = (name, ok) => { if (!ok) fails.push(name); };
  const registry = JSON.parse(readFileSync(DEFAULT_REGISTRY, 'utf8'));
  check('既存スクリプト', routeByRules(registry, '内部リンクを確認して').route === ROUTE.EXISTING);
  check('小さい作業は Muse', routeByRules(registry, 'トップの文言をちょっと直して').route === ROUTE.MUSE);
  check('大きな設計は別のエージェント', routeByRules(registry, '決済全体の大きな設計をして').route === ROUTE.OTHER);
  check('既定は Codex', routeByRules(registry, '新しい集計スクリプトを作って').route === ROUTE.CODEX);
  const noEnv = await decideRoute(registry, '新しい集計スクリプトを作って', { env: {}, fetchImpl: async () => { throw new Error('network'); } });
  check('JEFF_ENDPOINT なしは keyword', noEnv.decidedBy === 'keyword');
  if (fails.length) {
    console.error('[route-task] selftest 失敗:');
    for (const f of fails) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log('[route-task] selftest OK');
}

async function main(argv = process.argv.slice(2)) {
  if (argv.includes('--selftest')) return selftest();
  const jsonMode = argv.includes('--json');
  const at = argv.lastIndexOf('--registry');
  const registryPath = resolve(at >= 0 && argv[at + 1] ? argv[at + 1] : DEFAULT_REGISTRY);
  if (!existsSync(registryPath)) {
    console.error(`${registryPath} が見つかりません`);
    process.exit(1);
  }
  const loaded = parseRegistryText(readFileSync(registryPath, 'utf8'));
  if (!loaded.ok) {
    console.error(loaded.errors.join('\n'));
    process.exit(1);
  }
  const task = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--registry').join(' ').trim();
  if (!task) {
    console.error('使い方: node scripts/route-task.mjs "<作業の一言>" [--json]');
    process.exit(1);
  }
  const d = await decideRoute(loaded.registry, task);
  printResult(d, jsonMode);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((e) => {
    console.error(`route-task: ${e && e.message}`);
    process.exit(1);
  });
}
