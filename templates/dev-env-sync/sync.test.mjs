// dev-env-sync の純関数のテスト(git・npm・Chrome には触らない)。
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseArgs, isDirty, needInstall, onlyBuildOutputs, localFilesToCreate } from './sync.mjs';

describe('parseArgs', () => {
  it('既定は install・build あり', () => {
    expect(parseArgs([])).toMatchObject({ install: true, build: true, openChrome: false, dryRun: false, branches: {} });
  });
  it('--branch repo=branch を読む', () => {
    expect(parseArgs(['--branch', 'a=claude/x', '--no-install']).branches).toEqual({ a: 'claude/x' });
  });
  it('形の崩れた --branch と知らない引数は止める', () => {
    expect(() => parseArgs(['--branch', 'a='])).toThrow();
    expect(() => parseArgs(['--force'])).toThrow();
  });
});

describe('isDirty', () => {
  it('空行だけなら変更なし', () => expect(isDirty('\n')).toBe(false));
  it('1行でもあれば変更あり', () => expect(isDirty(' M a.js\n')).toBe(true));
});

describe('onlyBuildOutputs', () => {
  const pre = ['extension/dist/', '.dist-fingerprint.json'];
  it('生成物だけなら一覧を返す', () => {
    expect(onlyBuildOutputs(' M extension/dist/a.js\n M .dist-fingerprint.json\n', pre)).toEqual(['extension/dist/a.js', '.dist-fingerprint.json']);
  });
  it('手の変更が混ざれば null(消さない)', () => {
    expect(onlyBuildOutputs(' M extension/dist/a.js\n M src/x.js\n', pre)).toBeNull();
  });
  it('一覧が無い・変更が無いなら null', () => {
    expect(onlyBuildOutputs(' M extension/dist/a.js\n', [])).toBeNull();
    expect(onlyBuildOutputs('', pre)).toBeNull();
  });
});

describe('needInstall', () => {
  it('lock が無ければ入れない', () => expect(needInstall(null, 'x', true).need).toBe(false));
  it('node_modules が無ければ入れる', () => expect(needInstall('{}', null, false).need).toBe(true));
  it('ハッシュが前回と同じなら飛ばす', () => {
    const { hash } = needInstall('{"a":1}', null, false);
    expect(needInstall('{"a":1}', hash, true).need).toBe(false);
    expect(needInstall('{"a":2}', hash, true).need).toBe(true);
  });
});


describe('localFilesToCreate', () => {
  const lf = [{ from: 'a.example.js', to: 'a.js' }];
  it('無ければ作る', () => expect(localFilesToCreate(lf, (p) => p === 'a.example.js')).toEqual([{ ...lf[0], missingFrom: false }]));
  it('あれば触らない(手元の鍵を上書きしない)', () => expect(localFilesToCreate(lf, () => true)).toEqual([]));
  it('雛形も無ければ印をつける', () => expect(localFilesToCreate(lf, () => false)[0].missingFrom).toBe(true));
  it('localFiles が無いリポは何もしない', () => expect(localFilesToCreate(undefined, () => false)).toEqual([]));
});

describe('repos.json', () => {
  it('各リポに name と extensionDir がある', () => {
    const cfg = JSON.parse(readFileSync(new URL('./repos.json', import.meta.url), 'utf8'));
    for (const r of cfg.repos) {
      expect(typeof r.name).toBe('string');
      expect(typeof r.extensionDir).toBe('string');
    }
  });
});
