import { describe, it, expect } from 'vitest';
import { AUTH, resolveAuthState, nextAuthState, authView, initialAuthState } from './auth-state.mjs';

const res = (status, body) => async () => ({ status, json: async () => body });

describe('resolveAuthState（サーバーに聞いて決める）', () => {
  it('200 で人が返れば signed-in', async () => {
    expect((await resolveAuthState({ fetchMe: res(200, { user: { id: 'u1' } }) })).status).toBe(AUTH.SIGNED_IN);
  });
  it('401 なら signed-out', async () => {
    expect((await resolveAuthState({ fetchMe: res(401) })).status).toBe(AUTH.SIGNED_OUT);
  });
  it('200 でも人がいなければ signed-out', async () => {
    expect((await resolveAuthState({ fetchMe: res(200, { user: null }) })).status).toBe(AUTH.SIGNED_OUT);
  });
  it('5xx・通信の失敗・時間切れは unknown（ゲスト扱いにしない）', async () => {
    expect((await resolveAuthState({ fetchMe: res(503) })).status).toBe(AUTH.UNKNOWN);
    expect((await resolveAuthState({ fetchMe: async () => { throw new Error('offline'); } })).status).toBe(AUTH.UNKNOWN);
    expect((await resolveAuthState({ fetchMe: () => new Promise(() => {}), timeoutMs: 10 })).status).toBe(AUTH.UNKNOWN);
  });
});

describe('nextAuthState / authView', () => {
  it('分からないときは前のログイン中を消さない', () => {
    const prev = { status: AUTH.SIGNED_IN, user: { id: 'u1' } };
    expect(nextAuthState(prev, { status: AUTH.UNKNOWN, user: null })).toBe(prev);
  });
  it('「ログイン」の入口は signed-out のときだけ出す', () => {
    expect(authView(initialAuthState).showGuestCta).toBe(false);
    expect(authView({ status: AUTH.UNKNOWN }).showGuestCta).toBe(false);
    expect(authView({ status: AUTH.SIGNED_OUT }).showGuestCta).toBe(true);
    expect(authView({ status: AUTH.SIGNED_IN }).showAccount).toBe(true);
  });
});
