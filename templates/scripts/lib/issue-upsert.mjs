// 自動で立てる Issue の共通部品（まとめる・直ったら閉じる・山を数える）。純関数だけ。
//
// なぜ要るか（2026-12-05 #352）: 開いた Issue 351件のうち約290件が自動起票だった。立てる側に
//   ①同じ物はまとめる ②直ったら閉じる ③山になったら止める、の3つが無く、本物が埋もれた。
//   見張り（CI 失敗・メール・ストアの審査・証明書の期限など）が Issue を立てるときは、自前で探さずこの部品を通す。
// 使い方（CLI）: templates/scripts/issue-upsert.mjs（GitHub Actions からも手元からも同じ）
// ★鍵（key）は「何についての Issue か」だけで作る（日時・回数・道順・run 番号を入れない）。入れると毎回別の鍵になり、また山になる。
// ★この部品が判定しないこと: 中身が本物の不具合か（それは呼ぶ側の見張りが決める）。夜の自動巡回は templates/auto-debug/ が同じ考えで自前に持つ。

/** 自動起票の Issue にいつも付けるラベル（探すのも数えるのもこれで行う）。 */
export const AUTO_LABEL = '自動起票';

const MARK_RE = /<!--\s*auto-issue\s+(\{[^\r\n]*?\})\s*-->/;

export function readAutoMark(body) {
  const m = MARK_RE.exec(String(body ?? ''));
  if (!m) return null;
  try {
    const v = JSON.parse(m[1]);
    return v && typeof v.key === 'string' ? v : null;
  } catch {
    return null;
  }
}

export function writeAutoMark(body, mark) {
  const line = `<!-- auto-issue ${JSON.stringify(mark)} -->`;
  const b = String(body ?? '');
  return MARK_RE.test(b) ? b.replace(MARK_RE, line) : `${b}\n\n${line}\n`;
}

/** 鍵を決まった形にそろえる（前後の空白・大文字小文字の揺れで割れないように）。 */
export function normalizeKey(key) {
  const k = String(key ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (!k) throw new Error('issue-upsert: key が空です（空の鍵は全部を1件にまとめてしまうので止めます）');
  return k;
}

/** 同じ鍵の Issue を1件選ぶ（開いている物を優先、同じ状態なら古い番号）。 */
export function findByKey(issues, key) {
  const k = normalizeKey(key);
  const hits = issues.filter((is) => readAutoMark(is.body)?.key === k);
  hits.sort((a, b) => (a.state === b.state ? a.number - b.number : a.state === 'open' ? -1 : 1));
  return hits[0] ?? null;
}

/**
 * 「起きている」ときに呼ぶ。無ければ立てる・開いていれば回数と最後の日時を書き直す・閉じていれば開け直す。
 * issues: [{ number, state: 'open'|'closed', title, body }]（REST の形。AUTO_LABEL の物を全部渡す）
 * 返り値: { op: 'create'|'update'|'reopen', number?, title, body }
 */
export function planUpsert({ issues, key, title, body, now = Date.now() }) {
  const k = normalizeKey(key);
  const at = new Date(now).toISOString();
  const hit = findByKey(issues, k);
  if (!hit) return { op: 'create', title, body: writeAutoMark(body, { key: k, count: 1, firstSeen: at, lastSeen: at }) };
  const prev = readAutoMark(hit.body);
  const mark = { ...prev, key: k, count: (Number(prev.count) || 1) + 1, lastSeen: at };
  return { op: hit.state === 'open' ? 'update' : 'reopen', number: hit.number, title, body: writeAutoMark(body, mark) };
}

/** 「直った」ときに呼ぶ。開いている同じ鍵の Issue があれば閉じる。無ければ null。 */
export function planResolve({ issues, key }) {
  const k = normalizeKey(key);
  const open = issues.filter((is) => is.state === 'open' && readAutoMark(is.body)?.key === k);
  return open.length ? { op: 'close', numbers: open.map((is) => is.number).sort((a, b) => a - b) } : null;
}

/** 開いている自動起票の Issue の数（ボットが立てた物と AUTO_LABEL の物）。山の見張りに使う。 */
export function countAutoOpen(issues) {
  return issues.filter(
    (is) => is.state === 'open' && !is.pull_request && (is.user?.type === 'Bot' || (is.labels ?? []).some((l) => (l.name ?? l) === AUTO_LABEL)),
  ).length;
}

/** 山の上限（これを超えたら見張りを赤にする）。 */
export const PILE_LIMIT = 30;
