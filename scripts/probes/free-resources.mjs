// 無料リソースの動作比較。前後の実装に同じ公開不可の文と有料候補を渡す。
// 実サービスには送らず、端末にモデルが無いときの接続先と判定を記録する。
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const root = process.env.BEHAVIOR_ROOT || '.';
const { generate, zeroPrice } = await import(pathToFileURL(resolve(root, 'scripts/lib/free-models.mjs')).href);
const calls = [];
const result = await generate('private', { env: {}, fetchImpl: async url => {
  calls.push(url);
  return Response.json({ models: [] });
} });
const model = { id: 'demo:free', pricing: { prompt: '0', completion: '0' },
  architecture: { input_modalities: ['text'], output_modalities: ['text'] } };
const free = zeroPrice('openrouter', model);
model.pricing.request = '1';
const paid = zeroPrice('openrouter', model);
console.log(JSON.stringify({ calls, error: result.error, free, paid }));
if (calls.length !== 1 || calls[0] !== 'http://127.0.0.1:11434/api/tags' || result.error !== 'no-answer' || !free || paid)
  process.exitCode = 1;
