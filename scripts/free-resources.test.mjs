// 無料リソースの境界と引き継ぎを検査する。通信はすべて偽物で、実際の鍵や残高を触らない。
// npm test -- scripts/free-resources.test.mjs
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { capabilities, generate, recentScores, zeroPrice, localModels, publicModels } from './lib/free-models.mjs';
import { context, record, limits, inventory, importColab, localGPUs } from './lib/free-inventory.mjs';
import { freeRoute } from './route-task.mjs';
import { contract, papers } from './free-resources.mjs';
import { installResources, RESOURCE_FILES } from '../templates/agents-config/install.mjs';

const read = file => readFileSync(file, 'utf8');
const model = { id: 'foo/demo:free', pricing: { prompt: '0', completion: '0.000' },
  architecture: { input_modalities: ['text'], output_modalities: ['text'] } };
const disk = { name: 'demo:7b', size: 123456, digest: 'a'.repeat(64), details: { format: 'gguf' }, capabilities: ['completion'] };
const env = { OPENROUTER_API_KEY: 'fixture-private-test' };
const local = 'http://127.0.0.1:11434/api/';
const answer = content => Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
const list = (...data) => Response.json({ data });
const now = Date.parse('2026-12-20T08:00:00Z');
const registry = JSON.parse(read('scripts/registry.json'));
let temp;
function dir() { return temp ??= mkdtempSync(join(tmpdir(), 'free-resources-')); }
afterEach(() => {
  if (temp) rmSync(temp, { recursive: true, force: true });
  temp = undefined;
});

describe('漏えいと追加課金の防止', () => {
  it('ローカル失敗時に無料APIや設定済みの他の接続先に送らない', async () => {
    const fetchImpl = vi.fn(async () => { throw Error(env.OPENROUTER_API_KEY); });
    const result = await generate('private', { fetchImpl, env: { ...env, FREE_API_ENDPOINT: 'https://example.org' }, fast: true });
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([local + 'tags']);
    expect(result.error).toBe('no-answer');
    expect(JSON.stringify(result)).not.toContain(env.OPENROUTER_API_KEY);
  });
  it('クラウドの参照・名前・実体なし・別名を対象にしない', async () => {
    const models = [{ ...disk, remote_host: 'cloud' }, { ...disk, name: 'foo:cloud' }, { ...disk, details: {} },
      { ...disk, digest: '' }, { ...disk, remote_model: 'bar' }, { ...disk, size: 0 }];
    expect((await localModels(async () => Response.json({ models }))).models).toEqual([]);
    expect(await capabilities('alias', async () => Response.json({ ...disk, remote_host: 'cloud' }))).toEqual([]);
  });
  it('ローカルの機能を照合し、画像を外部へ送らない', async () => {
    const fetchImpl = vi.fn(async url => url.endsWith('tags') ? Response.json({ models: [disk] }) : Response.json(disk));
    const r = await generate('read', { image: 'pixels', fetchImpl });
    expect(r.attempts[0].error).toBe('unsupported');
    expect((await generate('read', { image: 'pixels', allowPublic: true, fetchImpl })).error).toBe('private-input');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it('先頭3件が埋め込み専用でも4番目の会話・画像モデルを検出する', async () => {
    const models = ['a','b','c','vision'].map(name => ({ ...disk, name }));
    const fetchImpl = vi.fn(async (url, options) => {
      if (url.endsWith('tags')) return Response.json({ models });
      const { model } = JSON.parse(options.body);
      if (url.endsWith('show')) return Response.json({ ...disk, capabilities: model === 'vision' ? ['completion','vision'] : ['embedding'] });
      return Response.json({ done: true, done_reason: 'stop', message: { content: 'ok' } });
    });
    expect((await inventory({ fetchImpl, state: context(dir(), now) })).vision).toEqual(['vision']);
    expect((await freeRoute(registry, '集計プログラムの作成', fetchImpl)).model).toBe('vision');
    expect((await generate('read', { image: 'pixels', fetchImpl })).text).toBe('ok');
  });
  it.each(['me@example.org','token: secret','090-1234-5678','-----BEGIN PRIVATE KEY-----',env.OPENROUTER_API_KEY])
    ('公開指定でも秘密らしき入力を遮断 %#', async prompt => {
      const fetchImpl = vi.fn();
      expect((await generate(prompt, { allowPublic: true, env, fetchImpl })).error).toBe('private-input');
      expect(fetchImpl).not.toHaveBeenCalled();
    });
  it.each([null,false,'', ' ', '0.1', '1e-9', 1, -1, {}, [], undefined])('単価が不明か非ゼロなら除外 %#', value => {
    expect(zeroPrice('kilofree', { ...model, pricing: { ...model.pricing, request: value } })).toBe(false);
  });
  it('無料らしい名前だけでは通らず、OpenRouter は :free 必須', () => {
    expect(zeroPrice('openrouter', { ...model, pricing: { prompt: 0 } })).toBe(false);
    expect(zeroPrice('openrouter', { ...model, id: 'demo-free' })).toBe(false);
    expect(zeroPrice('openrouter', model)).toBe(true);
    expect(zeroPrice('other', model)).toBe(false);
    expect(zeroPrice('kilofree', { ...model, architecture: {} })).toBe(false);
    for (const input_modalities of ['context', {}, 9]) {
      expect(zeroPrice('kilofree', { ...model, architecture: { ...model.architecture, input_modalities } })).toBe(false);
    }
  });
  it('一覧の429も持ち越し、期限が迫る同条件の枠を先に試す', async () => {
    const fetchImpl = vi.fn(async () => new Response('', { status: 429, headers: { 'Retry-After': '120' } }));
    const r = await generate('public', { allowPublic: true, fast: true, fetchImpl, env,
      balances: [{ provider: 'openrouter', state: 'expiring' }], blocked: ['ollama'] });
    expect(r.attempts[0]).toMatchObject({ provider: 'openrouter', retrySeconds: 120, status: 429 });
    record(r.attempts, dir(), now);
    expect(context(dir(), now + 119000).blocked).toEqual(['kilofree', 'openrouter']);
    expect(context(dir(), now + 120000).blocked).toEqual([]);
  });
  it('429で同じ会社を連打せず、別の無料枠に限り切替。鍵の送付先は1つだけ', async () => {
    const fetchImpl = vi.fn(async url => {
      if (url.endsWith('models')) return list(model, { ...model, id: 'second:free' });
      if (url.includes('kilo.ai')) return new Response('quota exceeded', { status: 429, headers: { 'Retry-After': '90' } });
      return answer('42');
    });
    const r = await generate('19+23', { allowPublic: true, fast: true, fetchImpl, env });
    expect(r.text).toBe('42');
    expect(r.attempts[0]).toMatchObject({ error: 'quota', retrySeconds: 90 });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    for (const [url, opts] of fetchImpl.mock.calls) {
      expect(opts.redirect).toBe('error');
      if (url === 'https://openrouter.ai/api/v1/chat/completions') {
        expect(opts.headers.Authorization).toBe('Bearer ' + env.OPENROUTER_API_KEY);
        expect(JSON.parse(opts.body).provider.max_price).toEqual({ prompt: 0, completion: 0, request: 0 });
      } else expect(opts.headers.Authorization).toBeUndefined();
    }
    expect(JSON.stringify(r)).not.toContain(env.OPENROUTER_API_KEY);
  });
  it('HTTP 200 本文の429でも同じ会社へ再送せず、エラー本文を持ち越さない', async () => {
    const fetchImpl = vi.fn(async url => url.endsWith('models') ? list(model, { ...model, id: 'second:free' })
      : Response.json({ error: { code: '429', message: 'quota exceeded secret' } }, { headers: { 'Retry-After': '180' } }));
    const r = await generate('public', { allowPublic: true, fetchImpl, env, only: 'kilofree' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(r.attempts[0]).toMatchObject({ error: 'quota', status: 429, retrySeconds: 180 });
    expect(JSON.stringify(r)).not.toContain('secret');
  });
  it('有料化・料金取得不能・鍵なしの場合は本文を投げず端末に戻る', async () => {
    const fetchImpl = vi.fn(async url => {
      if (url.endsWith('tags')) return Response.json({ models: [disk] });
      if (url.endsWith('show')) return Response.json(disk);
      if (url.endsWith('chat')) return Response.json({ done: true, done_reason: 'stop', message: { content: 'local' } });
      return list({ ...model, pricing: { prompt: 1, completion: 0 } });
    });
    const r = await generate('public', { allowPublic: true, fast: true, fetchImpl, env: {} });
    expect(r.text).toBe('local');
    expect(fetchImpl.mock.calls.filter(([url, opts]) => opts.body && !url.startsWith(local))).toEqual([]);
    expect((await publicModels('openrouter', [], async () => new Response('invalid'))).models).toEqual([]);
  });
  it('応答が空・途中切れなら不合格、順位があっても価格が不明なら送らない', async () => {
    const fetchImpl = vi.fn(async url => url.endsWith('models')
      ? list({ ...model, id: 'x:free', pricing: null }, model, { ...model, id: 'b:free' })
      : Response.json({ choices: [{ finish_reason: 'length', message: { content: 'partial' } }] }));
    const r = await generate('public', { allowPublic: true, only: 'kilofree', fetchImpl, scores: [{ model: 'kilofree/x:free' }] });
    expect(r.error).toBe('no-answer');
    expect(r.attempts.map(a => a.error)).toEqual(['incomplete','incomplete']);
  });
  it('公開文献検索は秘密と長すぎる検索語を拒否する', async () => {
    const fetchImpl = vi.fn();
    for (const text of ['a@example.com','x'.repeat(513)]) expect((await papers(text, fetchImpl)).error).toBe('invalid-query');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('状態・引き継ぎ', () => {
  it('GPUは絶対パスの読取り専用コマンドで調べ、異常値と取得不能を除く', () => {
    const run = vi.fn(() => 'GPU 1, 12282, 99\r\nGPU 2, 2048, 0\r\nbad, 4, 5\nbad, N/A, N/A');
    expect(localGPUs(run)).toEqual([{ name: 'GPU 1', totalMiB: 12282, freeMiB: 99 },
      { name: 'GPU 2', totalMiB: 2048, freeMiB: 0 }]);
    expect(isAbsolute(run.mock.calls[0][0])).toBe(true);
    expect(run.mock.calls[0][1]).toEqual(['--query-gpu=name,memory.total,memory.free', '--format=csv,noheader,nounits']);
    expect(localGPUs(() => { throw new Error(); })).toEqual([]);
  });
  it('壊れた直近記録を読んでも在庫の参照を継続する', () => {
    writeFileSync(join(dir(), 'free-ollama.json'), JSON.stringify({ at: String(now), retryAt: 1e25 }));
    writeFileSync(join(dir(), 'free-openrouter.json'), JSON.stringify({ at: now, retryAt: 1e25 }));
    const info = context(dir(), now);
    expect(info.blocked).toEqual([]);
    expect(info.recent).toHaveLength(1);
    expect(info.recent[0].retryAt).toBeNull();
  });
  it('Colab の公式出力だけ取り込み、失敗時は値を維持し翌日は不明とする', () => {
    const usage = 'Current balance: 4.25 compute units\r\nUsage rate: 1.50/hr\r\nActive assignments: 1\r\n';
    expect(importColab(usage, dir(), now)).toMatchObject({ remaining: 4.25, rate: 1.5, active: 1 });
    expect(importColab(usage + 'private', dir(), now)).toBeNull();
    expect(importColab('Error', dir(), now)).toBeNull();
    expect(context(dir(), now).balances[0]).toMatchObject({ state: 'observed', remaining: 4.25, rate: 1.5 });
    expect(context(dir(), now + 86400000).balances[0]).toMatchObject({ state: 'unknown', remaining: null });
    expect(read(join(dir(), 'colab-usage.json'))).not.toContain('private');
  });
  it('古い順位・未来の順位・失敗記録・理由本文を採用しない', () => {
    const models = [{ model: 'openrouter/a:free', ok: true, secs: 5, why: 'secret' }, { model: 'kilofree/x', ok: false }];
    const at = t => new Date(t).toISOString();
    for (const t of [now + 1, now - 7 * 86400000]) expect(recentScores({ models, at: at(t) }, now)).toEqual([]);
    expect(recentScores({ models, at: at(now) }, now)).toEqual([{ model: 'openrouter/a:free', secs: 5 }]);
  });
  it('上限・期限・陳腐化・更新は別扱い。残高不明を有効にしない', () => {
    const base = { observedAt: new Date(now - 10).toISOString(), remaining: 9 };
    const rows = limits({ colab: { ...base, expiresAt: new Date(now + 1000).toISOString() },
      openrouter: { ...base, remaining: 0 }, groq: { ...base, resetAt: new Date(now).toISOString() },
      gemini: { ...base, expiresAt: new Date(now).toISOString() },
      flow: { ...base, observedAt: '2026-12-10T00:00:00Z' } }, now);
    expect(rows.map(r => r.state)).toEqual(['expiring','unknown','unknown','expired','empty']);
    expect(rows[1].remaining).toBeNull();
    expect(limits(null, now)).toEqual([]);
  });
  it('再起動後も待機時間を守り、ログには本文・鍵を残さない', () => {
    record([{ provider: 'kilofree', ms: 5, status: 429, retrySeconds: 80, text: 'secret', why: 'secret' }], dir(), now);
    expect(context(dir(), now + 100).blocked).toEqual(['kilofree']);
    expect(context(dir(), now + 81000).blocked).toEqual([]);
    expect(read(join(dir(), 'free-kilofree.json'))).not.toContain('secret');
  });
  it('一覧は外部アクセスなし。FREE_API_ENDPOINT、鍵の値を出力しない', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ models: [] }));
    const info = await inventory({ env, state: context(dir(), now), fetchImpl });
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([local + 'tags']);
    expect(JSON.stringify(info)).not.toContain(env.OPENROUTER_API_KEY);
  });
  it('料金更新時にも待機中の会社には接続しない。別の会社の429は秒数を保持', async () => {
    record([{ provider: 'kilofree', ms: 4, status: 429, retrySeconds: 180 }], dir(), now);
    const fetchImpl = vi.fn(async url => url.startsWith(local) ? Response.json({ models: [] })
      : new Response('', { status: 429, headers: { 'Retry-After': '120' } }));
    const info = await inventory({ refresh: true, env, state: context(dir(), now), fetchImpl });
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([local + 'tags','https://openrouter.ai/api/v1/models']);
    expect(info.remote[0].priceCheck).toBe('blocked');
    expect(info.remote[1]).toMatchObject({ priceCheck: 'rate', status: 429, retrySeconds: 120 });
    record(info.remote, dir(), now);
    expect(context(dir(), now + 110000).blocked).toEqual(['kilofree','openrouter']);
  });
  it('既存スクリプトを優先し、未設定の端末でも有料を勧めない', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ models: [] }));
    expect((await freeRoute(registry, '内部リンクを確認して', fetchImpl)).route).toBe('existing-script');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect((await freeRoute(registry, '集計プログラムの作成', fetchImpl)).route).toBe('unavailable');
  });
  it('自然な依頼で無料API・音声・GPUの入口に案内し、判定モデルを呼ばない', async () => {
    const fetchImpl = vi.fn();
    for (const task of ['無料APIを探す','無料のLLMを使いたい','GPUの空き容量','音声を文字起こし']) {
      const route = await freeRoute(registry, task, fetchImpl);
      expect(route.registry_lookup.matches[0].name).toBe(task.includes('音声') ? 'free-transcribe' : 'free-resources');
      expect(route.escalation_order).toEqual(['existing-script','free-local']);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('各入口を確認し、案内欠落を検出する', async () => {
    expect((await contract())[0].verdict).toBe('pass');
    expect((await contract(path => path === 'AGENTS.md' ? '' : read(path)))[0].verdict).toBe('fail');
    expect((await contract(path => path === 'AGENTS.md' ? '<!-- agents-map:begin -->' + read(path) : read(path)))[0].verdict).toBe('fail');
  });
  it('別PCの指示を維持し、dry-runは書かず、再配布で重複しない', () => {
    const home = dir(), log = () => {};
    mkdirSync(join(home, '.codex'));
    const target = join(home, '.codex/AGENTS.md');
    writeFileSync(target, '既存の指示\r\n');
    installResources({ home, log, dryRun: true });
    expect(read(target)).toBe('既存の指示\r\n');
    expect(existsSync(join(home, '.gemini'))).toBe(false);
    installResources({ home, log });
    expect(read(target)).toMatch(/^既存の指示\r\n/);
    const again = installResources({ home, log, env: {} });
    expect(again.map(s => s.action)).toEqual(['keep','keep','via-claude','keep','keep']);
    expect(existsSync(join(home, '.config/opencode/AGENTS.md'))).toBe(false);
    for (const { file } of again.filter(s => s.action === 'keep'))
      expect(read(join(home, file)).split('FREE-RESOURCES-HOWTO.md')).toHaveLength(2);
  });
  it('OpenCode 専用の指示が必要な環境と既にある場合はそちらに配る', () => {
    const home = dir(), log = () => {};
    installResources({ home, log, env: { OPENCODE_DISABLE_CLAUDE_CODE: '1' } });
    expect(installResources({ home, log, env: {} }).every(s => s.action === 'keep')).toBe(true);
    for (const file of RESOURCE_FILES) expect(read(join(home, file))).toContain('FREE-RESOURCES-HOWTO.md');
  });
  it('境界の壊れた設定があれば書込み前に停止する', () => {
    const home = dir();
    mkdirSync(join(home, '.grok'));
    writeFileSync(join(home, '.grok/AGENTS.md'), '<!-- web-ios-android:resources -->');
    expect(() => installResources({ home })).toThrow();
    expect(existsSync(join(home, '.codex'))).toBe(false);
  });
  it('文字起こしはURLに接続しない', () => {
    const p = spawnSync(process.platform === 'win32' ? 'python' : 'python3',
      ['-I','-X','utf8','scripts/free-transcribe.py','https://example.invalid/sample.wav'], { encoding: 'utf8', windowsHide: true });
    expect(p.status).toBe(1);
    expect(p.stderr).toContain('Local audio file required');
  });
});
