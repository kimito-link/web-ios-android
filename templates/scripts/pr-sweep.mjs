#!/usr/bin/env node
// @ts-check
/**
 * pr-sweep.mjs — 組織で開いたままの PR を全部読み、「入れる／確かめてから入れる／直す／古くなった／りんくの一言待ち（＋待つ）」の
 * 表にする（Issue #355・決まり: docs/ai-rules/20_PR_SWEEP.md）。分け方の正本は lib/pr-sweep-core.mjs。
 *
 * ■ ★この道具はマージも閉じるもしない。表を出すだけ。
 *   マージ・確かめ・閉じるのは、対象リポを付けたスレッドの Claude（Opus 5.5）が表を見て行う。
 *
 * ■ 使い方
 *   node templates/scripts/pr-sweep.mjs                         # kimito-link の開いた PR を分けて表を出す
 *   node templates/scripts/pr-sweep.mjs --owner <org> --json out.json --md out.md
 *   node templates/scripts/pr-sweep.mjs --prev-file last.md     # 前の回の出力から「30日超」の本数を読み、増えたら赤
 *   node templates/scripts/pr-sweep.mjs --no-compare            # 「main にもう入っているか」の比べ（PR ごとに1回の API）を省く
 *
 * ■ 終了コード: 0=問題なし / 1=理由なしの「確認待ち」がある・30日超の本数が前の回より増えた / 2=読めなかった（緑ではない）
 *
 * ■ ★見えるのはトークンが読めるリポだけ。Actions の github.token では公開リポしか出ない（出力の「見えたリポ」で分かる）。
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import process from "node:process";
import { DEFAULT_AI_ACCOUNTS, summarize, exitCodeOf, formatMarkdown, parsePrevOldCount } from "./lib/pr-sweep-core.mjs";

const EXIT_INCONCLUSIVE = 2;

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}

/** @returns {Promise<string>} */
function gh(args) {
  return new Promise((resolve, reject) => {
    execFile("gh", args, { maxBuffer: 50 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stderr }));
      else resolve(stdout);
    });
  });
}

const QUERY = `
query($q: String!, $after: String) {
  search(query: $q, type: ISSUE, first: 25, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        number title url isDraft body createdAt updatedAt mergeable mergeStateStatus baseRefName headRefName
        isCrossRepository
        repository { nameWithOwner isArchived }
        author { login __typename }
        labels(first: 20) { nodes { name } }
        files(first: 100) { nodes { path } }
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      }
    }
  }
}`;

async function fetchOpenPrs(owner) {
  const prs = [];
  let after = null;
  for (let page = 0; page < 60; page++) {
    const args = ["api", "graphql", "-f", `query=${QUERY}`, "-f", `q=org:${owner} is:pr is:open archived:false`];
    if (after) args.push("-f", `after=${after}`);
    const res = JSON.parse(await gh(args));
    const s = res?.data?.search;
    if (!s) throw new Error(`検索の応答が読めない: ${JSON.stringify(res).slice(0, 300)}`);
    for (const n of s.nodes) {
      if (!n || !n.number) continue;
      prs.push({
        repo: n.repository.nameWithOwner,
        number: n.number,
        title: n.title,
        url: n.url,
        isDraft: n.isDraft,
        body: n.body || "",
        createdAt: n.createdAt,
        updatedAt: n.updatedAt,
        author: n.author?.login || "",
        authorType: n.author?.__typename === "Bot" ? "Bot" : "User",
        headRefName: n.headRefName,
        baseRefName: n.baseRefName,
        isCrossRepository: n.isCrossRepository,
        mergeable: n.mergeable,
        mergeStateStatus: n.mergeStateStatus ?? null,
        checks: n.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? null,
        labels: (n.labels?.nodes || []).map((l) => l.name),
        files: (n.files?.nodes || []).map((f) => f.path),
        archived: n.repository.isArchived,
        aheadBy: null,
      });
    }
    if (!s.pageInfo.hasNextPage) break;
    after = s.pageInfo.endCursor;
  }
  return prs;
}

/** PR の commit のうち main（base）に無いものの数。同じリポの PR だけ。測れなければ null のまま。 */
async function fillAheadBy(prs, concurrency = 8) {
  const targets = prs.filter((p) => !p.isCrossRepository);
  let i = 0;
  async function worker() {
    while (i < targets.length) {
      const pr = targets[i++];
      try {
        const base = encodeURIComponent(pr.baseRefName);
        const head = encodeURIComponent(pr.headRefName);
        const out = await gh(["api", `repos/${pr.repo}/compare/${base}...${head}`, "--jq", ".ahead_by"]);
        const n = Number(out.trim());
        if (Number.isFinite(n)) pr.aheadBy = n;
      } catch {
        // 消えたブランチ・権限なし: 測れないので null のまま（古さは60日の目安で拾う）
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * GitHub は「main と衝突するか」を聞かれてから計算する（最初の応答は UNKNOWN が多い。2026-12-05 実測 90本中42本）。
 * 少し待って UNKNOWN の PR だけ読み直す。それでも UNKNOWN なら「待つ」に残す。
 */
async function refreshUnknownMergeable(prs, tries = 3) {
  for (let t = 0; t < tries; t++) {
    const unknown = prs.filter((p) => p.mergeable === "UNKNOWN");
    if (!unknown.length) return;
    await sleep(5000);
    for (const pr of unknown) {
      const [owner, name] = pr.repo.split("/");
      try {
        const out = await gh([
          "api", "graphql",
          "-f", "query=query($o:String!,$n:String!,$num:Int!){repository(owner:$o,name:$n){pullRequest(number:$num){mergeable}}}",
          "-f", `o=${owner}`, "-f", `n=${name}`, "-F", `num=${pr.number}`,
          "--jq", ".data.repository.pullRequest.mergeable",
        ]);
        if (out.trim()) pr.mergeable = out.trim();
      } catch {
        // 読めなければ UNKNOWN のまま（待つ）
      }
    }
  }
}

async function main() {
  const owner = arg("--owner", process.env.PR_SWEEP_OWNER || "kimito-link");
  const jsonOut = arg("--json");
  const mdOut = arg("--md");
  const prevFile = arg("--prev-file");
  let prevOldCount = arg("--prev") != null ? Number(arg("--prev")) : null;
  if (prevOldCount === null && prevFile && fs.existsSync(prevFile)) {
    prevOldCount = parsePrevOldCount(fs.readFileSync(prevFile, "utf8"));
  }

  let prs;
  try {
    prs = await fetchOpenPrs(owner);
    await refreshUnknownMergeable(prs);
    if (!process.argv.includes("--no-compare")) await fillAheadBy(prs);
  } catch (err) {
    console.error(`❓ pr-sweep: GitHub から開いた PR を読めなかった（緑ではない）: ${err?.stderr || err?.message || err}`);
    console.error("   直し方: gh auth status で認証を確かめる。組織の非公開リポも見るなら、読み取り権限のあるトークンを GH_TOKEN に入れる。");
    process.exit(EXIT_INCONCLUSIVE);
  }

  const envAccounts = (process.env.PR_SWEEP_AI_ACCOUNTS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const summary = summarize(prs, { prevOldCount, aiAccounts: [...DEFAULT_AI_ACCOUNTS, ...envAccounts] });
  const repos = new Set(prs.map((p) => p.repo));
  const md = formatMarkdown(summary) + `\n\n<sub>見えたリポ ${repos.size}件（トークンが読めるリポだけ）・${new Date().toISOString()}</sub>\n`;
  console.log(md);
  if (mdOut) fs.writeFileSync(mdOut, md);
  if (jsonOut) {
    const plain = {
      owner,
      measuredAt: new Date().toISOString(),
      total: summary.total,
      drafts: summary.drafts,
      oldCount: summary.oldCount,
      prevOldCount: summary.prevOldCount,
      oldIncreased: summary.oldIncreased,
      buckets: Object.fromEntries(
        Object.entries(summary.byBucket).map(([k, rows]) => [k, rows.map((r) => ({ repo: r.pr.repo, number: r.pr.number, url: r.pr.url, isDraft: r.pr.isDraft, reasons: r.reasons }))])
      ),
      violations: summary.violations.map((v) => ({ repo: v.pr.repo, number: v.pr.number, url: v.pr.url, line: v.line })),
      needGrouping: summary.needGrouping,
    };
    fs.writeFileSync(jsonOut, JSON.stringify(plain, null, 2));
  }
  process.exit(exitCodeOf(summary));
}

main().catch((err) => {
  console.error("pr-sweep: 予期しないエラー", err);
  process.exit(EXIT_INCONCLUSIVE);
});
