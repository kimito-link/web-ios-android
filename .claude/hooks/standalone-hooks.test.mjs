// クラウド環境に「単独で写される」hook が、相対 import を持っていないかを見張る（2026-12-05）。
// 何を守るか: templates/cloud-env/setup.sh は一部の hook を ~/.claude/hooks/ にファイル1つだけ写して動かす。
//   そこに `import ... from './lib/...'` があると、写した先で読み込みに失敗し、hook が黙って効かなくなる
//   （拒否する hook なら守りが消える）。共通部品へ寄せるリファクタの度に踏みやすいので、setup.sh の写し方から
//   対象を読み取って機械で止める。setup.sh が同じ並び（リポと同じフォルダ構成）で写す hook は対象外。
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SETUP = fileURLToPath(new URL("../../templates/cloud-env/setup.sh", import.meta.url));
const HOOKS_DIR = new URL("./", import.meta.url);

/** setup.sh の `get .claude/hooks/<名前>.mjs "$H/<名前>.mjs"`（フォルダ無しで写すもの）を拾う。 */
function flatCopiedHooks(setupText) {
  return [...setupText.matchAll(/get \.claude\/hooks\/([\w.-]+\.mjs) "\$H\/\1"/g)].map((m) => m[1]);
}

describe("単独で写される hook に相対 import が無い", () => {
  const names = flatCopiedHooks(readFileSync(SETUP, "utf8"));
  it("setup.sh から対象を読み取れる", () => {
    expect(names).toContain("check-human-handoff.mjs");
  });
  for (const name of names) {
    it(name, () => {
      const src = readFileSync(new URL(name, HOOKS_DIR), "utf8");
      const relative = [...src.matchAll(/^\s*import\b[^;]*?from\s+['"](\.{1,2}\/[^'"]+)['"]/gm)].map((m) => m[1]);
      expect(relative).toEqual([]);
    });
  }
});
