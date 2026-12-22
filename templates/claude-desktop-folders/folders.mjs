#!/usr/bin/env node
/**
 * folders.mjs — Claude アプリ（デスクトップ）の Remote Control 登録フォルダを、画面なし・読むだけで調べて判定する。
 *
 * ■ なぜ要るか（2026-12-03・Issue #296）
 *   登録フォルダが上限6個に達し、外す操作を AI ができずりんくに手作業を頼んだ。Claude アプリは自分の画面を
 *   画面取り込みから隠すので computer use では押せない。しかも司令塔は登録状況を確かめずに「外す候補」を推測で出した
 *   （出した2つは実際は6個に入っていなかった）。⟹ 一覧を AI が読み、外す/足さないを推測なしで決められるようにする。
 *
 * ■ 何をするか（どれもファイルを書き換えない。書くのは自分の状態ファイルだけ）
 *   scan（既定）: Claude アプリのデータフォルダ（Windows %APPDATA%\Claude ほか）の設定 JSON と Local Storage を読み、
 *                 「フォルダの絶対パスが入っている場所（ファイル＋キー）」を全部並べる。どこに登録一覧があるかの調査用。
 *   --list '<JSON配列>'  : list_devices などで分かった登録フォルダを渡す。scan の候補のうち中身が一致する場所に ★ を付ける。
 *   --plan <フォルダ>     : そのフォルダを新しく登録すべきか判定する（親が既に入っていれば skip・空きがあれば add・
 *                           満杯なら「他の登録の中に含まれていて外しても困らないもの」を外す候補に出す。無ければ親の登録を勧める）。
 *   結果は ~/.ai-runs/claude-desktop-folders/state.json に書く（Remote Control で走らせ、AI がそれを読む）。
 *
 * ■ この道具が判定しないこと
 *   どのキーがアプリの「本当の」登録一覧かは、--list との一致でしか確かめない（一致しなければ ★ は付かない）。
 *   ファイルを書き換えて外す操作はしない（アプリ起動中の上書きは消される／壊れる恐れ。外し方は README）。
 *
 * 使い方:
 *   node folders.mjs                                  # 調べるだけ
 *   node folders.mjs --list '["C:\\\\Users\\\\info\\\\github"]' --plan "C:\\Users\\info\\github\\line-bot"
 *   node folders.mjs --root <データフォルダ>           # 既定以外の場所を読む（試験用にも使う）
 *   node folders.mjs --limit 6                         # 上限（既定 6）
 * 終了コード: 0 = 調べ終えた / 2 = データフォルダが無い（測れなかった）
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_LIMIT = 6;
const SKIP_DIRS = new Set([
  'cache', 'code cache', 'gpucache', 'dawncache', 'dawngraphitecache', 'dawnwebgpucache', 'grshadercache', 'shadercache',
  'indexeddb', 'blob_storage', 'crashpad', 'logs', 'service worker', 'vm_bundles', 'claude-code', 'claude-code-vm',
  'node_modules', 'session storage', 'webstorage', 'sentry', 'network',
]);
const MAX_JSON = 4 * 1024 * 1024;
const MAX_LEVELDB = 16 * 1024 * 1024;

/** Claude アプリのデータフォルダの候補（存在するものだけ返す） */
export function dataDirs(env = process.env, platform = process.platform, home = homedir()) {
  const c = [];
  if (platform === 'win32') {
    if (env.APPDATA) c.push(join(env.APPDATA, 'Claude'));
    if (env.LOCALAPPDATA) c.push(join(env.LOCALAPPDATA, 'AnthropicClaude'), join(env.LOCALAPPDATA, 'Claude'));
  } else if (platform === 'darwin') {
    c.push(join(home, 'Library', 'Application Support', 'Claude'));
  } else {
    c.push(join(env.XDG_CONFIG_HOME || join(home, '.config'), 'Claude'));
  }
  return c.filter((d) => existsSync(d));
}

/** 絶対パスらしい文字列か（Windows のドライブ・UNC・POSIX の / 始まり） */
export function looksLikePath(s) {
  if (typeof s !== 'string' || s.length < 3 || s.length > 400 || /[\n\r]/.test(s)) return false;
  if (/^[A-Za-z]:[\\/]/.test(s) || /^\\\\[^\\]+\\/.test(s)) return true;
  if (/^\/(Users|home|mnt|Volumes|media|srv|opt|var|tmp|workspace)\//.test(s)) return true;
  return false;
}

/** 比べるための形にそろえる（区切りを /・末尾の / を外す・Windows 形は小文字） */
export function norm(p) {
  let s = String(p).trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (/^[A-Za-z]:/.test(s) || s.startsWith('//')) s = s.toLowerCase();
  return s;
}

/** a が b と同じか、b の中にあるか */
export function isInside(a, b) {
  const x = norm(a); const y = norm(b);
  return x === y || x.startsWith(`${y}/`);
}

/** JSON の中のパス文字列を { key, value } で全部拾う。配列の番号は [*] にそろえる */
export function collectPaths(obj, key = '') {
  const out = [];
  if (typeof obj === 'string') { if (looksLikePath(obj)) out.push({ key: key || '(値)', value: obj }); return out; }
  if (Array.isArray(obj)) { for (const v of obj) out.push(...collectPaths(v, `${key}[*]`)); return out; }
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      if (looksLikePath(k)) out.push({ key: `${key}{キー}`, value: k });
      out.push(...collectPaths(v, key ? `${key}.${k}` : k));
    }
  }
  return out;
}

/** leveldb などの生バイトから Windows／POSIX のパスを拾う（UTF-8 と UTF-16LE〈奇数・偶数の両方の位置〉で読む） */
export function rawPaths(buf) {
  const found = new Set();
  const re = /(?:[A-Za-z]:\\{1,2}|\/(?:Users|home|mnt|Volumes)\/)[^"'<>|*?\x00-\x1f]{1,300}/g;
  for (const text of [buf.toString('utf8'), buf.toString('utf16le'), buf.subarray(1).toString('utf16le')]) {
    for (const m of text.matchAll(re)) found.add(m[0].replace(/\\\\/g, '\\').replace(/[\\/,;\])}\s]+$/, ''));
  }
  return [...found].filter(looksLikePath);
}

function walk(dir, depth, files) {
  let ents = [];
  try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      const lower = e.name.toLowerCase();
      if (lower === 'local storage' || lower === 'leveldb') { walk(p, depth, files); continue; }
      if (depth > 0 && !SKIP_DIRS.has(lower)) walk(p, depth - 1, files);
    } else if (e.isFile()) files.push(p);
  }
}

/** データフォルダを読み、パスの入っている場所を { file, key, values[] } の一覧にする */
export function scan(root) {
  const files = [];
  walk(root, 3, files);
  const groups = new Map();
  const add = (file, key, value) => {
    const id = `${file}\u0000${key}`;
    if (!groups.has(id)) groups.set(id, { file: file.slice(root.length + 1) || file, key, values: [] });
    const g = groups.get(id);
    if (!g.values.includes(value)) g.values.push(value);
  };
  const errors = [];
  for (const f of files) {
    let size = 0;
    try { size = statSync(f).size; } catch { continue; }
    const lower = f.toLowerCase();
    try {
      if (lower.endsWith('.json') && size <= MAX_JSON) {
        let data;
        try { data = JSON.parse(readFileSync(f, 'utf8')); } catch { continue; }
        for (const h of collectPaths(data)) add(f, h.key, h.value);
      } else if (/[\\/]leveldb[\\/][^\\/]+\.(log|ldb)$/.test(lower) && size <= MAX_LEVELDB) {
        for (const v of rawPaths(readFileSync(f))) add(f, '(leveldb の生データ)', v);
      }
    } catch (e) { errors.push(`${f}: ${e.message}`); }
  }
  const list = [...groups.values()].sort((a, b) => b.values.length - a.values.length);
  return { groups: list, errors, filesRead: files.length };
}

/** 登録一覧（list）と同じ中身の場所に match を付ける */
export function markMatches(groups, list) {
  if (!list?.length) return groups;
  const want = new Set(list.map(norm));
  return groups.map((g) => {
    const have = new Set(g.values.map(norm));
    const all = [...want].every((w) => have.has(w));
    return { ...g, match: all ? (have.size === want.size ? 'exact' : 'contains') : undefined };
  });
}

/** 登録の中で、別の登録の中に含まれていて外しても困らないもの */
export function redundant(registered) {
  return registered.filter((r, i) => registered.some((o, j) => j !== i && norm(o) !== norm(r) && isInside(r, o)));
}

/** target を登録すべきかの判定 */
export function plan(registered, target, limit = DEFAULT_LIMIT) {
  const covering = registered.find((r) => isInside(target, r));
  if (covering) return { action: 'skip', reason: `親（または同じ）フォルダ ${covering} が既に登録されている。足さない`, coveredBy: covering, used: registered.length, limit };
  const removable = redundant(registered);
  const children = registered.filter((r) => isInside(r, target));
  if (children.length) {
    return { action: 'add-replace', reason: `${target} は登録済み ${children.length} 件の親。親を足し、中の ${children.length} 件を外す`, remove: children, used: registered.length, limit };
  }
  if (registered.length < limit) return { action: 'add', reason: `空きあり（${registered.length}/${limit}）`, used: registered.length, limit };
  if (removable.length) return { action: 'remove-then-add', reason: '満杯。別の登録の中に含まれているものを外せば空く', remove: removable, used: registered.length, limit };
  return { action: 'full', reason: `満杯（${registered.length}/${limit}）で、外しても困らない重複が無い。個別リポではなく親フォルダ（例: github）を1つ登録し、中のリポの登録を外す`, used: registered.length, limit };
}

function parseArgs(argv) {
  const a = { limit: DEFAULT_LIMIT };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--root') a.root = argv[++i];
    else if (k === '--list') {
      const raw = argv[++i];
      let v;
      try { v = JSON.parse(raw ?? ''); } catch { v = null; }
      if (!Array.isArray(v)) throw new Error(`--list には登録フォルダの JSON 配列を渡す（例: --list '["C:\\\\Users\\\\info\\\\github"]'）。受け取った値: ${raw === undefined ? '(なし)' : raw}`);
      a.list = v;
    }
    else if (k === '--plan') a.plan = argv[++i];
    else if (k === '--limit') a.limit = Number(argv[++i]);
    else if (k === '--state') a.state = argv[++i];
    else if (k === '--no-state') a.noState = true;
  }
  return a;
}

export function main(argv = process.argv.slice(2), print = console.log) {
  const a = parseArgs(argv);
  const roots = a.root ? [a.root] : dataDirs();
  const state = { checkedAt: new Date().toISOString(), roots, limit: a.limit, list: a.list || null, places: [], plan: null, redundant: null, errors: [] };
  if (!roots.length || !roots.every((r) => existsSync(r))) {
    state.status = 'no-data-dir';
    print('Claude アプリのデータフォルダが見つからない（このPCに入っていないか、場所が違う。--root で指定）');
  } else {
    for (const r of roots) {
      const res = scan(r);
      state.places.push(...markMatches(res.groups, a.list).map((g) => ({ root: r, ...g })));
      state.errors.push(...res.errors);
    }
    state.status = 'scanned';
    const matched = state.places.filter((p) => p.match);
    print(`読んだ場所: ${roots.join(', ')} — パスの入った場所 ${state.places.length} か所${a.list ? `・登録一覧と一致 ${matched.length} か所` : ''}`);
    for (const p of state.places.slice(0, 15)) {
      print(`${p.match ? '★' : ' '} ${p.file} :: ${p.key} （${p.values.length}件）`);
      for (const v of p.values.slice(0, 8)) print(`     ${v}`);
    }
  }
  if (a.list) {
    state.redundant = redundant(a.list);
    if (state.redundant.length) print(`外しても困らない（親が登録済み）: ${state.redundant.join(' / ')}`);
  }
  if (a.plan) {
    if (!a.list) print('★--plan は --list（登録一覧）と一緒に渡す。一覧なしでは判定しない（推測で外さない）');
    else { state.plan = { target: a.plan, ...plan(a.list, a.plan, a.limit) }; print(`判定: ${state.plan.action} — ${state.plan.reason}`); }
  }
  if (!a.noState) {
    const file = a.state || join(homedir(), '.ai-runs', 'claude-desktop-folders', 'state.json');
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
    print(`状態: ${file}`);
  }
  return state.status === 'no-data-dir' ? 2 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) process.exitCode = main();
