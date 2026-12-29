import { describe, expect, it } from 'vitest';
import { pytestPython, safeEnv } from './check-shift-left.mjs';

// 検査に渡す環境変数。git の環境変数での設定（GIT_CONFIG_COUNT と KEY_n / VALUE_n）は組で1つなので、
// KEY_n だけ消して COUNT を残すと git が「missing config key」で 128 になる（2026-12-29 の再発防止）。
describe('safeEnv', () => {
  it('git の環境変数での設定は組ごと外す', () => {
    const e = safeEnv({ GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'http.extraheader', GIT_CONFIG_VALUE_0: 'AUTHORIZATION: x', GIT_CONFIG_KEY_1: 'a.b', GIT_CONFIG_VALUE_1: 'c', GIT_SSL_CAINFO: '/c', PATH: '/bin' });
    expect(Object.keys(e).sort()).toEqual(['GIT_SSL_CAINFO', 'PATH']);
  });

  it('秘密の名前の環境変数は渡さない', () => {
    const e = safeEnv({ GITHUB_TOKEN: 'x', OPENAI_API_KEY: 'x', HOME: '/h' });
    expect(Object.keys(e)).toEqual(['HOME']);
  });
});

// *.py の検査は既定で「python -m pytest」。CI の python に pytest が無く正しい直しも赤になった（2026-12-29 PR 594）。
describe('pytestPython', () => {
  it('pytest で走らせるコマンドならその python を返す', () => {
    expect(pytestPython([{ argv: ['node', 'x.mjs'] }, { argv: ['python', '-m', 'pytest', 'a.py'] }])).toBe('python');
    expect(pytestPython([{ argv: ['pytest', 'a.py'] }])).toBe('python3');
  });
  it('pytest を使わないなら入れない', () => {
    expect(pytestPython([{ argv: ['python3', 'test_a.py'] }])).toBeNull();
  });
});
