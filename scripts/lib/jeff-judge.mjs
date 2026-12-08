/**
 * jeff-judge.mjs — ローカルの Jeff（無料・Jev 互換 API）に「決まった選択肢から1つ選ぶ」判定だけを頼む、開発側専用の部品。
 *
 * ■ 使う API（Jev 互換・jeff-serve の旧 API。新しい jeff-server も互換のため残している）
 *   POST {JEFF_ENDPOINT}/v1/systemone
 *     要求: { "model": "jeff-latest", "state": "...", "questions": { "<key>": { "type": "choice", "instructions": "...", "criteria": { "<option>": "<説明>" } } } }
 *     応答: { "model": "...", "answers": { "<key>": { "type": "choice", "choice": "<option>", "probabilities": {...}, "confidence": 0.0-1.0 } }, ... }
 *   GET  {JEFF_ENDPOINT}/health   → { "status": "ready" | "loading" | "degraded" | "broken", ... }
 *   出典: github.com/firelex/jeff（コード MIT）の clients/typescript/src/index.ts（v1.2）と contract/schemas/systemone_*.schema.json。
 *
 * ■ 決まり
 *   ・JEFF_ENDPOINT が無い・ループバック（localhost / 127.x / ::1）でない → Jeff を使わない（外部の有料 API には繋がない）。
 *   ・届かない・時間切れ・応答が壊れている・確信が低い → Jeff を使わない（呼び出し側が今までの判定に戻る）。例外は投げない。
 *   ・製品・拡張・ストア提出物には入れない。開発側の一次判定だけ。
 *   使い方の正本: _docs/SCRIPT-REGISTRY-LOOP.md
 */

export const NONE_KEY = 'none-of-these';
export const DEFAULT_MODEL = 'jeff-latest';
export const DEFAULT_PROBE_TIMEOUT_MS = 800;
export const DEFAULT_DECIDE_TIMEOUT_MS = 5000;
export const DEFAULT_MIN_CONFIDENCE = 0.5;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function positiveNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function unitNumber(value, fallback) {
  if (value == null || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : fallback;
}

/**
 * JEFF_ENDPOINT を読む。ループバック以外は受け付けない。
 * @param {Record<string, string | undefined>} env
 */
export function readJeffConfig(env = process.env) {
  const raw = String(env.JEFF_ENDPOINT ?? '').trim();
  const model = String(env.JEFF_MODEL ?? '').trim() || DEFAULT_MODEL;
  const probeTimeoutMs = positiveNumber(env.JEFF_PROBE_TIMEOUT_MS, DEFAULT_PROBE_TIMEOUT_MS);
  const decideTimeoutMs = positiveNumber(env.JEFF_TIMEOUT_MS, DEFAULT_DECIDE_TIMEOUT_MS);
  const minConfidence = unitNumber(env.JEFF_MIN_CONFIDENCE, DEFAULT_MIN_CONFIDENCE);
  if (!raw) return { enabled: false, reason: 'unset', model, probeTimeoutMs, decideTimeoutMs, minConfidence };
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { enabled: false, reason: 'invalid-url', model, probeTimeoutMs, decideTimeoutMs, minConfidence };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { enabled: false, reason: 'invalid-url', model, probeTimeoutMs, decideTimeoutMs, minConfidence };
  }
  const host = url.hostname.toLowerCase();
  const loopback = LOOPBACK_HOSTS.has(host) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
  if (!loopback) {
    return { enabled: false, reason: 'not-local', model, probeTimeoutMs, decideTimeoutMs, minConfidence };
  }
  // 利用者が /v1/systemone まで書いていても二重にしない
  const basePath = url.pathname.replace(/\/+$/, '').replace(/\/v1\/systemone$/, '');
  return {
    enabled: true,
    reason: 'ok',
    baseUrl: `${url.origin}${basePath}`,
    model,
    probeTimeoutMs,
    decideTimeoutMs,
    minConfidence
  };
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
 * 届くか、短時間で確かめる。ready / degraded なら使える。
 */
export async function probeJeff(config, fetchImpl = globalThis.fetch) {
  if (!config.enabled) return { reachable: false, reason: config.reason };
  try {
    const res = await fetchWithTimeout(fetchImpl, `${config.baseUrl}/health`, { method: 'GET' }, config.probeTimeoutMs);
    if (!res.ok) return { reachable: false, reason: `health-${res.status}` };
    const body = await res.json().catch(() => null);
    const status = body && typeof body.status === 'string' ? body.status : 'unknown';
    if (status === 'ready' || status === 'degraded') return { reachable: true, reason: status };
    return { reachable: false, reason: `health-${status}` };
  } catch (e) {
    return { reachable: false, reason: e && e.name === 'AbortError' ? 'health-timeout' : 'unreachable' };
  }
}

/**
 * choice 型の要求本文。変わらない部分（model・questions）を先に、変わる state を最後に置く（Jeff の推奨）。
 * @param {{ model: string, state: string, questionKey: string, instructions: string, options: Record<string, string | null> }} p
 */
export function buildChoiceRequest({ model, state, questionKey, instructions, options }) {
  return {
    model,
    questions: {
      [questionKey]: {
        type: 'choice',
        instructions,
        criteria: options
      }
    },
    state
  };
}

/**
 * 応答から選ばれた選択肢と確信を読む。選択肢に無いキー・壊れた応答は null。
 */
export function readChoiceAnswer(body, questionKey, optionKeys) {
  const a = body && typeof body === 'object' ? body.answers?.[questionKey] : null;
  if (!a || typeof a !== 'object') return null;
  if (typeof a.choice !== 'string' || !optionKeys.includes(a.choice)) return null;
  const probs = a.probabilities && typeof a.probabilities === 'object' ? a.probabilities : {};
  const p = typeof probs[a.choice] === 'number' ? probs[a.choice] : null;
  const confidence = typeof a.confidence === 'number' ? a.confidence : p;
  return { choice: a.choice, confidence, probability: p };
}

/**
 * Jeff に1問だけ聞く。失敗はすべて { ok: false, reason } で返す（投げない）。
 * @returns {Promise<{ ok: true, choice: string, confidence: number | null } | { ok: false, reason: string }>}
 */
export async function askJeffChoice({ config, state, questionKey, instructions, options, fetchImpl = globalThis.fetch }) {
  const probe = await probeJeff(config, fetchImpl);
  if (!probe.reachable) return { ok: false, reason: probe.reason };
  const optionKeys = Object.keys(options);
  const body = buildChoiceRequest({ model: config.model, state, questionKey, instructions, options });
  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      `${config.baseUrl}/v1/systemone`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
      config.decideTimeoutMs
    );
    if (!res.ok) return { ok: false, reason: `decide-${res.status}` };
    const json = await res.json().catch(() => null);
    const picked = readChoiceAnswer(json, questionKey, optionKeys);
    if (!picked) return { ok: false, reason: 'bad-response' };
    if (picked.confidence != null && picked.confidence < config.minConfidence) {
      return { ok: false, reason: 'low-confidence', choice: picked.choice, confidence: picked.confidence };
    }
    return { ok: true, choice: picked.choice, confidence: picked.confidence };
  } catch (e) {
    return { ok: false, reason: e && e.name === 'AbortError' ? 'decide-timeout' : 'decide-failed' };
  }
}

/** レジストリの各行を Jeff の選択肢にする（＋「どれでもない」）。 */
export function registryOptions(registry) {
  const options = {};
  for (const e of registry.scripts || []) {
    const aliases = Array.isArray(e.aliases) && e.aliases.length ? `（別名: ${e.aliases.join('、')}）` : '';
    options[e.name] = `${e.description}${aliases}`;
  }
  options[NONE_KEY] = 'None of the scripts above covers this task. / 上のどれも、この作業には当たらない。';
  return options;
}

export const SCRIPT_QUESTION_INSTRUCTIONS =
  'Which existing script, if any, already does the task described in the state? Pick the one script that covers it, or none-of-these.';

export const ROUTE_OPTIONS = Object.freeze({
  'existing-script': 'An existing script in the registry already does this task; just run it.',
  muse: 'Small, well-defined coding task (small fix, wording, a single small file). Give it to Muse.',
  codex: 'Coding task of medium size that needs writing or changing code, but is not a large design or a hard bug. Give it to Codex.',
  'other-agent': 'Large design work, or a hard bug whose cause is unknown. Give it to another agent.'
});

export const ROUTE_QUESTION_INSTRUCTIONS =
  'Who should take the task described in the state? Pick one.';
