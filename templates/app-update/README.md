# app-update/ — 更新案内

決まりの正本: [`docs/ai-rules/22_APP_UPDATE_PROMPT.md`](../../docs/ai-rules/22_APP_UPDATE_PROMPT.md)（2026-12-22 りんく指定）。
出す前の検査: `lint-pre-submission` の **CHECK 41**（[`check-app-update.mjs`](../scripts/check-app-update.mjs)）。

| ファイル | 役割 |
|---|---|
| [`update-core.mjs`](update-core.mjs) | 判定だけ（依存なし）。ストアで入手できる版・いまの版・`app-release.json`・「あとで」を見て `none` / `optional` / `required` を返す |
| [`update-banner.mjs`](update-banner.mjs) | Web で描くアプリ（Capacitor・TWA・WebView）の画面に案内を出す。「更新する」「あとで」 |
| [`extension-update.mjs`](extension-update.mjs) | Chrome 拡張（ストア配布）。新しい版が届いたら覚えてアイコンに印、画面のボタンで再読み込み |
| [`update-core.test.mjs`](update-core.test.mjs) | 決まり8の試験（古い版で出る・最新版で出ない・審査中は出ない・あとで・必須・失敗しても使える） |
| [`app-release.json.example`](app-release.json.example) | 一言（notes）・必須の条件・TWA 用の公開済みの版（live） |

## 入れ方（AI がやる。アプリごとに1回）

1. `update-core.mjs` と、使う方の部品（`update-banner.mjs` か `extension-update.mjs`）を、アプリのソースへ**そのまま**写す
   （アプリは自分のフォルダの外を import できない。直すときはキット側を先に直す）。
2. `app-release.json` をアプリの Web の本番から配る（例 `public/app-release.json`）。キャッシュさせない（`Cache-Control: no-store`）。
   出す版を作るたびに `notes["<版>"]` に「何が良くなったか」を一言書く。Android でアプリ内更新を使うなら versionCode の鍵（`"130"`）にも同じ一言を書く。
3. `update-core.test.mjs` をアプリの試験へ写し、import 先を直して試験の列に足す。
4. 下の面ごとの数行をつなぐ。
5. `node scripts/check-app-update.mjs` が ✓ になるのを見る。

### iPhone（Capacitor・WebView）

App Store の公開検索（iTunes Lookup）が、公開中の版と更新内容を返す。審査中の版は返らない（決まり2）。

```js
import { App } from '@capacitor/app';
import { startUpdatePrompt } from './update-banner.mjs';

startUpdatePrompt({
  platform: 'ios',
  currentVersion: (await App.getInfo()).version,
  releaseUrl: 'https://<アプリのドメイン>/app-release.json',
  ascAppId: '<app.config.json の stores.ascAppId>',
}); // 「更新する」で App Store のアプリページを開く
```

### Android（Capacitor・Play のアプリ内更新）

Play のアプリ内更新（[`@capawesome/capacitor-app-update`](https://capawesome.io/plugins/app-update)）が「更新がある」と言うのは、Play で公開済みのときだけ（決まり2）。
Android は版を versionCode で比べる。

```js
import { AppUpdate, AppUpdateAvailability } from '@capawesome/capacitor-app-update';
import { startUpdatePrompt } from './update-banner.mjs';

const info = await AppUpdate.getAppUpdateInfo().catch(() => null);
startUpdatePrompt({
  platform: 'android',
  currentVersion: info ? String(info.currentVersionCode) : '',
  releaseUrl: 'https://<アプリのドメイン>/app-release.json',
  playPackageName: '<stores.playPackageName>',
  getStoreInfo: async () => (info?.updateAvailability === AppUpdateAvailability.UPDATE_AVAILABLE
    ? { version: String(info.availableVersionCode) } : null),
  openUpdate: async (d) => {
    if (d.kind === 'required' && info?.immediateUpdateAllowed) return AppUpdate.performImmediateUpdate();
    if (info?.flexibleUpdateAllowed) { await AppUpdate.startFlexibleUpdate(); return AppUpdate.completeFlexibleUpdate(); }
    return AppUpdate.openAppStore(); // アプリ内更新が使えないときは Play のページ（決まり3）
  },
});
```

### Android（TWA＝Bubblewrap）

TWA の中は Web のページなので、Play のアプリ内更新を呼べない。代わりに:

- シェルの版を起動 URL に付ける（`twa-manifest.json` の `startUrl` に `?app_shell=android&app_shell_ver=<appVersionName>`）。
  ページはそれを `sessionStorage` に覚えて `currentVersion` に渡す（ゆっくりエクソソームの `src/js/app-update.js` と同じやり方）。
- ストアの版は `app-release.json` の `live.android`。**Play で公開になったのを `play-publish --status` などで確かめてから AI が書く**（決まり2）。
- 「更新する」は Play のページを開く（`openUpdate` を渡さなければそうなる）。

### React Native / Expo

[`expo-in-app-updates`](https://www.npmjs.com/package/expo-in-app-updates) で Android はアプリ内更新、iPhone は App Store を開く。
判定は `update-core.mjs` の `decideUpdatePrompt` に、iPhone は `lookupAppStore()` の結果、Android はアプリ内更新の結果を渡し、
返ってきた `kind`・`note` で自分の画面（「更新する」「あとで」）を出す。「あとで」は `rememberDismissed()` で覚える（AsyncStorage を包んで渡す）。

### Chrome 拡張（ストア配布）

Chrome はストアの新しい版を自分で取りに行き、拡張が動いている間は `runtime.onUpdateAvailable` を出す（[公式](https://developer.chrome.com/docs/extensions/reference/api/runtime#event-onUpdateAvailable)）。
ストアで公開済みの版だけが届く（決まり2）。何もしなくても service worker が止まったときに入るので、ここは「準備ができた」と知らせて、すぐ入れたい人がボタンで入れられるようにするだけ。

```js
// service worker
import { watchExtensionUpdate } from './extension-update.mjs';
watchExtensionUpdate({ releaseUrl: 'https://<サービスのドメイン>/app-release.json' });

// ポップアップ・サイドパネル
import { readPendingUpdate, applyUpdate, dismissPendingUpdate } from './extension-update.mjs';
const d = await readPendingUpdate();
if (d.kind !== 'none') { /* 「新しい版 ${d.version}: ${d.note}」と「今すぐ更新」→ applyUpdate()、「あとで」→ dismissPendingUpdate(d.version) */ }
```

manifest の `permissions` に `storage` が要る。展開して読み込んだ開発版は [`../extension-self-update/`](../extension-self-update/README.md) の担当で、こちらは何もしない。

## 確かめる（決まり8、AI がやる）

- 試験: `update-core.test.mjs` が緑（古い版で出る・最新版で出ない・審査中は出ない）。
- 画面: 古い版の番号（例 `currentVersion: '0.0.1'`）で起動して案内が出る、最新の番号で出ない、を Playwright（Web 部品）か
  エミュレータ／Appium（ネイティブ）で撮って見る。人に「入れて見て」と頼まない。
