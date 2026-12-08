/**
 * openai-choice.mjs — OpenAI 互換の chat completions に「決まった選択肢から1つ選ぶ」判定だけを頼む、開発側専用の部品。
 *
 * 使う段（どちらも任意。設定が無ければ使わない）:
 *   local-llm … 手元の Ollama / LM Studio など。ループバック（localhost / 127.x / ::1）だけ。
 *               LOCAL_LLM_ENDPOINT（例 http://127.0.0.1:11434 または http://127.0.0.1:1234/v1）、LOCAL_LLM_MODEL
 *   free-api  … 無料枠の API。ループバック以外でもよい。
 *               FREE_API_ENDPOINT、FREE_API_MODEL、FREE_API_KEY_ENV（キーを入れた環境変数の「名前」。キーそのものは書かない）
 *
 * 呼び方（OpenAI 互換）:
 *   POST {endpoint}/v1/chat/completions
 *     { "model": "...", "temperature": 0, "messages": [ {role:"system", content:"...JSON だけで答えよ..."}, {role:"user", content:"..."} ] }
 *   → { "choices": [ { "message": { "content": "{\"choice\":\"<選択肢>\"}" } } ] }
 *
 * 失敗（未設定・ループバックでない・キーが無い・届かない・時間切れ・選択肢に無い答え）は { ok:false, reason } で返し、投げない。
 * キーの値は結果にもログにも出さない。製品・拡張・ストア提出物には入れない。
 */

export const OPENAI_TIERS = Object.freeze({
  LOCAL_LLM: 'local-llm',
  FREE_API: 'free-api'
});

export const DEFAULT_OPENAI_TIMEOUT_MS = 15000;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function positiveNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function isLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return LOOPBACK_HOSTS.has(host) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/** endpoint を chat completions の URL にする。/v1 や /v1/chat/completions まで書かれていても二重にしない。 */
export function chatCompletionsUrl(endpoint) {
  const u = new URL(endpoint);
  let path = u.pathname.replace(/\/+$/, '');
  if (path.endsWith('/chat/completions')) return `${u.origin}${path}`;
  if (path.endsWith('/v1')) return `${u.origin}${path}/chat/completions`;
  return `${u.origin}${path}/v1/chat/completions`;
}

/**
 * @param {'local-llm'|'free-api'} tier
 * @param {Record<string, string | undefined>} env
 */
export function readOpenAiChoiceConfig(tier, env = process.env) {
  const prefix = tier === OPENAI_TIERS.LOCAL_LLM ? 'LOCAL_LLM' : 'FREE_API';
  const timeoutMs = positiveNumber(env[`${prefix}_TIMEOUT_MS`], DEFAULT_OPENAI_TIMEOUT_MS);
  const endpoint = String(env[`${prefix}_ENDPOINT`] ?? '').trim();
  const model = String(env[`${prefix}_MODEL`] ?? '').trim();
  const base = { tier, enabled: false, timeoutMs, model };
  if (!endpoint) return { ...base, reason: 'unset' };
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return { ...base, reason: 'invalid-url' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ...base, reason: 'invalid-url' };
  if (tier === OPENAI_TIERS.LOCAL_LLM && !isLoopbackHost(url.hostname)) return { ...base, reason: 'not-local' };
  if (!model) return { ...base, reason: 'no-model' };

  let apiKey = '';
  if (tier === OPENAI_TIERS.FREE_API) {
    const keyName = String(env.FREE_API_KEY_ENV ?? '').trim();
    if (keyName) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(keyName)) return { ...base, reason: 'bad-key-name' };
      apiKey = String(env[keyName] ?? '').trim();
      if (!apiKey) return { ...base, reason: 'key-missing' };
    }
  }
  return { ...base, enabled: true, reason: 'ok', url: chatCompletionsUrl(endpoint), apiKey };
}

export function buildChoiceMessages({ state, instructions, options }) {
  const keys = Object.keys(options);
  const system =
    'You are a router that only picks one option. Do not explain and do not write code. ' +
    'Answer with JSON only, exactly in this form: {"choice":"<one option key>"}. ' +
    `The option key must be one of: ${keys.join(', ')}. ` +
    'The task may be written in Japanese.';
  const optionLines = keys.map((k) => `- ${k}: ${options[k] ?? ''}`).join('\n');
  const stateText = typeof state === 'string' ? state : JSON.stringify(state);
  const user = `${instructions}\n\nOptions:\n${optionLines}\n\nTask:\n${stateText}`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: user }
  ];
}

/** 応答の文章から選択肢キーを読む。JSON の {"choice":...}、コードフェンス付き、キーだけの返事を受ける。 */
export function readChoiceFromText(text, optionKeys) {
  if (typeof text !== 'string') return null;
  const cleaned = text.replace(/```(?:json)?/gi, '').trim();
  const tryKey = (k) => (typeof k === 'string' && optionKeys.includes(k.trim()) ? k.trim() : null);
  try {
    const obj = JSON.parse(cleaned);
    const hit = tryKey(obj && obj.choice);
    if (hit) return hit;
  } catch {
    // JSON でなければ下で探す
  }
  const m = cleaned.match(/\{[\s\S]*?\}/);
  if (m) {
    try {
      const hit = tryKey(JSON.parse(m[0]).choice);
      if (hit) return hit;
    } catch {
      // 無視
    }
  }
  const bare = cleaned.replace(/^["'`]|["'`]$/g, '').trim();
  return tryKey(bare);
}

async function fetchWithTimeout(fetchImpl, url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal, redirect: 'error' });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @returns {Promise<{ ok: true, choice: string } | { ok: false, reason: string }>}
 */
export async function askOpenAiChoice({ config, state, instructions, options, fetchImpl = globalThis.fetch }) {
  if (!config || !config.enabled) return { ok: false, reason: config?.reason || 'unset' };
  const headers = { 'Content-Type': 'application/json' };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
  const body = {
    model: config.model,
    temperature: 0,
    messages: buildChoiceMessages({ state, instructions, options })
  };
  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      config.url,
      { method: 'POST', headers, body: JSON.stringify(body) },
      config.timeoutMs
    );
    if (!res.ok) return { ok: false, reason: `http-${res.status}` };
    const json = await res.json().catch(() => null);
    const content = json?.choices?.[0]?.message?.content;
    const text = typeof content === 'string'
      ? content
      : Array.isArray(content) ? content.map((c) => (typeof c === 'string' ? c : c?.text || '')).join('') : null;
    const choice = readChoiceFromText(text, Object.keys(options));
    if (!choice) return { ok: false, reason: 'bad-response' };
    return { ok: true, choice };
  } catch (e) {
    return { ok: false, reason: e && e.name === 'AbortError' ? 'timeout' : 'unreachable' };
  }
}
