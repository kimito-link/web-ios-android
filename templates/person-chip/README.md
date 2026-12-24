# person-chip — 人の札

正本のルール: [`docs/ai-rules/25_PERSON_DISPLAY.md`](../../docs/ai-rules/25_PERSON_DISPLAY.md)。

- `person-link.mjs` … `kimitoProfileHref`・`fetchKimitoPages`（公開ページの有無をまとめて聞く）・`personCard({...})`（bio も）・`KIMITO_PAGE_PITCH`／`KIMITO_CREATE_PAGE_HREF`（ページが無い本人への作る案内）・`formatFollowers`・`DEMO_PEOPLE`・`DEMO_BADGE`・`isDemoUsername`、プロフィールページ用の `xProfileHref(username, shell)`・`detectShell()`
- `person-link.test.mjs` … `npx vitest run templates/person-chip/person-link.test.mjs`

## 入れ方（AI がやる。アプリごとに1回）

1. `person-link.mjs` をリポの1か所（例 `lib/x/person-link.mjs`、TypeScript なら `.ts` にしてよい）へコピーし、`person-link: canonical` の印を残す。既に同じ役の部品があるリポは、その部品をこの版の中身に置き換える。
2. 人の札は `personCard()` の値で、アイコン・名前・@ID・フォロワー数（`followersLabel`。取れていなければ「フォロワー未取得」）を並べ、札そのものを `href`（まずサービスの中のその人のページ。無い人は kimito.link のプロフィール `/x-user/<名前>/`）へのリンクにする。`clickable` が false（ゲスト・退会）なら押せない形にする。
3. `createPage` が true（本人でページが無い）なら「kimito.link でページを作る」を出す。押したら作る画面へ行くだけ（勝手に作らない・公開しない）。
4. サービスの人のページには `kimitoHref` への「kimito.link のプロフィール」を、X の @ID が分かる人全員に出す（2026-12-24 りんく「そこから kimito.link に飛べるように」）。X へのリンクはプロフィールページの画面だけに置き、その画面の先頭に `person-link: profile-page` の印を付ける（`node scripts/check-person-display.mjs` が、印の無い画面の `xProfileHref` を赤にする）。
5. 見本の人は `DEMO_PEOPLE` のゆっくり3人を使い、`personCard({ ...p, demo: true })` で【デモ】を付ける。本物の人数・順位の数には入れない。
6. `templates/scripts/check-person-display.mjs` と `templates/scripts/lib/person-display-check.mjs` の2つを、同じ並び（`<dir>/check-person-display.mjs`・`<dir>/lib/person-display-check.mjs`）でリポへ写す。ほかの検査には頼らない。
7. リポの既存の試験（vitest・node --test など）に「`personDisplayReport('.')` が fail でない」を1件足す。新しい workflow は作らない（Actions の費用を増やさない）。キットの lint を回すリポは CHECK 44 でも止まる。

### Web（React / Next.js）

```tsx
const c = personCard({ iconUrl, name, username, followers, hasKimitoPage, inAppProfileHref: `/u/${username}`, isSelf });
const body = (<>
  <img src={c.iconUrl ?? FALLBACK} alt="" width={40} height={40} />
  <span>{c.demoBadge}{c.name}</span> <span>{c.handleLabel}</span> <span>{c.followersLabel}</span>
</>);
return c.clickable ? <a href={c.href} aria-label={c.ariaLabel}>{body}</a> : <div aria-label={c.ariaLabel}>{body}</div>;
```

### React Native（Expo）

札全体を `Pressable` にし、`href` がアプリ内のプロフィールなら `router.push(c.href)`、kimito.link なら `Linking.openURL(c.href)`。`accessibilityRole="link"` と `accessibilityLabel={c.ariaLabel}` を付ける。

### kimito.link のプロフィールページ（X へ飛ぶのはここだけ）

先頭に `// person-link: profile-page` を書き、「X で見る」を `xProfileHref(username, detectShell())` で組む。Capacitor の Android で `twitter://` を開いても X アプリが無いと何も起きないので、押した後に「X アプリが無いときは x.com/<名前> を開いてください」の一文を出す。
