#!/usr/bin/env node
// UserPromptSubmit hook。非ブロッキング（常に exit 0・fail-open）。
//
// 役割: 会社PC（Windows）で C の空きが少ないとき、その PC で動くすべての Claude のセッションに一言渡す。
//   空きはその場で測る（fs.statfsSync）。掃除の道具 templates/pc-janitor/disk-janitor.ps1 が毎回書く
//   %USERPROFILE%\claude-ops\disk-status.json があれば、掃除の後も残っている大きなものを添える。
// なぜ要るか（2026-12-24 会社PC実測、web-ios-android#522）: C の空きが 18GB から 2GB まで数時間で減ったのに、
//   知らせは alerts.log に1行書くだけで、だれも読んでいなかった。画面のダイアログは出さない決まり（pc-janitor の README
//   「知らせ方」）なので、AI が必ず読む場所＝セッションへの一言にする。
// トークン節約: 空きを 5GB 刻みにまるめた中身で、同じセッションには1回だけ出す（lib/notice-once.mjs）。
// クラウド・Mac・Linux では何もしない（C が無い）。
//
// 標準入力(JSON): session_id
// 環境変数（テスト用）: PC_DISK_FREE_GB（空きをこの値として扱う。指定すると OS を問わず動く）、
//   PC_DISK_STATUS_FILE（disk-status.json の場所）

import { readFileSync, statfsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { firstTime } from './lib/notice-once.mjs';

export const LOW_BELOW_GB = 30; // disk-janitor.ps1 の LowSpaceGB と同じ（掃除が短い待ち時間に切り替わる境目）
const STATUS_MAX_AGE_H = 24;

function readJson(p) {
  try {
    return JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

/** いまの C の空き（GB）。測れないときは null。 */
export function freeGbNow(env = process.env) {
  if (env.PC_DISK_FREE_GB !== undefined && env.PC_DISK_FREE_GB !== '') return Number(env.PC_DISK_FREE_GB);
  if (process.platform !== 'win32') return null;
  try {
    const s = statfsSync('C:\\');
    return Math.round(((s.bavail * s.bsize) / 1024 ** 3) * 10) / 10;
  } catch {
    return null;
  }
}

/** 知らせる文（空きが足りていれば null）。純関数。 */
export function diskLowNotice(freeGb, status, now = Date.now()) {
  if (freeGb === null || !Number.isFinite(freeGb)) return null;
  const below = Number(status?.lowBelowGB) > 0 ? Number(status.lowBelowGB) : LOW_BELOW_GB;
  if (freeGb >= below) return null;
  const lines = [
    `【会社PCの C の空きが ${freeGb}GB（${below}GB 未満）】`,
    '- 大きな一時ファイル（ブラウザのプロファイル・動画のコマ・clone）を C に作らない。D があれば D:\\ai-scratch\\<作業名> に置き、終わったら消す。',
    '- 使い終わったブラウザのプロファイルは、自分で閉じて消す（掃除の道具は3時間さわられていないものしか消さない）。',
  ];
  const at = Date.parse(status?.at || '');
  const fresh = Number.isFinite(at) && now - at < STATUS_MAX_AGE_H * 3600 * 1000;
  if (fresh) {
    const top = [...(status.keptTop || []), ...(status.profilesKeptTop || [])]
      .filter((k) => k && k.path && Number(k.gb) >= 1)
      .sort((a, b) => Number(b.gb) - Number(a.gb))
      .slice(0, 3)
      .map((k) => `${k.path}（${k.gb}GB・${k.reason}）`);
    if (top.length) lines.push(`- 掃除の後も残っている大きなもの: ${top.join(' / ')}`);
    lines.push('- 書きかけ・未送信の作業を消すのは「消す」操作。りんくの OK を取ってから（確認が要る理由: 消す）。');
  } else {
    lines.push('- 掃除の道具の結果が24時間より古い。templates/pc-janitor/disk-janitor.ps1 の試運転（-Apply なし）で何が残っているかを見る。');
  }
  return lines.join('\n');
}

export function run(input, env = process.env, now = Date.now()) {
  const free = freeGbNow(env);
  const statusFile = env.PC_DISK_STATUS_FILE || join(homedir(), 'claude-ops', 'disk-status.json');
  const text = diskLowNotice(free, readJson(statusFile), now);
  if (!text) return null;
  // 同じセッションには、5GB 刻みで同じ段のあいだ1回だけ
  const bucket = Math.floor(free / 5) * 5;
  if (!firstTime('pc-disk-low', input?.session_id, `bucket=${bucket}`)) return null;
  return text;
}

async function main() {
  let input = {};
  try {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    input = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {}
  const text = run(input);
  if (text) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text } }));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(() => {}).finally(() => process.exit(0));
}
