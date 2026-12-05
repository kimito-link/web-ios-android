// @ts-check
/**
 * pr-sweep-core.mjs — 開いたままの PR を「次に何をするか」で5つ（＋待つ）に分ける純関数（Issue #355）。
 *
 * ■ なぜ要るか（2026-12-05 実測）
 *   組織で開いている PR が245本・うち下書き32本。「確認待ち」「りんくの確認後にマージ」と書いたまま
 *   2〜8週間たったものがあった。今の決まりは「緑なら尋ねずマージ」「確かめも人に頼まない」なので、
 *   待つ理由がもう無いものが多い。AI が1本ずつ目で見るのをやめ、形で分けて表にする。
 *   決まり: docs/ai-rules/20_PR_SWEEP.md
 *
 * ■ 分け方（上から順に当てはめ、最初に当たったものに入れる）
 *   owner  りんくの一言待ち … マージするとストア提出・課金・削除が走る／本文に「確認が要る理由: お金・消す・戻せない」／人が作った PR。触らず一覧に出すだけ
 *   stale  古くなった      … リポがアーカイブ済み／PR の commit が全部 main にもう入っている（ahead 0）／60日動きなし。理由を書いて閉じる（ブランチは消さない）
 *   fix    直す            … チェックが赤／main と衝突
 *   wait   待つ            … チェック実行中／衝突の判定がまだ（次の回で分け直す）
 *   verify 確かめてから入れる … 本文が「見た目・実機・画面」の確認待ち／チェックが1本も無い。Playwright・Appium・verify:extension で確かめ、証拠を PR に貼ってから入れる
 *   merge  入れる          … AI の PR（ほかの AI の下書きを含む）で、チェックが緑・main と衝突なし
 *
 * ■ ★判定しないこと（限界）
 *   - 中身が正しいか・本当に要る変更か（それはマージする Claude が差分を見て決める）。
 *   - 「同じ直しが main にもう入っている」は、PR の commit が全部 main にある（ahead 0）ときだけ。
 *     スカッシュで別 PR として入った同じ直しは見抜けない（60日の目安で拾う）。
 *   - マージで何が走るかは、変わるファイルの名前・ラベル・本文の言い回しで見るだけ（workflow の中身は読まない）。
 */
import { CONFIRM_REASON_RE } from "../../../.claude/hooks/check-human-handoff.mjs";

export const STALE_DAYS = 60;
export const OLD_DAYS = 30;

/** @typedef {'merge'|'verify'|'fix'|'stale'|'owner'|'wait'} Bucket */

/** 表に出す順と見出し。 */
export const BUCKETS = [
  { key: "merge", label: "入れる", todo: "チェック緑・衝突なしを確かめてマージする（ほかの AI の PR は書き換えない。下書きは準備完了にしてから）" },
  { key: "verify", label: "確かめてから入れる", todo: "Playwright・Appium・npm run verify:extension で AI が確かめ、証拠を PR に貼ってからマージする" },
  { key: "fix", label: "直す", todo: "赤いチェック・main との衝突を直す（ほかの AI の PR は書き換えず、直す PR を別に出す）" },
  { key: "stale", label: "古くなった", todo: "理由をコメントに書いて閉じる。ブランチは消さない" },
  { key: "owner", label: "りんくの一言待ち", todo: "触らない。一覧に出すだけ" },
  { key: "wait", label: "待つ", todo: "チェック実行中・衝突の判定がまだ。次の回で分け直す" },
];

/** AI が作った PR か（作者名・ボット・ブランチ名で見る。りんくの PC の Claude は本人のアカウントで claude/ ブランチを push する）。 */
const AI_LOGIN_RE = /(\[bot\]$|^(claude|codex|copilot|dependabot|renovate|github-actions|gemini|devin|cursor|jules)\b)/i;
const AI_BRANCH_RE = /^(claude|codex|copilot|dependabot|renovate|gemini|agy|antigravity|jules|cursor|devin|ai|auto)[/-]/i;
const DEP_BOT_RE = /^(dependabot|renovate)/i;
/**
 * AI が push に使う人のアカウント（2026-12-05 実測: りんくの PC の Claude・Cursor・Antigravity は組織と同名の
 * kimito-link アカウントで claude/・cursor/・agy/・fix/ などのブランチを出す。人が手で PR を作る運用は無い）。
 * 足すときは環境変数 PR_SWEEP_AI_ACCOUNTS（カンマ区切り）か opts.aiAccounts。
 */
export const DEFAULT_AI_ACCOUNTS = ["kimito-link"];

/** マージすると外へ出る・お金・消すが走る印 */
const HOLD_LABEL_RE = /(store|submit|release|publish|billing|課金|提出|審査|削除|needs-owner|りんく)/i;
const HOLD_PATH_RE = /(^|\/)(fastlane\/|eas\.json$|\.github\/workflows\/[^/]*(submit|publish|release|store|testflight)[^/]*\.ya?ml$|store-assets\/[^/]*submit|migrations?\/[^/]*(drop|delete|remove|truncate)[^/]*$)/i;
const HOLD_BODY_RE = /マージ(すると|したら|後に?|で)[^。\n]{0,40}(提出|審査|課金|請求|削除|消え|公開され|本番データ)/;

/** 見た目・実機の確認待ち */
const VISUAL_WAIT_RE = /(見た目|実機|画面|スクショ|スクリーンショット|表示|デザイン|UI|レイアウト|エミュレータ|拡張)[^。\n]{0,30}(確認待ち|確かめ待ち|要確認|確認してから|確認後|確かめてから|見てから)/i;

/** 「状態: 確認待ち」の書き方（理由のタグが要る） */
const STATE_WAIT_RE = /状態[:：][^\n]*(確認待ち|確認後|OK待ち|ＯＫ待ち|承認待ち|返事待ち|一言待ち|レビュー待ち)/;

/**
 * @typedef {object} PrInfo
 * @property {string} repo         owner/name
 * @property {number} number
 * @property {string} title
 * @property {string} url
 * @property {boolean} isDraft
 * @property {string} body
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {string} author
 * @property {string} [authorType] 'Bot' | 'User'
 * @property {string} headRefName
 * @property {string} mergeable    'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'
 * @property {string|null} [mergeStateStatus] 'CLEAN'|'BEHIND'|'BLOCKED'|'DIRTY'|'DRAFT'|'UNSTABLE'|'HAS_HOOKS'|'UNKNOWN'（GitHub がマージを通すか）
 * @property {string|null} checks  statusCheckRollup.state（'SUCCESS'|'FAILURE'|'ERROR'|'PENDING'|'EXPECTED'）／チェック無しは null
 * @property {string[]} labels
 * @property {string[]} files
 * @property {boolean} [archived]
 * @property {number|null} [aheadBy] main に無い commit の数（測れなかったら null）
 */

/** @param {string} iso @param {number} now */
export function daysSince(iso, now) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return 0;
  return Math.floor((now - t) / 86400000);
}

/** @param {PrInfo} pr @param {string[]} [aiAccounts] */
export function isAiPr(pr, aiAccounts = DEFAULT_AI_ACCOUNTS) {
  const login = String(pr.author || "").toLowerCase();
  return (
    pr.authorType === "Bot" ||
    AI_LOGIN_RE.test(login) ||
    AI_BRANCH_RE.test(pr.headRefName || "") ||
    aiAccounts.some((a) => a.toLowerCase() === login)
  );
}

/** @param {PrInfo} pr */
export function isDependencyBotPr(pr) {
  return DEP_BOT_RE.test(pr.author || "") || DEP_BOT_RE.test(pr.headRefName || "");
}

/**
 * 「状態: 確認待ち」なのに「確認が要る理由: お金／消す／戻せない」が無ければ、その行を返す。無ければ null。
 * 理由タグの正本は .claude/hooks/check-human-handoff.mjs の CONFIRM_REASON_RE（同じ見方にするため import する）。
 * @param {string} body
 */
export function findWaitWithoutReason(body) {
  const text = String(body || "");
  const m = STATE_WAIT_RE.exec(text);
  if (!m) return null;
  if (CONFIRM_REASON_RE.test(text)) return null;
  const start = text.lastIndexOf("\n", m.index) + 1;
  return text.slice(start).split("\n")[0].trim();
}

/**
 * @param {PrInfo} pr
 * @param {{ now?: number, aiAccounts?: string[] }} [opts]
 * @returns {{ bucket: Bucket, reasons: string[] }}
 */
export function classifyPr(pr, opts = {}) {
  const now = opts.now ?? Date.now();
  const body = String(pr.body || "");
  const labels = pr.labels || [];
  const files = pr.files || [];

  // 1. りんくの一言待ち（触らない）
  const hold = [];
  if (CONFIRM_REASON_RE.test(body)) hold.push("本文に「確認が要る理由」がある");
  const holdLabel = labels.find((l) => HOLD_LABEL_RE.test(l));
  if (holdLabel) hold.push(`ラベル「${holdLabel}」`);
  const holdFile = files.find((f) => HOLD_PATH_RE.test(f));
  if (holdFile) hold.push(`マージで提出・削除が走りうるファイル（${holdFile}）`);
  if (HOLD_BODY_RE.test(body)) hold.push("本文に「マージすると提出・課金・削除」");
  if (!isAiPr(pr, opts.aiAccounts)) hold.push(`人が作った PR（作者 ${pr.author || "不明"}）。AI は入れない`);
  if (hold.length) return { bucket: "owner", reasons: hold };

  // 2. 古くなった（閉じる。ブランチは消さない）
  if (pr.archived) return { bucket: "stale", reasons: ["リポがアーカイブ済み"] };
  if (pr.aheadBy === 0) return { bucket: "stale", reasons: ["PR の commit が全部 main にもう入っている（ahead 0）"] };
  const idle = daysSince(pr.updatedAt, now);
  if (idle >= STALE_DAYS) return { bucket: "stale", reasons: [`${idle}日動きなし（目安 ${STALE_DAYS}日）`] };

  // 3. 直す
  const fix = [];
  if (pr.checks === "FAILURE" || pr.checks === "ERROR") fix.push("チェックが赤");
  if (pr.mergeable === "CONFLICTING") fix.push("main と衝突");
  if (fix.length) return { bucket: "fix", reasons: fix };

  // 4. 待つ
  if (pr.checks === "PENDING" || pr.checks === "EXPECTED") return { bucket: "wait", reasons: ["チェック実行中"] };
  if (pr.mergeable !== "MERGEABLE") return { bucket: "wait", reasons: ["main と衝突するかの判定がまだ"] };
  // 衝突なし・緑でも、GitHub がマージを通さないもの（必須チェックが後から足されて結果が無い・main に遅れ）は
  // 入れる組に入れない。main を取り込めば検査が走って通る（2026-12-05、22本が「入れる」に入ってマージで止まった）。
  if (pr.mergeStateStatus === "BEHIND") return { bucket: "fix", reasons: ["main に遅れている（main の取り込みが要る）"] };
  if (pr.mergeStateStatus === "BLOCKED" && !pr.isDraft)
    return { bucket: "fix", reasons: ["マージが止められている（必須チェックの結果が無い・必須レビューなど。main を取り込むと検査が走る）"] };

  // 5. 確かめてから入れる
  if (VISUAL_WAIT_RE.test(body)) return { bucket: "verify", reasons: ["見た目・実機の確認待ちと書いてある"] };
  if (pr.checks == null) return { bucket: "verify", reasons: ["チェックが1本も無い（AI が動かして確かめる）"] };

  // 6. 入れる
  return { bucket: "merge", reasons: [pr.isDraft ? "ほかの AI の下書き・緑・衝突なし" : "AI の PR・緑・衝突なし"] };
}

/**
 * 全体をまとめる。
 * @param {PrInfo[]} prs
 * @param {{ now?: number, prevOldCount?: number|null, aiAccounts?: string[] }} [opts]
 */
export function summarize(prs, opts = {}) {
  const now = opts.now ?? Date.now();
  const rows = prs.map((pr) => ({ pr, ...classifyPr(pr, { now, aiAccounts: opts.aiAccounts }) }));
  /** @type {Record<string, typeof rows>} */
  const byBucket = {};
  for (const b of BUCKETS) byBucket[b.key] = [];
  for (const r of rows) byBucket[r.bucket].push(r);

  const violations = prs
    .map((pr) => ({ pr, line: findWaitWithoutReason(pr.body) }))
    .filter((v) => v.line);

  const oldCount = prs.filter((pr) => daysSince(pr.createdAt, now) > OLD_DAYS).length;

  // 依存ボットの PR が2本以上あるリポ＝まとめる設定（groups）が要る
  /** @type {Map<string, number>} */
  const botByRepo = new Map();
  for (const pr of prs) if (isDependencyBotPr(pr)) botByRepo.set(pr.repo, (botByRepo.get(pr.repo) || 0) + 1);
  const needGrouping = [...botByRepo.entries()].filter(([, n]) => n >= 2).map(([repo, count]) => ({ repo, count }));

  const prev = typeof opts.prevOldCount === "number" ? opts.prevOldCount : null;
  const oldIncreased = prev !== null && oldCount > prev;

  return {
    total: prs.length,
    drafts: prs.filter((p) => p.isDraft).length,
    rows,
    byBucket,
    violations,
    oldCount,
    prevOldCount: prev,
    oldIncreased,
    needGrouping,
  };
}

/** 0=問題なし / 1=理由なしの「確認待ち」がある・30日超が前の週より増えた */
export function exitCodeOf(summary) {
  return summary.violations.length > 0 || summary.oldIncreased ? 1 : 0;
}

/** 前の回の出力（Issue のコメント）から 30日超の本数を読む。無ければ null。 */
export function parsePrevOldCount(text) {
  const all = [...String(text || "").matchAll(/<!-- pr-sweep-old30: (\d+) -->/g)];
  return all.length ? Number(all[all.length - 1][1]) : null;
}

/** Markdown の表にする */
export function formatMarkdown(summary) {
  const out = [];
  out.push(`## pr-sweep: 開いている PR ${summary.total}本（下書き ${summary.drafts}本）`);
  out.push("");
  out.push(
    `- 30日より古い開いた PR: **${summary.oldCount}本**` +
      (summary.prevOldCount !== null
        ? `（前の回 ${summary.prevOldCount}本${summary.oldIncreased ? "・★増えた＝赤" : ""}）`
        : "（前の回の記録なし）")
  );
  out.push(`- 分け方: ${BUCKETS.map((b) => `${b.label} ${summary.byBucket[b.key].length}`).join(" ／ ")}`);
  out.push("");
  for (const b of BUCKETS) {
    const rows = summary.byBucket[b.key];
    if (!rows.length) continue;
    out.push(`### ${b.label}（${rows.length}本）— ${b.todo}`);
    out.push("");
    out.push("| PR | 題 | 理由 |");
    out.push("|---|---|---|");
    for (const r of rows) {
      const title = String(r.pr.title || "").replace(/\|/g, "／").slice(0, 60);
      out.push(`| [${r.pr.repo}#${r.pr.number}](${r.pr.url})${r.pr.isDraft ? " 下書き" : ""} | ${title} | ${r.reasons.join("・")} |`);
    }
    out.push("");
  }
  if (summary.violations.length) {
    out.push(`### ★理由なしの「確認待ち」（${summary.violations.length}本・赤）`);
    out.push("");
    out.push("「状態: 確認待ち」と書けるのは お金・消す・戻せない ときだけ。本文に「確認が要る理由: …」を足すか、待つのをやめて上の分け方で進める。");
    out.push("");
    for (const v of summary.violations) out.push(`- [${v.pr.repo}#${v.pr.number}](${v.pr.url}): \`${String(v.line).slice(0, 80).replace(/`/g, "'")}\``);
    out.push("");
  }
  if (summary.needGrouping.length) {
    out.push("### 依存ボットの PR を1本にまとめる設定が要るリポ");
    out.push("");
    out.push("金型 `templates/dependabot/dependabot.yml`（groups）をそのリポの `.github/dependabot.yml` に写す。");
    out.push("");
    for (const g of summary.needGrouping) out.push(`- ${g.repo}: ${g.count}本`);
    out.push("");
  }
  out.push(`<!-- pr-sweep-old30: ${summary.oldCount} -->`);
  return out.join("\n");
}
