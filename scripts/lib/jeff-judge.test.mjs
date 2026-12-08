// jeff-judge / lookup-script（Jeff 任意モード）/ route-task のテスト。
// 本物の Jeff は使わない。127.0.0.1 に立てた偽の Jeff サーバー（node:http）で、Jev 互換の応答を返す。
import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  NONE_KEY,
  askJeffChoice,
  buildChoiceRequest,
  readChoiceAnswer,
  readJeffConfig,
  registryOptions
} from './jeff-judge.mjs';
import { ROUTE, routeByRules } from './task-route-core.mjs';
import { decideLookup } from '../lookup-script.mjs';
import { decideRoute } from '../route-task.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = resolve(HERE, '..');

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

/**
 * 偽 Jeff。onDecide(body) が返すオブジェクトを JSON で返す。status で異常も作れる。
 */
async function fakeJeff({ health = { status: 'ready' }, healthStatus = 200, onDecide, decideStatus = 200, delayMs = 0 } = {}) {
  const seen = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const reply = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      if (req.method === 'GET' && req.url === '/health') return reply(healthStatus, health);
      if (req.method === 'POST' && req.url === '/v1/systemone') {
        const body = JSON.parse(raw || '{}');
        seen.push(body);
        const send = () => reply(decideStatus, onDecide ? onDecide(body) : {});
        if (delayMs) return setTimeout(send, delayMs);
        return send();
      }
      return reply(404, { error: 'not found' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  servers.push(server);
  const { port } = server.address();
  return { endpoint: `http://127.0.0.1:${port}`, seen };
}

function choiceAnswer(key, choice, confidence, probabilities = {}) {
  return {
    model: 'jeff-latest',
    answers: { [key]: { type: 'choice', choice, probabilities: { [choice]: confidence, ...probabilities }, confidence } },
    usage: { input_tokens: 10, output_tokens: 0, orders: 1 },
    timing: { server_ms: 5 }
  };
}

function runCli(file, args, env) {
  return new Promise((resolvePromise) => {
    execFile(process.execPath, [join(SCRIPTS, file), ...args], { env: { ...process.env, JEFF_ENDPOINT: '', ...env } }, (err, stdout, stderr) => {
      resolvePromise({ code: err ? err.code : 0, stdout, stderr });
    });
  });
}

describe('readJeffConfig', () => {
  it('未設定なら使わない', () => {
    expect(readJeffConfig({}).enabled).toBe(false);
    expect(readJeffConfig({}).reason).toBe('unset');
  });
  it('ループバックだけ受け付ける（外部の有料 API には繋がない）', () => {
    expect(readJeffConfig({ JEFF_ENDPOINT: 'http://127.0.0.1:8765' }).enabled).toBe(true);
    expect(readJeffConfig({ JEFF_ENDPOINT: 'http://localhost:8765/' }).baseUrl).toBe('http://localhost:8765');
    expect(readJeffConfig({ JEFF_ENDPOINT: 'http://[::1]:8765' }).enabled).toBe(true);
    expect(readJeffConfig({ JEFF_ENDPOINT: 'https://api.jeffhub.ai' })).toMatchObject({ enabled: false, reason: 'not-local' });
    expect(readJeffConfig({ JEFF_ENDPOINT: 'https://api.typesafe.ai' })).toMatchObject({ enabled: false, reason: 'not-local' });
    expect(readJeffConfig({ JEFF_ENDPOINT: 'not a url' })).toMatchObject({ enabled: false, reason: 'invalid-url' });
  });
  it('/v1/systemone まで書いても二重にしない', () => {
    expect(readJeffConfig({ JEFF_ENDPOINT: 'http://127.0.0.1:8765/v1/systemone' }).baseUrl).toBe('http://127.0.0.1:8765');
  });
});

describe('要求と応答の形（Jev 互換 /v1/systemone）', () => {
  it('model・questions を先に、state を最後に置く', () => {
    const body = buildChoiceRequest({
      model: 'jeff-latest',
      state: 'task',
      questionKey: 'q',
      instructions: 'pick',
      options: { a: 'A', [NONE_KEY]: 'none' }
    });
    expect(Object.keys(body)).toEqual(['model', 'questions', 'state']);
    expect(body.questions.q).toEqual({ type: 'choice', instructions: 'pick', criteria: { a: 'A', [NONE_KEY]: 'none' } });
  });
  it('選択肢に無いキーや壊れた応答は読まない', () => {
    expect(readChoiceAnswer(choiceAnswer('q', 'zzz', 0.9), 'q', ['a', 'b'])).toBeNull();
    expect(readChoiceAnswer({}, 'q', ['a'])).toBeNull();
    expect(readChoiceAnswer(null, 'q', ['a'])).toBeNull();
    expect(readChoiceAnswer(choiceAnswer('q', 'a', 0.8), 'q', ['a']).confidence).toBe(0.8);
  });
  it('レジストリの選択肢には「どれでもない」が入る', () => {
    const o = registryOptions(registry);
    expect(Object.keys(o)).toEqual(['verify-internal-links', 'generate-hub-dashboard', NONE_KEY]);
  });
});

describe('lookup-script の Jeff 任意モード', () => {
  it('JEFF_ENDPOINT なし → 表照合（ネットワークに出ない）', async () => {
    let called = 0;
    const d = await decideLookup(registry, '内部リンクを確認して', { env: {}, fetchImpl: async () => { called++; throw new Error('no'); } });
    expect(d.decision.decidedBy).toBe('keyword');
    expect(d.result.status).toBe('match');
    expect(called).toBe(0);
  });

  it('外部の URL なら繋がずに表照合', async () => {
    let called = 0;
    const d = await decideLookup(registry, '内部リンクを確認して', {
      env: { JEFF_ENDPOINT: 'https://api.jeffhub.ai' },
      fetchImpl: async () => { called++; throw new Error('no'); }
    });
    expect(d.decision.decidedBy).toBe('keyword');
    expect(called).toBe(0);
  });

  it('Jeff が届かない → 黙って表照合', async () => {
    const d = await decideLookup(registry, '内部リンクを確認して', {
      env: { JEFF_ENDPOINT: 'http://127.0.0.1:9', JEFF_PROBE_TIMEOUT_MS: '300' }
    });
    expect(d.decision.decidedBy).toBe('keyword');
    expect(d.result.matches[0].name).toBe('verify-internal-links');
  });

  it('Jeff が選んだスクリプトを使う（要求に全登録行と「どれでもない」が入る）', async () => {
    const fake = await fakeJeff({ onDecide: () => choiceAnswer('existing_script', 'generate-hub-dashboard', 0.82) });
    const d = await decideLookup(registry, 'ダッシュボードを作り直して', { env: { JEFF_ENDPOINT: fake.endpoint } });
    expect(d.decision.decidedBy).toBe('jeff');
    expect(d.result.status).toBe('match');
    expect(d.result.matches[0].name).toBe('generate-hub-dashboard');
    const body = fake.seen[0];
    expect(body.model).toBe('jeff-latest');
    expect(body.state).toBe('ダッシュボードを作り直して');
    expect(Object.keys(body.questions.existing_script.criteria)).toEqual(['verify-internal-links', 'generate-hub-dashboard', NONE_KEY]);
    expect(body.questions.existing_script.type).toBe('choice');
  });

  it('Jeff が「どれでもない」→ no_match', async () => {
    const fake = await fakeJeff({ onDecide: () => choiceAnswer('existing_script', NONE_KEY, 0.9) });
    const d = await decideLookup(registry, 'トップページのコピーを書き直して', { env: { JEFF_ENDPOINT: fake.endpoint } });
    expect(d.decision.decidedBy).toBe('jeff');
    expect(d.result.status).toBe('no_match');
  });

  it('確信が低い → 表照合に戻る', async () => {
    const fake = await fakeJeff({ onDecide: () => choiceAnswer('existing_script', 'generate-hub-dashboard', 0.3) });
    const d = await decideLookup(registry, 'トップページのコピーを書き直して', { env: { JEFF_ENDPOINT: fake.endpoint } });
    expect(d.decision.decidedBy).toBe('keyword');
    expect(d.decision.attempts).toContainEqual({ tier: 'jeff', reason: 'low-confidence' });
    expect(d.result.status).toBe('no_match');
  });

  it('応答が壊れている・エラー → 表照合に戻る', async () => {
    const broken = await fakeJeff({ onDecide: () => ({ hello: 'world' }) });
    const d1 = await decideLookup(registry, '内部リンクを確認して', { env: { JEFF_ENDPOINT: broken.endpoint } });
    expect(d1.decision.decidedBy).toBe('keyword');
    const err = await fakeJeff({ decideStatus: 503 });
    const d2 = await decideLookup(registry, '内部リンクを確認して', { env: { JEFF_ENDPOINT: err.endpoint } });
    expect(d2.decision.decidedBy).toBe('keyword');
  });

  it('health が loading → 聞かない', async () => {
    const fake = await fakeJeff({ health: { status: 'loading' }, onDecide: () => choiceAnswer('existing_script', NONE_KEY, 0.9) });
    const d = await decideLookup(registry, '内部リンクを確認して', { env: { JEFF_ENDPOINT: fake.endpoint } });
    expect(d.decision.decidedBy).toBe('keyword');
    expect(fake.seen.length).toBe(0);
  });

  it('判定が遅い → 時間切れで表照合', async () => {
    const fake = await fakeJeff({ delayMs: 600, onDecide: () => choiceAnswer('existing_script', NONE_KEY, 0.9) });
    const d = await decideLookup(registry, 'トップページのコピーを書き直して', { env: { JEFF_ENDPOINT: fake.endpoint, JEFF_TIMEOUT_MS: '100' } });
    expect(d.decision.decidedBy).toBe('keyword');
    expect(d.decision.attempts).toContainEqual({ tier: 'jeff', reason: 'decide-timeout' });
  });
});

describe('route-task（誰がやるか）', () => {
  it('キーワード規則: 既存 → 大きな設計・難しいバグ → 小さい → Codex', () => {
    expect(routeByRules(registry, '内部リンクを確認して').route).toBe(ROUTE.EXISTING);
    expect(routeByRules(registry, '決済全体の大きな設計をして').route).toBe(ROUTE.OTHER);
    expect(routeByRules(registry, 'ログインがたまに落ちる原因不明のバグ').route).toBe(ROUTE.OTHER);
    expect(routeByRules(registry, 'トップの文言をちょっと直して').route).toBe(ROUTE.MUSE);
    expect(routeByRules(registry, '新しい集計スクリプトを作って').route).toBe(ROUTE.CODEX);
  });

  it('JEFF_ENDPOINT なし → keyword', async () => {
    const d = await decideRoute(registry, '新しい集計スクリプトを作って', { env: {} });
    expect(d.decidedBy).toBe('keyword');
    expect(d.route).toBe(ROUTE.CODEX);
  });

  it('Jeff の選択を使う（4つの選択肢を渡す）', async () => {
    const fake = await fakeJeff({ onDecide: () => choiceAnswer('route', 'muse', 0.77) });
    const d = await decideRoute(registry, '新しい集計スクリプトを作って', { env: { JEFF_ENDPOINT: fake.endpoint } });
    expect(d.decidedBy).toBe('jeff');
    expect(d.route).toBe('muse');
    const body = fake.seen[0];
    expect(Object.keys(body.questions.route.criteria)).toEqual(['existing-script', 'muse', 'codex', 'other-agent']);
    expect(body.state.task).toBe('新しい集計スクリプトを作って');
  });

  it('Jeff が届かない → keyword', async () => {
    const d = await decideRoute(registry, 'トップの文言をちょっと直して', { env: { JEFF_ENDPOINT: 'http://127.0.0.1:9' } });
    expect(d.decidedBy).toBe('keyword');
    expect(d.route).toBe(ROUTE.MUSE);
  });
});

describe('CLI の出力に decided_by が出る', () => {
  it('lookup-script: 既定は keyword', async () => {
    const r = await runCli('lookup-script.mjs', ['内部リンクを確認して']);
    expect(r.code).toBe(0);
    expect(r.stdout.split('\n')[0]).toBe('decided_by: keyword');
  });
  it('lookup-script: 偽 Jeff があると jeff', async () => {
    const fake = await fakeJeff({ onDecide: () => choiceAnswer('existing_script', 'verify-internal-links', 0.9) });
    const r = await runCli('lookup-script.mjs', ['--json', 'リンクのこと'], { JEFF_ENDPOINT: fake.endpoint });
    expect(r.code).toBe(0);
    const j = JSON.parse(r.stdout);
    expect(j.decided_by).toBe('jeff');
    expect(j.matches[0].name).toBe('verify-internal-links');
  });
  it('route-task: 既定は keyword、偽 Jeff があると jeff', async () => {
    const r1 = await runCli('route-task.mjs', ['新しい集計スクリプトを作って']);
    expect(r1.stdout).toContain('decided_by: keyword');
    expect(r1.stdout).toContain('route: codex');
    const fake = await fakeJeff({ onDecide: () => choiceAnswer('route', 'other-agent', 0.8) });
    const r2 = await runCli('route-task.mjs', ['--json', '新しい集計スクリプトを作って'], { JEFF_ENDPOINT: fake.endpoint });
    const j = JSON.parse(r2.stdout);
    expect(j.decided_by).toBe('jeff');
    expect(j.route).toBe('other-agent');
  });
});

describe('askJeffChoice', () => {
  it('設定なしは ok:false', async () => {
    const r = await askJeffChoice({ config: readJeffConfig({}), state: 'x', questionKey: 'q', instructions: '', options: { a: null } });
    expect(r).toEqual({ ok: false, reason: 'unset' });
  });
});
