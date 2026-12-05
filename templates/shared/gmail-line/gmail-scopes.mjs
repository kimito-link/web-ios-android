// templates/shared/gmail-line/gmail-scopes.mjs
//
// Gmail と LINE をつなぐ機能で使う OAuth スコープの正本（ここ1か所）と、その設定が Google の決まりに
// 当たっていないかを調べる純粋な関数。外部依存ゼロ（import を書かない）。
//
// ■ なぜ要るか（Issue #354 / linebot #12・#13 / ai-business-secretary #8）
//   linebot #12 の症状（invalid_scope・403・refresh token が返らない・何度も再認可が要る）は、
//   コードの不具合ではなく Google 側の決まりに当たっていた見込みが高い:
//     - gmail.readonly / gmail.modify / gmail.metadata は「制限つき（restricted）」。外部向けに公開すると
//       審査と毎年の安全性診断（有料）が要る。
//     - 同意画面が「外部」かつ「テスト中」だと、refresh token は7日で切れる。
//   そこで道を2つに分け、道ごとに使ってよいスコープをここで決める。設計: _docs/DESIGN-gmail-line-bridge-2026-12-05.md
//
// ■ 出典（2026-12-05 に公式で読み直した。変わりうるので、変えるときは読み直してから）
//   - スコープの分類: https://developers.google.com/workspace/gmail/api/auth/scopes
//   - テスト中は7日で切れる: https://developers.google.com/identity/protocols/oauth2 （Refresh token expiration）
//   - 内部・テスト中は審査不要: https://support.google.com/cloud/answer/10311615
//
// ■ 守ること（契約）
//   - import を書かない。Cloudflare Workers・Chrome 拡張・Node のどこでも読めるようにするため。
//   - 配布先（linebot・ai-business-secretary）は、このファイルを無改変で写し、コードで使うスコープは
//     ROUTES[route].scopes だけから取る（文字列をコードへ直書きしない。check-gmail-scopes.mjs が見張る）。

const BASE = 'https://www.googleapis.com/auth/';

/** Gmail のスコープと Google の分類。restricted は外部向けだと審査＋毎年の有料診断が要る。 */
export const GMAIL_SCOPE_CLASS = Object.freeze({
  [`${BASE}gmail.labels`]: 'non-sensitive',
  [`${BASE}gmail.send`]: 'sensitive',
  [`${BASE}gmail.readonly`]: 'restricted',
  [`${BASE}gmail.compose`]: 'restricted',
  [`${BASE}gmail.modify`]: 'restricted',
  [`${BASE}gmail.metadata`]: 'restricted',
  [`${BASE}gmail.insert`]: 'restricted',
  [`${BASE}gmail.settings.basic`]: 'restricted',
  [`${BASE}gmail.settings.sharing`]: 'restricted',
  'https://mail.google.com/': 'restricted'
});

/**
 * 道ごとに使ってよいスコープ（過不足なし）。
 *  internal … 自社の Google Workspace のアドレス。同意画面を「内部」にする（審査なし・7日切れなし）。
 *             受信は users.watch ＋ Pub/Sub（watch は readonly 以上が要る）、送信は同じスレッドへ。
 *  external … 外の利用者（gmail.com）。制限つきスコープは使わない。受信は利用者の Gmail 転送で
 *             こちらの受信用アドレスへ（Cloudflare Email Routing → Worker）、送信は gmail.send だけ。
 */
export const ROUTES = Object.freeze({
  internal: Object.freeze({
    userType: 'internal',
    scopes: Object.freeze([`${BASE}gmail.readonly`, `${BASE}gmail.send`]),
    receive: 'gmail-watch-pubsub'
  }),
  external: Object.freeze({
    userType: 'external',
    scopes: Object.freeze([`${BASE}gmail.send`]),
    receive: 'email-forwarding-to-worker'
  })
});

/** 文字列の中から Gmail のスコープ URL を全部拾う（コードの直書きを探すため）。 */
export function findGmailScopesInText(text) {
  const re = /https:\/\/(?:www\.googleapis\.com\/auth\/gmail\.[a-z.]*[a-z]|mail\.google\.com\/)/g;
  return Array.from(new Set(String(text || '').match(re) || []));
}

/**
 * gmail-scopes.json（配布先のリポ直下。Cloud 側の同意画面の今の設定を AI が読んで書き写したもの）を調べる。
 * @param {{route?: string, consentScreen?: {userType?: string, publishingStatus?: string}, scopes?: string[]}} config
 * @returns {string[]} 問題の一覧（空なら合格）
 */
export function checkScopeConfig(config) {
  const errors = [];
  const route = ROUTES[config?.route];
  if (!route) {
    return [`route が "internal" か "external" ではありません（いま: ${JSON.stringify(config?.route)}）`];
  }
  const scopes = Array.isArray(config.scopes) ? config.scopes : [];
  for (const s of scopes) {
    if (!(s in GMAIL_SCOPE_CLASS)) errors.push(`知らないスコープです: ${s}`);
  }
  const want = [...route.scopes].sort();
  const got = [...new Set(scopes)].sort();
  if (want.join(' ') !== got.join(' ')) {
    errors.push(`${config.route} の道のスコープは ${want.join(', ')} だけです（いま: ${got.join(', ') || 'なし'}）`);
  }

  const cs = config.consentScreen || {};
  if (cs.userType !== 'internal' && cs.userType !== 'external') {
    errors.push('consentScreen.userType（internal / external）が書かれていません。Cloud の同意画面を読んで書き写してください');
  } else if (cs.userType !== route.userType) {
    errors.push(`${config.route} の道は同意画面を「${route.userType}」にする前提です（いま: ${cs.userType}）`);
  }
  if (cs.userType === 'external') {
    const restricted = scopes.filter((s) => GMAIL_SCOPE_CLASS[s] === 'restricted');
    if (restricted.length) {
      errors.push(`外部向けで制限つきスコープを使っています（審査と毎年の有料診断が要る）: ${restricted.join(', ')}`);
    }
    if (cs.publishingStatus !== 'production') {
      errors.push('外部向けで公開状態が「本番」ではありません。テスト中は refresh token が7日で切れます（linebot #12 の再認可の原因）');
    }
  }
  return errors;
}
