import { describe, expect, it } from "vitest";
import { judgeChange, pickCtrCandidates, queriesMissingFromBody } from "./seo-ctr-loop-core.mjs";

describe("pickCtrCandidates", () => {
  it("5〜8位・表示60〜140・クリック0〜2 だけを表示の多い順に", () => {
    const rows = [
      { page: "/a", impressions: 80, clicks: 1, position: 6.2 },
      { page: "/b", impressions: 130, clicks: 0, position: 7.9 },
      { page: "/c", impressions: 130, clicks: 3, position: 6 }, // クリックが多い
      { page: "/d", impressions: 500, clicks: 0, position: 6 }, // 表示が多すぎ
      { page: "/e", impressions: 90, clicks: 0, position: 12 }, // 順位が下
    ];
    expect(pickCtrCandidates(rows).map((r) => r.page)).toEqual(["/b", "/a"]);
  });
});

describe("queriesMissingFromBody", () => {
  it("本文に無い検索語だけ（語がすべてあれば、ある扱い）", () => {
    const body = "敬語に変換する無料ツールです。ビジネスメールの敬語を整えます。";
    const r = queriesMissingFromBody(
      [
        { query: "敬語 変換", impressions: 300 },
        { query: "敬語メーカー", impressions: 433 },
        { query: "ビジネス　メール 敬語", impressions: 50 },
      ],
      body,
    );
    expect(r.map((q) => q.query)).toEqual(["敬語メーカー"]);
  });
});

describe("judgeChange", () => {
  it("どちらかの表示が100未満、またはクリック合計が10未満なら判断材料不足", () => {
    expect(judgeChange({ impressions: 99, clicks: 9 }, { impressions: 500, clicks: 30 }).verdict).toBe("判断材料不足");
    expect(judgeChange({ impressions: 300, clicks: 4 }, { impressions: 300, clicks: 5 }).verdict).toBe("判断材料不足");
  });

  it("クリック率が2割以上上がれば良くなった・下がれば悪くなった・その間は横ばい", () => {
    expect(judgeChange({ impressions: 1000, clicks: 20 }, { impressions: 1000, clicks: 30 }).verdict).toBe("良くなった");
    expect(judgeChange({ impressions: 1000, clicks: 30 }, { impressions: 1000, clicks: 20 }).verdict).toBe("悪くなった");
    expect(judgeChange({ impressions: 1000, clicks: 20 }, { impressions: 1200, clicks: 25 }).verdict).toBe("横ばい");
  });

  it("表示が増えただけでクリック率が同じなら横ばい", () => {
    expect(judgeChange({ impressions: 500, clicks: 10 }, { impressions: 1000, clicks: 20 }).verdict).toBe("横ばい");
  });

  it("前が0クリックで後に付けば良くなった", () => {
    expect(judgeChange({ impressions: 200, clicks: 0 }, { impressions: 200, clicks: 10 }).verdict).toBe("良くなった");
  });
});
