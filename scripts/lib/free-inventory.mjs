/**
 * 各AIが使う開発用の在庫調査。設定の有無と、計測した結果を別に扱う。
 * ~/.ai-runs の既存の順位と、直近の応答・期限・残量だけを使う。鍵や依頼文は保存しない。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { delimiter, isAbsolute, join } from 'node:path';
import { homedir } from 'node:os';
import { localModels, publicModels, recentScores, capabilities } from './free-models.mjs';

export const RUNS = join(homedir(), '.ai-runs');
const day = 86400000;
const quotaSources = ['colab', 'flow', 'sakura', 'groq', 'gemini', 'kilofree', 'openrouter'];

export function readData(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

// 公式 google-colab-cli の usage 出力だけ受け付ける。ログインやランタイムの確保は行わない。
// 端末上の観測値を別ファイルにし、アカウント情報やエラー全文を引き継がない。
export function importColab(text, dir = RUNS, now = Date.now()) {
  const m = /^Current balance: (\d+\.\d{2}) compute units\r?\nUsage rate: (\d+\.\d{2})\/hr\r?\nActive assignments: (\d+)$/.exec(text.trim());
  if (!m) return null;
  const [remaining, rate, active] = m.slice(1).map(Number);
  if (!Number.isFinite(remaining) || !Number.isFinite(rate) || !Number.isSafeInteger(active)) return null;
  const value = { remaining, rate, active, observedAt: new Date(now).toISOString() };
  writeObservation(dir, 'colab-usage.json', value);
  return value;
}

function writeObservation(dir, name, row) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, name);
  const tmp = file + '.' + randomUUID() + '.tmp';
  writeFileSync(tmp, JSON.stringify(row), { flag: 'wx', mode: 0o600 });
  renameSync(tmp, file);
}

export function limits(data, now = Date.now()) {
  const rows = [];
  for (const provider of quotaSources) {
    const entry = data?.[provider];
    if (!entry) continue;
    const { remaining, observedAt, expiresAt, resetAt } = entry;
    const time = Date.parse(observedAt);
    const expiry = Date.parse(expiresAt);
    const reset = Date.parse(resetAt);
    const valid = Number.isFinite(remaining) && remaining >= 0 && time <= now && now - time < day &&
      (expiresAt == null || expiry > time) && (resetAt == null || reset > time);
    const state = !valid ? 'unknown' : expiry <= now ? 'expired' : reset <= now ? 'unknown'
      : remaining === 0 ? 'empty' : expiry <= now + 7 * day ? 'expiring' : 'observed';
    const row = { provider, state, remaining: ['empty','expiring','observed'].includes(state) ? remaining : null,
      observedAt: Number.isFinite(time) ? new Date(time).toISOString() : null,
      expiresAt: Number.isFinite(expiry) ? new Date(expiry).toISOString() : null,
      resetAt: Number.isFinite(reset) ? new Date(reset).toISOString() : null };
    if (provider === 'colab' && row.remaining !== null && Number.isFinite(entry.rate) && entry.rate >= 0 &&
        Number.isSafeInteger(entry.active) && entry.active >= 0) {
      row.rate = entry.rate;
      row.active = entry.active;
    }
    rows.push(row);
  }
  return rows.sort((a, b) => Number(b.state === 'expiring') - Number(a.state === 'expiring'));
}

export function context(dir = RUNS, now = Date.now()) {
  const rank = readData(join(dir, 'free-models.json'));
  const scores = recentScores(rank, now);
  const data = { ...readData(join(dir, 'resource-limits.json')) };
  const colab = readData(join(dir, 'colab-usage.json'));
  if (Date.parse(colab?.observedAt) <= now && !(Date.parse(data.colab?.observedAt) >= Date.parse(colab.observedAt)))
    data.colab = colab;
  const balances = limits(data, now);
  const blocked = balances.filter(m => ['empty','expired'].includes(m.state)).map(m => m.provider);
  const recent = [];
  for (const provider of ['ollama','kilofree','openrouter']) {
    const entry = readData(join(dir, 'free-' + provider + '.json'));
    if (!Number.isSafeInteger(entry?.at) || !(entry.at <= now && now - entry.at < day)) continue;
    const wait = Number.isSafeInteger(entry.retryAt) && entry.retryAt > now && entry.retryAt <= entry.at + day ? entry.retryAt : null;
    if (wait) blocked.push(provider);
    recent.push({ provider, ok: entry.ok === true, at: new Date(entry.at).toISOString(),
      ms: Number.isFinite(entry.ms) ? entry.ms : null, retryAt: wait ? new Date(wait).toISOString() : null });
  }
  return { scores, rankedAt: scores.length ? new Date(rank.at).toISOString() : null, balances, blocked, recent };
}

export function record(attempts, dir = RUNS, now = Date.now()) {
  for (const { provider, ms, error, retrySeconds, ok, status } of attempts) {
    if (!['ollama','kilofree','openrouter'].includes(provider) || !Number.isFinite(ms)) continue;
    const pause = retrySeconds || (status === 429 ? 60 : error === 'quota' ? 3600 : 0);
    const row = { at: now, ms, ok: ok === true, retryAt: pause > 0 ? now + 1000 * Math.min(86400, pause) : null };
    writeObservation(dir, 'free-' + provider + '.json', row);
  }
}

function inPath(cmd) {
  const name = process.platform === 'win32' ? cmd + '.exe' : cmd;
  return (process.env.PATH || '').split(delimiter).some(dir => isAbsolute(dir) && existsSync(join(dir, name)));
}

// 他リポからでも作業ディレクトリや PATH にある同名のプログラムを実行しない。
// record-brain-status は外部にも接続するため起動せず、端末の空きメモリだけを直接問い合わせる。
export function localGPUs(run = execFileSync) {
  const exe = process.platform === 'win32'
    ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'nvidia-smi.exe')
    : existsSync('/usr/bin/nvidia-smi') ? '/usr/bin/nvidia-smi' : '/usr/lib/wsl/lib/nvidia-smi';
  if (!isAbsolute(exe)) return [];
  try {
    const lines = run(exe, ['--query-gpu=name,memory.total,memory.free', '--format=csv,noheader,nounits'],
      { encoding: 'utf8', windowsHide: true, timeout: 3000, stdio: ['ignore','pipe','ignore'] });
    return lines.trim().split(/\r?\n/).flatMap(line => {
      const match = /^([^\x00-\x1f,]{1,100}),\s*(\d+),\s*(\d+)$/.exec(line.trim());
      if (!match) return [];
      const totalMiB = Number(match[2]), freeMiB = Number(match[3]);
      return Number.isSafeInteger(totalMiB) && totalMiB > 0 && freeMiB <= totalMiB
        ? [{ name: match[1].trim(), totalMiB, freeMiB }] : [];
    });
  } catch { return []; }
}

export function whisperModels(home = homedir()) {
  const found = [];
  for (const name of ['base','small','medium','large-v3','tiny']) {
    const parent = join(home, '.cache/huggingface/hub/models--Systran--faster-whisper-' + name + '/snapshots');
    try {
      if (readdirSync(parent).some(hash => statSync(join(parent, hash, 'model.bin'), { throwIfNoEntry: false })?.size > 0))
        found.push(name);
    } catch { /* キャッシュ無しは未確認 */ }
  }
  return found;
}

// 鍵の存在は無料の証明にならない。これらは案内だけで、自動実行先に加えない。
const candidates = [
  ['Gemini', 'GEMINI_API_KEY', '無料枠・有料別', '文章・画像理解・動画理解・音声', 'https://ai.google.dev/gemini-api/docs/pricing'],
  ['Groq', 'GROQ_API_KEY', 'プラン別', '文章・文字起こし', 'https://console.groq.com/docs/rate-limits'],
  ['さくらのAI Engine', 'SAKURA_AI_ENGINE_TOKEN', '無償プラン別', '文章・コード', 'https://ai.sakura.ad.jp/sakura-ai/ai-engine/'],
  ['NVIDIA NIM', 'NVIDIA_API_KEY', '開発・試用条件を確認', 'モデル評価', 'https://build.nvidia.com/'],
  ['Mistral', 'MISTRAL_API_KEY', 'プラン別', '文章・コード・OCR', 'https://docs.mistral.ai/'],
  ['Workers AI', 'CF_WORKERS_AI_TOKEN', '超過課金あり', '推論・画像・音声', 'https://developers.cloudflare.com/workers-ai/platform/pricing/'],
  ['Hugging Face', 'HF_TOKEN', '推論の無償枠を仮定しない', 'モデル取得・ローカル実験', 'https://huggingface.co/docs/inference-providers/pricing'],
  ['OpenCode Zen', 'OPENCODE_ZEN_API_KEY', '無料指定を要確認', '検査つき実装', 'https://opencode.ai/docs/zen/'],
  // 2026-12-22 調査。Jules は Google AI Pro の特典(1日100件・同時15・最新の Gemini)。リポのコードを Google に渡すので接続はりんくの OK 後。
  ['Jules（Google AI Pro 特典）', 'JULES_API_KEY', 'Pro は1日100件・同時15（無料版は15件・同時3）', 'Issue から下書きPR（GitHub 上で完結）', 'https://jules.google/docs/usage-limits/'],
  ['Z.ai GLM Flash', 'ZAI_API_KEY', 'GLM-4.7-Flash・4.5-Flash・4.6V-Flash は単価0（上限・商用条件は未掲載）', '文章・コード・画像理解', 'https://docs.z.ai/guides/overview/pricing']
];

export async function inventory({ refresh = false, state = context(), fetchImpl = fetch, env = process.env, gpuProbe = localGPUs } = {}) {
  const local = await localModels(fetchImpl);
  const vision = [];
  for (const model of local.models) {
    const caps = await capabilities(model.id, fetchImpl);
    model.chat = caps.includes('completion');
    if (model.chat && caps.includes('vision')) vision.push(model.id);
  }
  const remote = await Promise.all(['kilofree','openrouter'].map(async provider => {
    const key = provider === 'kilofree' ? 'anonymous' : env.OPENROUTER_API_KEY?.trim() ? 'configured' : 'missing';
    if (!refresh) return { provider, key, priceCheck: 'not-requested' };
    if (state.blocked.includes(provider)) return { provider, key, priceCheck: 'blocked' };
    const start = Date.now();
    const live = await publicModels(provider, state.scores, fetchImpl);
    if (live.error) return { provider, key, priceCheck: live.error, status: live.status,
      retrySeconds: live.retrySeconds, ms: Date.now() - start };
    return { provider, key, priceCheck: live.error || 'live', zero: live.models.length,
      tested: live.models.filter(m => m.tested).length, models: live.models.map(m => m.id) };
  }));
  const tools = ['ffmpeg','ffprobe','nvidia-smi','tesseract','playwright','whisper','colab','ollama','opencode'].filter(inPath);
  return { local, vision, tools, gpus: gpuProbe(), whisper: whisperModels(), remote, ...state,
    candidates: candidates.map(([name, key, cost, use, source]) => ({ name, configured: Boolean(env[key]?.trim()), cost, use, source })),
    benefits: { colab: 'Google AI Pro 対象者は月200 CCU。残高・GPU・期限は実測時のみ採用',
      flow: 'Google Flow の画像・動画用クレジットは Colab と別枠。契約・残高確認後のみ',
      source: 'https://one.google.com/intl/ja_jp/about/google-ai-plans/' } };
}
