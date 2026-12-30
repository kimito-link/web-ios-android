#!/usr/bin/env node
// build-plugin.mjs — このリポの hook を claude.ai のプラグイン（plugins/web-ios-android-guards）にして、
// クラウドのスレッドでも動くようにする。正本は .claude/settings.json（hook の一覧）と web-ios-android-relay.mjs（中継）で、
// プラグインの中身はこのスクリプトが作る写し。手で直さない。
//
// ■ なぜ要るか（2026-12-30 実測）
//   claude.ai のプロジェクトのクラウドスレッドは、~/.claude/settings.json も、リポの .claude/settings.json の hooks も読まない
//   （公式 https://code.claude.com/docs/en/claude-projects 「Hooks in .claude/settings.json: Not run」、
//    https://code.claude.com/docs/en/hooks 「Cloud sessions don't read your local ~/.claude/settings.json」）。
//   setup.sh が ~/.claude/settings.json に入れていた hook は、このスレッドで1回も起動していなかった（中継に記録を足して確かめた: 0回）。
//   一方、claude.ai のアカウントに入れたプラグインの hook は起動していた（Stripe プラグインの PostToolBatch が記録された）。
//   ⟹ hook を届ける道はアカウントのプラグイン（https://claude.ai/customize/plugins でマーケットプレイス kimito-link/web-ios-android を足す）。
//
// ■ 作るもの
//   plugins/web-ios-android-guards/.claude-plugin/plugin.json
//   plugins/web-ios-android-guards/hooks/hooks.json   … .claude/settings.json の各 hook を `node "${CLAUDE_PLUGIN_ROOT}/relay.mjs" <名前>` に置き換えたもの
//   plugins/web-ios-android-guards/relay.mjs          … web-ios-android-relay.mjs と同じ中身（中継が checkout を探して最新の hook を走らせる）
//   .claude-plugin/marketplace.json                    … このリポをマーケットプレイスとして足せるようにする
//   PC では install.mjs の relay 行と二重に走らないよう、relay の pluginDuplicatesUserRelay がプラグイン側を止める。
//
// 使い方: node templates/hooks-relay/build-plugin.mjs          … 作り直す
//         node templates/hooks-relay/build-plugin.mjs --check  … 写しが正本とずれていたら exit 1（テストが呼ぶ）

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectHookEntries, RELAY_FILE } from './install.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '..', '..');
export const PLUGIN_NAME = 'web-ios-android-guards';
export const PLUGIN_DIR = join('plugins', PLUGIN_NAME);
const RELAY_IN_PLUGIN = '${CLAUDE_PLUGIN_ROOT}/relay.mjs';

/** .claude/settings.json の hooks から、プラグインの hooks.json の中身を作る（純関数）。 */
export function pluginHooks(projectSettings) {
  const hooks = {};
  for (const e of projectHookEntries(projectSettings)) {
    const groups = (hooks[e.event] ||= []);
    let group = groups.find((g) => g.matcher === e.matcher);
    if (!group) {
      group = e.matcher === undefined ? { hooks: [] } : { matcher: e.matcher, hooks: [] };
      groups.push(group);
    }
    const h = { type: 'command' };
    if (e.if !== undefined) h.if = e.if;
    h.command = `node "${RELAY_IN_PLUGIN}" ${e.hookName}`;
    if (e.timeout !== undefined) h.timeout = e.timeout;
    if (e.statusMessage !== undefined) h.statusMessage = e.statusMessage;
    group.hooks.push(h);
  }
  return {
    description: 'web-ios-android の決まりを守らせる hook（クラウドのスレッド用）。build-plugin.mjs が .claude/settings.json から作る写し。手で直さない。',
    hooks,
  };
}

const json = (o) => JSON.stringify(o, null, 2) + '\n';

/** 作るべきファイル（リポ直下からの相対パス → 中身）。 */
export function expectedFiles(repoRoot = REPO_ROOT) {
  const settings = JSON.parse(readFileSync(join(repoRoot, '.claude', 'settings.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  return {
    [join(PLUGIN_DIR, '.claude-plugin', 'plugin.json')]: json({
      name: PLUGIN_NAME,
      displayName: 'web-ios-android の決まり',
      description: '人に確認を求めない・試さず完了と言わない・本人の決まりを記録する・外向きの操作の前に CLAUDE.md を読む、などを hook で止める。クラウドのスレッドでも効く。',
      version: String(pkg.version || '0.0.0'),
      author: { name: 'kimito-link', url: 'https://github.com/kimito-link' },
      repository: 'https://github.com/kimito-link/web-ios-android',
      license: 'MIT',
    }),
    [join(PLUGIN_DIR, 'hooks', 'hooks.json')]: json(pluginHooks(settings)),
    [join(PLUGIN_DIR, 'relay.mjs')]: readFileSync(join(HERE, RELAY_FILE), 'utf8'),
    [join('.claude-plugin', 'marketplace.json')]: json({
      name: 'kimito-link',
      description: 'kimito-link のプラグイン。web-ios-android の決まりを claude.ai のクラウドのスレッドでも守らせる hook。',
      owner: { name: 'kimito-link', url: 'https://github.com/kimito-link' },
      plugins: [{ name: PLUGIN_NAME, source: `./${PLUGIN_DIR.replace(/\\/g, '/')}`, description: 'web-ios-android の決まりを守らせる hook（クラウドのスレッド用）' }],
    }),
  };
}

/** 正本とずれている写しの一覧（無い・中身が違う）。 */
export function driftedFiles(repoRoot = REPO_ROOT) {
  return Object.entries(expectedFiles(repoRoot))
    .filter(([rel, body]) => {
      const p = join(repoRoot, rel);
      return !existsSync(p) || readFileSync(p, 'utf8') !== body;
    })
    .map(([rel]) => rel);
}

export function build(repoRoot = REPO_ROOT) {
  const files = expectedFiles(repoRoot);
  for (const [rel, body] of Object.entries(files)) {
    const p = join(repoRoot, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, body, 'utf8');
  }
  return Object.keys(files);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const drift = driftedFiles();
    if (drift.length) {
      console.error(`プラグインの写しが正本（.claude/settings.json・${RELAY_FILE}）とずれています。node templates/hooks-relay/build-plugin.mjs で作り直してください:\n  ${drift.join('\n  ')}`);
      process.exit(1);
    }
    console.log('プラグインの写しは正本と一致しています。');
  } else {
    for (const f of build()) console.log(`書きました: ${f}`);
  }
}
