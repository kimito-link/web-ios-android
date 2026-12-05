import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pickCurrentProduction, prepareRollback, rollbackToDeployment, verifyAllPages } from "./deploy-cloudflare-pages.mjs";

const ok = (result) => ({ ok: true, status: 200, json: async () => ({ success: true, errors: [], result }) });
const ng = (status, message) => ({ ok: false, status, json: async () => ({ success: false, errors: [{ code: 1000, message }] }) });

describe("pickCurrentProduction（戻し先＝成功した本番の最新）", () => {
  it("preview・失敗・スキップを除き、作成日時の新しいものを選ぶ（API の並び順に頼らない）", () => {
    const d = (id, created, env = "production", status = "success", is_skipped = false) => ({ id, created_on: created, environment: env, latest_stage: { status }, is_skipped });
    const got = pickCurrentProduction([
      d("old", "2026-11-01T00:00:00Z"),
      d("prev", "2026-12-05T00:00:00Z", "preview"),
      d("fail", "2026-12-06T00:00:00Z", "production", "failure"),
      d("new", "2026-12-04T00:00:00Z"),
    ]);
    expect(got.id).toBe("new");
    expect(pickCurrentProduction([])).toBeNull();
  });
});

describe("prepareRollback / rollbackToDeployment（Cloudflare Pages API）", () => {
  it("トークンが無ければ、控えられない理由をはっきり返す", async () => {
    const r = await prepareRollback({ projectName: "p", env: {} });
    expect(r.previousId).toBeUndefined();
    expect(r.reason).toMatch(/CLOUDFLARE_API_TOKEN/);
  });

  it("アカウントをトークンから引き、canonical_deployment を戻し先に控える", async () => {
    const calls = [];
    const fetcher = async (url, init) => {
      calls.push(`${init.method} ${url.replace("https://api.cloudflare.com/client/v4", "")}`);
      if (url.includes("/accounts?")) return ok([{ id: "acc1" }]);
      if (url.endsWith("/pages/projects/p")) return ok({ canonical_deployment: { id: "dep-cur", environment: "production", latest_stage: { status: "success" }, created_on: "2026-12-05" } });
      throw new Error(`unexpected ${url}`);
    };
    const r = await prepareRollback({ projectName: "p", env: { CLOUDFLARE_API_TOKEN: "t" }, fetcher });
    expect(r).toMatchObject({ accountId: "acc1", previousId: "dep-cur" });
    expect(calls).toEqual(["GET /accounts?per_page=50", "GET /accounts/acc1/pages/projects/p"]);
  });

  it("POST …/deployments/{id}/rollback を叩き、成功を返す", async () => {
    let hit = "";
    const fetcher = async (url, init) => { hit = `${init.method} ${url}`; return ok({ id: "dep-new" }); };
    const r = await rollbackToDeployment({ token: "t", accountId: "acc1", previousId: "dep-cur", projectName: "p", fetcher });
    expect(r.ok).toBe(true);
    expect(hit).toBe("POST https://api.cloudflare.com/client/v4/accounts/acc1/pages/projects/p/deployments/dep-cur/rollback");
  });

  it("★API が失敗した・戻し先が無いときは ok:false と手で戻す画面の URL を返す（黙って緑にしない）", async () => {
    const r1 = await rollbackToDeployment({ token: "t", accountId: "acc1", previousId: "d", projectName: "p", fetcher: async () => ng(403, "Authentication error") });
    expect(r1.ok).toBe(false);
    expect(r1.detail).toMatch(/Authentication error/);
    expect(r1.detail).toMatch(/https:\/\/dash\.cloudflare\.com\/acc1\/pages\/view\/p/);
    const r2 = await rollbackToDeployment({ reason: "CLOUDFLARE_API_TOKEN が未設定", projectName: "p" });
    expect(r2.ok).toBe(false);
    expect(r2.detail).toMatch(/CLOUDFLARE_API_TOKEN/);
  });
});

describe("verifyAllPages（公開後に全ページと smoke を本番で確かめる）", () => {
  const dir = mkdtempSync(join(tmpdir(), "deploy-verify-"));
  const files = { "index.html": "<p>top</p>", "hub/status/index.html": "<h1>サービス稼働状態（一元監視）</h1>" };
  for (const [rel, body] of Object.entries(files)) { mkdirSync(join(dir, rel, ".."), { recursive: true }); writeFileSync(join(dir, rel), body); }
  const root = mkdtempSync(join(tmpdir(), "deploy-verify-root-"));
  writeFileSync(join(root, "features.json"), JSON.stringify({ features: [{ name: "状態", anchors: [], smoke: [{ path: "/hub/status/", contains: "一元監視", notContains: ["未収集"] }] }] }));
  const serve = (map) => async (url) => {
    const p = new URL(url).pathname;
    return { ok: p in map, status: p in map ? 200 : 404, text: async () => map[p] ?? "" };
  };

  it("全ページが成果物と一致し smoke が通れば pass", async () => {
    const r = await verifyAllPages({ dir, baseUrl: "https://x.test", retries: 1, root, fetcher: serve({ "/": files["index.html"], "/hub/status/": files["hub/status/index.html"] }) });
    expect(r.verdict).toBe("pass");
  });

  it("★1ページでも本番が成果物と違えば fail（index.html 1枚だけ見ていた頃は通っていた）", async () => {
    const r = await verifyAllPages({ dir, baseUrl: "https://x.test", retries: 1, root, fetcher: serve({ "/": files["index.html"], "/hub/status/": "<h1>サービス稼働状態（一元監視）</h1><title>（未収集）</title>" }) });
    expect(r.verdict).toBe("fail");
    expect(r.failures.join("\n")).toMatch(/\/hub\/status\//);
    expect(r.failures.join("\n")).toMatch(/未収集/);
  });
});
