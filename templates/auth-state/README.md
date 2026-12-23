# auth-state — Web とアプリのログイン判定

正本のルール: [`docs/ai-rules/26_WEB_APP_PARITY.md`](../../docs/ai-rules/26_WEB_APP_PARITY.md)。

- `auth-state.mjs` … `resolveAuthState({ fetchMe })`・`nextAuthState(prev, result)`・`authView(state)`・`AUTH`
- `auth-state.test.mjs` … `npx vitest run templates/auth-state/auth-state.test.mjs`

## 入れ方（AI がやる。アプリごとに1回）

1. `auth-state.mjs` をリポの1か所（例 `lib/auth/auth-state.mjs`、TypeScript なら `.ts` にしてよい）へコピーし、`auth-state: canonical` の印を残す。
2. サーバーに「自分は誰？」（例 `GET /api/me`。ログインしていなければ 401）が無ければ足す。Web もアプリもこれ1本に聞く。
3. 画面のログイン判定を全部この部品の状態に替える（`node scripts/check-auth-parity.mjs` が場所を出す）。ゲストの入口は `authView(state).showGuestCta` のときだけ出す。
4. `templates/scripts/check-auth-parity.mjs` と `templates/scripts/lib/auth-parity-check.mjs` の2つを、同じ並びでリポへ写す。
5. リポの既存の試験に「`authParityReport('.')` が fail でない」を1件足す。新しい workflow は作らない（Actions の費用を増やさない）。

## 殻ごとの fetchMe

```js
// Web・Capacitor（本番 Web を読む殻）: 同じ場所の Cookie を付けて聞く
const fetchMe = ({ signal }) => fetch('/api/me', { credentials: 'include', signal });

// Expo（React Native）: SecureStore の印を Bearer で付けて聞く
const fetchMe = async ({ signal }) => {
  const token = await SecureStore.getItemAsync('session');
  return fetch(`${API_BASE}/api/me`, { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal });
};
```

```tsx
const [auth, setAuth] = useState(initialAuthState);
useEffect(() => { resolveAuthState({ fetchMe }).then((r) => setAuth((p) => nextAuthState(p, r))); }, []);
const v = authView(auth);
{v.showGuestCta && <SignInButton />}
{v.showAccount && <AccountMenu user={auth.user} />}
{v.showPlaceholder && <View style={{ width: 96 }} />}
```

## ログインの往復（アプリ）

- iOS は `ASWebAuthenticationSession`（Expo は `expo-web-browser` の `openAuthSessionAsync`）、Android は Custom Tabs で開く。外の Safari／Chrome に飛ばしたままにしない。
- 戻りは Universal Link／App Link で受け、受け取った印を SecureStore（Expo）か WebView（Capacitor）に入れてから `resolveAuthState` をもう一度呼ぶ。
- アプリから Web のマイページを開くときは、サーバーが出す1回きり・数分で切れる引き継ぎの印を付けて開く（Clerk なら sign-in token）。
