#!/usr/bin/env node
// templates/shared/gmail-line/check-gmail-scopes.mjs
//
// Gmail のスコープが「コードの1か所（gmail-scopes.mjs の ROUTES）」と「Cloud の同意画面の今の設定
// （リポ直下の gmail-scopes.json に AI が読んで書き写したもの）」で食い違っていたら CI を赤にする。
//
// ■ 何を赤にするか
//   1. gmail-scopes.json が道（internal / external）の決まりに合わない
//      （スコープの過不足・外部で制限つきスコープ・外部でテスト中＝7日で切れる・道と同意画面の種類が違う）
//   2. --scan で渡したフォルダのコードに、gmail-scopes.mjs 以外で Gmail のスコープ URL が直書きされている
//      （2か所目ができると、片方だけ直して #12 の invalid_scope に戻るため）
//
// ■ 使い方（配布先のリポ直下で）
//   node <このフォルダ>/check-gmail-scopes.mjs --config gmail-scopes.json --scan src
//   node <このフォルダ>/check-gmail-scopes.mjs --selftest
//
// ■ 終了コード: 0 = 合格（根拠つき） / 1 = 赤 / 2 = 測れなかった（設定が無い・読めない・調べたファイルが0件。緑ではない）
//
// ■ この検査が判定しないこと（過信しない）
//   - Cloud の同意画面を直接は読まない。gmail-scopes.json の consentScreen は AI が Cloud（API か内蔵ブラウザ）で
//     読んで書き写した値で、verifiedAt が古ければ今の状態とは限らない。
//   - 実際に refresh token が出るか・送信がスレッドに入るかは測らない（LINE シミュレーションで測る。docs/ai-rules/12）。
//
// ★instrument-core.mjs を import しない: このフォルダは配布先へ丸ごと写す共通部品で、配布先に
//   templates/scripts/lib/ は無い（CLAUDE.md 非交渉ルール6の配布境界）。終了コードの約束は instrument-core の EXIT と同じ。

import { readFileSync, readdirSync, statSync, mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { join, basename, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { checkScopeConfig, findGmailScopesInText } from './gmail-scopes.mjs';

const EXIT = Object.freeze({ PASS: 0, FAIL: 1, INCONCLUSIVE: 2 });
const CODE_EXT = /\.(?:m?js|cjs|ts|tsx|jsx)$/;
const SKIP_DIR = new Set(['node_modules', '.git', 'dist', 'build', '.wrangler']);
const CANONICAL_FILE = 'gmail-scopes.mjs';

function listCodeFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIR.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) listCodeFiles(p, out);
    else if (CODE_EXT.test(name) && !/\.test\.|\.spec\./.test(name)) out.push(p);
  }
  return out;
}

/** @returns {{exit: number, lines: string[]}} */
export function runCheck({ configPath, scanDirs = [] }) {
  const lines = [];
  let config;
  try {
    config = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (e) {
    return {
      exit: EXIT.INCONCLUSIVE,
      lines: [`🟡 ${configPath} を読めませんでした（緑ではありません）: ${e.message}`,
        '   → 測れるようにするには: Cloud の同意画面を読み、route・consentScreen・scopes をこのファイルに書く（形は README）']
    };
  }

  const errors = checkScopeConfig(config);
  for (const e of errors) lines.push(`🔴 設定: ${e}`);

  let scanned = 0;
  for (const dir of scanDirs) {
    let files;
    try {
      files = listCodeFiles(dir);
    } catch (e) {
      lines.push(`🟡 ${dir} を読めませんでした: ${e.message}`);
      return { exit: errors.length ? EXIT.FAIL : EXIT.INCONCLUSIVE, lines };
    }
    for (const f of files) {
      scanned++;
      if (basename(f) === CANONICAL_FILE) continue;
      const found = findGmailScopesInText(readFileSync(f, 'utf8'));
      if (found.length) {
        errors.push(f);
        lines.push(`🔴 直書き: ${f} に ${found.join(', ')}`);
        lines.push(`   → 直し方: ${CANONICAL_FILE} の ROUTES[route].scopes から取る`);
      }
    }
  }
  if (scanDirs.length && scanned === 0) {
    lines.push(`🟡 --scan のフォルダにコードが0件でした（測れていません）: ${scanDirs.join(', ')}`);
    return { exit: errors.length ? EXIT.FAIL : EXIT.INCONCLUSIVE, lines };
  }

  if (errors.length) {
    lines.push('   → この検査が判定しないこと: Cloud の同意画面そのもの（gmail-scopes.json の書き写しを信じる）・実際の送受信');
    return { exit: EXIT.FAIL, lines };
  }
  const cs = config.consentScreen || {};
  lines.push(`✅ 合格: route=${config.route} userType=${cs.userType} status=${cs.publishingStatus || '-'} ` +
    `scopes=${config.scopes.length} 件・調べたコード ${scanned} 件（設定の読み取り日 ${cs.verifiedAt || '不明'}）`);
  if (!cs.verifiedAt) lines.push('   ⏳ consentScreen.verifiedAt がありません。いつ Cloud を読んだ値か分かりません');
  return { exit: EXIT.PASS, lines };
}

function selftest() {
  const root = mkdtempSync(join(tmpdir(), 'gmail-scopes-selftest-'));
  const good = {
    route: 'external',
    consentScreen: { userType: 'external', publishingStatus: 'production', verifiedAt: '2026-12-05' },
    scopes: ['https://www.googleapis.com/auth/gmail.send']
  };
  const cases = [
    { name: '正しい外部向けの設定は緑', config: good, files: { 'a.mjs': 'export const x = 1;' }, want: EXIT.PASS },
    { name: '外部でテスト中は赤（7日で切れる）', config: { ...good, consentScreen: { ...good.consentScreen, publishingStatus: 'testing' } }, files: { 'a.mjs': '' }, want: EXIT.FAIL },
    { name: '外部で gmail.modify は赤', config: { ...good, scopes: [...good.scopes, 'https://www.googleapis.com/auth/gmail.modify'] }, files: { 'a.mjs': '' }, want: EXIT.FAIL },
    { name: '内部の道なのに同意画面が外部は赤', config: { ...good, route: 'internal', scopes: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.send'] }, files: { 'a.mjs': '' }, want: EXIT.FAIL },
    { name: 'コードへの直書きは赤', config: good, files: { 'auth.ts': "const s = 'https://www.googleapis.com/auth/gmail.send';" }, want: EXIT.FAIL },
    { name: '正本ファイル内のスコープは数えない', config: good, files: { [CANONICAL_FILE]: "'https://www.googleapis.com/auth/gmail.send'" }, want: EXIT.PASS },
    { name: '設定が無いと測れない（2）', config: null, files: { 'a.mjs': '' }, want: EXIT.INCONCLUSIVE },
    { name: 'コードが0件だと測れない（2）', config: good, files: {}, want: EXIT.INCONCLUSIVE }
  ];
  const fails = [];
  try {
    cases.forEach((c, i) => {
      const dir = join(root, String(i));
      const src = join(dir, 'src');
      mkdirSync(src, { recursive: true });
      for (const [n, body] of Object.entries(c.files)) writeFileSync(join(src, n), body);
      const configPath = join(dir, 'gmail-scopes.json');
      if (c.config) writeFileSync(configPath, JSON.stringify(c.config));
      const r = runCheck({ configPath, scanDirs: [src] });
      if (r.exit !== c.want) fails.push(`${c.name}: exit ${r.exit}（期待 ${c.want}）\n    ${r.lines.join('\n    ')}`);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  if (fails.length) {
    console.error(`selftest 失敗 ${fails.length}/${cases.length}:\n- ${fails.join('\n- ')}`);
    return EXIT.FAIL;
  }
  console.log(`selftest 合格 ${cases.length}/${cases.length}（毒を入れると赤・測れないと2になることを確認）`);
  return EXIT.PASS;
}

function main(argv) {
  if (argv.includes('--selftest')) return selftest();
  let configPath = 'gmail-scopes.json';
  const scanDirs = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--config') configPath = argv[++i];
    else if (argv[i] === '--scan') scanDirs.push(argv[++i]);
  }
  const r = runCheck({ configPath: resolve(configPath), scanDirs: scanDirs.map((d) => resolve(d)) });
  console.log(r.lines.join('\n'));
  return r.exit;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
