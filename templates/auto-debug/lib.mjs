// 自動デバッグ（自動で遊ばせて不具合を見つけ、記録し、再現し、直ったかまで確かめる）の判定部品。純関数だけ。
//
// なぜ要るか: りんく(2026-11-27)が龍が如くスタジオの「全自動バグ取りシステム」(CEDEC 2020・ファミ通 2020-09)を共有し
//   「活用されてないような」。このキットの検査は「書いたコードを読む」「決めた手順を通す」だけで、
//   ①勝手に歩き回って ②見つけたら証拠と再現手順つきで自動起票し ③自動で再現を試し ④重複数で優先度を決め
//   ⑤直ったら同じ手順で自動確認し・再発しなければ自動で閉じる、の輪が無かった。
// 正本の決まり: docs/ai-rules/17_AUTO_DEBUG.md
// ★この部品が判定しないこと: 見た目の崩れ・文言の誤り・ログインが要る画面の中（入口までしか歩かない）。

import { createHash } from 'node:crypto';

/** 見つけた異常の種類 → 重要度（記事: 重要度は「エラー判定の種類」で決める）。 */
export const SEVERITY = {
  'js-exception': 'high', // 画面の JavaScript が落ちた
  'server-5xx': 'high', // 同じサイトのサーバーが 500 番台を返した
  'blank-screen': 'high', // 開いたのに何も描かれない
  stuck: 'high', // 開くのに 20 秒以上かかった・固まった
  'broken-link': 'medium', // 同じサイト内のリンク先が 404
  'console-error': 'medium', // コンソールに error が出た
  'request-failed': 'low', // 同じサイトへの通信が途中で切れた
  'embed-blocked': 'high', // 画面に埋め込んだ動画が「他のウェブサイトでの再生は無効」で再生できない（2026-12-07 partner）
};

export function severityOf(type) {
  return SEVERITY[type] ?? 'medium';
}

/** 重複数 → 優先度（記事: 同じエラーが多い＝広く効いている＝先に直す）。 */
export function priorityOf(count) {
  if (count >= 10) return 'P1';
  if (count >= 3) return 'P2';
  return 'P3';
}

/** URL の道筋を「同じ画面なら同じ形」にそろえる（数字・長い英数字・クエリは潰す）。 */
export function normalizePath(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return String(url);
  }
  const path = u.pathname
    .split('/')
    .map((seg) => {
      if (/^\d+$/.test(seg)) return ':n';
      if (/^[0-9a-f-]{16,}$/i.test(seg) || /^[A-Za-z0-9_-]{24,}$/.test(seg)) return ':id';
      return seg;
    })
    .join('/');
  return `${u.host}${path}`;
}

/**
 * わざと見えなくした・本体の異常の「おまけ」の行なので、異常として数えない文言（2026-12-05 #352）。
 * - `%c…font-size:0;color:transparent` は開発者ツールを開いたかを調べる仕掛けの出力で、不具合ではない（voice・sign-up で4件立った）
 * - `[ErrorBoundary]… Component stack:` は、直前の本物の例外に付いてくる呼び出し履歴の見出し
 * - `data:,` への通信が CSP で止められた2行（Connecting to 'data:,' violates… / Fetch API cannot load data:,…）は、ボット対策の
 *   Cloudflare Turnstile（Clerk のサインアップ画面が読み込む）が「通信できるか」を下調べしたもの。利用者には何も起きず、CSP に data: を
 *   足すと守りが弱くなるだけなので直さない（sign-up で毎晩4件立った: #243 #244 #286 #287）。自分の API が CSP で止まるのは数える
 * - `Permissions policy violation: compute-pressure is not allowed in this document.` は、埋め込んだ YouTube の再生画面（iframe）が
 *   Compute Pressure API を試して断られた行。iframe の allow に足すと要らない権限を渡すだけなので直さない（partner #profit で立った: #378）。
 *   compute-pressure 以外の機能（camera など）が断られた行は、自分のコードの可能性があるので数える
 */
export function isNoiseMessage(msg) {
  const first = String(msg ?? '').split('\n')[0];
  if (/^%c/.test(first) && /font-size:\s*0|color:\s*transparent/i.test(first)) return true;
  if (/^(\[[^\]]+\]\s*)+Component stack:/i.test(first)) return true;
  if (/^Connecting to 'data:,?' violates .*Content Security Policy/i.test(first) || /^Fetch API cannot load data:,?\.? Refused to connect because it violates .*Content Security Policy/i.test(first)) return true;
  if (/^Permissions policy violation: compute-pressure is not allowed in this document\.?$/i.test(first)) return true;
  return false;
}

/** 文言から毎回変わる部分（数字・URL・引用の中身の長い英数字）を潰す。 */
export function normalizeMessage(msg) {
  // 1行目だけを使う（その下の呼び出し履歴は、同じ不具合でも通った道で変わり、Issue が割れる。2026-11-27 初回で6件に割れた）
  let first = String(msg ?? '').split('\n')[0];
  // CSP の拒否は、同じ1回の拒否が「Fetch API cannot load…」と「Connecting to … violates…」の2行で出る。拒否された先だけを鍵にする
  if (/Content Security Policy/i.test(first)) {
    const blocked = /Connecting to '([^']+)'/.exec(first)?.[1] ?? /cannot load (\S+?)\.?\s+Refused/.exec(first)?.[1] ?? /Refused to \w+ '([^']+)'/.exec(first)?.[1] ?? '?';
    const scheme = /^[a-z][a-z0-9+.-]*:/i.exec(blocked)?.[0] ?? blocked;
    first = `CSP blocked ${/^https?:$/i.test(scheme) ? new URL(blocked, 'https://x').host : scheme}`;
  }
  // 同じ例外が「Error: X」「[ErrorBoundary][App] Caught error: Error: X」「Uncaught Error: X」の形で何行も出る。前置きを外して1つにする
  first = first
    .replace(/^(\[[^\]]+\]\s*)+/, '')
    .replace(/^(Caught error:\s*|Uncaught( \(in promise\))?\s*)/i, '')
    .replace(/^(Type|Reference|Syntax|Range)?Error:\s*/, '');
  return first
    .replace(/https?:\/\/\S+/g, '<url>')
    .replace(/\b[0-9a-f]{8,}\b/gi, '<hex>')
    .replace(/\d+/g, 'N')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

/**
 * 指紋の「どこで」の粒度（2026-12-05 #352。同じ不具合が画面ごと・行ごとに割れて Issue が山になったのを根から直す）。
 * - 画面の例外とコンソールの error は「同じサイトの同じ文言」で1件（どの画面で出たかは本文の一覧に足す）
 * - サイト内のリンク切れは「同じサイト」で1件（直す場所はリンク元の1か所であることが多い）
 * - 500番台・真っ白・固まった・通信切れは「同じ画面」で1件（画面ごとに原因が違う）
 */
const SCRIPT_TYPES = new Set(['js-exception', 'console-error']);
export function scopeOf(finding) {
  const page = normalizePath(finding.url).replace(/(.)\/$/, '$1');
  const host = page.split('/')[0];
  if (SCRIPT_TYPES.has(finding.type)) return { kind: 'script', where: host };
  if (finding.type === 'broken-link') return { kind: 'broken-link', where: host };
  return { kind: finding.type, where: page };
}

/** 同じ不具合なら同じ指紋。Issue の題に [auto-debug:<指紋>] として入れ、重複をまとめる鍵にする。 */
export function signatureOf(finding) {
  const { kind, where } = scopeOf(finding);
  const msg = kind === 'broken-link' ? '' : normalizeMessage(finding.message);
  const key = ['v2', kind, where, msg].join('|');
  return createHash('sha1').update(key).digest('hex').slice(0, 10);
}

/** 出た画面の一覧（host+path）。Issue 本文の「出た場所」と印に残す。 */
export function pageOf(finding) {
  return normalizePath(finding.url).replace(/(.)\/$/, '$1');
}

/** 1回の巡回で出た異常を指紋ごとにまとめる（同じ回の重複も数として残す＝記事「重複も役に立つデータ」）。 */
export function groupFindings(findings) {
  const map = new Map();
  for (const f of findings) {
    const sig = f.signature ?? signatureOf(f);
    const add = Number.isFinite(f.count) && f.count > 0 ? f.count : 1;
    const cur = map.get(sig);
    const pages = f.pages ?? [pageOf(f)];
    if (cur) {
      cur.count += add;
      if (f.reproduced) cur.reproduced = true;
      if (!cur.replay && f.replay) cur.replay = f.replay;
      cur.pages = mergePages(cur.pages, pages);
    } else {
      map.set(sig, { ...f, signature: sig, count: add, pages: mergePages([], pages) });
    }
  }
  return [...map.values()];
}

/** 出た画面の一覧を重ねずに足す（多すぎる本文にしないよう上限つき）。 */
export const MAX_PAGES = 30;
export function mergePages(a = [], b = []) {
  return [...new Set([...(a ?? []), ...(b ?? [])])].slice(0, MAX_PAGES);
}

/** 再現なしで閉じるまでの日数（記事: 同じエラー報告が来なくなったら「もう再発しない」として確認済みにする）。 */
export const QUIET_DAYS_TO_CLOSE = 14;

const MARK_RE = /<!--\s*auto-debug\s+(\{[^\r\n]*?\})\s*-->/;
const TITLE_SIG_RE = /\[auto-debug:([A-Za-z0-9_-]+)\]/;

/** Issue 本文に埋めた台帳（指紋・合計回数・最後に見た日）を読む。 */
export function readMark(body) {
  const m = MARK_RE.exec(String(body ?? ''));
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}

/** Issue の題名 `[auto-debug:<指紋>]` から指紋を読む（本文の印が消えた・壊れた時の保険）。 */
export function readTitleSig(title) {
  const m = TITLE_SIG_RE.exec(String(title ?? ''));
  return m ? m[1] : null;
}

export function writeMark(body, mark) {
  const line = `<!-- auto-debug ${JSON.stringify(mark)} -->`;
  const b = String(body ?? '');
  return MARK_RE.test(b) ? b.replace(MARK_RE, line) : `${b}\n\n${line}\n`;
}

/** 異常の種類 → 日本語（題名・本文と、古い本文から種類を読み戻すのに使う）。 */
export const TYPE_JA = {
  'js-exception': '画面の JavaScript が落ちた',
  'server-5xx': 'サーバーが 500 番台を返した',
  'blank-screen': '開いたのに真っ白',
  stuck: '開くのに20秒以上かかって固まった',
  'broken-link': 'サイト内のリンク先が 404',
  'console-error': 'コンソールに error が出た',
  'request-failed': '通信が途中で切れた',
  'embed-blocked': '埋め込んだ動画がこのサイトで再生できない',
};

/**
 * 画面に埋め込んだ YouTube 動画の ID を拾う（iframe の src・遅延読み込みのサムネイル画像の src）。
 * 2026-12-07: partner の縦動画が「他のウェブサイトでの再生は、動画の所有者によって無効にされています」で再生できなかった。
 * JS の例外も 404 も出ないので、ほかの見張りでは拾えない。
 */
const YT_ID_RES = [
  /(?:youtube(?:-nocookie)?\.com\/(?:embed|shorts|live)\/)([A-Za-z0-9_-]{11})/,
  /youtube\.com\/watch\?(?:[^#]*&)?v=([A-Za-z0-9_-]{11})/,
  /youtu\.be\/([A-Za-z0-9_-]{11})/,
  /i\d?\.ytimg\.com\/vi(?:_webp)?\/([A-Za-z0-9_-]{11})\//,
];
export function youtubeIdsOf(urls = []) {
  const ids = new Set();
  for (const u of urls) {
    for (const re of YT_ID_RES) {
      const m = re.exec(String(u ?? ''));
      if (m) ids.add(m[1]);
    }
  }
  return [...ids];
}

/**
 * oEmbed（https://www.youtube.com/oembed）の答え → 埋め込みで再生できないか。
 * 401 = 持ち主が埋め込みを止めた／非公開、403 = 止められている、404 = 消えた・ID 違い。
 * 通信の失敗や 5xx・429 は YouTube 側の都合なので数えない（偽の起票をしない）。
 */
export function isEmbedBlockedStatus(status) {
  return status === 401 || status === 403 || status === 404;
}

/** 印に残す「何が・どこで・どんな文言」。指紋の作り方を変えても、既存の Issue をこれで付け直せる（#352）。 */
export function findingFields(f) {
  return {
    type: f.type,
    url: f.url,
    message: String(f.message ?? '').split('\n')[0].slice(0, 300).replace(/--+>/g, '->'),
  };
}

/** 題名（指紋・種類・どこで）。同じ指紋なら同じ題になる。 */
export function titleOf(f, sig) {
  const { kind, where } = scopeOf(f);
  const what = TYPE_JA[f.type] ?? f.type;
  const tail = kind === 'script' ? ` — ${String(f.message ?? '').split('\n')[0].replace(/^(\[[^\]]+\]\s*)+/, '').slice(0, 60)}` : '';
  return `[auto-debug:${sig}] ${what}: ${where}${tail}`.slice(0, 200);
}

const PAGES_RE = /<!-- auto-debug-pages -->[\s\S]*?<!-- \/auto-debug-pages -->/;
/** 本文の「出た場所」の欄を書き直す（無ければ再現手順の前に足す）。 */
export function writePages(body, pages = []) {
  const block = ['<!-- auto-debug-pages -->', '### 出た場所', ...pages.map((p) => `- ${p}`), '<!-- /auto-debug-pages -->'].join('\n');
  const b = String(body ?? '');
  if (PAGES_RE.test(b)) return b.replace(PAGES_RE, block);
  const at = b.indexOf('### 再現手順');
  return at >= 0 ? `${b.slice(0, at)}${block}\n\n${b.slice(at)}` : `${b}\n\n${block}\n`;
}

/** 古い本文（印に type/url/message が無い）から、見つけた異常を読み戻す。読めなければ null。 */
export function recoverFinding(is) {
  const mark = readMark(is.body);
  if (mark?.type && mark?.url) return { type: mark.type, url: mark.url, message: mark.message ?? '' };
  const body = String(is.body ?? '');
  const url = /- どこで: (\S+)/.exec(body)?.[1];
  const message = /- 中身: `([\s\S]*?)`\n- 入口:/.exec(body)?.[1] ?? /- 中身: `(.*)`\s*$/m.exec(body)?.[1]; // 中身は複数行のことがある
  const ja = /\] ([^:]+):/.exec(String(is.title ?? ''))?.[1]?.trim();
  const type = Object.keys(TYPE_JA).find((k) => TYPE_JA[k] === ja);
  if (!url || message == null || !type) return null;
  return { type, url, message };
}

/**
 * 指紋の作り方を変えたとき・昔の作り方で割れて立った Issue を、今の作り方で付け直してまとめる（毎晩、起票の前に通す）。
 * - 雑音（isNoiseMessage）の開いた Issue は「対象外」で閉じる
 * - 今の指紋が同じ開いた Issue が複数あれば、いちばん古い番号に寄せて残りは「重複」で閉じる（消さない）
 * - 残す Issue は印と題を今の指紋に書き直す
 * 返り値: { actions: [{op:'noise'|'merge'|'resign', ...}], issues: 付け直した後の一覧（planActions に渡す） }
 */
export function planResign(issues) {
  const actions = [];
  const out = [];
  const groups = new Map();
  for (const is of issues) {
    const f = recoverFinding(is);
    const mark = readMark(is.body) ?? (readTitleSig(is.title) ? { sig: readTitleSig(is.title), count: 1 } : null);
    if (!f || !mark) {
      out.push(is);
      continue;
    }
    if (isNoiseMessage(f.message)) {
      if (is.state === 'OPEN') actions.push({ op: 'noise', number: is.number });
      out.push({ ...is, state: 'CLOSED', noise: true });
      continue;
    }
    const sig = signatureOf(f);
    const item = { ...is, finding: f, mark: { ...mark, ...findingFields(f), sig, pages: mergePages(mark.pages, [pageOf(f)]) } };
    if (is.state !== 'OPEN') {
      out.push({ ...item, body: writeMark(is.body, item.mark) });
      continue;
    }
    if (!groups.has(sig)) groups.set(sig, []);
    groups.get(sig).push({ item, oldSig: mark.sig });
  }
  for (const [sig, list] of groups) {
    list.sort((a, b) => a.item.number - b.item.number);
    const keep = list[0];
    const rest = list.slice(1);
    const count = list.reduce((n, x) => n + (Number(x.item.mark.count) || 1), 0);
    const lastSeen = list.map((x) => x.item.mark.lastSeen).filter(Boolean).sort().pop();
    const pages = list.reduce((p, x) => mergePages(p, x.item.mark.pages), []);
    const mark = { ...keep.item.mark, sig, count, pages, ...(lastSeen ? { lastSeen } : {}) };
    const body = writePages(writeMark(keep.item.body, mark), pages);
    const title = titleOf(keep.item.finding, sig);
    if (rest.length || keep.oldSig !== sig || title !== keep.item.title) {
      actions.push({ op: 'resign', number: keep.item.number, mark, body, title, merged: rest.map((x) => x.item.number) });
    }
    for (const x of rest) actions.push({ op: 'merge', number: x.item.number, into: keep.item.number });
    out.push({ ...keep.item, body, title, mark });
    for (const x of rest) out.push({ ...x.item, state: 'CLOSED', mergedInto: keep.item.number });
  }
  return { actions, issues: out };
}

const DAY = 24 * 60 * 60 * 1000;

function preferIssue(candidate, prev) {
  const cOpen = candidate.state === 'OPEN';
  const pOpen = prev.state === 'OPEN';
  if (cOpen !== pOpen) return cOpen;
  if (Number.isFinite(candidate.number) && Number.isFinite(prev.number)) {
    return candidate.number < prev.number;
  }
  return false;
}

/**
 * 今回の巡回結果と既存の Issue から、やることを決める。
 * issues: [{ number, state: 'OPEN'|'CLOSED', title?, body, labels?: [name] }]（題に [auto-debug:sig] があるものだけ渡す）
 * found:  groupFindings() の結果に reproduced(true/false) を足したもの（同じ指紋が重複していても内部でまとめる）
 * replayed: Map<指紋, 再現したか>（既存 Issue に残した手順を今夜たどり直した結果。再現したものは found にも入れて渡す）
 * 返り値: [{ op: 'create'|'bump'|'reopen'|'close'|'verified', ... }]
 *   verified = 人や PR が閉じた Issue を、残した手順でたどっても出なかった（記事: 修正確認を自動で「確認済み」に）
 */
export function planActions({ issues, found, replayed = new Map(), now = Date.now(), quietDays = QUIET_DAYS_TO_CLOSE }) {
  const bySig = new Map();
  for (const is of issues) {
    if (is.mergedInto || is.noise) continue; // planResign が閉じる物（重複・雑音）は鍵にしない
    const bodyMark = readMark(is.body);
    const sig = bodyMark?.sig ?? readTitleSig(is.title);
    if (!sig) continue;
    const mark = bodyMark?.sig ? bodyMark : { sig, count: 1 };
    const candidate = { ...is, mark };
    const prev = bySig.get(sig);
    if (!prev || preferIssue(candidate, prev)) bySig.set(sig, candidate);
  }
  const uniqueFound = groupFindings(found);
  const actions = [];
  const seen = new Set();
  for (const f of uniqueFound) {
    seen.add(f.signature);
    const is = bySig.get(f.signature);
    if (!is) {
      const mark = { sig: f.signature, count: f.count, lastSeen: new Date(now).toISOString(), ...findingFields(f), pages: f.pages };
      actions.push({ op: 'create', finding: f, mark, severity: severityOf(f.type), priority: priorityOf(f.count) });
      continue;
    }
    const count = (is.mark.count ?? 0) + f.count;
    const mark = { ...is.mark, ...findingFields(f), count, lastSeen: new Date(now).toISOString(), pages: mergePages(is.mark.pages, f.pages) };
    const op = is.state === 'CLOSED' ? 'reopen' : 'bump'; // 閉じたのに再発 = 記事の「差し戻し」
    actions.push({ op, number: is.number, finding: f, mark, severity: severityOf(f.type), priority: priorityOf(count) });
  }
  for (const [sig, is] of bySig) {
    if (seen.has(sig)) continue;
    if (is.state === 'CLOSED') {
      if (replayed.get(sig) === false && !is.mark.verified) {
        actions.push({ op: 'verified', number: is.number, sig, mark: { ...is.mark, verified: new Date(now).toISOString() } });
      }
      continue;
    }
    const last = Date.parse(is.mark.lastSeen ?? '');
    if (Number.isFinite(last) && now - last >= quietDays * DAY) {
      actions.push({ op: 'close', number: is.number, sig, quietDays });
    }
  }
  return actions;
}

/** 本番で押してはいけないものの文言（押すと消える・お金・送る・出る）。巡回はこれを含む要素を押さない。 */
export const DENY_WORDS =
  /削除|消す|退会|解約|購入|買う|支払|決済|課金|申し込|申込|送信|投稿|ログアウト|サインアウト|delete|remove|logout|log out|sign out|signout|purchase|buy|checkout|pay|subscribe|submit|send|post/i;

export function isSafeTarget(t, origin) {
  if (DENY_WORDS.test(`${t.text ?? ''} ${t.href ?? ''} ${t.label ?? ''}`)) return false;
  if (t.kind === 'link') {
    try {
      const u = new URL(t.href);
      if (u.origin !== origin) return false; // 外のサイトへは出ない
      if (/^(mailto|tel|javascript):/i.test(t.href)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** 種から決まる乱数（同じ種なら同じ歩き方＝そのまま再現手順になる）。 */
export function rng(seed) {
  let s = (Number(seed) >>> 0) || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 0x100000000;
  };
}

/** まだ行っていない所を優先して、次に押すものを1つ選ぶ（記事: 寄り道も含めていろいろな可能性を試す）。 */
export function pickTarget(targets, visited, random) {
  if (!targets.length) return null;
  const fresh = targets.filter((t) => !(t.kind === 'link' && visited.has(t.href)));
  const pool = fresh.length && random() < 0.8 ? fresh : targets;
  return pool[Math.floor(random() * pool.length)];
}
