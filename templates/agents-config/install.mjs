#!/usr/bin/env node
// install.mjs — Claude 以外の AI ツールが「AGENTS.md を読む・外向きの操作をしない」ための設定ファイルを、対象リポの直下に置く。
//
// なぜ要るか（2026-12-05 監査「Claude 以外の AI に決まりが届いていない穴」）:
//   Codex・Antigravity・OpenCode・Gemini CLI は CLAUDE.md と .claude/hooks を読まない。決まりが届く道は AGENTS.md と各ツールの設定だけ。
//   Gemini CLI は既定で GEMINI.md しか読まず（https://geminicli.com/docs/cli/gemini-md/）、OpenCode の権限は opencode.json に書く
//   （https://opencode.ai/docs/config/）。dispatch.py 経由の仕事は dispatch が止めるが、人や AI がそのツールを直接開くと何も止めない。
// 置くもの（無いときだけ。あれば上書きせず、足りない所を知らせる）:
//   GEMINI.md      … `@AGENTS.md` を読む入口（Gemini CLI は中身を取り込み、Antigravity は場所を示すだけ＝二重に読まない）
//   opencode.json  … dispatch.py の OPENCODE_BASH_DENY 等から書き出した bash の拒否（正本は dispatch.py。写しのずれは Python のテストが赤）
// 使い方:
//   node templates/agents-config/install.mjs [対象リポ]            # 既定: cwd
//   node templates/agents-config/install.mjs [対象リポ] --dry-run  # 何を置くか・何が足りないかだけ表示
// 終了コード: 0 = 置いた／揃っている（差分があっても知らせるだけ） / 1 = 対象が無い・既存の opencode.json が JSON として読めない
// 判定しないこと: 既存の GEMINI.md の中身が正しいか（AGENTS.md を指しているかだけ見る）・ツールが実際にその設定を読んだか。

import { existsSync, readFileSync, writeFileSync, mkdirSync, lstatSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const FILES = Object.freeze(['GEMINI.md', 'opencode.json']);

// --resources-global 専用。各リポの中身や権限設定は変えない。参照先はこのキット1か所。
export const RESOURCE_FILES = [
  '.codex/AGENTS.md', '.gemini/GEMINI.md', '.config/opencode/AGENTS.md',
  '.claude/CLAUDE.md', '.grok/AGENTS.md'
];
const START = '<!-- web-ios-android:resources -->';
const END = '<!-- /web-ios-android:resources -->';

export function installResources({ home = homedir(), kit = resolve(HERE, '../..'), dryRun = false, log = console.log, env = process.env } = {}) {
  const guide = join(kit, 'docs/ai-workflows/FREE-RESOURCES-HOWTO.md');
  const command = join(kit, 'scripts/free-resources.mjs');
  if (![guide, command].every(existsSync)) throw new Error('共通の手順書または実行ファイルがありません');
  const block = [START,
    '開発・制作で外部APIやLLM、GPUを選ぶ前に、共通手順 `' + guide + '` を読み、',
    '`node "' + command + '"` で既存の無料枠・端末内処理・契約特典を確認する。',
    '既定は端末内。非公開情報・鍵は送らない。追加課金、枠の購入、無許可の外部送信はしない。',
    '結果と未確認の範囲を引き継ぐ。参照先が無い場合もこの制約を守る。', END];
  // OpenCode は専用 AGENTS.md が無い場合、Claude の既存指示を読む。新規作成でこの継承を切らない。
  const useClaude = !env.OPENCODE_DISABLE_CLAUDE_CODE_PROMPT && !env.OPENCODE_DISABLE_CLAUDE_CODE;
  const steps = RESOURCE_FILES.map(file => {
    const dest = join(home, file);
    for (let dir = dirname(dest); dir !== resolve(home) && dir !== dirname(dir); dir = dirname(dir)) {
      if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('リンク先には配布しません: ' + file);
    }
    const info = lstatSync(dest, { throwIfNoEntry: false });
    if (file === '.config/opencode/AGENTS.md' && !info && useClaude)
      return { file, action: 'via-claude' };
    if (info && (!info.isFile() || info.nlink !== 1)) throw new Error('通常ファイルではありません: ' + file);
    const old = info ? readFileSync(dest, 'utf8') : '';
    if (old.includes('\uFFFD') || old.includes('\0')) throw new Error('UTF-8 を確認できません: ' + file);
    const nl = old.includes('\r\n') ? '\r\n' : '\n';
    const text = block.join(nl);
    const first = old.indexOf(START), end = old.indexOf(END);
    if ((first < 0) !== (end < 0) || end < first || first !== old.lastIndexOf(START) || end !== old.lastIndexOf(END))
      throw new Error('共通設定の境界が壊れています: ' + file);
    const next = first < 0 ? old + (old && !old.endsWith('\n') ? nl : '') + text + nl
      : old.slice(0, first) + text + old.slice(end + END.length);
    return { file, dest, old, next, action: old === next ? 'keep' : info ? 'update' : 'create' };
  });
  return steps.map(({ file, dest, old, next, action }) => {
    if (!dryRun && (action === 'create' || action === 'update')) {
      mkdirSync(dirname(dest), { recursive: true });
      if (action === 'update') {
        const tmp = dest + '.' + randomUUID() + '.tmp';
        writeFileSync(tmp, next, { flag: 'wx', mode: 0o600 });
        if (readFileSync(dest, 'utf8') !== old) throw new Error('同時変更: ' + file);
        renameSync(tmp, dest);
      } else {
        writeFileSync(dest, next, { flag: 'wx', mode: 0o600 });
      }
      if (readFileSync(dest, 'utf8') !== next) throw new Error('書込み後の不一致: ' + file);
    }
    log('[agents-config] ' + (dryRun ? 'dry-run ' : '') + action + ' ' + file);
    return { file, action };
  });
}

/** 既存の opencode.json に、配布する拒否の型のうち欠けているもの（同じ型が deny でないものも欠けと数える）。 */
export function missingOpencodeRules(existing, wanted) {
  const have = existing?.permission?.bash;
  const want = wanted?.permission?.bash || {};
  if (have === 'deny') return [];
  const obj = have && typeof have === 'object' ? have : {};
  return Object.entries(want).filter(([pat, act]) => obj[pat] !== act).map(([pat, act]) => `${pat}: ${act}`);
}

/**
 * 対象リポに置く計画を立てる（純関数に近い。読むだけ）。
 * @returns {{file:string, action:'create'|'keep'|'differs', note?:string}[]}
 */
export function plan(target, templateDir = HERE) {
  const out = [];
  for (const f of FILES) {
    const dest = join(target, f);
    if (!existsSync(dest)) { out.push({ file: f, action: 'create' }); continue; }
    const text = readFileSync(dest, 'utf8');
    if (f === 'GEMINI.md') {
      out.push(/@AGENTS\.md|AGENTS\.md/.test(text) ? { file: f, action: 'keep' } : { file: f, action: 'differs', note: 'AGENTS.md を指していない（Gemini CLI に決まりが届かない）。先頭に `@AGENTS.md` の1行を足す' });
      continue;
    }
    let existing;
    try { existing = JSON.parse(text); } catch (e) { throw new Error(`${dest} が JSON として読めないので触りません: ${e.message}`); }
    const missing = missingOpencodeRules(existing, JSON.parse(readFileSync(join(templateDir, f), 'utf8')));
    out.push(missing.length ? { file: f, action: 'differs', note: `permission.bash に配布の型が ${missing.length} 個足りない（例: ${missing.slice(0, 3).join(' / ')}）` } : { file: f, action: 'keep' });
  }
  return out;
}

/** 置く（テストからも呼ぶ）。 */
export function install({ target = process.cwd(), dryRun = false, templateDir = HERE, log = console.log } = {}) {
  const root = resolve(target);
  if (!existsSync(root)) throw new Error(`対象が無い: ${root}`);
  const steps = plan(root, templateDir);
  for (const s of steps) {
    if (s.action === 'create') {
      log(`[agents-config] ${dryRun ? '置く予定' : '置いた'}: ${join(root, s.file)}`);
      if (!dryRun) writeFileSync(join(root, s.file), readFileSync(join(templateDir, s.file)));
    } else if (s.action === 'keep') {
      log(`[agents-config] 既にある（そのまま）: ${s.file}`);
    } else {
      log(`[agents-config] ★既にあるが違う（上書きしない）: ${s.file} — ${s.note}`);
    }
  }
  return steps;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  try {
    if (args.includes('--resources-global')) {
      if (args.some(arg => !['--resources-global', '--dry-run'].includes(arg))) throw new Error('共通設定の対象はユーザーホームのみ');
      installResources({ dryRun: args.includes('--dry-run') });
    } else {
      install({ target: args.find((a) => !a.startsWith('--')) || process.cwd(), dryRun: args.includes('--dry-run') });
    }
  } catch (e) {
    console.error(`[agents-config] ${e.message}`);
    process.exit(1);
  }
}
