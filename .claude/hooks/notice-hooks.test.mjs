// 注意だけ（非ブロッキング）の hook 4本の最小回帰テスト（2026-12-05 追加。lib へ寄せたリファクタで壊していないことの確認）。
// check-new-rule-has-machine-check / check-write-preceded-by-search / check-target-file-reachability / check-commit-preceded-by-verification
// 何を守るか: 条件を満たす入力では黙り、満たさない入力では allow＋注意を出し、台帳に decision:'warn' で1行残す。
// warn-large-tool-output は warn-large-tool-output.test.mjs。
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

const CASES = [
  {
    name: "check-new-rule-has-machine-check",
    quiet: (d) => ["Edit", { file_path: join(d, "docs/ai-rules/x.md"), new_string: "こうすること（check-foo.mjs が見る）" }],
    warn: (d) => ["Edit", { file_path: join(d, "docs/ai-rules/x.md"), new_string: "こうすること" }],
  },
  {
    name: "check-write-preceded-by-search",
    quiet: (d) => ["Edit", { file_path: join(d, "a.mjs"), new_string: "function foo() {}" }, [{ name: "Grep" }]],
    warn: (d) => ["Edit", { file_path: join(d, "a.mjs"), new_string: "function foo() {}" }, [{ name: "Read" }]],
  },
  {
    name: "check-target-file-reachability",
    quiet: (d) => ["Edit", { file_path: join(d, "a.html"), new_string: "x".repeat(600) }, [{ name: "Grep", input: { pattern: "app.get" } }]],
    warn: (d) => ["Edit", { file_path: join(d, "a.html"), new_string: "x".repeat(600) }, [{ name: "Read" }]],
  },
  {
    name: "check-commit-preceded-by-verification",
    quiet: (d) => ["Bash", { command: "git commit -m x" }, [{ name: "Bash", input: { command: "curl -s https://example.com" } }]],
    warn: (d) => ["Bash", { command: "git commit -m x" }, [{ name: "Read" }]],
  },
];

describe.each(CASES)("$name", ({ name, quiet, warn }) => {
  it("条件を満たしていれば黙る", () => {
    const d = repo();
    const [tool, input, uses] = quiet(d);
    expect(run(name, d, tool, input, uses)).toBeNull();
    expect(ledger(d)).toEqual([]);
  });
  it("満たしていなければ allow＋注意を出し、台帳に warn で残す", () => {
    const d = repo();
    const [tool, input, uses] = warn(d);
    const o = run(name, d, tool, input, uses);
    expect(o.permissionDecision).toBe("allow");
    expect(o.systemMessage).toMatch(/★/);
    expect(ledger(d)).toEqual([expect.objectContaining({ hook: name, decision: "warn", sessionId: "s1", toolUseId: "toolu_1" })]);
  });
});
