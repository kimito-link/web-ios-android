import { describe, expect, it } from "vitest";
import { checkPlayTraderApp, checkPlayTraderRegistry, judgeTermsPage } from "./play-trader.mjs";
import registry from "./app-links.json" with { type: "json" };
import record from "./play-trader.json" with { type: "json" };

const app = (over = {}) => ({
  stores: { playPackageName: "com.example.app" },
  contact: { termsUrl: "https://example.com/terms" },
  ...over,
});
const rec = (over = {}) => ({
  account: { name: "x", type: "organization" },
  status: "trader",
  distributesInEeaUk: true,
  declaredAt: "2026-12-10",
  appsConfirmed: { "com.a": "2026-12-10" },
  ...over,
});
const services = [{ playPackageName: "com.a", termsUrl: "https://a.example/terms" }, { playPackageName: null }];

describe("checkPlayTraderApp", () => {
  it("Play に出さないアプリは skip", () => {
    expect(checkPlayTraderApp({ config: app({ stores: { playPackageName: "<Android用の住所>" } }) }).status).toBe("skip");
    expect(checkPlayTraderApp({ config: null }).status).toBe("skip");
  });
  it("利用規約の URL が無い・雛形のまま・https でないなら fail", () => {
    expect(checkPlayTraderApp({ config: app({ contact: { termsUrl: null } }) }).status).toBe("fail");
    expect(checkPlayTraderApp({ config: app({ contact: { termsUrl: "<利用規約URL>" } }) }).status).toBe("fail");
    expect(checkPlayTraderApp({ config: app({ contact: { termsUrl: "http://x/terms" } }) }).status).toBe("fail");
  });
  it("あれば ok", () => {
    expect(checkPlayTraderApp({ config: app() }).status).toBe("ok");
  });
});

describe("checkPlayTraderRegistry", () => {
  it("申告済み・全アプリ確認済み・規約ありなら ok", () => {
    expect(checkPlayTraderRegistry({ record: rec(), services, today: "2026-12-20" }).status).toBe("ok");
  });
  it("未申告は期限の30日前までは warn、それを切ったら fail", () => {
    const r = rec({ declaredAt: null, appsConfirmed: {} });
    expect(checkPlayTraderRegistry({ record: r, services, today: "2026-12-01" }).status).toBe("warn");
    expect(checkPlayTraderRegistry({ record: r, services, today: "2027-01-05" }).status).toBe("fail");
  });
  it("事業者なのに利用規約の URL が無いアプリがあれば fail", () => {
    const r = checkPlayTraderRegistry({ record: rec(), services: [{ playPackageName: "com.a", termsUrl: null }], today: "2026-12-20" });
    expect(r.status).toBe("fail");
    expect(r.missingTerms).toEqual(["com.a"]);
  });
  it("組織アカウントの非事業者・EEA と英国を外していない非事業者は fail", () => {
    expect(checkPlayTraderRegistry({ record: rec({ status: "non-trader", distributesInEeaUk: false }), services, today: "2026-12-20" }).status).toBe("fail");
    expect(
      checkPlayTraderRegistry({ record: rec({ status: "non-trader", account: { type: "personal" } }), services, today: "2026-12-20" }).status,
    ).toBe("fail");
    expect(
      checkPlayTraderRegistry({
        record: rec({ status: "non-trader", account: { type: "personal" }, distributesInEeaUk: false }),
        services,
        today: "2026-12-20",
      }).status,
    ).toBe("ok");
  });
  it("記録が無い・status が変なら fail", () => {
    expect(checkPlayTraderRegistry({ record: null, services }).status).toBe("fail");
    expect(checkPlayTraderRegistry({ record: rec({ status: "maybe" }), services, today: "2026-12-20" }).status).toBe("fail");
  });
  it("本物の記録: 組織アカウント＝事業者で、app-links の全アプリが数えられている", () => {
    expect(record.account.type).toBe("organization");
    expect(record.status).toBe("trader");
    const r = checkPlayTraderRegistry({ record, services: registry.services, today: "2026-12-01" });
    expect(r.unconfirmed.length + Object.keys(record.appsConfirmed).length).toBeGreaterThanOrEqual(
      registry.services.filter((s) => s.playPackageName).length,
    );
    for (const s of registry.services) expect(s).toHaveProperty("termsUrl");
  });
});

describe("judgeTermsPage", () => {
  it("200 でなければ落とす", () => {
    expect(judgeTermsPage({ url: "u", status: 404, body: "", fallbackBody: null }).ok).toBe(false);
  });
  it("存在しないパスと同じ中身で利用規約の文字も無ければ落とす(SPA の受け皿)", () => {
    const top = "<title>トップ</title>";
    expect(judgeTermsPage({ url: "u", status: 200, body: top, fallbackBody: top }).ok).toBe(false);
  });
  it("中身が違えば通す", () => {
    expect(judgeTermsPage({ url: "u", status: 200, body: "<title>利用規約</title>", fallbackBody: "<title>トップ</title>" }).ok).toBe(true);
  });
  it("無いパスが 404 のサイト(比べる相手なし)は 200 なら通す", () => {
    expect(judgeTermsPage({ url: "u", status: 200, body: "<p>x</p>", fallbackBody: null }).ok).toBe(true);
  });
});
