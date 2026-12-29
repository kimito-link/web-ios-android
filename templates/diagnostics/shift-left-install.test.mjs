import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installCommand } from './check-shift-left.mjs';

// 依存を入れるコマンドを、リポのパッケージ管理に合わせる（pnpm のリポで npm install して落ちた 2026-12-28 の再発防止）。
let root;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'shift-left-install-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));
const put = (name, body = '') => writeFileSync(join(root, name), body);

describe('installCommand', () => {
  it('pnpm-lock.yaml があれば packageManager の版の pnpm で入れる', () => {
    put('package.json', JSON.stringify({ packageManager: 'pnpm@9.12.0+sha512.abc' }));
    put('pnpm-lock.yaml');
    expect(installCommand(root)).toEqual(['npx', '--yes', 'pnpm@9.12.0', 'install', '--frozen-lockfile', '--ignore-scripts']);
  });

  it('packageManager が無い pnpm のリポは pnpm@9', () => {
    put('package.json', '{}');
    put('pnpm-lock.yaml');
    expect(installCommand(root).slice(0, 4)).toEqual(['npx', '--yes', 'pnpm@9', 'install']);
  });

  it('yarn.lock は yarn、package-lock.json は npm ci、どちらも無ければ npm install', () => {
    put('package.json', '{}');
    put('yarn.lock');
    expect(installCommand(root)[2]).toBe('yarn@1');
    rmSync(join(root, 'yarn.lock'));
    put('package-lock.json', '{}');
    expect(installCommand(root).slice(0, 2)).toEqual(['npm', 'ci']);
    rmSync(join(root, 'package-lock.json'));
    expect(installCommand(root).slice(0, 2)).toEqual(['npm', 'install']);
  });
});
