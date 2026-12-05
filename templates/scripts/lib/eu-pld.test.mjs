import { describe, expect, it } from "vitest";
import { checkEuPldApp, checkEuPldRecord, termsLiabilityProblems, termsTargets } from "./eu-pld.mjs";
import appLinks from "./app-links.json" with { type: "json" };
import playTrader from "./play-trader.json" with { type: "json" };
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
  it("直した後の富士山コンパスの本番の文（2026-12-05 08:10 反映）は通す", () => {
    const r = termsLiabilityProblems(
      "第4条（免責事項）\n当社は、本サービスに関して利用者に生じた損害について、当社に故意または重大な過失があるときを除き、責任を負いません。\n" +
        "前項を含む本規約の免責の定めは、消費者契約法その他の法令、または利用者が住む国の強行法規（EUの製造物責任に関する法令を含みます）により、排除または制限できない責任には適用しません。",
    );
    expect(r).toEqual({ problems: [], warnings: [] });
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

describe("termsTargets（本番で読む利用規約の一覧）", () => {
  it("URL ごとに1行にまとめ、アプリ名と直す場所を持たせる", () => {
    const t = termsTargets({
      appLinks: { services: [{ id: "a", name: "A", repo: "o/a", termsUrl: "https://x/terms" }, { id: "b", name: "B", termsUrl: "https://x/terms" }, { id: "c", name: "C", termsUrl: null }] },
      playTrader: { otherPlayApps: [{ playPackageName: "p.d", name: "D", repo: "o/d", termsUrl: "https://d/terms" }] },
    });
    expect(t).toEqual([
      { url: "https://x/terms", names: ["A", "B"], repo: "o/a" },
      { url: "https://d/terms", names: ["D"], repo: "o/d" },
    ]);
  });
  it("一覧が無くても落ちない", () => {
    expect(termsTargets({ appLinks: null, playTrader: null })).toEqual([]);
  });
  it("登録された全アプリの規約が検査に入る（Web の無い Play アプリも）", () => {
    const urls = termsTargets({ appLinks, playTrader }).map((t) => t.url);
    for (const s of [...appLinks.services, ...playTrader.otherPlayApps].filter((s) => s.termsUrl)) expect(urls).toContain(s.termsUrl);
    expect(urls).toContain("https://fujisan01.com/terms/");
  });
});
