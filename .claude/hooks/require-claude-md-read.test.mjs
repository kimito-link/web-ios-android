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

// Grok（xAI Grok Build）は Claude の hook を自分の形の入力・会話ログで呼ぶ（2026-12-25 会社PC で実測。全部読んでも6回断られていた）。
function grokTranscript(dir, read) {
  const p = join(dir, "updates.jsonl");
  const md = join(dir, "CLAUDE.md");
  const rows = read
    ? [
        { method: "session/update", params: { update: { sessionUpdate: "tool_call", toolCallId: "c1", title: "read_file", rawInput: { target_file: md, limit: 400 }, _meta: { "x.ai/tool": { name: "read_file", kind: "read" } } } } },
        { method: "session/update", params: { update: { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", rawOutput: { type: "ReadFile", FileContent: { content: "1→# ルール\nline2", absolute_path: md, raw_output: "# ルール\nline2\n", total_lines: 2 } } } } },
      ]
    : [];
  writeFileSync(p, rows.map((r) => JSON.stringify(r)).join("\n"));
  return p;
}
const runGrok = (dir, read, file = join(dir, "a.mjs")) =>
  spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ cwd: dir, session_id: "s1", transcript_path: grokTranscript(dir, read), tool_name: "search_replace", tool_input: { target_file: file } }),
    encoding: "utf8",
  });

describe("require-claude-md-read（Grok の形）", () => {
  it("Grok が今の内容のまま読んでいれば通す", () => {
    expect(runGrok(repo(), true).stdout).toBe("");
  });
  it("【毒】Grok でも読んでいなければリポの中の書き込みを止める", () => {
    expect(JSON.parse(runGrok(repo(), false).stdout).hookSpecificOutput.permissionDecision).toBe("deny");
  });
  it("Grok の target_file がリポの外なら止めない", () => {
    expect(runGrok(repo(), false, join(tmpdir(), "outside.md")).stdout).toBe("");
  });
});

describe("require-claude-md-read（相対パス・別AIレビュー neon 12/26）", () => {
  it("【毒】Grok の target_file が相対パスでも、セッションの cwd から見てリポの中なら止める（hook の cwd がリポの外でも）", () => {
    const dir = repo();
    const r = spawnSync(process.execPath, [HOOK], {
      cwd: tmpdir(),
      input: JSON.stringify({ cwd: dir, session_id: "s1", transcript_path: grokTranscript(dir, false), tool_name: "search_replace", tool_input: { target_file: "a.mjs" } }),
      encoding: "utf8",
    });
    expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
  });
});
