// 「表示されるのにクリックされないページ」を1つ選んで1か所だけ直し、7日後に前後を比べる——の純粋な判定。
// 考え方と回し方: templates/scripts/README-seo-keyword-gap.md「クリックされないページを直す」
// Search Console の数字の取り方（CSV・API）とは切り離し、ここは数字を受け取って決めるだけにする。

/** 最初に直す候補の既定の条件（直近28日）。1ページ目の後ろにいて、見られているのに選ばれていない所。 */
export const DEFAULT_CTR_CRITERIA = Object.freeze({
  position: [5, 8],
  impressions: [60, 140],
  clicks: [0, 2],
});

/**
 * @param {{ page: string, impressions: number, clicks: number, position: number }[]} rows ページ単位の28日分
 * @param {typeof DEFAULT_CTR_CRITERIA} [criteria]
 * @returns 条件に合うページを、表示回数の多い順に
 */
export function pickCtrCandidates(rows, criteria = DEFAULT_CTR_CRITERIA) {
  const inRange = (v, [lo, hi]) => v >= lo && v <= hi;
  return rows
    .filter(
      (r) =>
        inRange(r.position, criteria.position) &&
        inRange(r.impressions, criteria.impressions) &&
        inRange(r.clicks, criteria.clicks),
    )
    .sort((a, b) => b.impressions - a.impressions);
}

const norm = (s) => String(s).toLowerCase().replace(/[\s\u3000]+/g, "");

/**
 * そのページが実際に表示された検索語のうち、本文に出てこないものを返す。
 * 題名と説明文だけに入れても「中身に無い言葉」になるので、本文にも足す候補として出す。
 * 検索語は空白で区切った語がすべて本文にあれば「ある」とみなす。
 * @param {{ query: string, impressions: number }[]} queries
 * @param {string} bodyText ページ本文（タグを外した文字）
 */
export function queriesMissingFromBody(queries, bodyText) {
  const body = norm(bodyText);
  return queries
    .filter((q) => !String(q.query).split(/[\s\u3000]+/).filter(Boolean).every((w) => body.includes(norm(w))))
    .sort((a, b) => b.impressions - a.impressions);
}

/** 比べるのに要る最低限の量。これより少ないと、良くなったのか偶然なのか見分けられない。 */
export const MIN_IMPRESSIONS_EACH = 100;
export const MIN_CLICKS_TOTAL = 10;

/**
 * 直す前の7日と直した後の7日を比べる。
 * クリック率（クリック÷表示）で比べるのは、季節や曜日で表示回数そのものが上下しても、
 * 「表示されたうち選ばれた割合」は題名と説明文の出来をそのまま映すため。
 * @param {{ impressions: number, clicks: number }} before
 * @param {{ impressions: number, clicks: number }} after
 * @param {{ threshold?: number }} [opts] 何割動いたら「変わった」とみなすか（既定 0.2 ＝ 2割）
 * @returns {{ verdict: "良くなった" | "悪くなった" | "横ばい" | "判断材料不足", beforeCtr: number | null, afterCtr: number | null }}
 */
export function judgeChange(before, after, { threshold = 0.2 } = {}) {
  const ctr = (x) => (x.impressions > 0 ? x.clicks / x.impressions : null);
  const beforeCtr = ctr(before);
  const afterCtr = ctr(after);
  if (
    before.impressions < MIN_IMPRESSIONS_EACH ||
    after.impressions < MIN_IMPRESSIONS_EACH ||
    before.clicks + after.clicks < MIN_CLICKS_TOTAL
  ) {
    return { verdict: "判断材料不足", beforeCtr, afterCtr };
  }
  if (beforeCtr === 0) {
    return { verdict: afterCtr > 0 ? "良くなった" : "横ばい", beforeCtr, afterCtr };
  }
  const ratio = afterCtr / beforeCtr;
  const verdict = ratio >= 1 + threshold ? "良くなった" : ratio <= 1 - threshold ? "悪くなった" : "横ばい";
  return { verdict, beforeCtr, afterCtr };
}
