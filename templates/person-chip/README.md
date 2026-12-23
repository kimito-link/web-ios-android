# person-chip — 人の札と X への直リンク

正本のルール: [`docs/ai-rules/25_PERSON_DISPLAY.md`](../../docs/ai-rules/25_PERSON_DISPLAY.md)。

- `person-link.mjs` … `normalizeXUsername`・`xProfileHref(username, shell)`・`detectShell()`・`formatFollowers(n)`・`personCard({...})`
- `person-link.test.mjs` … `node --test templates/person-chip/person-link.test.mjs`

## 入れ方（AI がやる。アプリごとに1回）

1. `person-link.mjs` をリポの1か所（例 `lib/x/person-link.mjs`、TypeScript なら `.ts` にしてよい）へコピーし、`person-link: canonical` の印を残す。既に同じ役の部品があるリポ（kimito.link の `lib/x/x-profile-link.ts`）は、その部品に印を付けて正本にする。
2. 画面で X の URL を組んでいる所を全部、その部品の `xProfileHref` に替える（`node scripts/check-person-display.mjs` が場所を出す）。
3. 人の札は `personCard()` の値で、アイコン・名前・@ID・フォロワー数を並べ、札そのものを X へのリンクにする。
4. `check-person-display.mjs` を `scripts/` に置き、lint CHECK 44 を通す。

### Web（React / Next.js）

```tsx
const shell = detectShell();
const c = personCard({ iconUrl, name, username, followers }, shell);
<a href={c.href ?? undefined} target="_blank" rel="noopener noreferrer" aria-label={c.ariaLabel ?? undefined}>
  <img src={c.iconUrl ?? FALLBACK} alt="" width={40} height={40} />
  <span>{c.name}</span> <span>{c.handleLabel}</span>
  {c.followersLabel && <span>{c.followersLabel}</span>}
</a>
```

`detectShell()` は描画の後（`useEffect`）で呼ぶ。SSR では `'web'`。

### React Native（Expo）

`Linking.openURL(xProfileHref(username))` でよい（`shell` は `'web'`。X アプリが入っていれば X アプリが開く）。
札全体を `Pressable` にし、`accessibilityRole="link"` と `accessibilityLabel={c.ariaLabel}` を付ける。

### Capacitor（本番 Web を読む殻）

Web と同じ。Android で `twitter://` を開いても X アプリが無いと何も起きないので、押した後に「X アプリが無いときは x.com/<名前> を開いてください」の一文を出す（kimito.link の `XProfileRowLink` が手本）。
