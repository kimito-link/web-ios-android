// notice-core.mjs — お知らせの入口（右上のベル・やること・通知の許可）の判定だけを置く。依存なし。
//
// 決まりの正本: docs/ai-rules/23_NOTICE_ENTRY.md（2026-12-22 りんく指定）。
// 画面の部品は notice-bar.mjs（Web で描くアプリ）。React Native / Expo は README の数行で、この関数の結果を描く。
// アプリは自分のフォルダの外を import できないので、このファイルはアプリへ「そのまま」写す。直すときはキット側を先に直す。

/** 呼び名はこれにそろえる（決まり5）。画面・読み上げ・設定の見出しで「通知」と混ぜない。 */
export const NOTICE_LABEL = 'お知らせ';
export const TODO_LABEL = 'やること';

/** 指で押しやすい大きさ（決まり7）。iOS は 44pt、Android は 48dp が下限なので、大きい方にそろえる。 */
export const MIN_TAP_SIZE = 48;

const count = (n) => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

/** 数字の見せ方。大きすぎる数は 99+ に丸める（読み上げは丸めない）。 */
export function badgeText(n) {
  const c = count(n);
  if (!c) return '';
  return c > 99 ? '99+' : String(c);
}

/**
 * ベルの状態（決まり1・2・7）。
 * @param {{ unread?: number }} p
 * @returns {{ showDot: boolean, label: string, unread: number }}
 */
export function bellState({ unread } = {}) {
  const u = count(unread);
  return {
    unread: u,
    showDot: u > 0, // 未読があるときだけ赤い印。無ければ出さない
    label: u > 0 ? `${NOTICE_LABEL}、未読${u}件` : `${NOTICE_LABEL}、未読なし`,
  };
}

/**
 * 「やること」の状態（決まり4）。本人の対応が要るもの（返事・確認など）が仕組みとして無いアプリは null（付けない）。
 * 仕組みがあれば 0 件のときも出しておく（場所が動かない方が覚えやすい）。数字は 1 件以上のときだけ。
 * @param {{ applicable: boolean, remaining?: number }} p
 * @returns {null | { showCount: boolean, text: string, label: string, remaining: number }}
 */
export function todoState({ applicable, remaining } = {}) {
  if (!applicable) return null;
  const r = count(remaining);
  return {
    remaining: r,
    showCount: r > 0,
    text: badgeText(r),
    label: r > 0 ? `${TODO_LABEL}、残り${r}件` : `${TODO_LABEL}、残りなし`,
  };
}

/**
 * スマホ本体（OS）の通知の許可を、各部品の言い方から3つにそろえる。
 * - Expo: getPermissionsAsync() の status 'granted' | 'denied' | 'undetermined'（canAskAgain もある）
 * - Capacitor: checkPermissions() の display 'granted' | 'denied' | 'prompt' | 'prompt-with-rationale'
 * - Web: Notification.permission 'granted' | 'denied' | 'default'
 * @returns {'granted' | 'ask' | 'denied'}
 */
export function normalizePermission(status, { canAskAgain } = {}) {
  const s = String(status ?? '').toLowerCase();
  if (s === 'granted' || s === 'provisional' || s === 'ephemeral') return 'granted';
  if (s === 'denied') return canAskAgain === true ? 'ask' : 'denied';
  return 'ask'; // undetermined / prompt / prompt-with-rationale / default / 不明
}

/**
 * 通知の設定画面でスイッチを動かしたときに、何をするか（決まり6）。
 * - オフにした / すでに許可済み → 'none'（スイッチの値を保存するだけ）
 * - まだ聞いていない → 'request'（その場で本体の許可の確認を出す）
 * - 前に断られた → 'open-settings'（本体の設定画面へ案内する。スイッチはオフに戻す）
 * @param {{ turnedOn: boolean, permission: 'granted'|'ask'|'denied' }} p
 */
export function decideSwitchAction({ turnedOn, permission }) {
  if (!turnedOn || permission === 'granted') return 'none';
  return permission === 'denied' ? 'open-settings' : 'request';
}

/** 本体の設定へ案内するときの一文。開く道があればボタン、無ければ（Web）手順を書く。 */
export function settingsGuide({ platform, canOpenSettings }) {
  if (canOpenSettings) return `${NOTICE_LABEL}を受け取るには、本体の設定で通知をオンにしてください。`;
  if (platform === 'web') return `${NOTICE_LABEL}を受け取るには、アドレス欄の左の鍵のマークから通知を「許可」にしてください。`;
  return `${NOTICE_LABEL}を受け取るには、本体の「設定」→このアプリ→「通知」をオンにしてください。`;
}

/**
 * スイッチを動かしたときの流れをまとめて回す（どの面でも同じ順になるように）。
 * 例外を外へ出さない。許可が取れなかったときはスイッチをオフに戻す値を返す。
 * @param {object} p
 * @param {boolean} p.turnedOn
 * @param {() => Promise<{status: string, canAskAgain?: boolean}>} p.check     今の許可を読む
 * @param {() => Promise<{status: string, canAskAgain?: boolean}>} p.request   本体の確認を出す
 * @param {(() => Promise<void>) | null} [p.openSettings]                    本体の設定画面を開く（無い面は null）
 * @returns {Promise<{ value: boolean, action: string, guide?: string }>}  value がスイッチの最終の値
 */
export async function onNoticeSwitch({ turnedOn, check, request, openSettings = null, platform = 'native' }) {
  if (!turnedOn) return { value: false, action: 'none' };
  try {
    const now = await check();
    const action = decideSwitchAction({ turnedOn, permission: normalizePermission(now?.status, now) });
    if (action === 'none') return { value: true, action };
    if (action === 'request') {
      const after = await request();
      if (normalizePermission(after?.status, { canAskAgain: false }) === 'granted') return { value: true, action };
      return { value: false, action: 'request-refused', guide: settingsGuide({ platform, canOpenSettings: !!openSettings }) };
    }
    if (openSettings) await openSettings();
    return { value: false, action, guide: settingsGuide({ platform, canOpenSettings: !!openSettings }) };
  } catch {
    return { value: false, action: 'error', guide: settingsGuide({ platform, canOpenSettings: !!openSettings }) };
  }
}
