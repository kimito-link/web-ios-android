// 無料の判定役の順番（jeff → local-llm → free-api → keyword）と、route-task の頼む順番のテスト。
// 本物の Jeff・Ollama・LM Studio・無料枠 API は使わない。127.0.0.1 に立てた偽サーバー（node:http）だけを使う。
import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  chatCompletionsUrl,
  readChoiceFromText,
  readOpenAiChoiceConfig
} from './openai-choice.mjs';
import { askChoiceCascade } from './choice-cascade.mjs';
import { ESCALATION_ORDER, ROUTE, chooseAssignee, routeByRules } from './task-route-core.mjs';
import { decideLookup } from '../lookup-script.mjs';
import { decideRoute, routeOptionsFor } from '../route-task.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = resolve(HERE, '..');
const ROOT = resolve(SCRIPTS, '..');

const registry = {
  version: 1,
  scripts: [
    {
      name: 'verify-internal-links',
      path: 'scripts/verify-internal-links.mjs',
      command: 'node scripts/verify-internal-links.mjs',
      description: 'site の内部リンク切れを検出する',
      aliases: ['内部リンク', 'リンク切れ'],
      tests: 'npm run site:links'
    },
    {
      name: 'generate-hub-dashboard',
      path: 'scripts/generate-hub-dashboard.mjs',
      command: 'node scripts/generate-hub-dashboard.mjs',
      description: 'ハブのダッシュボード HTML を生成する',
      aliases: ['ハブダッシュボード'],
      tests: 'npm run hub:page:selftest'
    }
  ]
};

const servers = [];
afterEach(async () => {
  while (servers.length) {
    const s = servers.pop();
    await new Promise((r) => s.close(r));
  }
});

async function fakeServer(handler) {
  const seen = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      const { code = 200, json = {} } = handler(req, body) || {};
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(json));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  servers.push(server);
  return { endpoint: `http://127.0.0.1:${server.address().port}`, seen };
}

function fakeJeff(choice, confidence = 0.9, key = 'route') {
  return fakeServer((req) => {
    if (req.method === 'GET' && req.url === '/health') return { json: { status: 'ready' } };
    return {
      json: {
        model: 'jeff-latest',
        answers: { [key]: { type: 'choice', choice, probabilities: { [choice]: confidence }, confidence } }
      }
    };
  });
}

function fakeOpenAi(content, code = 200) {
  return fakeServer(() => ({ code, json: { choices: [{ message: { role: 'assistant', content } }] } }));
}

function runCli(file, args, env) {
  const clean = { ...process.env };
  for (const k of ['JEFF_ENDPOINT', 'LOCAL_LLM_ENDPOINT', 'LOCAL_LLM_MODEL', 'FREE_API_ENDPOINT', 'FREE_API_MODEL', 'FREE_API_KEY_ENV']) delete clean[k];
  return new Promise((r) => {
    execFile(process.execPath, [join(SCRIPTS, file), ...args], { env: { ...clean, ...env } }, (err, stdout, stderr) => {
      r({ code: err ? err.code : 0, stdout, stderr });
    });
  });
}

describe('OpenAI 互換の設定', () => {
  it('local-llm はループバックだけ', () => {
    expect(readOpenAiChoiceConfig('local-llm', {}).reason).toBe('unset');
    expect(readOpenAiChoiceConfig('local-llm', { LOCAL_LLM_ENDPOINT: 'http://192.168.1.5:11434', LOCAL_LLM_MODEL: 'm' }).reason).toBe('not-local');
    expect(readOpenAiChoiceConfig('local-llm', { LOCAL_LLM_ENDPOINT: 'https://example.com', LOCAL_LLM_MODEL: 'm' }).reason).toBe('not-local');
    expect(readOpenAiChoiceConfig('local-llm', { LOCAL_LLM_ENDPOINT: 'http://127.0.0.1:11434' }).reason).toBe('no-model');
    const ok = readOpenAiChoiceConfig('local-llm', { LOCAL_LLM_ENDPOINT: 'http://localhost:1234/v1', LOCAL_LLM_MODEL: 'm' });
    expect(ok.enabled).toBe(true);
    expect(ok.url).toBe('http://localhost:1234/v1/chat/completions');
  });

  it('free-api はループバック以外でもよい。キーは FREE_API_KEY_ENV で名前を指定した環境変数から読む', () => {
    const c = readOpenAiChoiceConfig('free-api', {
      FREE_API_ENDPOINT: 'https://free.example.test/v1',
      FREE_API_MODEL: 'free-model',
      FREE_API_KEY_ENV: 'MY_FREE_KEY',
      MY_FREE_KEY: 'secret-value'
    });
    expect(c.enabled).toBe(true);
    expect(c.apiKey).toBe('secret-value');
    expect(readOpenAiChoiceConfig('free-api', {
      FREE_API_ENDPOINT: 'https://free.example.test',
      FREE_API_MODEL: 'm',
      FREE_API_KEY_ENV: 'NOT_SET_KEY'
    }).reason).toBe('key-missing');
  });

  it('URL の組み立てと返事の読み取り', () => {
    expect(chatCompletionsUrl('http://127.0.0.1:11434')).toBe('http://127.0.0.1:11434/v1/chat/completions');
    expect(chatCompletionsUrl('http://127.0.0.1:11434/v1/chat/completions')).toBe('http://127.0.0.1:11434/v1/chat/completions');
    const keys = ['muse', 'codex', 'none-of-these'];
    expect(readChoiceFromText('{"choice":"muse"}', keys)).toBe('muse');
    expect(readChoiceFromText('```json\n{"choice": "codex"}\n```', keys)).toBe('codex');
    expect(readChoiceFromText('答え: {"choice":"none-of-these"}', keys)).toBe('none-of-these');
    expect(readChoiceFromText('codex', keys)).toBe('codex');
    expect(readChoiceFromText('{"choice":"paid"}', keys)).toBeNull();
  });
});

describe('判定役の順番 jeff → local-llm → free-api → keyword', () => {
  const q = { state: 'x', questionKey: 'route', instructions: 'pick', options: { muse: 'm', codex: 'c' } };

  it('何も設定なし → keyword（ネットワークに出ない）', async () => {
    let called = 0;
    const r = await askChoiceCascade({ ...q, env: {}, fetchImpl: async () => { called++; throw new Error('no'); } });
    expect(r.ok).toBe(false);
    expect(r.decidedBy).toBe('keyword');
    expect(called).toBe(0);
  });

  it('Jeff があれば Jeff', async () => {
    const jeff = await fakeJeff('muse');
    const llm = await fakeOpenAi('{"choice":"codex"}');
    const r = await askChoiceCascade({ ...q, env: { JEFF_ENDPOINT: jeff.endpoint, LOCAL_LLM_ENDPOINT: llm.endpoint, LOCAL_LLM_MODEL: 'm' } });
    expect(r.decidedBy).toBe('jeff');
    expect(r.choice).toBe('muse');
    expect(llm.seen.length).toBe(0);
  });

  it('Jeff が無い → local-llm', async () => {
    const llm = await fakeOpenAi('```json\n{"choice":"codex"}\n```');
    const r = await askChoiceCascade({ ...q, env: { LOCAL_LLM_ENDPOINT: llm.endpoint, LOCAL_LLM_MODEL: 'qwen' } });
    expect(r.decidedBy).toBe('local-llm');
    expect(r.choice).toBe('codex');
    expect(llm.seen[0].url).toBe('/v1/chat/completions');
    expect(llm.seen[0].body.model).toBe('qwen');
  });

  it('Jeff の確信が低い → local-llm に回る', async () => {
    const jeff = await fakeJeff('muse', 0.2);
    const llm = await fakeOpenAi('{"choice":"codex"}');
    const r = await askChoiceCascade({ ...q, env: { JEFF_ENDPOINT: jeff.endpoint, LOCAL_LLM_ENDPOINT: llm.endpoint, LOCAL_LLM_MODEL: 'm' } });
    expect(r.decidedBy).toBe('local-llm');
    expect(r.attempts).toContainEqual({ tier: 'jeff', reason: 'low-confidence' });
  });

  it('Jeff も local-llm もだめ → free-api（キーは Authorization にだけ入る）', async () => {
    const llm = await fakeOpenAi('わかりません');
    const api = await fakeOpenAi('{"choice":"muse"}');
    const r = await askChoiceCascade({
      ...q,
      env: {
        JEFF_ENDPOINT: 'http://127.0.0.1:9',
        JEFF_PROBE_TIMEOUT_MS: '300',
        LOCAL_LLM_ENDPOINT: llm.endpoint,
        LOCAL_LLM_MODEL: 'm',
        FREE_API_ENDPOINT: api.endpoint,
        FREE_API_MODEL: 'free',
        FREE_API_KEY_ENV: 'TEST_FREE_KEY',
        TEST_FREE_KEY: 'k-123'
      }
    });
    expect(r.decidedBy).toBe('free-api');
    expect(r.choice).toBe('muse');
    expect(api.seen[0].headers.authorization).toBe('Bearer k-123');
    expect(JSON.stringify(r)).not.toContain('k-123');
    expect(r.attempts.map((a) => a.tier)).toEqual(['jeff', 'local-llm']);
  });

  it('全部だめ → keyword', async () => {
    const api = await fakeOpenAi('', 500);
    const r = await askChoiceCascade({ ...q, env: { FREE_API_ENDPOINT: api.endpoint, FREE_API_MODEL: 'free' } });
    expect(r.ok).toBe(false);
    expect(r.decidedBy).toBe('keyword');
    expect(r.attempts).toContainEqual({ tier: 'free-api', reason: 'http-500' });
  });
});

describe('route-task の頼む順番（既存 → 無料ローカル → 無料枠 → 有料 Muse → Codex → 別）', () => {
  it('順番の表', () => {
    expect([...ESCALATION_ORDER]).toEqual(['existing-script', 'free-local', 'free-api', 'muse', 'codex', 'other-agent']);
  });

  it('無料の段が設定されていれば、有料より先に勧める（キーワード規則）', () => {
    const rules = routeByRules(registry, 'トップの文言をちょっと直して');
    expect(rules.route).toBe(ROUTE.MUSE);
    expect(chooseAssignee(rules, { localLlm: false, freeApi: false }).route).toBe(ROUTE.MUSE);
    expect(chooseAssignee(rules, { localLlm: false, freeApi: true }).route).toBe(ROUTE.FREE_API);
    expect(chooseAssignee(rules, { localLlm: true, freeApi: true }).route).toBe(ROUTE.FREE_LOCAL);
  });

  it('既存スクリプトがあれば AI に聞かず existing-script', async () => {
    const jeff = await fakeJeff('muse');
    const d = await decideRoute(registry, '内部リンクを確認して', { env: { JEFF_ENDPOINT: jeff.endpoint } });
    expect(d.route).toBe(ROUTE.EXISTING);
    expect(d.decidedBy).toBe('keyword');
    expect(jeff.seen.length).toBe(0);
  });

  it('判定役の選択肢には、設定された無料の段だけ入る', () => {
    expect(Object.keys(routeOptionsFor({ localLlm: false, freeApi: false }))).toEqual(['existing-script', 'muse', 'codex', 'other-agent']);
    expect(Object.keys(routeOptionsFor({ localLlm: true, freeApi: true }))).toEqual([...ESCALATION_ORDER]);
  });

  it('Jeff が無いとき local-llm の選択を使う', async () => {
    const llm = await fakeOpenAi('{"choice":"free-local"}');
    const d = await decideRoute(registry, '新しい集計スクリプトを作って', { env: { LOCAL_LLM_ENDPOINT: llm.endpoint, LOCAL_LLM_MODEL: 'm' } });
    expect(d.decidedBy).toBe('local-llm');
    expect(d.route).toBe(ROUTE.FREE_LOCAL);
  });

  it('判定役が existing-script と言っても、レジストリに無ければキーワード規則に戻す', async () => {
    const llm = await fakeOpenAi('{"choice":"existing-script"}');
    const d = await decideRoute(registry, '新しい集計スクリプトを作って', { env: { LOCAL_LLM_ENDPOINT: llm.endpoint, LOCAL_LLM_MODEL: 'm' } });
    expect(d.decidedBy).toBe('keyword');
    // local-llm が設定されているので、キーワード規則の勧める先は有料の Codex ではなく free-local
    expect(d.route).toBe(ROUTE.FREE_LOCAL);
  });

  it('CLI: decided_by と頼む順番が出る', async () => {
    const api = await fakeOpenAi('{"choice":"free-api"}');
    const r = await runCli('route-task.mjs', ['--json', '新しい集計スクリプトを作って'], { FREE_API_ENDPOINT: api.endpoint, FREE_API_MODEL: 'free' });
    const j = JSON.parse(r.stdout);
    expect(j.decided_by).toBe('free-api');
    expect(j.route).toBe('free-api');
    expect(j.escalation_order[0]).toBe('existing-script');
  });
});

describe('lookup-script も同じ順番', () => {
  it('表照合が match なら判定役に聞かない', async () => {
    const jeff = await fakeJeff('none-of-these', 0.9, 'existing_script');
    const d = await decideLookup(registry, '内部リンクを確認して', { env: { JEFF_ENDPOINT: jeff.endpoint } });
    expect(d.decision.decidedBy).toBe('keyword');
    expect(d.result.status).toBe('match');
    expect(jeff.seen.length).toBe(0);
  });

  it('表照合で見つからないとき、local-llm が既存スクリプトを見つけられる', async () => {
    const llm = await fakeOpenAi('{"choice":"generate-hub-dashboard"}');
    const d = await decideLookup(registry, 'ダッシュボードを作り直して', { env: { LOCAL_LLM_ENDPOINT: llm.endpoint, LOCAL_LLM_MODEL: 'm' } });
    expect(d.decision.decidedBy).toBe('local-llm');
    expect(d.result.matches[0].name).toBe('generate-hub-dashboard');
  });
});

describe('製品・配布物に入れない', () => {
  it('配布用の zip を作るスクリプトが判定役の部品を参照していない', () => {
    const zipBuilder = readFileSync(join(SCRIPTS, 'chrome/build-zip-node.mjs'), 'utf8');
    for (const name of ['jeff-judge', 'openai-choice', 'choice-cascade', 'route-task']) {
      expect(zipBuilder.includes(name)).toBe(false);
    }
  });

  it('キーらしい文字列がコミットされていない', () => {
    for (const f of ['scripts/lib/openai-choice.mjs', 'scripts/lib/choice-cascade.mjs', 'scripts/route-task.mjs']) {
      const src = readFileSync(join(ROOT, f), 'utf8');
      expect(src).not.toMatch(/Bearer\s+[A-Za-z0-9_-]{16,}/);
      expect(src).not.toMatch(/sk-[A-Za-z0-9]{16,}/);
    }
  });
});
