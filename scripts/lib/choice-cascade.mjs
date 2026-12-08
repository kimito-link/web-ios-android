/**
 * choice-cascade.mjs — 「選択肢から1つ選ぶ」判定を、無料の順に試す（開発側専用）。
 *
 *   1. jeff       … ローカルの Jeff（JEFF_ENDPOINT、ループバックだけ）
 *   2. local-llm  … 手元の OpenAI 互換（Ollama / LM Studio など。LOCAL_LLM_ENDPOINT / LOCAL_LLM_MODEL、ループバックだけ）
 *   3. free-api   … 無料枠の API（FREE_API_ENDPOINT / FREE_API_MODEL / FREE_API_KEY_ENV）
 *   どれも答えなければ ok:false。呼び出し側は今までのキーワード判定（keyword）に戻す。
 *
 * 有料のエージェント（Muse / Codex / 別のエージェント）はここでは呼ばない。
 * 使い方の正本: _docs/SCRIPT-REGISTRY-LOOP.md
 */
import { askJeffChoice, readJeffConfig } from './jeff-judge.mjs';
import { OPENAI_TIERS, askOpenAiChoice, readOpenAiChoiceConfig } from './openai-choice.mjs';

export const DECIDED_BY = Object.freeze({
  JEFF: 'jeff',
  LOCAL_LLM: 'local-llm',
  FREE_API: 'free-api',
  KEYWORD: 'keyword'
});

/**
 * @param {{ state: string|object, questionKey: string, instructions: string, options: Record<string,string|null>,
 *           env?: Record<string,string|undefined>, fetchImpl?: typeof fetch }} p
 * @returns {Promise<{ ok: boolean, decidedBy: string, choice?: string, confidence?: number|null, attempts: Array<{tier:string, reason:string}> }>}
 */
export async function askChoiceCascade({ state, questionKey, instructions, options, env = process.env, fetchImpl = globalThis.fetch }) {
  const attempts = [];

  const jeffConfig = readJeffConfig(env);
  if (jeffConfig.enabled) {
    const jeff = await askJeffChoice({ config: jeffConfig, state, questionKey, instructions, options, fetchImpl });
    if (jeff.ok) {
      return { ok: true, decidedBy: DECIDED_BY.JEFF, choice: jeff.choice, confidence: jeff.confidence, attempts };
    }
    attempts.push({ tier: DECIDED_BY.JEFF, reason: jeff.reason });
  } else {
    attempts.push({ tier: DECIDED_BY.JEFF, reason: jeffConfig.reason });
  }

  for (const tier of [OPENAI_TIERS.LOCAL_LLM, OPENAI_TIERS.FREE_API]) {
    const config = readOpenAiChoiceConfig(tier, env);
    if (!config.enabled) {
      attempts.push({ tier, reason: config.reason });
      continue;
    }
    const r = await askOpenAiChoice({ config, state, instructions, options, fetchImpl });
    if (r.ok) return { ok: true, decidedBy: tier, choice: r.choice, confidence: null, attempts };
    attempts.push({ tier, reason: r.reason });
  }

  return { ok: false, decidedBy: DECIDED_BY.KEYWORD, attempts };
}
