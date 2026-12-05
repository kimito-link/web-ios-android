// require-claude-md-read.mjs の最小回帰テスト（2026-12-05 追加）。
// 何を守るか: CLAUDE.md を今の内容のまま読んでいれば Edit を通し、読んでいなければ止める。
// ★Linux（区切りが「/」）でもリポの中のファイルを「中」と判定すること（以前は「\\」決め打ちで素通りしていた）。
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("./require-claude-md-read.mjs", import.meta.url));
const MD = "# ルール\nline2\n";
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "rcm-"));
  mkdirSync(join(dir, ".git"));
  writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/main\n"); // 本物の git に見せる（偽の .git は台帳の書き先にしない・2026-12-05）
  writeFileSync(join(dir, "CLAUDE.md"), MD);
  return dir;
}
function transcript(dir, read) {
  const p = join(dir, "t.jsonl");
  const rows = read
    ? [
        { message: { content: [{ type: "tool_use", id: "r1", name: "Read", input: { file_path: join(dir, "CLAUDE.md") } }] } },
        { message: { content: [{ type: "tool_result", tool_use_id: "r1", content: "1\t# ルール\n2\tline2" }] } },
      ]
    : [];
  writeFileSync(p, rows.map((r) => JSON.stringify(r)).join("\n"));
  return p;
}
const run = (dir, read, file = join(dir, "a.mjs")) =>
  spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ cwd: dir, session_id: "s1", tool_use_id: "toolu_1", transcript_path: transcript(dir, read), tool_name: "Edit", tool_input: { file_path: file } }),
    encoding: "utf8",
  });

describe("require-claude-md-read", () => {
  it("今の内容のまま読んでいれば通す", () => {
    expect(run(repo(), true).stdout).toBe("");
  });
  it("【毒】読んでいなければリポの中の Edit を止め、台帳に残す", () => {
    const dir = repo();
    const r = run(dir, false);
    expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
    const ledger = join(dir, ".loop", "hook-outcomes.jsonl");
    expect(existsSync(ledger)).toBe(true);
    expect(JSON.parse(readFileSync(ledger, "utf8").trim())).toMatchObject({ hook: "require-claude-md-read", reasonCategory: "unread" });
  });
  it("リポの外のファイル・壊れた入力は止めない", () => {
    const dir = repo();
    expect(run(dir, false, join(tmpdir(), "outside.md")).stdout).toBe("");
    expect(spawnSync(process.execPath, [HOOK], { input: "x", encoding: "utf8" }).stdout).toBe("");
  });
});
