import { describe, expect, it } from "vitest";
import {
  classifyPr,
  exitCodeOf,
  findWaitWithoutReason,
  formatMarkdown,
  parsePrevOldCount,
  summarize,
} from "./pr-sweep-core.mjs";

const NOW = Date.parse("2026-12-05T00:00:00Z");
const daysAgo = (n) => new Date(NOW - n * 86400000).toISOString();

/** 緑・衝突なしの Claude の PR を土台にする */
function pr(over = {}) {
  return {
    repo: "kimito-link/sample",
    number: 1,
    title: "fix: なにか",
    url: "https://github.com/kimito-link/sample/pull/1",
    isDraft: false,
    body: "",
    createdAt: daysAgo(3),
    updatedAt: daysAgo(1),
    author: "claude[bot]",
    authorType: "Bot",
    headRefName: "claude/fix",
    mergeable: "MERGEABLE",
    checks: "SUCCESS",
    labels: [],
    files: ["src/a.ts"],
    archived: false,
    aheadBy: 2,
    ...over,
  };
}

describe("classifyPr（Issue #355 の4つの例）", () => {
  it("緑・衝突なしの Claude の PR は「入れる」", () => {
    expect(classifyPr(pr(), { now: NOW }).bucket).toBe("merge");
  });

  it("チェックが赤なら「直す」", () => {
    const r = classifyPr(pr({ checks: "FAILURE" }), { now: NOW });
    expect(r.bucket).toBe("fix");
    expect(r.reasons).toContain("チェックが赤");
  });

  it("main と衝突なら「直す」", () => {
    const r = classifyPr(pr({ mergeable: "CONFLICTING" }), { now: NOW });
    expect(r.bucket).toBe("fix");
    expect(r.reasons).toContain("main と衝突");
  });

  it("マージでストア提出が走るなら、緑でも「りんくの一言待ち」", () => {
    const r = classifyPr(pr({ files: ["src/a.ts", ".github/workflows/store-submit.yml"] }), { now: NOW });
    expect(r.bucket).toBe("owner");
  });
});

describe("classifyPr（そのほかの分け方）", () => {
  it("緑・衝突なしでも、必須チェックの結果が無く GitHub が止めている（BLOCKED）なら「直す」", () => {
    const r = classifyPr(pr({ mergeStateStatus: "BLOCKED" }), { now: NOW });
    expect(r.bucket).toBe("fix");
    expect(r.reasons[0]).toMatch(/main を取り込む/);
  });

  it("main に遅れている（BEHIND）なら「直す」", () => {
    expect(classifyPr(pr({ mergeStateStatus: "BEHIND" }), { now: NOW }).bucket).toBe("fix");
  });

  it("GitHub が通す（CLEAN）なら「入れる」のまま", () => {
    expect(classifyPr(pr({ mergeStateStatus: "CLEAN" }), { now: NOW }).bucket).toBe("merge");
  });

  it("本文に「確認が要る理由: 課金」があれば触らない", () => {
    expect(classifyPr(pr({ body: "確認が要る理由: 課金（有料プランに上げる）" }), { now: NOW }).bucket).toBe("owner");
  });

  it("AI が push に使う kimito-link アカウントの PR は、ブランチ名に関係なく AI の PR", () => {
    expect(classifyPr(pr({ author: "kimito-link", authorType: "User", headRefName: "fix/x" }), { now: NOW }).bucket).toBe("merge");
  });

  it("人が作った PR は AI が入れない", () => {
    expect(classifyPr(pr({ author: "rinku", authorType: "User", headRefName: "feature/x" }), { now: NOW }).bucket).toBe("owner");
  });

  it("りんくのアカウントでも claude/ ブランチなら AI の PR として扱う", () => {
    expect(classifyPr(pr({ author: "rinku", authorType: "User", headRefName: "claude/x" }), { now: NOW }).bucket).toBe("merge");
  });

  it("ほかの AI の下書きで緑なら「入れる」", () => {
    const r = classifyPr(pr({ author: "rinku", authorType: "User", headRefName: "codex/x", isDraft: true }), { now: NOW });
    expect(r.bucket).toBe("merge");
  });

  it("commit が全部 main にあれば「古くなった」", () => {
    expect(classifyPr(pr({ aheadBy: 0 }), { now: NOW }).bucket).toBe("stale");
  });

  it("60日動きなしなら「古くなった」", () => {
    expect(classifyPr(pr({ updatedAt: daysAgo(61), checks: "FAILURE" }), { now: NOW }).bucket).toBe("stale");
  });

  it("見た目の確認待ちは「確かめてから入れる」", () => {
    expect(classifyPr(pr({ body: "状態: 見た目の確認待ち" }), { now: NOW }).bucket).toBe("verify");
  });

  it("チェックが1本も無ければ「確かめてから入れる」", () => {
    expect(classifyPr(pr({ checks: null }), { now: NOW }).bucket).toBe("verify");
  });

  it("チェック実行中・衝突判定がまだなら「待つ」", () => {
    expect(classifyPr(pr({ checks: "PENDING" }), { now: NOW }).bucket).toBe("wait");
    expect(classifyPr(pr({ mergeable: "UNKNOWN" }), { now: NOW }).bucket).toBe("wait");
  });
});

describe("findWaitWithoutReason（check-human-handoff と同じ理由タグ）", () => {
  it("「状態: 確認待ち」に理由が無ければ赤", () => {
    expect(findWaitWithoutReason("目的: x\n状態: りんくの確認待ち\n")).toBe("状態: りんくの確認待ち");
  });
  it("理由タグがあれば通す", () => {
    expect(findWaitWithoutReason("状態: 確認待ち\n確認が要る理由: 戻せない（ストア審査への提出）")).toBeNull();
  });
  it("「状態:」が確認待ちでなければ見ない", () => {
    expect(findWaitWithoutReason("状態: 実装ずみ")).toBeNull();
  });
});

describe("summarize・終了コード・前の回との比べ", () => {
  it("30日超の本数を数え、前の回より増えたら赤", () => {
    const prs = [pr({ createdAt: daysAgo(40) }), pr({ number: 2, createdAt: daysAgo(31) }), pr({ number: 3 })];
    const s = summarize(prs, { now: NOW, prevOldCount: 1 });
    expect(s.oldCount).toBe(2);
    expect(s.oldIncreased).toBe(true);
    expect(exitCodeOf(s)).toBe(1);
    expect(exitCodeOf(summarize(prs, { now: NOW, prevOldCount: 2 }))).toBe(0);
  });

  it("理由なしの確認待ちがあれば赤", () => {
    const s = summarize([pr({ body: "状態: 確認待ち" })], { now: NOW });
    expect(s.violations).toHaveLength(1);
    expect(exitCodeOf(s)).toBe(1);
  });

  it("依存ボットの PR が2本以上あるリポを、まとめる設定が要るとして出す", () => {
    const bot = { author: "dependabot[bot]", headRefName: "dependabot/npm/x" };
    const s = summarize([pr({ ...bot }), pr({ ...bot, number: 2 }), pr({ number: 3, repo: "kimito-link/other", ...bot })], { now: NOW });
    expect(s.needGrouping).toEqual([{ repo: "kimito-link/sample", count: 2 }]);
  });

  it("表の最後の印から前の回の本数を読み直せる", () => {
    const md = formatMarkdown(summarize([pr({ createdAt: daysAgo(45) })], { now: NOW }));
    expect(parsePrevOldCount(md)).toBe(1);
    expect(parsePrevOldCount("なにもない")).toBeNull();
  });
});
