// report-hook-outcomes.mjs の回帰テスト: hook ごとの回数・セッション数・1回で済んだセッション・理由の内訳を数え、壊れた行は数えない。
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { summarize, formatTable, decide, formatVerdicts } from "./report-hook-outcomes.mjs";

const TOOL = fileURLToPath(new URL("./report-hook-outcomes.mjs", import.meta.url));
const rec = (o) => ({ schema: 1, hook: "check-write-preceded-by-search", decision: "warn", sessionId: "s1", toolUseId: "t1", reasonCategory: "no-search", at: "2026-12-05T00:00:00.000Z", ...o });

describe("summarize", () => {
  it("hook ごとに数え、回数の多い順に並べる", () => {
    const rows = summarize([
      rec({ toolUseId: "a" }),
      rec({ toolUseId: "b" }),
      rec({ toolUseId: "c", sessionId: "s2" }),
      rec({ hook: "guard-external-actions", decision: "deny", reasonCategory: "no-coord", at: "2026-12-04T00:00:00.000Z" }),
      { hook: "壊れた行" },
    ]);
    expect(rows[0]).toMatchObject({ hook: "check-write-preceded-by-search", total: 3, decisions: { warn: 3 }, sessions: 2, onceOnlySessions: 1, reasons: { "no-search": 3 } });
    expect(rows[1]).toMatchObject({ hook: "guard-external-actions", total: 1, decisions: { deny: 1 } });
    expect(formatTable(rows)).toContain("check-write-preceded-by-search | 3(warn 3) | 2 | 1");
  });
  it("sinceMs より古い行は数えない", () => {
    expect(summarize([rec({ at: "2026-01-01T00:00:00.000Z" })], { sinceMs: Date.parse("2026-06-01T00:00:00Z") })).toEqual([]);
  });
});

describe("道具として起動", () => {
  it("リポを渡すとその .loop/hook-outcomes.jsonl を数え、--json で返す", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-"));
    mkdirSync(join(dir, ".loop"));
    writeFileSync(join(dir, ".loop", "hook-outcomes.jsonl"), JSON.stringify(rec({})) + "\nこわれた\n");
    const r = spawnSync(process.execPath, [TOOL, dir, "--json"], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).rows[0]).toMatchObject({ hook: "check-write-preceded-by-search", total: 1 });
  });
});

describe("decide（Issue #320: 注意だけの hook の格上げ/廃止判定）", () => {
  const many = (hook, sessions, perSession) =>
    Array.from({ length: sessions }, (_, i) => Array.from({ length: perSession(i) }, (_, j) => rec({ hook, sessionId: `${hook}-s${i}`, toolUseId: `t${j}` }))).flat();
  it("同じセッションで何度も出る hook は promote、1回で済む hook は keep、0件は retire、少なすぎは defer", () => {
    const rows = summarize([
      ...many("check-write-preceded-by-search", 6, () => 3),
      ...many("check-target-file-reachability", 6, (i) => (i === 0 ? 2 : 1)),
      ...many("check-new-rule-has-machine-check", 2, () => 4),
    ]);
    const v = Object.fromEntries(decide(rows).map((x) => [x.hook, x.verdict]));
    expect(v).toEqual({
      "check-write-preceded-by-search": "promote",
      "check-target-file-reachability": "keep",
      // 2026-12-07 に HOOKS から外した。台帳に残っても数えないので、期間中0件＝retire。
      "check-commit-preceded-by-verification": "retire",
      "check-new-rule-has-machine-check": "defer",
      "warn-large-tool-output": "retire",
    });
    expect(formatVerdicts(decide(rows))).toContain("check-write-preceded-by-search | promote | 18 | 6 | 6");
  });
  it("台帳が育っていなければ全部 defer（0件を廃止と誤判定しない）", () => {
    expect(decide([]).every((x) => x.verdict === "defer")).toBe(true);
    expect(decide(summarize([rec({ hook: "warn-large-tool-output" })])).every((x) => x.verdict === "defer")).toBe(true);
  });
  it("--decide --json で verdicts を返す", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-"));
    mkdirSync(join(dir, ".loop"));
    writeFileSync(join(dir, ".loop", "hook-outcomes.jsonl"), JSON.stringify(rec({})) + "\n");
    const r = spawnSync(process.execPath, [TOOL, dir, "--decide", "--json"], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).verdicts).toHaveLength(5);
  });
});
