#!/usr/bin/env node
/**
 * lookup-script.mjs — 定型作業に、既存の scripts/registry.json があるかを表照合する。
 *
 * 既定では LLM を呼ばない（ネットワークも使わない）。
 * 使い方の正本: _docs/SCRIPT-REGISTRY-LOOP.md
 *
 *   node scripts/lookup-script.mjs "内部リンクを確認して"
 *   node scripts/lookup-script.mjs --name verify-internal-links
 *   node scripts/lookup-script.mjs --list
 *   node scripts/lookup-script.mjs --validate
 *   node scripts/lookup-script.mjs --selftest
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LOOKUP,
  lookup,
  lookupByName,
  parseRegistry,
  parseRegistryText,
  validatePaths
} from './lib/script-registry-core.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const DEFAULT_REGISTRY = join(HERE, 'registry.json');

const EXIT = Object.freeze({
  MATCH: 0,
  FAIL: 1,
  NO_MATCH: 2,
  AMBIGUOUS: 3
});

function option(argv, name) {
  const at = argv.lastIndexOf(name);
  return at >= 0 && at + 1 < argv.length ? argv[at + 1] : null;
}

function loadFile(path) {
  if (!existsSync(path)) {
    return { ok: false, errors: [`${path} が見つかりません`] };
  }
  return parseRegistryText(readFileSync(path, 'utf8'));
}

function printHuman(result, jsonMode) {
  if (jsonMode) {
    const payload = {
      status: result.status,
      reason: result.reason,
      matches: result.matches.map((e, i) => ({
        name: e.name,
        path: e.path,
        command: e.command,
        inputs: e.inputs || [],
        description: e.description,
        tests: e.tests,
        requiresApproval: !!e.requiresApproval,
        score: result.scores[i]
      }))
    };
    console.log(JSON.stringify(payload, null, 2));
    return;
  }
  if (result.status === LOOKUP.MATCH) {
    const e = result.matches[0];
    console.log(`match: ${e.name}`);
    console.log(`command: ${e.command}`);
    console.log(`path: ${e.path}`);
    console.log(`tests: ${e.tests}`);
    if (e.requiresApproval) {
      console.log('requiresApproval: true  （承認があるまで実行しないでください）');
    }
    console.log(result.reason);
    return;
  }
  if (result.status === LOOKUP.AMBIGUOUS) {
    console.log('ambiguous: 候補が複数あります。高いモデルはまだ呼ばないでください。');
    for (const e of result.matches) {
      console.log(`- ${e.name}: ${e.command}  (${e.description})`);
    }
    console.log(result.reason);
    console.log('次: 上の名前を --name で指定するか、安い小さなモデルで「既存のどれか」だけ聞いてください。');
    return;
  }
  console.log('no_match: レジストリに該当するスクリプトはありません。');
  console.log(result.reason);
  console.log('次: 高いモデル（Codex / Muse / Claude）に、新しいスクリプトとテストを書いて scripts/registry.json に1行足すことを頼んでください。小さくて作業がはっきりしていれば Muse か Codex 向きです。');
}

function exitFor(status) {
  if (status === LOOKUP.MATCH) return EXIT.MATCH;
  if (status === LOOKUP.AMBIGUOUS) return EXIT.AMBIGUOUS;
  return EXIT.NO_MATCH;
}

function fixtureRegistry() {
  return {
    version: 1,
    scripts: [
      {
        name: 'verify-internal-links',
        path: 'scripts/verify-internal-links.mjs',
        command: 'node scripts/verify-internal-links.mjs',
        inputs: [],
        description: 'site の内部リンク切れを検出する',
        aliases: ['内部リンク', 'リンク切れ', 'site links', 'site:links'],
        tests: 'npm run site:links'
      },
      {
        name: 'generate-hub-dashboard',
        path: 'scripts/generate-hub-dashboard.mjs',
        command: 'node scripts/generate-hub-dashboard.mjs --root . --out site/hub',
        inputs: [],
        description: 'ハブのダッシュボード HTML を生成する',
        aliases: ['ハブダッシュボード', 'hub page', 'hub:page'],
        tests: 'npm run hub:page:selftest'
      },
      {
        name: 'generate-revenue-dashboard',
        path: 'scripts/generate-revenue-dashboard.mjs',
        command: 'node scripts/generate-revenue-dashboard.mjs --root . --out site/hub/revenue',
        inputs: [],
        description: '売上ダッシュボード HTML を生成する',
        aliases: ['売上ダッシュボード', 'revenue page', 'revenue:page'],
        tests: 'npm run revenue:page:selftest'
      }
    ]
  };
}

function selftest() {
  const fails = [];
  const check = (name, ok, detail = '') => {
    if (!ok) fails.push(detail ? `${name}: ${detail}` : name);
  };
  const fx = fixtureRegistry();

  check('空の作業は no_match', lookup(fx, '   ').status === LOOKUP.NO_MATCH);
  check(
    '正確な name は match',
    lookup(fx, 'verify-internal-links').status === LOOKUP.MATCH
      && lookup(fx, 'verify-internal-links').matches[0].name === 'verify-internal-links'
  );
  check(
    '日本語の別名は match',
    lookup(fx, '内部リンク切れを確認して').status === LOOKUP.MATCH
      && lookup(fx, '内部リンク切れを確認して').matches[0].name === 'verify-internal-links'
  );
  check(
    '英単語の全部一致は match',
    lookup(fx, 'please verify internal links').status === LOOKUP.MATCH
      && lookup(fx, 'please verify internal links').matches[0].name === 'verify-internal-links'
  );
  check(
    '無関係な作業は no_match',
    lookup(fx, 'トップページのコピーを書き直して').status === LOOKUP.NO_MATCH
  );
  check(
    'generate dashboard は曖昧（hub と revenue の弱い一致が二つ）',
    lookup(fx, 'generate the dashboard').status === LOOKUP.AMBIGUOUS
      && lookup(fx, 'generate the dashboard').matches.length === 2
  );
  check(
    'ハブの別名は unique match',
    lookup(fx, 'ハブダッシュボードを更新').status === LOOKUP.MATCH
      && lookup(fx, 'ハブダッシュボードを更新').matches[0].name === 'generate-hub-dashboard'
  );
  check(
    '--name は正確一致だけ',
    lookupByName(fx, 'verify-internal-links').status === LOOKUP.MATCH
      && lookupByName(fx, '内部リンク').status === LOOKUP.NO_MATCH
  );

  const bad = parseRegistry({ version: 1, scripts: [{ name: 'Bad_Name', path: 'x.js', command: 'node x.js', description: 'd' }] });
  check('tests 欠落と不正な name を拒否', !bad.ok && bad.errors.some((e) => e.includes('tests')) && bad.errors.some((e) => e.includes('kebab-case')));

  const noParent = parseRegistry({
    version: 1,
    scripts: [{
      name: 'escape-path',
      path: '../secret.mjs',
      command: 'node ../secret.mjs',
      description: 'd',
      tests: 'node ../secret.mjs --selftest'
    }]
  });
  check('.. を含む path を拒否', !noParent.ok && noParent.errors.some((e) => e.includes('path')));

  const dupe = parseRegistry({
    version: 1,
    scripts: [
      { name: 'same-name', path: 'a.mjs', command: 'node a.mjs', description: 'd', tests: 't' },
      { name: 'same-name', path: 'b.mjs', command: 'node b.mjs', description: 'd', tests: 't' }
    ]
  });
  check('name 重複を拒否', !dupe.ok && dupe.errors.some((e) => e.includes('重複')));

  const parsedFx = parseRegistry(fx);
  check('fixture は valid', parsedFx.ok);
  const paths = validatePaths(fx, (p) => p === 'scripts/verify-internal-links.mjs');
  check('欠けている path を見つける', !paths.ok && paths.missing.length === 2);

  const poison = parseRegistry({
    version: 1,
    scripts: [{ name: 'ok-name', path: 'scripts/ok.mjs', command: 'node scripts/ok.mjs', description: 'd' }]
  });
  check('毒（tests なし）で赤になる', !poison.ok);

  // 本物のレジストリも壊れていないこと
  const realPath = DEFAULT_REGISTRY;
  const real = loadFile(realPath);
  check('本物の registry.json が読める', real.ok, real.ok ? '' : (real.errors || []).join(' / '));
  if (real.ok) {
    const realPaths = validatePaths(real.registry, (p) => existsSync(join(ROOT, p)));
    check(
      '本物の registry.json の path が実在する',
      realPaths.ok,
      realPaths.ok ? '' : `欠け: ${realPaths.missing.join(', ')}`
    );
    check('lookup-script 自身が登録されている', real.registry.scripts.some((e) => e.name === 'lookup-script'));
  }

  // 照合の純関数はネットワークを使わない。針は分割して書き、このテスト自身にホスト名が残らないようにする。
  const coreSrc = readFileSync(join(HERE, 'lib/script-registry-core.mjs'), 'utf8');
  const needles = ['openai.com', 'anthropic.com', 'googleapis.com', 'groq.com', 'openrouter.ai', 'opencode.ai'];
  const hit = needles.filter((n) => coreSrc.toLowerCase().includes(n));
  check('照合コードが LLM API ホストを持たない', hit.length === 0, hit.join(', '));

  if (fails.length) {
    console.error('[lookup-script] selftest 失敗:');
    for (const f of fails) console.error(`  - ${f}`);
    process.exit(EXIT.FAIL);
  }
  console.log('[lookup-script] selftest OK');
  process.exit(EXIT.MATCH);
}

function main(argv = process.argv.slice(2)) {
  if (argv.includes('--selftest')) return selftest();
  const jsonMode = argv.includes('--json');
  const registryPath = resolve(option(argv, '--registry') || DEFAULT_REGISTRY);
  const loaded = loadFile(registryPath);
  if (!loaded.ok) {
    console.error((loaded.errors || ['registry を読めません']).join('\n'));
    process.exit(EXIT.FAIL);
  }

  if (argv.includes('--validate')) {
    const paths = validatePaths(loaded.registry, (p) => existsSync(join(ROOT, p)));
    if (!paths.ok) {
      console.error('registry の path が見つかりません:');
      for (const m of paths.missing) console.error(`  - ${m}`);
      process.exit(EXIT.FAIL);
    }
    console.log(`registry OK（${loaded.registry.scripts.length} 件）`);
    process.exit(EXIT.MATCH);
  }

  if (argv.includes('--list')) {
    if (jsonMode) {
      console.log(JSON.stringify(loaded.registry, null, 2));
    } else {
      for (const e of loaded.registry.scripts) {
        const flag = e.requiresApproval ? ' [承認が必要]' : '';
        console.log(`${e.name}${flag}: ${e.command}`);
        console.log(`  ${e.description}`);
      }
    }
    process.exit(EXIT.MATCH);
  }

  const name = option(argv, '--name');
  const taskParts = argv.filter((a, i) => {
    if (a.startsWith('--')) return false;
    const prev = argv[i - 1];
    if (prev === '--name' || prev === '--registry') return false;
    return true;
  });
  const task = taskParts.join(' ').trim();

  if (!name && !task) {
    console.error('使い方: node scripts/lookup-script.mjs "<作業の一言>"');
    console.error('       node scripts/lookup-script.mjs --name <registry-name>');
    console.error('       node scripts/lookup-script.mjs --list');
    console.error('       node scripts/lookup-script.mjs --validate');
    process.exit(EXIT.FAIL);
  }

  const result = name ? lookupByName(loaded.registry, name) : lookup(loaded.registry, task);
  printHuman(result, jsonMode);
  process.exit(exitFor(result.status));
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}

export { EXIT, main };
