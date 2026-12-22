#!/usr/bin/env node
/**
 * 週1の売上の成績表(.revenue-snapshot.json)を短い文にして、非公開リポの Issue にコメントで届ける。
 * ★2026-12-22: 成績表は 12/7 から毎週動いていたが、結果は PC のログと /hub/revenue にしか無く、誰にも届いていなかった。
 * GitHub の通知(メール・スマホ)で届くよう、決まった1本の Issue に毎週コメントする。数字は非公開リポにだけ書く(このリポは公開)。
 *
 * 使い方(会社PC・run-weekly.cmd から): node scripts/revenue/post-weekly-summary.mjs [--dry-run] [--snapshot <path>]
 *   届け先: 環境変数 REVENUE_REPORT_REPO(既定 kimito-link/ai-hub)。gh が使えること(PC はログイン済み)。
 * 終了コード: 0=届けた/--dry-run / 1=届けられなかった / 2=成績表が無い・読めない
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ISSUE_TITLE = '売上の成績表（週1・自動）';
const ISSUE_LABEL = 'revenue-weekly';

const yen = (n) => `${Math.round(n ?? 0).toLocaleString('ja-JP')}円`;
const pct = (a, b) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '—');

/**
 * 成績表を、りんくが1分で読める文にする(判断が要る所だけを上に出す)。
 * @param {any} snap .revenue-snapshot.json の中身
 * @returns {string}
 */
export function buildWeeklySummary(snap) {
  const r = snap.reconcile ?? {};
  const days = snap.window?.days ?? 30;
  const services = Object.entries(snap.stripeByService ?? {});
  const serviceGross = services.reduce((sum, [, v]) => sum + (v.gross ?? 0), 0);
  const paidServices = services.filter(([, v]) => (v.gross ?? 0) > 0).sort((a, b) => b[1].gross - a[1].gross);
  const funnel = Object.entries(snap.checkoutFunnel ?? {});
  const started = funnel.reduce((s, [, v]) => s + v.started, 0);
  const paid = funnel.reduce((s, [, v]) => s + v.paid, 0);
  const dropped = funnel
    .map(([id, v]) => [id, v.started - v.paid, v])
    .filter(([, drop]) => drop > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);
  const atRisk = snap.atRisk ?? [];
  const lines = [];
  lines.push(`## ${String(snap.generatedAt ?? '').slice(0, 10)} の成績表（直近${days}日）`);
  lines.push('');
  lines.push(`- サービスの売上: **${yen(serviceGross)}**${paidServices.length ? `（${paidServices.map(([id, v]) => `${id} ${yen(v.gross)}`).join('・')}）` : '（外部の有料のお客さま 0）'}`);
  const overseas = funnel.reduce((s, [, v]) => s + (v.overseas ?? 0), 0);
  const tests = funnel.reduce((s, [, v]) => s + (v.test ?? 0), 0);
  lines.push(`- 支払い画面: 開いた ${started} 回 → 払った ${paid} 回（${pct(paid, started)}）。うち海外から ${overseas} 回（人か機械か不明）・ほかに試し ${tests} 回は数えていない`);
  if (dropped.length) lines.push(`  - 払っていない回が多い所: ${dropped.map(([id, drop, v]) => `${id} ${drop}/${v.started}（期限切れ ${v.expired}・開いたまま ${v.open}）`).join('・')}`);
  const unknownCheckout = funnel.filter(([id]) => id.startsWith('unassigned:')).map(([id]) => id.slice('unassigned:'.length));
  if (unknownCheckout.length) lines.push(`- 台帳に無い商品の支払い画面: ${unknownCheckout.join('・')}（growth-funnel.json に足す）`);
  const cf = snap.traffic?.cloudflare;
  if (cf) {
    const top = Object.entries(cf.byHost ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 6);
    lines.push(`- 来てもらう（日本・ブラウザの表示、${cf.days}日）: ${top.map(([h, n]) => `${h} ${n}`).join('・') || '0'}`);
  }
  const gsc = snap.traffic?.searchConsole;
  if (gsc) {
    const props = Object.entries(gsc.byProperty ?? {}).sort((a, b) => b[1].impressions - a[1].impressions);
    const clicks = props.reduce((s, [, v]) => s + v.clicks, 0);
    lines.push(`- 検索（${gsc.days}日）: クリック ${clicks}・表示の多い所 ${props.slice(0, 3).map(([p, v]) => `${p.replace(/^sc-domain:|^https:\/\/|\/$/g, '')} ${v.impressions}表示/${v.clicks}クリック`).join('・')}`);
    if ((gsc.noAccess ?? []).length) lines.push(`  - 読めない検索のプロパティ: ${gsc.noAccess.length} 件（サービスアカウントを足す）`);
  }
  lines.push(`- 受託の入金: ${yen(r.outOfFunnelGross30d)}`);
  if (atRisk.length) {
    lines.push(`- 🔴 カードが通らず止まりかけの請求: ${atRisk.length} 件・${yen(atRisk.reduce((s, a) => s + (a.amount ?? 0), 0))}（https://dashboard.stripe.com/invoices?status=open ）`);
  }
  lines.push(`- 入金との突合: ${r.ok === false ? `🔴 ずれ（計算 ${yen(r.expectedNet30d)} / Stripe ${yen(r.stripeNet30d)}）` : r.ok ? 'OK' : '未確認'}`);
  if ((snap.unassignedStripe ?? []).length) lines.push(`- 台帳に無い商品の売上: ${snap.unassignedStripe.length} 件（growth-funnel.json に足す）`);
  const missing = Object.entries(snap.sources ?? {}).filter(([, s]) => s && s.ok === false).map(([k]) => k);
  if (missing.length) lines.push(`- 数えられていない列: ${missing.join('・')}`);
  lines.push('');
  lines.push('_PC の週1タスク kimito-revenue-weekly が自動で書いています。返事は要りません。_');
  return lines.join('\n');
}

function gh(args, input) {
  return execFileSync('gh', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] });
}

function findOrCreateIssue(repo) {
  const found = JSON.parse(gh(['api', `repos/${repo}/issues?state=open&labels=${ISSUE_LABEL}&per_page=10`]));
  const hit = found.find((i) => i.title === ISSUE_TITLE && !i.pull_request);
  if (hit) return hit.number;
  const body = 'Windows の週1タスク kimito-revenue-weekly(web-ios-android/scripts/revenue/run-weekly.cmd)が、毎週の売上の成績表をこの Issue にコメントします。閉じないでください（閉じると次の週に作り直します）。';
  const created = JSON.parse(gh(['api', `repos/${repo}/issues`, '--input', '-'], JSON.stringify({ title: ISSUE_TITLE, body, labels: [ISSUE_LABEL] })));
  return created.number;
}

function main() {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes('--dry-run');
  const i = argv.indexOf('--snapshot');
  const path = i >= 0 ? resolve(argv[i + 1]) : join(HERE, '..', '..', '.revenue-snapshot.json');
  if (!existsSync(path)) {
    console.error(`成績表がありません: ${path}`);
    process.exit(2);
  }
  let snap;
  try {
    snap = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    console.error(`成績表が読めません: ${e.message}`);
    process.exit(2);
  }
  const text = buildWeeklySummary(snap);
  if (dryRun) {
    console.log(text);
    return;
  }
  const repo = process.env.REVENUE_REPORT_REPO || 'kimito-link/ai-hub';
  try {
    const n = findOrCreateIssue(repo);
    gh(['api', `repos/${repo}/issues/${n}/comments`, '--input', '-'], JSON.stringify({ body: text }));
    console.log(`届けた: ${repo}#${n}`);
  } catch (e) {
    console.error(`届けられませんでした(${repo}): ${String(e.stderr || e.message).slice(0, 300)}`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
