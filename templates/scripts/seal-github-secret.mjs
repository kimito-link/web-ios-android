#!/usr/bin/env node
/**
 * seal-github-secret.mjs — 新しい鍵を「誰の目にも出さずに」GitHub Actions の secret に入れる（web-ios-android キット）
 *
 * 背景（2026-12-05 りんく「全部MCPで鍵のやり取りなど面倒くさいのを無くすのを共通ルールにしたはず」）:
 *   鍵の発行は公式 MCP（例: Cloudflare MCP の execute）でできる。だが発行した値を MCP の結果として返すと、
 *   会話（トランスクリプト）に値が残る（global CLAUDE.md「認証トークンと投入する秘密値は別物」の実損）。
 *   そこで MCP の中で鍵を作り、その場で GitHub リポの公開鍵で暗号化（libsodium の sealed box）して、
 *   暗号文だけを返す。暗号文は GitHub しか開けないので、会話に出ても漏れない。人にコピーを頼まない。
 *
 * 部品:
 *   sealBox(message, publicKeyBase64)  … crypto_box_seal を純 JS（WebCrypto の X25519 だけ使う）で行う。
 *     外部モジュールを読まないので、関数の文字列をそのまま MCP のサンドボックスへ持ち込める。
 *     正しさは seal-github-secret.test.mjs が PyNaCl（libsodium）で作った既知の答えと突き合わせる。
 *   buildCloudflareTokenCode(opts)    … Cloudflare MCP の execute に渡す JS を組み立てる
 *     （アカウント専用・指定権限だけのトークンを作る → 自分で verify → 暗号化 → 暗号文だけ返す）。
 *
 * 使い方（AI が走らせる。人の手は要らない）:
 *   1. node templates/scripts/seal-github-secret.mjs cf-code --repo <owner/repo> --secret CLOUDFLARE_API_TOKEN --perm "Pages Write"
 *      → 出てきた JS を Cloudflare MCP の execute にそのまま渡す（結果は { encrypted_value, key_id, ... }。値は入っていない）
 *   2. gh api -X PUT repos/<owner/repo>/actions/secrets/<NAME> -f encrypted_value=<…> -f key_id=<…>
 *      （外向き操作なので guard-external-actions の手順を踏んでから。書き込みは AI 自身のコマンドで行う）
 *   ★Cloudflare MCP の接続に「API Tokens（編集）」の権限が無いとトークン作成が 403（No OAuth scope）になる。
 *     そのときだけ、本人に https://claude.ai/settings/connectors で一度つなぎ直してもらう（人の手: MCP の権限を足すのは本人のログイン画面だけ）。
 */
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

// ★この関数は外の変数を一切参照しない（toString() で MCP のサンドボックスへ持ち込むため）。
// opts.ephemeral = { privateKey: CryptoKey, publicKeyRaw: Uint8Array } はテスト用（既知の答えと比べる）。
export async function sealBox(message, publicKeyBase64, opts) {
  const b64d = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const b64e = (u) => { let s = ''; for (const b of u) s += String.fromCharCode(b); return btoa(s); };
  const pk = b64d(publicKeyBase64);
  if (pk.length !== 32) throw new Error('sealBox: 公開鍵は32バイトの base64 で渡す');
  const msg = new TextEncoder().encode(message);
  const rotl = (x, n) => ((x << n) | (x >>> (32 - n))) >>> 0;
  const ld = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
  const st = (b, i, v) => { b[i] = v & 255; b[i + 1] = (v >>> 8) & 255; b[i + 2] = (v >>> 16) & 255; b[i + 3] = (v >>> 24) & 255; };
  const C = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574];
  const rounds = (x) => {
    const qr = (a, b, c, d) => {
      x[b] ^= rotl((x[a] + x[d]) >>> 0, 7); x[c] ^= rotl((x[b] + x[a]) >>> 0, 9);
      x[d] ^= rotl((x[c] + x[b]) >>> 0, 13); x[a] ^= rotl((x[d] + x[c]) >>> 0, 18);
    };
    for (let i = 0; i < 10; i++) {
      qr(0, 4, 8, 12); qr(5, 9, 13, 1); qr(10, 14, 2, 6); qr(15, 3, 7, 11);
      qr(0, 1, 2, 3); qr(5, 6, 7, 4); qr(10, 11, 8, 9); qr(15, 12, 13, 14);
    }
  };
  const init = (key, n16) => {
    const x = new Uint32Array(16);
    x[0] = C[0]; x[5] = C[1]; x[10] = C[2]; x[15] = C[3];
    for (let i = 0; i < 4; i++) { x[1 + i] = ld(key, 4 * i); x[11 + i] = ld(key, 16 + 4 * i); x[6 + i] = ld(n16, 4 * i); }
    return x;
  };
  const hsalsa = (key, n16) => {
    const x = init(key, n16); rounds(x);
    const o = new Uint8Array(32);
    [0, 5, 10, 15, 6, 7, 8, 9].forEach((k, j) => st(o, 4 * j, x[k]));
    return o;
  };
  const salsaStream = (key, n8, len) => {
    const out = new Uint8Array(len); let ctr = 0n;
    for (let off = 0; off < len; off += 64) {
      const n16 = new Uint8Array(16); n16.set(n8, 0);
      let c = ctr; for (let i = 0; i < 8; i++) { n16[8 + i] = Number(c & 255n); c >>= 8n; }
      const x0 = init(key, n16); const x = new Uint32Array(x0); rounds(x);
      const blk = new Uint8Array(64); for (let i = 0; i < 16; i++) st(blk, 4 * i, (x[i] + x0[i]) >>> 0);
      out.set(blk.subarray(0, Math.min(64, len - off)), off); ctr++;
    }
    return out;
  };
  const poly1305 = (m, key) => {
    const le = (b) => { let r = 0n; for (let i = b.length - 1; i >= 0; i--) r = (r << 8n) | BigInt(b[i]); return r; };
    const r = le(key.subarray(0, 16)) & 0x0ffffffc0ffffffc0ffffffc0fffffffn;
    const s = le(key.subarray(16, 32)); const p = (1n << 130n) - 5n; let a = 0n;
    for (let i = 0; i < m.length; i += 16) { const ch = m.subarray(i, i + 16); a = ((a + le(ch) + (1n << BigInt(8 * ch.length))) * r) % p; }
    a = (a + s) & ((1n << 128n) - 1n);
    const t = new Uint8Array(16); for (let i = 0; i < 16; i++) { t[i] = Number(a & 255n); a >>= 8n; }
    return t;
  };
  const blake2b = (input, outlen) => {
    const M = (1n << 64n) - 1n;
    const IV = [0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n, 0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n];
    const S = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3], [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4], [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8], [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13], [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9], [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11], [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10], [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5], [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0]];
    const rotr = (x, n) => ((x >> BigInt(n)) | (x << BigInt(64 - n))) & M;
    const h = IV.slice(); h[0] ^= 0x01010000n ^ BigInt(outlen);
    const blocks = Math.max(1, Math.ceil(input.length / 128));
    for (let bi = 0; bi < blocks; bi++) {
      const blk = new Uint8Array(128); blk.set(input.subarray(bi * 128, bi * 128 + 128));
      const m = []; for (let i = 0; i < 16; i++) { let w = 0n; for (let j = 7; j >= 0; j--) w = (w << 8n) | BigInt(blk[8 * i + j]); m.push(w); }
      const last = bi === blocks - 1;
      const v = h.concat(IV); v[12] ^= BigInt(last ? input.length : (bi + 1) * 128); if (last) v[14] ^= M;
      const G = (a, b, c, d, x, y) => {
        v[a] = (v[a] + v[b] + x) & M; v[d] = rotr(v[d] ^ v[a], 32); v[c] = (v[c] + v[d]) & M; v[b] = rotr(v[b] ^ v[c], 24);
        v[a] = (v[a] + v[b] + y) & M; v[d] = rotr(v[d] ^ v[a], 16); v[c] = (v[c] + v[d]) & M; v[b] = rotr(v[b] ^ v[c], 63);
      };
      for (let r = 0; r < 12; r++) {
        const s = S[r % 10];
        G(0, 4, 8, 12, m[s[0]], m[s[1]]); G(1, 5, 9, 13, m[s[2]], m[s[3]]); G(2, 6, 10, 14, m[s[4]], m[s[5]]); G(3, 7, 11, 15, m[s[6]], m[s[7]]);
        G(0, 5, 10, 15, m[s[8]], m[s[9]]); G(1, 6, 11, 12, m[s[10]], m[s[11]]); G(2, 7, 8, 13, m[s[12]], m[s[13]]); G(3, 4, 9, 14, m[s[14]], m[s[15]]);
      }
      for (let i = 0; i < 8; i++) h[i] ^= v[i] ^ v[i + 8];
    }
    const out = new Uint8Array(outlen); for (let i = 0; i < outlen; i++) out[i] = Number((h[i >> 3] >> BigInt(8 * (i & 7))) & 255n);
    return out;
  };
  let esk; let epk;
  if (opts && opts.ephemeral) { esk = opts.ephemeral.privateKey; epk = opts.ephemeral.publicKeyRaw; } else {
    const kp = await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits']);
    esk = kp.privateKey; epk = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  }
  const pkKey = await crypto.subtle.importKey('raw', pk, { name: 'X25519' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'X25519', public: pkKey }, esk, 256));
  const k = hsalsa(shared, new Uint8Array(16));
  const nIn = new Uint8Array(64); nIn.set(epk, 0); nIn.set(pk, 32);
  const nonce = blake2b(nIn, 24);
  const stream = salsaStream(hsalsa(k, nonce.subarray(0, 16)), nonce.subarray(16, 24), 32 + msg.length);
  const ct = new Uint8Array(msg.length); for (let i = 0; i < msg.length; i++) ct[i] = msg[i] ^ stream[32 + i];
  const out = new Uint8Array(48 + ct.length);
  out.set(epk, 0); out.set(poly1305(ct, stream.subarray(0, 32)), 32); out.set(ct, 48);
  return b64e(out);
}

/**
 * Cloudflare MCP の execute に渡す JS を返す。返る JS は鍵の値を返さない（暗号文と id だけ）。
 * @param {{secretName:string, keyId:string, publicKey:string, permissionGroups:string[], tokenName:string, expiresDays?:number}} o
 */
export function buildCloudflareTokenCode(o) {
  if (!o.permissionGroups || o.permissionGroups.length === 0) throw new Error('--perm を1つ以上（例: "Pages Write"）');
  const cfg = JSON.stringify({
    secretName: o.secretName, keyId: o.keyId, publicKey: o.publicKey,
    permissionGroups: o.permissionGroups, tokenName: o.tokenName, expiresDays: o.expiresDays || 0,
  });
  return `async () => {
  const cfg = ${cfg};
  const sealBox = ${sealBox.toString()};
  const groups = (await cloudflare.request({ method: "GET", path: \`/accounts/\${accountId}/tokens/permission_groups\` })).result;
  const picked = cfg.permissionGroups.map((n) => {
    const hit = groups.filter((g) => g.name === n);
    if (hit.length !== 1) throw new Error("権限グループが1つに決まらない: " + n + "（" + hit.length + "件）");
    return { id: hit[0].id };
  });
  const body = { name: cfg.tokenName, policies: [{ effect: "allow", resources: { [\`com.cloudflare.api.account.\${accountId}\`]: "*" }, permission_groups: picked }] };
  if (cfg.expiresDays > 0) body.expires_on = new Date(Date.now() + cfg.expiresDays * 864e5).toISOString().replace(/\\.\\d+Z$/, "Z");
  const created = (await cloudflare.request({ method: "POST", path: \`/accounts/\${accountId}/tokens\`, body })).result;
  let verified = "unknown";
  try {
    const r = await fetch(\`https://api.cloudflare.com/client/v4/accounts/\${accountId}/tokens/verify\`, { headers: { Authorization: \`Bearer \${created.value}\` } });
    verified = r.ok ? (await r.json()).result.status : "http " + r.status;
  } catch (e) { verified = "unknown"; }
  const encrypted_value = await sealBox(created.value, cfg.publicKey);
  return { secret: cfg.secretName, key_id: cfg.keyId, encrypted_value, token_id: created.id, token_name: created.name, verified };
}`;
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      repo: { type: 'string' }, secret: { type: 'string', default: 'CLOUDFLARE_API_TOKEN' },
      perm: { type: 'string', multiple: true }, name: { type: 'string' },
      'expires-days': { type: 'string' }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || positionals[0] !== 'cf-code' || !values.repo) {
    console.log('使い方: node templates/scripts/seal-github-secret.mjs cf-code --repo <owner/repo> [--secret CLOUDFLARE_API_TOKEN] --perm "Pages Write" [--perm …] [--name …] [--expires-days N]');
    process.exit(values.help ? 0 : 2);
  }
  const key = JSON.parse(execFileSync('gh', ['api', `repos/${values.repo}/actions/secrets/public-key`], { encoding: 'utf8' }));
  process.stdout.write(buildCloudflareTokenCode({
    secretName: values.secret, keyId: key.key_id, publicKey: key.key, permissionGroups: values.perm || [],
    tokenName: values.name || `gh-actions ${values.repo} ${values.secret}`,
    expiresDays: values['expires-days'] ? Number(values['expires-days']) : 0,
  }) + '\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main();
