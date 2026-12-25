// 役割: アプリの殻があり、ログインが X・Google・Apple などの外のアカウントだけのリポで、
//   審査用に「ID とパスワードで入れるデモアカウント」が作ってあるかを見る（lint CHECK 46）。
// なぜ要るか: りんく（2026-12-25）「すれちがいでやったみたいなことできる？」「できるならキットにも伝えてこの方針を」。
//   X のデモ垢は X が「ログインを一時的に制限」すると審査員も私たちも中に入れなくなる（2026-12-25 kimito.link で実際に起きた）。
//   決まりの本文: docs/ai-rules/26_WEB_APP_PARITY.md の 8。
// ★殻の見分けとファイル集めは auth-parity-check.mjs と同じものを使う（各リポへはこのファイルと auth-parity-check.mjs を一緒に写す）。

import { detectAppShells, stripComments } from './auth-parity-check.mjs';

// 外のアカウントでのログイン（Clerk の oauth_*、Expo/Clerk のフック、Firebase のプロバイダ、自前の X OAuth など）。
const SOCIAL_RE = /\boauth_(?:x|twitter|google|apple|facebook|line|github|discord)\b|\buseOAuth\b|\buseSSO\b|authenticateWithRedirect|signInWithOAuth|\bTwitterAuthProvider\b|\bGoogleAuthProvider\b|\bOAuthProvider\(\s*['"]apple\.com|twitter\.com\/i\/oauth2\/authorize|x\.com\/i\/oauth2\/authorize/;
// Clerk の標準ログイン画面（どの方法が出るかは Clerk の設定次第）。
const CLERK_PREBUILT_RE = /\bopenSignIn\(|\bmountSignIn\(|<SignIn\b/;
// パスワードで入る道がふつうに有る（メール＋パスワードのログイン画面など）。
const PASSWORD_LOGIN_RE = /strategy\s*:\s*['"]password['"]|signInWithEmailAndPassword|signIn\.create\(\s*\{[^}]*\bpassword\b|\bsignInWithPassword\b/;
// 審査用デモログインのサーバー側（パスワードは環境変数に置く決まり）。IOS_REVIEW_DEMO_PASSWORD（ストアの審査情報用）は数えない。
const DEMO_SERVER_RE = /\bREVIEW_DEMO_PASSWORD\b/;
// 審査用デモログインの入口（ログイン画面の一番下の小さな文字）。
const DEMO_UI_RE = /デモアカウントでログイン|Demo account/;

// キットが各リポに写すストア提出・撮影の道具（scripts/・tools/・.github/ など。どの深さでも）は、アプリのログインではないので数えない。
const NOT_APP_RE = /(?:^|\/)(?:scripts|tools|\.github|diagnostics|instruments)\//;
// 入口（画面の文字）はサーバー側のファイルにあっても数えない。ただし画面の部品（.tsx・.jsx・.vue・.svelte・.html）は
//   置き場所の名前に関わらず入口として数える（components/server/… に置いた画面部品を落とさないように）。
const SERVER_PATH_RE = /(?:^|\/)(?:server|api|workers?|functions|migrations)\//;
const UI_FILE_RE = /\.(?:tsx|jsx|vue|svelte|html?)$/i;

export function checkReviewDemo({ files = [], sources = [], deps = {} } = {}) {
  const name = '審査用のデモアカウント（X・Google を通らずに入れる）';
  const guideline = 'docs/ai-rules/26_WEB_APP_PARITY.md（決まり 8）';
  const shells = detectAppShells(files, deps);
  if (shells.length === 0) return { status: 'skip', name, guideline, detail: 'アプリの殻（Capacitor・Expo・TWA）が無い Web だけのリポ' };

  const hit = (re, srcs = sources) => srcs.filter((s) => !NOT_APP_RE.test(s.path) && re.test(stripComments(s.text))).map((s) => s.path);
  const social = hit(SOCIAL_RE);
  const server = hit(DEMO_SERVER_RE);
  const ui = hit(DEMO_UI_RE, sources.filter((s) => UI_FILE_RE.test(s.path) || !SERVER_PATH_RE.test(s.path)));
  // サーバー側と入口は別のファイルで見つかったときだけ「そろった」と数える。
  const demoPair = server.flatMap((sv) => ui.filter((u) => u !== sv).map((u) => [sv, u]))[0];
  const password = hit(PASSWORD_LOGIN_RE);
  if (demoPair) {
    return { status: 'ok', name, guideline, detail: `デモアカウントのサーバー側（${demoPair[0]}）と入口（${demoPair[1]}）がある` };
  }
  if (password.length) {
    return { status: 'ok', name, guideline, detail: `パスワードで入る道がある（${password[0]}）。ストアの審査情報にはそのアカウントを書く` };
  }
  if (social.length === 0) {
    // Clerk の標準ログイン画面は、選べる方法を Clerk の設定画面で決めるのでコードからは分からない（エクソソームの形）。
    const prebuilt = hit(CLERK_PREBUILT_RE);
    if (prebuilt.length) {
      return { status: 'warn', name, guideline, detail: `Clerk の標準ログイン画面（${prebuilt[0]}）。Clerk の設定でパスワードが切ってあり X・Google だけなら、審査用のデモアカウントを置く` };
    }
    return { status: 'skip', name, guideline, detail: '外のアカウント（X・Google・Apple）でのログインが見当たらない' };
  }
  if (server.length && ui.length) return { status: 'fail', name, guideline, detail: `サーバー側と入口が同じファイル（${server[0]}）にだけある。照合はサーバーで、入口はログイン画面で、別々に置く` };
  if (server.length) return { status: 'fail', name, guideline, detail: `サーバー側（${server[0]}）はあるが、ログイン画面に「デモアカウントでログイン（Demo account）」の入口が無い。審査員が入れない` };
  if (ui.length) return { status: 'fail', name, guideline, detail: `入口（${ui[0]}）はあるが、サーバーで REVIEW_DEMO_PASSWORD と照合する所が無い` };
  return {
    status: 'fail', name, guideline,
    detail: `アプリ（${shells.join('・')}）のログインが外のアカウントだけ（${social.slice(0, 3).join('・')}）で、X・Google を通らずに入れるデモアカウントが無い。X のデモ垢は X がログインを止めると審査で 2.1(a) になる。`
      + 'ログイン画面の一番下に「デモアカウントでログイン（Demo account）」を置き、サーバーで REVIEW_DEMO_PASSWORD と照合して審査専用のユーザーに1回きりの印で入れる'
      + '（見本: すれ違ひ server/review-demo-login.ts、kimito.link lib/server/review-demo-login.ts）',
  };
}
