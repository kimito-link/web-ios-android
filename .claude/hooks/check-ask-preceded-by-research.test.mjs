// check-ask-preceded-by-research.mjs の回帰テスト。
// 何を守るか（2026-12-05 一本化後）: この hook は理由タグで拒否しない（タグは check-human-handoff の1種類だけ）。
// 役目は「調べた形跡なしで聞こうとしたら注意」「判定基準を選択肢にしたら注意」。注意は台帳へ warn で残す。壊れた入力は通す(fail-open)。
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findDesignPrincipleKeyword, hasConfirmReason } from "./check-ask-preceded-by-research.mjs";

const HOOK = fileURLToPath(new URL("./check-ask-preceded-by-research.mjs", import.meta.url));
const run = (input, env = {}) =>
  spawnSync(process.execPath, [HOOK], { input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf8", env: { ...process.env, ...env } });
const ask = (question, extra = {}) => ({ tool_name: "AskUserQuestion", tool_input: { questions: [{ question, header: "h", options: [{ label: "A", description: "a" }, { label: "B", description: "b" }] }] }, ...extra });
const out = (r) => (r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : undefined);

function transcriptWith(names) {
  const dir = mkdtempSync(join(tmpdir(), "ask-"));
  const p = join(dir, "t.jsonl");
  writeFileSync(p, names.map((n, i) => JSON.stringify({ message: { content: [{ type: "tool_use", id: `u${i}`, name: n, input: {} }] } })).join("\n"));
  return p;
}

describe("hasConfirmReason（タグは check-human-handoff と同じ1種類）", () => {
  it("お金／消す／戻せない は拾い、旧タグ（好みのみ・事実不在）は拾わない", () => {
    expect(hasConfirmReason(["本番に出しますか（確認が要る理由: 戻せない 審査への提出）"])).toBe(true);
    expect(hasConfirmReason(["確認が要る理由: お金 有料プラン"])).toBe(true);
    expect(hasConfirmReason(["どちらにしますか（確認が必要な理由: 好みのみ）"])).toBe(false);
    expect(hasConfirmReason(["確認が必要な理由: 事実不在"])).toBe(false);
  });
});

describe("findDesignPrincipleKeyword", () => {
  it("事業指標の名前(CPA・ROAS 等)を選択肢に出したら拾い、普通の文は拾わない", () => {
    expect(findDesignPrincipleKeyword(["CPA を優先しますか"])).toBe("CPA");
    expect(findDesignPrincipleKeyword(["roas重視の案"])).toBe("ROAS");
    expect(findDesignPrincipleKeyword(["LTV 重視"])).toBe("LTV");
    expect(findDesignPrincipleKeyword(["どのフォルダに置きますか"])).toBeNull();
  });
});

describe("hook 本体", () => {
  it("タグが無くてもこの hook は拒否しない（拒否は check-human-handoff の役目）", () => {
    const o = out(run(ask("A案とB案どちらにしますか？")));
    expect(o?.permissionDecision).not.toBe("deny");
  });
  it("調べた形跡が無ければ注意を出し、台帳に warn で残す", () => {
    const repo = mkdtempSync(join(tmpdir(), "ask-repo-"));
    spawnSync("git", ["init", "-q"], { cwd: repo });
    const o = out(run(ask("本番に出しますか（確認が要る理由: 戻せない 審査への提出）", { transcript_path: transcriptWith(["Read", "Bash"]), cwd: repo, session_id: "s1", tool_use_id: "toolu_1" })));
    expect(o.permissionDecision).toBe("allow");
    expect(o.additionalContext).toContain("Grep/Glob");
    const ledger = join(repo, ".loop", "hook-outcomes.jsonl");
    expect(existsSync(ledger)).toBe(true);
    const rec = JSON.parse(readFileSync(ledger, "utf8").trim());
    expect(rec).toMatchObject({ hook: "check-ask-preceded-by-research", decision: "warn", reasonCategory: "no-research" });
  });
  it("直前に調べていて、選択肢に判定基準も無ければ何も出さない", () => {
    expect(run(ask("本番に出しますか（確認が要る理由: 戻せない）", { transcript_path: transcriptWith(["Grep", "Read"]) })).stdout).toBe("");
  });
  it("AskUserQuestion 以外・壊れた入力は通す（fail-open）", () => {
    expect(run({ tool_name: "Bash", tool_input: {} }).stdout).toBe("");
    expect(run("not json").status).toBe(0);
  });
});
