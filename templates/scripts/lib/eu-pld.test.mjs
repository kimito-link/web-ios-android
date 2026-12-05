import { describe, expect, it } from "vitest";
import { checkEuPldApp, checkEuPldRecord, termsLiabilityProblems } from "./eu-pld.mjs";
import record from "./eu-pld.json" with { type: "json" };

const pl = (over = {}) => ({ userData: "server", recovery: "毎日のバックアップ", injuryRisk: "none", ...over });

describe("termsLiabilityProblems（利用規約の丸ごと免責）", () => {
  it("「一切の責任を負いません」だけの文は問題にする（2026-12-05 富士山コンパスの本番の文）", () => {
    const r = termsLiabilityProblems("第4条（免責事項）\n当社は、本サービスの利用により生じた損害について、一切の責任を負いません。");
    expect(r.problems).toHaveLength(1);
  });
  it("同じ文に故意・重過失の例外があれば問題にしない", () => {
    const r = termsLiabilityProblems("当社は、当社の故意または重大な過失による場合を除き、一切の責任を負いません。");
    expect(r.problems).toEqual([]);
    expect(r.warnings).toEqual([]);
  });
  it("法令で外せない責任を残す言い方でも通す", () => {
    expect(termsLiabilityProblems("法令に基づく場合を除き、いかなる損害についても責任を負いません。").problems).toEqual([]);
  });
  it("英語の in no event ... liable も見る", () => {
    expect(termsLiabilityProblems("In no event shall the company be liable for any damages.").problems).toHaveLength(1);
    expect(termsLiabilityProblems("To the extent permitted by applicable law, in no event shall we be liable.").problems).toEqual([]);
  });
  it("免責の条があるのに例外がどこにも無ければ warn", () => {
    const r = termsLiabilityProblems("第8条（免責）\n利用者間のトラブルについて当方は責任を負いません。");
    expect(r.problems).toEqual([]);
    expect(r.warnings).toHaveLength(1);
  });
  it("免責の条が無ければ何も出さない（誤検知しない）", () => {
    expect(termsLiabilityProblems("本規約は日本法に従って解釈します。")).toEqual({ problems: [], warnings: [] });
  });
});

describe("checkEuPldApp（lint CHECK 40）", () => {
  it("依存の自動更新があり記入ずみなら ok", () => {
    expect(checkEuPldApp({ config: { productLiability: pl() }, hasDependencyUpdates: true }).status).toBe("ok");
  });
  it("依存の自動更新が無ければ fail（第11条(2)(c)）", () => {
    expect(checkEuPldApp({ config: { productLiability: pl() }, hasDependencyUpdates: false }).status).toBe("fail");
  });
  it("データを持つのに取り戻し方が空なら fail、持たないなら空でよい", () => {
    expect(checkEuPldApp({ config: { productLiability: pl({ recovery: "" }) }, hasDependencyUpdates: true }).status).toBe("fail");
    expect(checkEuPldApp({ config: { productLiability: pl({ userData: "none", recovery: null }) }, hasDependencyUpdates: true }).status).toBe("ok");
  });
  it("ひな型の <...> のままは未記入として fail", () => {
    expect(checkEuPldApp({ config: { productLiability: pl({ userData: "<none / device / server / both>" }) }, hasDependencyUpdates: true }).status).toBe("fail");
  });
  it("けがの恐れがあるのに注意表示が空なら fail", () => {
    expect(checkEuPldApp({ config: { productLiability: pl({ injuryRisk: "possible" }) }, hasDependencyUpdates: true }).status).toBe("fail");
    expect(checkEuPldApp({ config: { productLiability: pl({ injuryRisk: "possible", safetyNotice: "コンパス画面の初回表示" }) }, hasDependencyUpdates: true }).status).toBe("ok");
  });
  it("未記入は warn、app.config.json が無ければ skip", () => {
    expect(checkEuPldApp({ config: {}, hasDependencyUpdates: true }).status).toBe("warn");
    expect(checkEuPldApp({ config: null, hasDependencyUpdates: false }).status).toBe("skip");
  });
});

describe("checkEuPldRecord（このキットの決定の記録）", () => {
  it("いまの記録は fail にならない（保険が未決なら warn）", () => {
    expect(["ok", "warn"]).toContain(checkEuPldRecord({ record }).status);
  });
  it("記録が無い・値が違えば fail", () => {
    expect(checkEuPldRecord({ record: null }).status).toBe("fail");
    expect(checkEuPldRecord({ record: { ...record, euDistribution: "maybe" } }).status).toBe("fail");
  });
});
