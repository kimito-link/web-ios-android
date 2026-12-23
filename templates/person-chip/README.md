# person-chip — 人の札

正本のルール: [`docs/ai-rules/25_PERSON_DISPLAY.md`](../../docs/ai-rules/25_PERSON_DISPLAY.md)。

- `person-link.mjs` … `normalizeXUsername`・`xProfileHref(username, shell)`・`detectShell()`・`formatFollowers(n)`・`personCard({...})`
- `person-link.test.mjs` … `npx vitest run templates/person-chip/person-link.test.mjs`

## 入れ方（AI がやる。アプリごとに1回）

1. `person-link.mjs` をリポの1か所（例 `lib/x/person-link.mjs`、TypeScript なら `.ts` にしてよい）へコピーし、`person-link: canonical` の印を残す。既に同じ役の部品があるリポ（kimito.link の `lib/x/x-profile-link.ts`）は、その部品に印を付けて正本にする。
2. 画面で X の URL を組んでいる所を全部、その部品の `xProfileHref` に替える（`node scripts/check-person-display.mjs` が場所を出す）。
3. 人の札は `personCard()` の値で、アイコン・名前・@ID・フォロワー数を並べ、札そのものを X へのリンクにする。
4. `templates/scripts/check-person-display.mjs` と `templates/scripts/lib/person-display-check.mjs` の2つを、同じ並び（`<dir>/check-person-display.mjs`・`<dir>/lib/person-display-check.mjs`）でリポへ写す。ほかの検査には頼らない。
5. リポの既存の試験（vitest・node --test など）に「`personDisplayReport('.')` が fail でない」を1件足す。新しい workflow は作らない（Actions の費用を増やさない）。キットの lint を回すリポは CHECK 44 でも止まる。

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
