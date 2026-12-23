# person-chip — 人の札

正本のルール: [`docs/ai-rules/25_PERSON_DISPLAY.md`](../../docs/ai-rules/25_PERSON_DISPLAY.md)（2026-12-23 20:07 JST 改定: 札を押すと kimito.link のページ。X へはそのページから）。

- `person-link.mjs` … `personCard`・`personHref`・`kimitoProfileHref`・`fetchKimitoPages`・`demoPersonCard`／`DEMO_PEOPLE`・`formatFollowers`・`xProfileHref`（プロフィール画面の「X で見る」専用）・`detectShell`
- `person-link.test.mjs` … `npx vitest run templates/person-chip/person-link.test.mjs`

## 入れ方（AI がやる。アプリごとに1回）

1. `person-link.mjs` をリポの1か所（例 `lib/x/person-link.mjs`、TypeScript なら `.ts` にしてよい）へコピーし、`person-link: canonical` の印を残す。古い版（`kimitoProfileHref` が無い）が入っていたら入れ替える。
2. 画面で X の URL を組んでいる所を全部その部品に寄せる（`node scripts/check-person-display.mjs` が場所を出す）。人の札からは `xProfileHref` を使わない。
3. 一覧を出す画面は、出す人の名前で `fetchKimitoPages()` を1回呼び、答えを `hasKimitoPage` に渡す。
4. 人の札は `personCard()` の値で、アイコン・名前・@ID・フォロワー数を並べ、札そのものを `href` へのリンクにする（`pressable` が false なら押せない形）。
5. 自分の札は `isSelf: true`。`showCreatePage` のときだけ「kimito.link でページを作る」（`createPageHref`）を出す。
6. 見本は `demoPersonCard()` だけで作る。本物の人数・順位・集計には `demo` の札を数えない。
7. `templates/scripts/check-person-display.mjs` と `templates/scripts/lib/person-display-check.mjs` の2つを、同じ並び（`<dir>/check-person-display.mjs`・`<dir>/lib/person-display-check.mjs`）でリポへ写す。
8. リポの既存の試験（vitest・node --test など）に「`personDisplayReport('.')` が fail でない」を1件足す。新しい workflow は作らない（Actions の費用を増やさない）。

### Web（React / Next.js）

```tsx
const c = personCard({ iconUrl, name, username, followers, hasKimitoPage: pages.get(username.toLowerCase()), inAppProfileHref: `/u/${username}` });
const body = (<>
  {c.iconUrl ? <img src={c.iconUrl} alt="" width={40} height={40} /> : <span aria-hidden className="avatar-blank" />}
  <span>{c.name}</span> {c.handleLabel && <span>{c.handleLabel}</span>}
  {c.followersLabel && <span>{c.followersLabel}</span>}
</>);
return c.pressable
  ? <a href={c.href} aria-label={c.ariaLabel} {...(c.external ? { target: '_blank', rel: 'noopener' } : {})}>{body}</a>
  : <div>{body}</div>;
```

### React Native（Expo）

`c.external` なら `Linking.openURL(c.href)`、そうでなければ `router.push(c.href)`。札全体を `Pressable` にし、`accessibilityRole="link"` と `accessibilityLabel={c.ariaLabel}` を付ける。`pressable` が false なら `Pressable` にしない。

### Capacitor（本番 Web を読む殻）

kimito.link は姉妹アプリの allowNavigation に入っていないことが多い（入っているとアプリの中で開いて戻れない）。`target="_blank"` で外のブラウザへ出す。プロフィール画面の「X で見る」は `xProfileHref(username, detectShell())`。
