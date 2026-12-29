// 注意だけの hook の回帰テスト（2026-12-05）。
// 2026-12-30 Issue #321: check-write-preceded-by-search は拒否へ格上げ。
// check-target-file-reachability は台帳14日0件で廃止。check-new-rule の注意の枝も廃止（拒否は別テスト）。
// 何を守るか: 検索のあとなら黙る。検索が無ければ拒否し、台帳に decision:'deny' で1行残す。
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const hookPath = (name) => fileURLToPath(new URL(`./${name}.mjs`, import.meta.url));
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "notice-"));
  spawnSync("git", ["init", "-q"], { cwd: dir });
  return dir;
}
function transcript(dir, uses) {
  const p = join(dir, "t.jsonl");
  writeFileSync(p, uses.map((u, i) => JSON.stringify({ message: { content: [{ type: "tool_use", id: `u${i}`, name: u.name, input: u.input || {} }] } })).join("\n"));
  return p;
}
function run(name, dir, toolName, toolInput, uses = []) {
  const r = spawnSync(process.execPath, [hookPath(name)], {
    input: JSON.stringify({ cwd: dir, session_id: "s1", tool_use_id: "toolu_1", transcript_path: transcript(dir, uses), tool_name: toolName, tool_input: toolInput }),
    encoding: "utf8",
  });
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
}
function ledger(dir) {
  const p = join(dir, ".loop", "hook-outcomes.jsonl");
  return existsSync(p) ? readFileSync(p, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
}

describe("check-write-preceded-by-search", () => {
  const name = "check-write-preceded-by-search";
  it("Grep か Glob のあとなら通す", () => {
    const d = repo();
    expect(run(name, d, "Edit", { file_path: join(d, "a.mjs"), new_string: "function foo() {}" }, [{ name: "Grep" }])).toBeNull();
    expect(ledger(d)).toEqual([]);
  });
  it("検索が無ければ拒否し、台帳に deny で残す", () => {
    const d = repo();
    const o = run(name, d, "Edit", { file_path: join(d, "a.mjs"), new_string: "function foo() {}" }, [{ name: "Read" }]);
    expect(o.permissionDecision).toBe("deny");
    expect(o.permissionDecisionReason).toMatch(/Grep/);
    expect(o.additionalContext).toBeUndefined();
    expect(ledger(d)).toEqual([expect.objectContaining({ hook: name, decision: "deny", sessionId: "s1", toolUseId: "toolu_1", reasonCategory: "no-search" })]);
  });
});
