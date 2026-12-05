import { describe, expect, it } from "vitest";
import { webcrypto } from "node:crypto";
import { buildCloudflareTokenCode, sealBox } from "./seal-github-secret.mjs";

// 既知の答え: PyNaCl 1.6.2（libsodium）で crypto_box(msg, blake2b(epk||pk,24), pk, esk) を計算した値。
// 鍵はテスト専用の固定値（受け手の秘密鍵 = 0x01..0x20、使い捨て鍵 = 0x64..0x83）。
const PK = "B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9/AsrhtHHw=";
const ESK = Uint8Array.from({ length: 32 }, (_, i) => 100 + i);
const MSG = "kat-message-".repeat(7);
const EXPECTED = "fZwkMWU5glwYluV/KBl3Rnk85gy+461H2p0HuF+lXipEaGdJVpbfSKrzs1S79wgbYTt7/l87cNjlMAHHa0DSWs2owkGnW5dMyci/qjaQkQIU9iT3DfeOwlhKtMTh8YbYB+QNz8Ep2NuQEXp6vxr5LuyBs7Vmcr0ufnmyTaLhImXoFNQo";

async function ephemeralFrom(seed) {
  const pkcs8 = new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20, ...seed]);
  const privateKey = await webcrypto.subtle.importKey("pkcs8", pkcs8, { name: "X25519" }, true, ["deriveBits"]);
  const jwk = await webcrypto.subtle.exportKey("jwk", privateKey);
  return { privateKey, publicKeyRaw: new Uint8Array(Buffer.from(jwk.x, "base64url")) };
}

describe("sealBox（libsodium の crypto_box_seal と同じ暗号文になる）", () => {
  it("使い捨て鍵を固定すると、PyNaCl で作った既知の答えと1バイトも違わない", async () => {
    expect(await sealBox(MSG, PK, { ephemeral: await ephemeralFrom(ESK) })).toBe(EXPECTED);
  });
  it("ふだんは毎回ちがう使い捨て鍵を使い、長さは 48+本文", async () => {
    const a = await sealBox("abc", PK); const b = await sealBox("abc", PK);
    expect(a).not.toBe(b);
    expect(Buffer.from(a, "base64").length).toBe(48 + 3);
  });
  it("公開鍵が32バイトでなければ止まる", async () => {
    await expect(sealBox("x", "AAAA")).rejects.toThrow();
  });
});

describe("buildCloudflareTokenCode（MCP に渡す JS は鍵の値を返さない）", () => {
  const code = buildCloudflareTokenCode({ secretName: "CLOUDFLARE_API_TOKEN", keyId: "1", publicKey: PK, permissionGroups: ["Pages Write"], tokenName: "t" });
  it("返す項目は暗号文と id だけ（created.value を返り値に入れない）", () => {
    const ret = code.slice(code.lastIndexOf("return {"));
    expect(ret).toContain("encrypted_value");
    expect(ret).not.toMatch(/value:\s*created\.value|created\.value\s*[,}]/);
  });
  it("文字列として評価でき、sealBox が中に入っている（外の変数に頼らない）", () => {
    expect(() => new Function(`return (${code});`)).not.toThrow();
    expect(code).toContain("async function sealBox");
  });
  it("権限が空なら作らない", () => {
    expect(() => buildCloudflareTokenCode({ secretName: "X", keyId: "1", publicKey: PK, permissionGroups: [], tokenName: "t" })).toThrow();
  });
});
