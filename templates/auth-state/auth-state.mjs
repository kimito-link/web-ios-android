// auth-state: canonical
// ログイン中かどうかを、Web・iOS アプリ・Android アプリ（Expo・Capacitor・TWA）で同じ決め方にする部品。
// 正本のルール: docs/ai-rules/26_WEB_APP_PARITY.md（2026-12-23 りんく「全体設定として」）。
//
// 決め方は1つだけ: サーバーの「自分は誰？」（例 GET /api/me）に聞く。
//   - 200 で人が返る → signed-in
//   - 401 / 403      → signed-out（ここで初めて「ログイン」ボタンを出す）
//   - 通信の失敗・5xx・時間切れ → unknown（ゲスト扱いにしない。前がログイン中ならそのまま）
// ブラウザにしか無いもの（Platform.OS === 'web' の枝・document.cookie・localStorage・window.Clerk）では決めない。
// 殻ごとに違うのは「印の渡し方」だけで、それは fetchMe の中に閉じ込める（Web/Capacitor は Cookie、Expo は Bearer）。
//
// 各リポはこのファイルを1か所にコピーし、先頭の `auth-state: canonical` の印を残す（TypeScript なら同じ中身の .ts でよい）。

export const AUTH = Object.freeze({
  LOADING: 'loading',
  SIGNED_IN: 'signed-in',
  SIGNED_OUT: 'signed-out',
  UNKNOWN: 'unknown',
});

export const initialAuthState = Object.freeze({ status: AUTH.LOADING, user: null });

/**
 * サーバーに聞いて、ログインの状態を返す。
 * @param {{ fetchMe: (opts: { signal?: AbortSignal }) => Promise<{ status: number, json?: () => Promise<any> }>, timeoutMs?: number }} p
 * @returns {Promise<{ status: string, user: any }>}
 */
export async function resolveAuthState({ fetchMe, timeoutMs = 8000 } = {}) {
  if (typeof fetchMe !== 'function') throw new TypeError('fetchMe が要る（サーバーの「自分は誰？」を呼ぶ関数）');
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => { ctrl?.abort(); reject(new Error('timeout')); }, timeoutMs);
    });
    const res = await Promise.race([fetchMe({ signal: ctrl?.signal }), timeout]);
    const code = Number(res?.status);
    if (code === 401 || code === 403) return { status: AUTH.SIGNED_OUT, user: null };
    if (code >= 200 && code < 300) {
      const body = typeof res.json === 'function' ? await res.json() : null;
      const user = body && typeof body === 'object' ? (body.user ?? body) : null;
      return user && (user.id ?? user.userId ?? user.sub) != null
        ? { status: AUTH.SIGNED_IN, user }
        : { status: AUTH.SIGNED_OUT, user: null };
    }
    return { status: AUTH.UNKNOWN, user: null };
  } catch {
    return { status: AUTH.UNKNOWN, user: null };
  } finally {
    clearTimeout(timer);
  }
}

/** 前の状態と新しい結果から次の状態を決める。分からないときは前のログイン中を消さない。 */
export function nextAuthState(prev, result) {
  if (result?.status === AUTH.UNKNOWN && prev?.status === AUTH.SIGNED_IN) return prev;
  return result ?? prev ?? initialAuthState;
}

/** 画面に何を出すか。ゲスト向けの入口は signed-out と決まったときだけ。 */
export function authView(state) {
  const s = state?.status ?? AUTH.LOADING;
  return {
    showGuestCta: s === AUTH.SIGNED_OUT,
    showAccount: s === AUTH.SIGNED_IN,
    showPlaceholder: s === AUTH.LOADING || s === AUTH.UNKNOWN,
  };
}
