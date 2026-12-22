// folders.test.mjs — folders.mjs の試験。一時フォルダに偽の Claude データフォルダを作って読む（本物には触らない）。
//   使い方: node folders.test.mjs
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInside, main, markMatches, norm, plan, rawPaths, redundant, scan } from './folders.mjs';

// 比べ方: 区切り・大文字小文字・末尾の区切りを無視する
assert.equal(norm('C:\\Users\\Info\\GitHub\\'), 'c:/users/info/github');
assert.ok(isInside('C:\\Users\\info\\github\\line-bot', 'c:/users/info/github'));
assert.ok(!isInside('C:\\Users\\info\\github2', 'C:\\Users\\info\\github'), '名前の前方一致は中と見なさない');

const G = 'C:\\Users\\info\\github';
const six = [G, `${G}\\line-bot`, 'D:\\work\\a', 'D:\\work\\b', 'D:\\work\\c', 'D:\\work\\d'];

// 親が入っていれば足さない
let r = plan([G], `${G}\\tsuioku`);
assert.equal(r.action, 'skip');
assert.equal(r.coveredBy, G);
// 空きがあれば足す
assert.equal(plan(['D:\\x'], 'D:\\y').action, 'add');
// 満杯で、親の中にある登録は外してよい
assert.deepEqual(redundant(six), [`${G}\\line-bot`]);
r = plan(six, 'E:\\new');
assert.equal(r.action, 'remove-then-add');
assert.deepEqual(r.remove, [`${G}\\line-bot`]);
// 満杯で重複も無いときは推測で外さず、親の登録を勧める
r = plan(['D:\\1', 'D:\\2', 'D:\\3', 'D:\\4', 'D:\\5', 'D:\\6'], 'E:\\new');
assert.equal(r.action, 'full');
assert.equal(r.remove, undefined, '満杯でも重複が無ければ外す候補を作らない');
// 登録済みの子の親を足すときは、子を外す
r = plan(['D:\\work\\a', 'D:\\work\\b', 'E:\\z'], 'D:\\work');
assert.equal(r.action, 'add-replace');
assert.deepEqual(r.remove, ['D:\\work\\a', 'D:\\work\\b']);

// leveldb の生データ（UTF-16LE も）からパスを拾う
const raw = Buffer.concat([Buffer.from('xx"C:\\\\Users\\\\info\\\\github"yy', 'utf8'), Buffer.from('\u0000D:\\TripKit\\github\u0000', 'utf16le')]);
const got = rawPaths(raw);
assert.ok(got.includes('C:\\Users\\info\\github'), JSON.stringify(got));
assert.ok(got.includes('D:\\TripKit\\github'), JSON.stringify(got));

// 偽のデータフォルダを読む
const root = mkdtempSync(join(tmpdir(), 'claude-data-'));
writeFileSync(join(root, 'config.json'), JSON.stringify({ remoteControl: { folders: [{ path: G }, { path: 'D:\\work\\a' }] }, theme: 'dark' }));
writeFileSync(join(root, 'claude_desktop_config.json'), JSON.stringify({ mcpServers: { fs: { args: ['C:\\Users\\info\\Desktop'] } } }));
mkdirSync(join(root, 'Cache'));
writeFileSync(join(root, 'Cache', 'x.json'), JSON.stringify({ p: 'C:\\should\\skip' }));
mkdirSync(join(root, 'Local Storage', 'leveldb'), { recursive: true });
writeFileSync(join(root, 'Local Storage', 'leveldb', '000003.log'), Buffer.from('k\u0001E:\\from\\leveldb\u0000', 'utf8'));
writeFileSync(join(root, 'broken.json'), '{not json');

const s = scan(root);
const keys = s.groups.map((g) => `${g.file}::${g.key}`);
assert.ok(keys.includes('config.json::remoteControl.folders[*].path'), keys.join('\n'));
assert.ok(!s.groups.some((g) => g.values.includes('C:\\should\\skip')), 'Cache の中は読まない');
assert.ok(s.groups.some((g) => g.values.includes('E:\\from\\leveldb')), 'Local Storage の leveldb も読む');

const marked = markMatches(s.groups, [G, 'd:/work/a']);
assert.equal(marked.find((g) => g.key === 'remoteControl.folders[*].path').match, 'exact');
assert.equal(marked.find((g) => g.key === 'mcpServers.fs.args[*]').match, undefined);

// CLI: 状態ファイルを書く・元の設定は書き換えない
const before = readFileSync(join(root, 'config.json'), 'utf8');
const stateFile = join(root, '..', `state-${Date.now()}.json`);
const code = main(['--root', root, '--list', JSON.stringify([G, 'D:\\work\\a']), '--plan', `${G}\\line-bot`, '--state', stateFile], () => {});
assert.equal(code, 0);
const st = JSON.parse(readFileSync(stateFile, 'utf8'));
assert.equal(st.plan.action, 'skip');
assert.ok(st.places.some((p) => p.match === 'exact'));
assert.equal(readFileSync(join(root, 'config.json'), 'utf8'), before, '設定ファイルは書き換えない');
// データフォルダが無ければ 2（測れなかった）
assert.equal(main(['--root', join(root, 'nope'), '--no-state'], () => {}), 2);

console.log('folders.test.mjs: ok');
