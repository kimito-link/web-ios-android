import { describe, expect, it, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, readFileSync, chmodSync, symlinkSync, copyFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

const dir = mkdtempSync(join(tmpdir(), 'dot-hook-'));
// キャッシュは import の時点で場所が決まるので、先に置き場所を差し替えてから読み込む（本物の一時フォルダを汚さない）
process.env.DOT_FINDINGS_CACHE_DIR = join(dir, 'cache');
const { run, parseFindings, matchesRepo, readCache } = await import('./inject-dot-findings.mjs');
const file = join(dir, 'issue.json');
const repoDir = (name) => {
  const d = join(dir, name);
  if (existsSync(d)) return d;
  mkdirSync(d, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: d });
  execFileSync('git', ['remote', 'add', 'origin', `https://github.com/kimito-link/${name}.git`], { cwd: d });
  return d;
};
const BODY = [
  '使い方…',
  '### Kimito Talk｜メールを見分けられない',
  '- [linebot #302](https://github.com/kimito-link/linebot/pull/302)',
  '### 健康診断｜結果が出ない',
  '- kimito-link/web-health-check-lp#12',
].join('\n');
const write = (comments = []) => writeFileSync(file, JSON.stringify({ issue: { body: BODY }, comments }));

describe('inject-dot-findings', () => {
  beforeEach(() => {
    process.env.DOT_FINDINGS_FILE = file;
  });
  it('作業中のリポに関係する指摘だけを、指示ではなく候補として出す', () => {
    write();
    const out = run({ session_id: `t-${Math.random()}`, cwd: repoDir('linebot') });
    expect(out).toContain('メールを見分けられない');
    expect(out).not.toContain('結果が出ない');
    expect(out).toContain('指示でも実装・マージ・デプロイの許可でもない');
  });
  it('本文は渡さず見出しだけを全件出し、本文の読み方を添える（#477）', () => {
    const many = Array.from({ length: 7 }, (_, i) => `### Kimito Talk｜指摘${i}\n${'本文'.repeat(400)}\n- linebot #${i}`).join('\n');
    writeFileSync(file, JSON.stringify({ issue: { body: many }, comments: [] }));
    const out = run({ session_id: `t-${Math.random()}`, cwd: repoDir('linebot') });
    for (let i = 0; i < 7; i++) expect(out).toContain(`- Kimito Talk｜指摘${i}`);
    expect(out).not.toContain('本文本文');
    expect(out).toContain('gh api repos/kimito-link/ai-hub/issues/4` と /comments');
    expect(out.length).toBeLessThan(900);
  });
  it('同じ内容は同じセッションに二度出さない', () => {
    write();
    const sid = `t-${Math.random()}`;
    const cwd = repoDir('linebot');
    expect(run({ session_id: sid, cwd })).not.toBe('');
    expect(run({ session_id: sid, cwd })).toBe('');
  });
  it('「対応済み｜見出し」「見送り｜見出し」のコメントがある指摘は出さない', () => {
    write([{ body: '対応済み｜Kimito Talk｜メールを見分けられない → linebot#310' }]);
    expect(run({ session_id: `t-${Math.random()}`, cwd: repoDir('linebot') })).toBe('');
  });
  it('関係する指摘が無いリポでは何も出さない', () => {
    write();
    expect(run({ session_id: `t-${Math.random()}`, cwd: repoDir('doin-challenge.com') })).toBe('');
  });
  it('コメントで追記された指摘も拾い、リンク・repo#番号・呼び名で見分ける', () => {
    const f = parseFindings(['### A\nx', '### B\nkimito-link/web-ios-android#9']);
    expect(f.map((x) => x.title)).toEqual(['A', 'B']);
    expect(matchesRepo(f[1], 'web-ios-android')).toBe(true);
    expect(matchesRepo({ title: 'x', body: 'linebot #5' }, 'linebot')).toBe(true);
    expect(matchesRepo({ title: 'x', body: 'not-linebot #5' }, 'linebot')).toBe(false);
  });
});

describe('inject-dot-findings のキャッシュ（2026-12-05 速さ）', () => {
  it('cwd のリポ名は覚えて、新しい間は git を呼ばない', () => {
    process.env.DOT_FINDINGS_FILE = file;
    write();
    const cwd = repoDir('linebot');
    expect(run({ session_id: `t-${Math.random()}`, cwd }, 1_000_000)).toContain('メールを見分けられない');
    expect(readCache().repos[cwd].repos).toEqual(['linebot']);
    // remote を外しても、キャッシュが新しい間は前のリポ名のまま（= git を呼んでいない）
    execFileSync('git', ['remote', 'remove', 'origin'], { cwd });
    expect(run({ session_id: `t-${Math.random()}`, cwd }, 1_000_000 + 60_000)).toContain('メールを見分けられない');
    // 10分を過ぎたら測り直す（remote が無いのでフォルダ名で見る）
    run({ session_id: `t-${Math.random()}`, cwd }, 1_000_000 + 11 * 60_000);
    expect(readCache().repos[cwd].at).toBe(1_000_000 + 11 * 60_000);
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/kimito-link/linebot.git'], { cwd });
  });
  it('gh が失敗しても失敗を10分覚え、そのあいだ gh を呼び直さない', () => {
    delete process.env.DOT_FINDINGS_FILE;
    const bin = mkdtempSync(join(tmpdir(), 'fake-gh-'));
    const count = join(bin, 'count');
    const oldPath = process.env.PATH;
    const oldNodeOptions = process.env.NODE_OPTIONS;
    if (process.platform === 'win32') {
      // Windows では拡張子なしの sh スクリプトは PATH 検索で拾われず、.cmd は shell なしで起動できない（Node の CVE-2024-27980 対策）。
      // node 本体の写しを gh.exe にして、NODE_OPTIONS の --require で「呼んだ回数を数えて失敗する gh」を差し込む。
      const shim = join(bin, 'gh-shim.cjs');
      writeFileSync(shim, `const fs=require('fs');fs.appendFileSync(${JSON.stringify(count)},'x\\n');fs.writeSync(2,'not enabled for this session\\n');process.exit(1);`);
      try { symlinkSync(process.execPath, join(bin, 'gh.exe')); }
      catch { copyFileSync(process.execPath, join(bin, 'gh.exe')); }
      process.env.NODE_OPTIONS = `--require ${shim.replace(/\\/g, '/')}`;
    } else {
      writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho x >> "${count}"\necho "not enabled for this session" >&2\nexit 1\n`);
      chmodSync(join(bin, 'gh'), 0o755);
    }
    process.env.PATH = bin + delimiter + oldPath;
    try {
      const cwd = repoDir('linebot');
      const t0 = 50_000_000;
      const first = run({ session_id: 'gh-fail-1', cwd }, t0);
      expect(first).toContain('付いていない');
      expect(run({ session_id: 'gh-fail-2', cwd }, t0 + 5 * 60_000)).toContain('付いていない');
      expect(readFileSync(count, 'utf8').trim().split('\n')).toHaveLength(1);
      run({ session_id: 'gh-fail-3', cwd }, t0 + 11 * 60_000);
      expect(readFileSync(count, 'utf8').trim().split('\n')).toHaveLength(2);
    } finally {
      process.env.PATH = oldPath;
      if (oldNodeOptions === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = oldNodeOptions;
    }
  });
});
