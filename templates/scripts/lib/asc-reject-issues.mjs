// ASC 却下の自動 Issue を「版ごとに1件・直ったら閉じる」にする純関数（kimito-link/web-ios-android#352）。
//
// なぜ要るか（2026-12-05）: asc-review-poll.yml はタイトル検索で重複を見ていたが、閉じた後も同じ却下が
//   報告に残る間は立て直し、販売中になっても閉じる仕組みが無かった（malwarecheck #34 等が開いたまま）。
// 決まり:
//   鍵 = asc-reject:<bundleId>:<version>（issue-upsert の隠し印。回数・日時は鍵に入れない）
//   - その版か、より新しい版が販売中（READY_FOR_SALE 等）なら立てない。開いていれば閉じる
//   - 同じ鍵の Issue が既にあれば（開き・閉じ問わず）立てない。人が閉じた物を開け直さない
//   - 印の無い旧 Issue で同じタイトルの物は印を付けて引き取る（二重に立てない）
// ★判定しないこと: 却下理由が直ったか。販売中になったかだけを見る。
import { normalizeKey, readAutoMark } from './issue-upsert.mjs';

export const LIVE_STATES = new Set(['READY_FOR_SALE', 'READY_FOR_DISTRIBUTION']);

export function ascRejectKey(bundleId, version) {
  return normalizeKey(`asc-reject:${bundleId}:${version}`);
}

export function ascRejectTitle(bundleId, rejection) {
  return `[ASC reject] ${rejection.state}: ${rejection.versionString} (${bundleId})`;
}

/** 数字の区切りごとに比べる（1.10 > 1.9）。数字でない部分は 0 とみなす。 */
export function compareVersions(a, b) {
  const pa = String(a ?? '').split('.').map((s) => parseInt(s, 10) || 0);
  const pb = String(b ?? '').split('.').map((s) => parseInt(s, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** 販売中の一番新しい版（platform を指定すればその platform だけ）。無ければ null。 */
export function liveVersion(currentStates, platform) {
  let best = null;
  for (const s of currentStates ?? []) {
    if (!LIVE_STATES.has(s?.state)) continue;
    if (platform && s.platform && s.platform !== platform) continue;
    if (best === null || compareVersions(s.versionString, best) > 0) best = s.versionString;
  }
  return best;
}

/**
 * report: asc-review-check.mjs の出力 { bundleId, rejections:[{versionString,state,platform,...}], currentStates:[...] }
 * issues: asc-reject ラベルの Issue（state all）[{ number, title, body, state }]
 * 返り値: { create:[rejection], adopt:[{number, rejection}], resolve:[{number, version, live}] }
 */
export function planAscRejectIssues({ report, issues }) {
  const bundleId = report?.bundleId;
  const all = issues ?? [];
  const plan = { create: [], adopt: [], resolve: [] };
  if (!bundleId) return plan;
  const keyed = all.map((is) => ({ is, mark: readAutoMark(is.body) }));
  const seen = new Set();

  for (const r of report.rejections ?? []) {
    const key = ascRejectKey(bundleId, r.versionString);
    if (seen.has(key)) continue;
    seen.add(key);
    const live = liveVersion(report.currentStates, r.platform);
    if (live && compareVersions(live, r.versionString) >= 0) continue;
    if (keyed.some((k) => k.mark?.key === key)) continue;
    const title = ascRejectTitle(bundleId, r);
    const legacy = keyed.find((k) => !k.mark && k.is.state?.toLowerCase() === 'open' && k.is.title === title);
    if (legacy) plan.adopt.push({ number: legacy.is.number, rejection: r });
    else plan.create.push(r);
  }

  const prefix = normalizeKey(`asc-reject:${bundleId}:`);
  for (const { is, mark } of keyed) {
    if (is.state?.toLowerCase() !== 'open' || !mark?.key?.startsWith(prefix)) continue;
    const version = mark.key.slice(prefix.length);
    const live = liveVersion(report.currentStates, mark.platform);
    if (live && compareVersions(live, version) >= 0) plan.resolve.push({ number: is.number, version, live });
  }
  return plan;
}
