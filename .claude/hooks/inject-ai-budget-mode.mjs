#!/usr/bin/env node
// UserPromptSubmit hook。非ブロッキング（常に exit 0・fail-open）。
//
// 役割: Claude の残り枠（usage-data ブランチの usage.json）から「いまの節約の段階」を決め、
//   仕事の振り分け先（Codex・無料API・dot・ローカル）を数行でセッションに渡す。
// なぜ要るか（2026-11-25 りんく「かなり減ってきたので、無料のものとかをバランスを使って、全体設定で」）:
//   振り分けの目安は MULTI-BRAIN-HOWTO §1e に書いてあったが、AI が自分で使用量を見に行かないと効かなかった。
//   11/25 は週75%・Fable 98% なのに、どのセッションも知らずに Claude の枠で手を動かしていた。
// トークン節約: 段階（とその元の数字の段）が変わったときだけ出す。同じ段階のあいだは何も足さない。
// クラウド（CLAUDE_CODE_REMOTE=true）では dispatch の頭脳が無いので、行き先を会社PC・dot に言い換える（2026-11-27）。
// クラウドへの配線は templates/cloud-env/setup.sh（環境の setup script がこれを取って走らせる）。
// 判定の中身は site/hub/usage/budget-mode.mjs（純関数・テスト付き）。正本 MULTI-BRAIN-HOWTO §1g。
//
// 標準入力(JSON): session_id, prompt, cwd
// 環境変数: AI_BUDGET_USAGE_FILE（テスト用。指定するとネットワークに出ずこのファイルを読む）

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { budgetMode, budgetNotice } from '../../site/hub/usage/budget-mode.mjs';

export const USAGE_URL = 'https://raw.githubusercontent.com/kimito-link/web-ios-android/usage-data/usage.json';
export const BRAINS_URL = 'https://raw.githubusercontent.com/kimito-link/web-ios-android/usage-data/brains.json';
// 無料リセットなど、使用量の画面にあって get_usage に出ないもの（りんくのスクショを見た AI が PR で書く）。main から読む。
export const PLAN_URL = 'https://raw.githubusercontent.com/kimito-link/web-ios-android/main/site/hub/usage/usage-plan.json';
const CACHE_MS = 30 * 60 * 1000; // 記録は4時間ごとなので、30分は読み直さない
const DIR = join(tmpdir(), 'ai-budget-mode');

function readJson(p) {
  try {
    return JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, ''));
  } catch {
    return null;
  }
}

async function loadUsage(now) {
  if (process.env.AI_BUDGET_USAGE_FILE) return readJson(process.env.AI_BUDGET_USAGE_FILE);
  return loadCached(now, USAGE_URL, 'usage.json');
}

async function loadBrains(now) {
  if (process.env.AI_BUDGET_USAGE_FILE) return process.env.AI_BUDGET_BRAINS_FILE ? readJson(process.env.AI_BUDGET_BRAINS_FILE) : null;
  return (await loadCached(now, BRAINS_URL, 'brains.json')) ?? null;
}

async function loadPlan(now) {
  if (process.env.AI_BUDGET_USAGE_FILE) return process.env.AI_BUDGET_PLAN_FILE ? readJson(process.env.AI_BUDGET_PLAN_FILE) : null;
  // ★読めないときは前回の控えを使わない（古い無料リセットが効き続けないように、今までどおりの判定に戻す）
  return (await loadCached(now, PLAN_URL, 'usage-plan.json', { staleOnError: false })) ?? null;
}

async function loadCached(now, url, name, { staleOnError = true } = {}) {
  const cacheFile = join(DIR, name);
  const cached = readJson(cacheFile);
  if (cached && now - (cached.fetchedAt || 0) < CACHE_MS) return cached.usage;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) throw new Error(String(res.status));
    const usage = await res.json();
    mkdirSync(DIR, { recursive: true });
    writeFileSync(cacheFile, JSON.stringify({ fetchedAt: now, usage }));
    return usage;
  } catch {
    return cached && staleOnError ? cached.usage : undefined; // 取れないときは前回の記録。何も無ければ黙る(undefined)
  }
}

/** 同じ段階を同じセッションに二度出さないための印。 */
export function signatureOf(m) {
  // 素の週%が95%を超えた（リセットを押すまで止まる）ときも、段階が同じでも出し直す
  return [m.stale ? 'stale' : 'fresh', m.level, m.fable, `reset${m.freeResets || 0}`, m.countedResets && m.rawPct >= 95 ? 'raw95' : ''].join('|');
}

export async function run(input, now = Date.now()) {
  // 3つは別のファイルなので並べて取る（届かないときの待ちを足し算にしない）
  const [usage, plan, brains] = await Promise.all([loadUsage(now), loadPlan(now), loadBrains(now)]);
  if (usage === undefined) return ''; // ネットワークも記録も無い: 何も言わない(fail-open)
  const mode = budgetMode(usage, now, plan);
  const text = budgetNotice(mode, { cloud: process.env.CLAUDE_CODE_REMOTE === 'true', brains, now });
  const sid = String(input?.session_id || 'unknown').replace(/[^\w.-]/g, '_');
  const stateFile = join(DIR, `session-${sid}.txt`);
  const sig = signatureOf(mode);
  // 今の段階をほかの hook へ渡す（nudge-delegate-verifiable が、枠が苦しいときは早めに外へ回させる。2026-12-16）
  try {
    mkdirSync(DIR, { recursive: true });
    writeFileSync(join(DIR, 'level.json'), JSON.stringify({ level: mode.level, stale: !!mode.stale, at: now }));
  } catch {}
  let last = null;
  try {
    last = existsSync(stateFile) ? readFileSync(stateFile, 'utf8') : null;
  } catch {}
  if (last === sig) return '';
  try {
    mkdirSync(DIR, { recursive: true });
    writeFileSync(stateFile, sig);
  } catch {}
  return text;
}

async function main() {
  let input = {};
  try {
    const chunks = [];
    for await (const c of process.stdin) chunks.push(c);
    input = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {}
  const text = await run(input);
  if (text) {
    process.stdout.write(
      JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text } }),
    );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(() => {}).finally(() => process.exit(0));
}
