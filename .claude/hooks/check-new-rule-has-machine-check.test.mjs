// check-new-rule-has-machine-check の「決めたこと台帳」部分（拒否）のテスト（2026-12-05）。
// 注意の枝（規範文への警告）は 2026-12-30 に廃止。ここは拒否だけを見る。
// 何を守るか: decisions.json のあるリポで、CLAUDE.md の核に日付つきの本人決定を足すのに台帳に件が無ければ deny、
// 件があれば・既にあった決定・核の外・台帳の無いリポでは止めない。
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findUnledgeredDecision } from "./check-new-rule-has-machine-check.mjs";

const HOOK = fileURLToPath(new URL("./check-new-rule-has-machine-check.mjs", import.meta.url));
const CORE = "# x\n既存（2026-11-16 本人「人間に確認をもとめさせない」）\n<!-- core:end -->\n下の節\n";

function repo({ ledger = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "decide-"));
  spawnSync("git", ["init", "-q"], { cwd: dir });
  writeFileSync(join(dir, "CLAUDE.md"), CORE);
  if (ledger) {
    writeFileSync(join(dir, "decisions.json"), JSON.stringify({ schemaVersion: 1, decisions: [
      { id: "a", date: "2026-11-20", quote: "台帳にある決定の言葉", rule: "r", source: "CLAUDE.md", unenforced: "x" },
    ] }));
  }
  return dir;
}
const edit = (dir, newLine) => ({ file_path: join(dir, "CLAUDE.md"), old_string: "<!-- core:end -->", new_string: `${newLine}\n<!-- core:end -->` });

describe("findUnledgeredDecision", () => {
  it("★台帳に無い本人決定を核に足すと見つける", async () => {
    const d = repo();
    const m = await findUnledgeredDecision(edit(d, "新しい（2026-12-05 りんく「全部こうして」）"));
    expect(m).toMatchObject({ date: "2026-12-05", quote: "全部こうして" });
  });
  it("台帳に件があれば・既にあった決定・核の外・台帳の無いリポでは null", async () => {
    const d = repo();
    expect(await findUnledgeredDecision(edit(d, "新しい（2026-11-20 本人「台帳にある決定の言葉」）"))).toBeNull();
    expect(await findUnledgeredDecision({ file_path: join(d, "CLAUDE.md"), old_string: "既存", new_string: "既存の言い換え" })).toBeNull();
    expect(await findUnledgeredDecision({ file_path: join(d, "CLAUDE.md"), old_string: "下の節", new_string: "下の節（2026-12-05 本人「核の外」）" })).toBeNull();
    const n = repo({ ledger: false });
    expect(await findUnledgeredDecision(edit(n, "新しい（2026-12-05 りんく「全部こうして」）"))).toBeNull();
  });
});

describe("hook", () => {
  const run = (dir, toolInput) => {
    const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ cwd: dir, session_id: "s", tool_name: "Edit", tool_input: toolInput }), encoding: "utf8" });
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
  };
  it("★台帳に無い決定は deny（decisions.json に足せと言う）", () => {
    const d = repo();
    const o = run(d, edit(d, "新しい（2026-12-05 りんく「全部こうして」）。check-x.mjs が見る"));
    expect(o.permissionDecision).toBe("deny");
    expect(o.permissionDecisionReason).toMatch(/decisions\.json/);
  });
  it("台帳にあれば deny しない", () => {
    const d = repo();
    const o = run(d, edit(d, "新しい（2026-11-20 本人「台帳にある決定の言葉」）。check-x.mjs が見る"));
    expect(o).toBeNull();
  });
});
