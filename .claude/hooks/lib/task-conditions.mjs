#!/usr/bin/env node
// 作業の条件の置き場所と道具（guard-task-conditions.mjs が読む）。
//
// なぜ要るか（2026-12-29 りんく「いったことが守られないのが続出」）:
//   本人が「拡張を完全にしてから申請」と言ったのに、確認が残ったまま申請の作業へ進んだ（返信サジェスト）。
//   12/24 の仕組み（guard-decision-recorded・inject-decisions-for-task）は「全体の決まり」しか見ていない。
//   「この作業の条件・順番（〜してから・〜までは〜しない）」は書く場所も、外へ出す前に照らし合わせる所も無かった。
//   そこで条件を1か所に書かせ（Stop で書くまで終わらせない）、その条件が止める操作の直前に機械で照らし合わせる。
//   済みの印は「検査のコマンドが成功した」ときだけ付けられる（AI の言葉だけでは外れない。12/29 会議の qwen 案）。
//
// 置き場所（最初に当たったもの）:
//   1. 環境変数 TASK_CONDITIONS_PATH
//   2. クラウドのプロジェクトの共有フォルダ /mnt/project-files/.agent/task-conditions.json（スレッドが替わっても残る）
//   3. 作業中のリポの .agent/task-conditions.json（無ければ ~/.claude/task-conditions.json）
//
// 使い方（AI が Bash で呼ぶ）:
//   node <kit>/.claude/hooks/lib/task-conditions.mjs add --text "<本人の言葉そのまま>" --blocks "<止める操作の正規表現>" [--until "<何が済めば外れるか>"]
//   node <kit>/.claude/hooks/lib/task-conditions.mjs done --id <id> --check "<済んだことを確かめるコマンド>"   # 終了コード0のときだけ済みにする
//   node <kit>/.claude/hooks/lib/task-conditions.mjs drop --id <id> --reason "本人: <条件を外した本人の言葉>"
//   node <kit>/.claude/hooks/lib/task-conditions.mjs list
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, accessSync, constants } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { findRepoRoot } from './transcript-reads.mjs';

export const SHARED_DIR = '/mnt/project-files';

function writable(dir) {
  try {
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** 条件の台帳の場所。 */
export function storePath(cwd = process.cwd(), env = process.env) {
  if (env.TASK_CONDITIONS_PATH) return env.TASK_CONDITIONS_PATH;
  const shared = env.TASK_CONDITIONS_SHARED_DIR ?? SHARED_DIR;
  if (shared && existsSync(shared) && writable(shared)) return join(shared, '.agent', 'task-conditions.json');
  const root = findRepoRoot(cwd);
  return root ? join(root, '.agent', 'task-conditions.json') : join(homedir(), '.claude', 'task-conditions.json');
}

export function load(path) {
  try {
    const d = JSON.parse(readFileSync(path, 'utf8'));
    return Array.isArray(d?.conditions) ? d.conditions : [];
  } catch {
    return [];
  }
}

function save(path, conditions) {
  mkdirSync(dirname(path), { recursive: true });
  // 他のリポに置いたときに作業ツリーを汚さない（未追跡ファイルにしない）
  const gi = join(dirname(path), '.gitignore');
  if (!existsSync(gi)) writeFileSync(gi, 'task-conditions.json\n*.tmp\n.gitignore\n', 'utf8'); // 自分自身も無視（2026-12-30 別AIレビュー）
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ schema: 1, conditions }, null, 1) + '\n', 'utf8');
  renameSync(tmp, path);
}

/** まだ済んでいない条件。 */
export const openConditions = (list) => list.filter((c) => c && c.status === 'open');

/** 正規表現として使えるか（使えない blocks は文字そのままで当てる）。 */
export function blocksRegex(blocks) {
  const literal = () => new RegExp(String(blocks ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') || '(?!)', 'i');
  try {
    const re = new RegExp(blocks, 'i');
    if (!re.test('')) return re;
    // 空に当たる形: まず空の選択肢を外す（"|申請" → "申請"。2026-12-30 別AIレビュー: 文字そのままにすると「申請」を止められなかった）
    const trimmed = String(blocks).split('|').filter((x) => x.trim()).join('|');
    if (trimmed) {
      const re2 = new RegExp(trimmed, 'i');
      if (!re2.test('')) return re2;
    }
    return literal(); // ".*" など、外しても空に当たる形は文字そのまま（add が受け付けないので、手で書いたときだけ）
  } catch {
    return literal();
  }
}

function parseArgs(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) o[a.slice(2)] = argv[i + 1] ?? '', i++;
    else o._.push(a);
  }
  return o;
}

export function run(argv, { cwd = process.cwd(), env = process.env, now = () => new Date().toISOString() } = {}) {
  const a = parseArgs(argv);
  const cmd = a._[0];
  const path = storePath(cwd, env);
  const list = load(path);
  if (cmd === 'list' || !cmd) {
    const open = openConditions(list);
    return { code: 0, out: open.length ? open.map((c) => `${c.id}: ${c.text}（止める操作: /${c.blocks}/${c.until ? `・外れる条件: ${c.until}` : ''}）`).join('\n') : '開いている条件はありません' };
  }
  if (cmd === 'add') {
    let empty = false;
    try {
      empty = !!a.blocks && new RegExp(a.blocks).test('');
    } catch {}
    if (empty) return { code: 1, out: '--blocks が空の文字に当たります（"|申請" の形）。"申請|submit" のように書いてください' };
    if (!a.text || !a.blocks) return { code: 1, out: 'add には --text（本人の言葉）と --blocks（止める操作の正規表現。例: "申請|submit|審査|webstore"）が要ります' };
    const id = `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    list.push({ id, text: a.text, blocks: a.blocks, until: a.until || '', status: 'open', at: now(), cwd });
    save(path, list);
    return { code: 0, out: `条件を記録しました: ${id}（${path}）` };
  }
  const c = list.find((x) => x.id === a.id);
  if (!c) return { code: 1, out: `条件 ${a.id || '(id なし)'} がありません。list で id を見てください` };
  if (cmd === 'done') {
    if (!a.check) return { code: 1, out: 'done には --check "<済んだことを確かめるコマンド>" が要ります（成功したときだけ済みにします）' };
    const r = spawnSync(a.check, { shell: true, cwd, encoding: 'utf8', timeout: 10 * 60 * 1000 });
    const tail = `${r.stdout || ''}${r.stderr || ''}`.slice(-600);
    if (r.status !== 0) return { code: 1, out: `検査が失敗したので済みにしません（終了コード ${r.status}）。\n${tail}` };
    Object.assign(c, { status: 'done', doneAt: now(), evidence: { check: a.check, exit: 0, tail } });
    save(path, list);
    return { code: 0, out: `済みにしました: ${c.id}` };
  }
  if (cmd === 'drop') {
    if (!/^本人\s*[:：]\s*\S/.test(a.reason || '')) return { code: 1, out: 'drop は本人が条件を外したときだけ。--reason "本人: <その言葉>" が要ります' };
    Object.assign(c, { status: 'dropped', droppedAt: now(), reason: a.reason });
    save(path, list);
    return { code: 0, out: `外しました: ${c.id}` };
  }
  return { code: 1, out: `知らないコマンドです: ${cmd}（add / done / drop / list）` };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const r = run(process.argv.slice(2));
  process.stdout.write(r.out + '\n');
  process.exit(r.code);
}
