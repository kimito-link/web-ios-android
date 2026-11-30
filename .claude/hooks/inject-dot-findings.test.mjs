import { describe, expect, it, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { run, parseFindings, matchesRepo } from './inject-dot-findings.mjs';

const dir = mkdtempSync(join(tmpdir(), 'dot-hook-'));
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
