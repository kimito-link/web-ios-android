/**
 * 追加のAPI料金を発生させない文章処理。free-resources と route-task --free-only の共用部。
 * Ollama は実体のある端末モデルだけ。外部は公開用と明示した場合に限り、毎回公式の価格を読む。
 * 既存 probe-free-models.py の合格順は参考値。接続先・料金・鍵の選択を順位ファイルに委ねない。
 */
import { classifyHttp } from './brain-status-core.mjs';
import { chatCompletionsUrl } from './openai-choice.mjs';

const LOCAL = 'http://127.0.0.1:11434/api';
const BASE = Object.freeze({
  kilofree: 'https://ai-gateway.kilo.ai/api/v1',
  openrouter: 'https://openrouter.ai/api/v1'
});
const idOK = id => typeof id === 'string' && /^[a-zA-Z0-9_~][a-zA-Z0-9._~:/-]{0,149}$/.test(id);
const week = 7 * 86400000;

export function recentScores(data, now = Date.now()) {
  const age = now - Date.parse(data?.at);
  if (!(age >= 0 && age < week) || !Array.isArray(data.models)) return [];
  return data.models.filter(m => m?.ok === true && idOK(m.model) &&
    /^(?:opencode\/.+-free|kilofree\/.+|openrouter\/.+:free)$/.test(m.model))
    .map(({ model, secs }) => ({ model, secs: Number.isFinite(secs) && secs > 0 ? secs : null }));
}

function zero(value) {
  return value === 0 || (typeof value === 'string' && /^0(?:\.0+)?$/.test(value));
}

export function zeroPrice(provider, model) {
  const p = model?.pricing;
  if (!Object.hasOwn(BASE, provider) || !idOK(model?.id) || !zero(p?.prompt) ||
      !zero(p?.completion) || !Object.values(p).every(zero)) return false;
  if (provider === 'openrouter' && !model.id.endsWith(':free')) return false;
  const { input_modalities: input, output_modalities: output } = model.architecture || {};
  return Array.isArray(input) && input.includes('text') && Array.isArray(output) && output.includes('text');
}

// リダイレクトは鍵・本文とも渡さない。エラー本文、例外文字列、モデルの推論過程は記録しない。
async function request(fetchImpl, url, { body, key, timeout = 8000 } = {}) {
  const headers = { Accept: 'application/json' };
  if (key) headers.Authorization = 'Bearer ' + key;
  if (body) headers['Content-Type'] = 'application/json';
  try {
    const response = await fetchImpl(url, {
      method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout), redirect: 'error', credentials: 'omit'
    });
    const data = response.ok ? await response.json() : null;
    // 一部の互換APIは HTTP 200 の本文で上限を返す。打ち切り回答と同じ扱いで再送しない。
    if (!response.ok || data?.error) {
      const code = Number(data?.error?.code);
      const status = !response.ok ? response.status : Number.isInteger(code) && code >= 400 && code < 600 ? code : 500;
      const bodyText = response.ok ? data.error?.message : await response.text();
      const after = response.headers?.get('retry-after');
      const retry = /^\d+$/.test(after) ? Number(after) : Math.ceil((Date.parse(after) - Date.now()) / 1000);
      return { error: classifyHttp({ status, bodyText }),
        status, retrySeconds: Number.isFinite(retry) && retry > 0 ? retry : null };
    }
    return { data };
  } catch (error) {
    return { error: error?.name === 'TimeoutError' ? 'timeout' : 'unreachable' };
  }
}

function onDisk(m) {
  return m && !m.remote_model && !m.remote_host && m.details?.format === 'gguf';
}

export async function localModels(fetchImpl = fetch) {
  const { data, error } = await request(fetchImpl, LOCAL + '/tags', { timeout: 1500 });
  if (!Array.isArray(data?.models)) return { models: [], error: error || 'invalid-list' };
  const models = data.models.filter(m => onDisk(m) && idOK(m.name) && !/cloud/i.test(m.name) &&
    Number.isFinite(m.size) && m.size > 0 && /^[a-f0-9]{64}$/.test(m.digest))
    .map(m => ({ provider: 'ollama', id: m.name, bytes: m.size }));
  // 標準の会話モデルを先にし、同じ重みでは通常コンテキストを優先。
  return { models: models.sort((a, b) => a.id.length - b.id.length) };
}

export async function capabilities(id, fetchImpl = fetch) {
  const { data } = await request(fetchImpl, LOCAL + '/show', { body: { model: id }, timeout: 4000 });
  return onDisk(data) && Array.isArray(data.capabilities) ? data.capabilities : [];
}

export async function publicModels(provider, scores, fetchImpl = fetch) {
  if (!Object.hasOwn(BASE, provider)) return { models: [], error: 'unknown-provider' };
  const res = await request(fetchImpl, BASE[provider] + '/models');
  if (res.error) return { models: [], ...res };
  if (!Array.isArray(res.data?.data)) return { models: [], error: 'invalid-list' };
  const order = new Map(scores.map(({ model }, i) => [model, i]));
  const rank = id => order.get(provider + '/' + id) ?? Infinity;
  const models = res.data.data.filter(m => zeroPrice(provider, m))
    .map(m => ({ provider, id: m.id, tested: order.has(provider + '/' + m.id) }))
    .sort((a, b) => rank(a.id) - rank(b.id));
  return { models };
}

// 補助的な遮断。公開可否は呼び出し元が判断する。既定では外部に一切送らない。
export function sensitive(text, env) {
  if (/-----BEGIN .*PRIVATE KEY|\bBearer\s+\S+|\b(?:sk-|gh[pousr]_|github_pat_|AIza|AKIA|xox[baprs]-|gsk_|hf_)[\w-]{8,}|(?:api[_-]?key|token|passw(?:or)?d|secret|authorization|cookie)\s*["']?\s*[:=]|[\w.+-]+@[\w.-]+\.\w+|(?:\+81|0)\d{1,4}[- ]?\d{1,4}[- ]?\d{4}|[a-z]:[\\/]users[\\/]|\/(?:home|Users)\//i.test(text)) return true;
  return Object.entries(env).some(([k, v]) => /KEY|TOKEN|SECRET|PASSW|CREDENTIAL/i.test(k) &&
    typeof v === 'string' && v.length >= 8 && text.includes(v));
}

async function complete({ provider, id }, prompt, { fetchImpl, env, image }) {
  const local = provider === 'ollama';
  const message = { role: 'user', content: prompt };
  if (local) {
    const caps = await capabilities(id, fetchImpl);
    if (!caps.includes('completion') || (image && !caps.includes('vision'))) return { error: 'unsupported' };
    if (image) message.images = [image];
  }
  const body = { model: id, messages: [message], stream: false };
  if (local) Object.assign(body, { think: false, options: { num_ctx: 8192, temperature: 0, num_predict: 1536 } });
  else body.max_tokens = 1536;
  if (provider === 'openrouter') body.provider = { max_price: { prompt: 0, completion: 0, request: 0 } };
  const result = await request(fetchImpl, local ? LOCAL + '/chat' : chatCompletionsUrl(BASE[provider]), {
    body, key: provider === 'openrouter' ? env.OPENROUTER_API_KEY : undefined, timeout: local ? 180000 : 45000
  });
  if (result.error) return result;
  const answer = local ? result.data : result.data?.choices?.[0];
  const content = answer?.message?.content;
  const stopped = local ? answer?.done === true && answer?.done_reason === 'stop' : answer?.finish_reason === 'stop';
  if (!stopped || typeof content !== 'string' || !content.trim()) return { error: 'incomplete' };
  return { text: content.trim() };
}

/** 外部に渡せるのは公開テキストのみ。各社の上限で別モデルを連打しない。 */
export async function generate(prompt, {
  allowPublic = false, fast = false, image, env = process.env, fetchImpl = fetch, scores = [],
  only, blocked = [], balances = [], validate = () => true
} = {}) {
  const attempts = [];
  if (typeof prompt !== 'string' || !prompt.trim() || Buffer.byteLength(prompt) > 16000)
    return { attempts, error: 'invalid-input' };
  if (allowPublic && (image || sensitive(prompt, env))) return { attempts, error: 'private-input' };
  const remote = allowPublic ? ['kilofree', 'openrouter'] : [];
  const urgent = balances.filter(b => b.state === 'expiring').map(b => b.provider);
  remote.sort((a, b) => Number(urgent.includes(b)) - Number(urgent.includes(a)));
  const providers = fast ? [...remote, 'ollama'] : ['ollama', ...remote];
  for (const provider of providers) {
    if (only && provider !== only) continue;
    if (blocked.includes(provider)) { attempts.push({ provider, error: 'blocked' }); continue; }
    if (provider === 'openrouter' && !env.OPENROUTER_API_KEY?.trim()) {
      attempts.push({ provider, error: 'no-key' }); continue;
    }
    const started = Date.now();
    const list = provider === 'ollama' ? await localModels(fetchImpl) : await publicModels(provider, scores, fetchImpl);
    if (!list.models.length) {
      attempts.push({ provider, ms: Date.now() - started, error: list.error || 'no-model',
        status: list.status, retrySeconds: list.retrySeconds });
      continue;
    }
    let sent = 0;
    for (const model of list.models) {
      const start = Date.now();
      const { text, ...failure } = await complete(model, prompt, { fetchImpl, env, image });
      if (failure.error !== 'unsupported') sent++;
      const attempt = { provider, model: model.id, ms: Date.now() - start };
      if (text && validate(text)) return { text, attempts: [...attempts, { ...attempt, ok: true }] };
      attempts.push({ ...attempt, ...failure, error: failure.error || 'invalid-answer' });
      if (sent >= 3 || (failure.error !== 'unsupported' && failure.error !== 'incomplete' && failure.status !== 404)) break;
    }
  }
  return { attempts, error: 'no-answer' };
}
