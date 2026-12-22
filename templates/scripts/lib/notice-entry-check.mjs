// notice-entry-check.mjs — お知らせの入口（右上のベル・未読の印・呼び名・通知の許可の流れ）の判定（lint CHECK 42 の中身）。
// 決まりの正本: docs/ai-rules/23_NOTICE_ENTRY.md（2026-12-22 りんく指定）。ファイルを読まない純粋な関数だけ置く（試験しやすく）。

/** お知らせの一覧の画面らしいファイル（サーバー・API・DB は除く）。 */
const LIST_PATH = /(^|\/)(notifications?|notices?|oshirase|news-inbox)(\/(index|page))?\.(tsx|jsx|ts|js|mjs|vue|svelte|html)$/i;
const NOT_SCREEN = /(^|\/)(server|api|routers?|workers?|db|drizzle|lib|services?|scripts|functions|supabase|android|ios|mobile\/ios|mobile\/android)\//i;
const LIST_MARKER = /data-notice-list/;

/** 上のバーにベルがある印。templates/notice-bell/ の部品、または読み上げ名が「お知らせ」で始まる押せる部品。 */
const BELL_MARKERS = [
  /\bmountNoticeBar\b/,
  /\bbellState\s*\(/,
  /data-notice-entry\s*=\s*["'{]?\s*["']?bell/,
  /noticeEntry\s*[:=]\s*["']bell/,
  /(accessibilityLabel|aria-label)\s*=\s*\{?\s*[`"']お知らせ/,
  /(accessibilityLabel|aria-label)\s*=\s*\{\s*[\w.]*(bell|Bell|notice|Notice)\w*\s*\(/, // 読み上げ名を作る関数（例 bellAccessibilityLabel(n)）
];

/** 「通知」を一覧の呼び名に使っている所（決まり5）。設定の説明文の中の「通知」（OS の言葉）は問わない。 */
const MIXED_LABEL = [
  { re: /通知一覧/, why: '「通知一覧」' },
  { re: /\b(label|title|headerTitle|tabBarLabel)\s*:\s*["']通知["']/, why: 'label/title が「通知」' },
  { re: />\s*通知\s*</, why: '見出しが「通知」' },
];

/** 本体（OS）の通知の許可を聞く所と、前に断られたときに設定へ案内する道（決まり6）。 */
const PERMISSION_REQUEST = /(Notifications\.)?requestPermissionsAsync\s*\(|Notification\.requestPermission\s*\(/;
// Capacitor は plugin('LocalNotifications') のように受け取ってから .requestPermissions() を呼ぶことが多いので、同じファイルに名前があれば数える
const CAP_NOTIFY = /(Local|Push)Notifications/;
const CAP_REQUEST = /\.requestPermissions\s*\(/;
const asksPermission = (text) => PERMISSION_REQUEST.test(text) || (CAP_NOTIFY.test(text) && CAP_REQUEST.test(text));
const NOTICE_CONTEXT = /Notifications\.|PushNotifications|LocalNotifications|Notification\.permission|通知/;
const SETTINGS_PATH = /\bonNoticeSwitch\b|Linking\.openSettings|openSettings\s*\(|NativeSettings|ACTION_APP_NOTIFICATION_SETTINGS|app-settings:|settingsGuide\s*\(/;

const TEST_MARKER = /\bbellState\b|notice-core|onNoticeSwitch|data-notice-entry|[Nn]otification-?[Bb]ell|[Nn]otice-?[Bb]ell/;

/** 註釈を除いた本文（呼び名の検査は画面に出る文字だけを見る）。 */
const stripComments = (t) => t.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1').replace(/<!--[\s\S]*?-->/g, '');
const first = (files, re) => files.find((f) => re.test(stripComments(f.text))) ?? null;

/** 検査そのもの・金型の写し・スクリプトは数えない（中に「通知」や印の文字を持っているので、自分で自分を赤にしないため）。 */
const SELF = /(^|\/)scripts\/|notice-(core|bar|entry-check)(\.test)?\.m?[jt]s$|check-notice-entry\.mjs$/;

/**
 * @param {object} p
 * @param {Array<{path,text}>} p.sources  画面のソース（テストを除く）
 * @param {Array<{path,text}>} p.tests
 */
export function checkNoticeEntry({ sources: all = [], tests = [] }) {
  const sources = all.filter((f) => !SELF.test(f.path));
  const name = 'お知らせの入口（右上のベル）';
  const guideline = '23_NOTICE_ENTRY';

  const lists = sources.filter((f) => (LIST_PATH.test(f.path) && !NOT_SCREEN.test(f.path)) || LIST_MARKER.test(f.text));
  const asks = sources.filter((f) => asksPermission(f.text));
  if (!lists.length && !asks.length) {
    return { status: 'skip', name, guideline, detail: 'お知らせの一覧も通知の許可も無い（決まり: 無いアプリには新しく作らない。棚卸しで「ない」と報告する）' };
  }

  const fails = [];
  const warns = [];
  const found = [];

  if (lists.length) {
    const listPaths = lists.map((f) => f.path).slice(0, 3).join('・');
    const bell = sources.find((f) => BELL_MARKERS.some((re) => re.test(f.text)));
    if (!bell) fails.push(`お知らせの一覧（${listPaths}）はあるのに、上のバーの右にベルが無い（決まり1〜3・7。templates/notice-bell/ を入れる）`);
    else found.push(`ベル: ${bell.path}`);

    for (const m of MIXED_LABEL) {
      const hit = first(sources, m.re);
      if (hit) fails.push(`呼び名が混ざっている: ${m.why}（${hit.path}）。「お知らせ」にそろえる（決まり5）`);
    }
    if (bell && !tests.some((f) => TEST_MARKER.test(f.text))) {
      warns.push('ベルの試験が無い（templates/notice-bell/notice-core.test.mjs を写す。未読あり・なし・許可前を確かめる）');
    }
  }

  if (asks.length) {
    // 設定へ案内する道は、許可を聞くのと同じファイルにあるか、通知の画面（共通の onNoticeSwitch を含む）にあること（位置情報用の openSettings では足りない）
    const noPath = asks.filter((f) => !SETTINGS_PATH.test(f.text));
    const shared = sources.some((f) => /\bonNoticeSwitch\b/.test(f.text) || (NOTICE_CONTEXT.test(f.text) && SETTINGS_PATH.test(f.text) && /denied/.test(f.text)));
    if (noPath.length && !shared) {
      warns.push(`本体の許可を聞くが、前に断られた人を設定画面へ案内する道が無い（${noPath.map((f) => f.path).slice(0, 3).join('・')}。決まり6: onNoticeSwitch を使う）`);
    } else {
      found.push(`許可の流れ: ${asks[0].path}`);
    }
  }

  const detail = [...fails, ...warns, ...(fails.length || warns.length ? [] : found)].join(' / ');
  if (fails.length) return { status: 'fail', name, guideline, detail };
  if (warns.length) return { status: 'warn', name, guideline, detail };
  return { status: 'ok', name, guideline, detail };
}
