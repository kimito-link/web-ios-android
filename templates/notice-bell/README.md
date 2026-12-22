# notice-bell/ — お知らせの入口

決まりの正本: [`docs/ai-rules/23_NOTICE_ENTRY.md`](../../docs/ai-rules/23_NOTICE_ENTRY.md)（2026-12-22 りんく指定）。
出す前の検査: `lint-pre-submission` の **CHECK 42**（[`check-notice-entry.mjs`](../scripts/check-notice-entry.mjs)）。

| ファイル | 役割 |
|---|---|
| [`notice-core.mjs`](notice-core.mjs) | 判定だけ（依存なし）。ベルの赤い印・読み上げ名、「やること」の数字、通知のスイッチを入れたときの許可の流れ（`onNoticeSwitch`） |
| [`notice-bar.mjs`](notice-bar.mjs) | Web で描くアプリ（Capacitor・TWA・WebView・Web・拡張の画面）の上のバーの右に「やること」「ベル」を置く |
| [`notice-core.test.mjs`](notice-core.test.mjs) | 決まりの試験（未読あり・なし・やること・許可前・断られた後） |
| [`demo.html`](demo.html) | 見本。`?unread=3&todo=2&perm=ask` で状態を作って撮る |

見本の3つの状態（2026-12-22 に Playwright で撮って確かめた。押す場所 48×48・ベル1回で一覧へ移ることも確認）:
未読あり（やること2件・赤い印）／未読なし（印も数字も出ない）／許可前（スイッチはオフ・「オンにすると、その場でスマホから確認が出ます」）。

## 入れ方（AI がやる。アプリごとに1回）

1. `notice-core.mjs`（Web で描くなら `notice-bar.mjs` も）をアプリのソースへ**そのまま**写す。直すときはキット側を先に直す。
2. 上のバーの右の入れ物の先頭に置く（アカウント・メニューより左）。
3. 未読の数・やることの残りを、一覧を読み込んだとき・既読にしたとき・画面に戻ったときに渡す。
4. 通知の設定のスイッチを `onNoticeSwitch` につなぐ。
5. `notice-core.test.mjs` を写し、3つの状態をエミュレータか Playwright で撮って見る。`node scripts/check-notice-entry.mjs` が ✓ になるのを見る。

### Web で描くアプリ（Capacitor・TWA・WebView・Web）

```js
import { mountNoticeBar } from './notice-bar.mjs';

const bar = mountNoticeBar(document.querySelector('[data-header-right]'), {
  noticeHref: '/notifications',
  // 返事・確認など本人の対応が要るものがあるアプリだけ。無ければ todo を渡さない
  todo: { applicable: true, href: '/inbox' },
});
bar.update({ unread: await countUnread(), todo: await countTodo() });
```

赤い印・数字の地の色は、アプリの今の色から CSS 変数で決める（ココナラの色はまねない）:

```css
:root { --notice-dot: var(--color-accent-red); --notice-count-bg: var(--color-accent-red); --notice-dot-ring: var(--header-bg); }
```

### React Native / Expo（例: 動員ちゃれんじの `components/organisms/app-header.tsx`）

```tsx
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { bellState, MIN_TAP_SIZE } from '@/lib/notice-core.mjs';

const { data } = trpc.notifications.unreadCount.useQuery(undefined, { enabled: !!user });
const bell = bellState({ unread: data?.count });

<Pressable
  onPress={() => navigate.to('/notifications')}           // メニューを開かず1回で一覧へ
  accessibilityRole="button"
  accessibilityLabel={bell.label}                          // 「お知らせ、未読3件」
  style={{ minWidth: MIN_TAP_SIZE, minHeight: MIN_TAP_SIZE, alignItems: 'center', justifyContent: 'center' }}
>
  <MaterialIcons name="notifications-none" size={24} color={iconColor} />
  {bell.showDot && <View style={{ position: 'absolute', top: 11, right: 12, width: 9, height: 9, borderRadius: 5, backgroundColor: color.danger }} />}
</Pressable>
```

通知のスイッチ（Expo）:

```ts
import * as Notifications from 'expo-notifications';
import { Linking } from 'react-native';
import { onNoticeSwitch } from '@/lib/notice-core.mjs';

const r = await onNoticeSwitch({
  turnedOn: next,
  check: () => Notifications.getPermissionsAsync(),        // { status, canAskAgain }
  request: () => Notifications.requestPermissionsAsync(),
  openSettings: () => Linking.openSettings(),              // 前に断られた人は本体の設定へ
});
setEnabled(r.value);
if (r.guide) showToast(r.guide);
```

### Capacitor

```js
import { PushNotifications } from '@capacitor/push-notifications'; // 端末内の知らせなら LocalNotifications
import { NativeSettings, AndroidSettings, IOSSettings } from 'capacitor-native-settings';

const r = await onNoticeSwitch({
  turnedOn: next,
  check: async () => ({ status: (await PushNotifications.checkPermissions()).receive }),
  request: async () => ({ status: (await PushNotifications.requestPermissions()).receive }),
  openSettings: () => NativeSettings.open({ optionAndroid: AndroidSettings.AppNotification, optionIOS: IOSSettings.App }),
});
```

### Web（ブラウザ）

```js
const r = await onNoticeSwitch({
  turnedOn: next,
  platform: 'web',
  check: async () => ({ status: Notification.permission }),
  request: async () => ({ status: await Notification.requestPermission() }),
  openSettings: null, // ブラウザの設定は開けないので、手順の一文（r.guide）を出す
});
```
