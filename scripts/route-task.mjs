#!/usr/bin/env node
/**
 * route-task.mjs — 作業を「誰がやるか」に振り分ける、開発側専用の小さな入口。
 *
 * 頼む順番（安い順）:
 *   1. existing-script … レジストリの既存スクリプトを実行する（AI なし）
 *   2. free-local      … 手元の無料モデル。判定は Jeff、文章・コードは Ollama / LM Studio などの OpenAI 互換
 *   3. free-api        … 無料枠の API（環境変数で設定。キーは環境変数からだけ読む）
 *   4. 有料のエージェント … muse（小さくてはっきりしたコーディング）→ codex → other-agent（大きな設計・難しいバグ）
 *
 * 判定する側の順番（安い順）: jeff → local-llm → free-api → keyword（キーワード規則）
 *   設定が無い段・届かない段・確信が低い段は飛ばして、次の段へ。どれも無ければキーワード規則。
 * 出力の decided_by に、どの段が決めたかを出す（jeff / local-llm / free-api / keyword）。
 *
 * 何もしないこと: 作業を実際に渡さない（どこにも送らない）。dispatch.py の代わりにはならない。
 * 製品・拡張・ストア提出物には入れない。
 * 使い方の正本: _docs/SCRIPT-REGISTRY-LOOP.md
 *
 *   node scripts/route-task.mjs "トップの文言をちょっと直して"
 *   node scripts/route-task.mjs --json "決済全体の大きな設計をして"
 *   node scripts/route-task.mjs --selftest
 *   node scripts/route-task.mjs --free-only "作業"  # 表照合と手元の在庫だけ。外部の判定役にも送らない
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseRegistryText } from './lib/script-registry-core.mjs';
import { ESCALATION_ORDER, ROUTE, chooseAssignee, routeByRules, routeState } from './lib/task-route-core.mjs';
import { askChoiceCascade } from './lib/choice-cascade.mjs';
import { localModels, capabilities } from './lib/free-models.mjs';
import { OPENAI_TIERS, readOpenAiChoiceConfig } from './lib/openai-choice.mjs';

export const ROUTE_OPTIONS = Object.freeze({
  'existing-script': 'An existing script in the registry already does this task; just run it. No AI needed.',
  'free-local': 'No existing script. A free local model on this machine (Ollama / LM Studio) can write the text or small code. Use it before any paid agent.',
  'free-api': 'No existing script and no local model. A free-tier API can do it. Use it before any paid agent.',
  muse: 'Paid agent. Small, well-defined coding task. Use only if no free option is available.',
  codex: 'Paid agent. Coding task of medium size. Use only if no free option is available.',
  'other-agent': 'Paid agent. Large design work, or a hard bug whose cause is unknown.'
});

export const ROUTE_QUESTION_INSTRUCTIONS =
  'Who should take the task described in the state? Pick one option, preferring the cheapest: ' +
  'existing-script, then free-local, then free-api, then paid agents (muse, codex, other-agent).';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REGISTRY = join(HERE, 'registry.json');

const NEXT = Object.freeze({
  [ROUTE.EXISTING]: '表示された既存スクリプトを実行してください（承認が要るものは承認まで実行しない）。',
  [ROUTE.FREE_LOCAL]: '手元の無料ローカルモデル（Ollama / LM Studio など）に頼んでください。足りなければ無料枠の API → Muse → Codex → 別のエージェントの順で上げてください。',
  [ROUTE.FREE_API]: '無料枠の API に頼んでください。足りなければ Muse → Codex → 別のエージェントの順で上げてください。',
  [ROUTE.MUSE]: 'Muse に、この小さい作業を頼んでください。',
  [ROUTE.CODEX]: 'Codex に、この作業を頼んでください。定型になるなら、書いたスクリプトを registry.json に足してください。',
  [ROUTE.OTHER]: '大きな設計・難しいバグとして、別のエージェントで進めてください。'
});

function freeAvailability(env) {
  return {
    localLlm: readOpenAiChoiceConfig(OPENAI_TIERS.LOCAL_LLM, env).enabled,
    freeApi: readOpenAiChoiceConfig(OPENAI_TIERS.FREE_API, env).enabled
  };
}

/** 判定役に渡す選択肢。設定されていない無料の段は外す。 */
export function routeOptionsFor(available) {
  const options = {};
  for (const key of ESCALATION_ORDER) {
    if (key === ROUTE.FREE_LOCAL && !available.localLlm) continue;
    if (key === ROUTE.FREE_API && !available.freeApi) continue;
    options[key] = ROUTE_OPTIONS[key];
  }
  return options;
}

/**
 * @returns {Promise<{ route: string, reason: string, decidedBy: 'jeff'|'local-llm'|'free-api'|'keyword', attempts: object[], lookup: object | null }>}
 */
export async function decideRoute(registry, task, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const rules = routeByRules(registry, task);
  const available = freeAvailability(env);

  // 1. 既存スクリプトがあれば AI に聞かない
  if (rules.route === ROUTE.EXISTING) {
    return {
      route: ROUTE.EXISTING,
      reason: rules.reason,
      decidedBy: 'keyword',
      attempts: [{ tier: 'existing-script', reason: 'registry-hit' }],
      lookup: rules.lookup
    };
  }

  const keywordAssignee = chooseAssignee(rules, available);
  const base = {
    route: keywordAssignee.route,
    reason: keywordAssignee.reason,
    decidedBy: 'keyword',
    paidWouldBe: keywordAssignee.paidWouldBe,
    lookup: rules.lookup
  };

  if (!String(task ?? '').trim()) return { ...base, attempts: [] };

  const judged = await askChoiceCascade({
    state: routeState(task, rules),
    questionKey: 'route',
    instructions: ROUTE_QUESTION_INSTRUCTIONS,
    options: routeOptionsFor(available),
    env,
    fetchImpl
  });
  if (!judged.ok) return { ...base, attempts: judged.attempts };

  // 判定役が existing-script を選んでも、レジストリは当たっていない（ここで既存ならもう返している）
  if (judged.choice === ROUTE.EXISTING) {
    return {
      ...base,
      attempts: [...judged.attempts, { tier: judged.decidedBy, reason: 'picked-existing-but-registry-no-match' }]
    };
  }
  return {
    route: judged.choice,
    reason: `${judged.decidedBy} が「${judged.choice}」を選びました`,
    decidedBy: judged.decidedBy,
    paidWouldBe: keywordAssignee.paidWouldBe,
    attempts: judged.attempts,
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
  if (d.paidWouldBe) payload.paid_would_be = d.paidWouldBe;
  if (d.attempts && d.attempts.length) payload.judge_attempts = d.attempts;
  payload.escalation_order = [...ESCALATION_ORDER];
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
  console.log(`頼む順番: ${ESCALATION_ORDER.join(' → ')}（有料は最後）`);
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

export async function freeRoute(registry, task, fetchImpl = fetch) {
  const rules = routeByRules(registry, task);
  const order = [ROUTE.EXISTING, ROUTE.FREE_LOCAL];
  if (rules.route === ROUTE.EXISTING) {
    const payload = toPayload({ ...rules, decidedBy: 'keyword' });
    const name = rules.lookup.matches.length === 1 ? rules.lookup.matches[0].name : null;
    const next = name === 'free-resources'
      ? 'まず端末で在庫を確認。画像は --ocr FILE、論文は外部送信許可済みの検索語だけ --papers --public。'
      : name === 'free-transcribe' ? '端末内の音声・動画ファイルを引数に指定。重みの新規取得はしない。'
      : '候補の入力、送信先、費用、承認条件を確認。追加料金なしで許可された処理だけ実行する。';
    return { ...payload, reason: '既存の候補 ' + rules.lookup.matches.map(m => m.name).join(' / '),
      next, escalation_order: order };
  }
  const { models } = await localModels(fetchImpl);
  for (const { id } of models) {
    if ((await capabilities(id, fetchImpl)).includes('completion')) {
      return { route: ROUTE.FREE_LOCAL, decided_by: 'inventory', model: id, escalation_order: order,
        next: '文章・コード案は node scripts/free-resources.mjs --run の標準入力へ。結果は検証する。' };
    }
  }
  return { route: 'unavailable', decided_by: 'inventory', escalation_order: order,
    next: '端末のモデルを確認できません。公開許可済みの文章だけは free-resources.mjs --refresh で無料APIを調べられます。' };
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
  if (argv.includes('--free-only')) {
    const result = await freeRoute(loaded.registry, task);
    if (jsonMode) console.log(JSON.stringify(result, null, 2));
    else {
      console.log('route:', result.route, result.model || '');
      for (const m of result.registry_lookup?.matches || []) console.log(m.command, m.requiresApproval ? '[承認が必要]' : '');
      console.log(result.next);
    }
    if (result.route === 'unavailable') process.exitCode = 2;
    return;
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
