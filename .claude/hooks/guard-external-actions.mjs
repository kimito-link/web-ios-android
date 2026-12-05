#!/usr/bin/env node
// PreToolUse(Bash) ガード。★非ブロッキングの警告ではなく、**外向き・取り消せない操作の前で止める**。
//
// ■ なぜ要るか（2026-10-06、本人の指摘「CLAUDE.md が形だけで機能していない気がします」の実測）
//   このキットの hook は、Edit/Write 前の CLAUDE.md 既読チェック（require-claude-md-read）を除き、
//   すべて「気づきを注入するだけ」の非ブロッキング警告だった。実際にこの設計は破られた:
//   - UserPromptSubmit の「このセッションは N 日前に開始・正本が更新されている」警告（warn-long-running-session）は、
//     13 日続いたセッションで毎ターン出ていたのに、一度も CLAUDE.md を読み直す行動に繋がらなかった。
//   - そのセッションは、.agent/coord.md の write_lock（Main-Write Pause）を取らずに、3 リポの main へ
//     PR をマージした。Gate1 の diff-check が赤のままマージした（「Gate を迂回して成功扱いにしない」違反）。
//   ＝「読む」ことも「手順を踏む」ことも、**外向きの操作の直前に機械で確かめなければ守られない**。
//
// ■ 何を止めるか（Bash の中の、次のいずれか。引用符の中・heredoc の本文は除いて判定する）
//   git push / gh pr merge / gh workflow run|enable / gh secret set / gh release create|edit|delete /
//   gh api -X POST|PUT|PATCH|DELETE / vercel --prod|deploy / wrangler deploy|publish|secret put / npm publish /
//   npm|pnpm|yarn|bun run deploy…（package スクリプト経由のデプロイ。…:check・…:dry-run は除く）
//
// ■ 止める条件（すべて「事実」だけを見る。意味判断はしない）
//   1. cwd のリポの CLAUDE.md を、このセッションで**現在の内容のまま全文 Read していない**
//      （セッション開始後に更新されていても止まる＝古い指示書のまま外へ出さない）
//   2. cwd のリポに .agent/coord.md があるのに、このセッションで一度も触れていない
//      （並列セッション協調プロトコル: coord を読まずに main・共有資源を動かしてはいけない）。
//      ★2026-12-05: 求めるのは「正本を動かす操作」だけ＝既定ブランチ(main/master)への push・マージ・
//      リリース・デプロイ等。既定ブランチ以外への git push（下書き PR の作成・更新を含む）は coord なしで通す
//      （CLAUDE.md 核「確認なしでやってよいこと」表: 作業ブランチの commit・push は確認なし、coord は main を動かす前。
//      表が勝つ）。push 先が読めないとき（-C で別リポ・--all 等・ブランチ名が取れない）は従来どおり求める（fail-closed）。
//   3. gh pr merge で、対象 PR のチェックに失敗がある
//      （Gate を迂回して成功扱いにしない）。どうしても通すなら、**ユーザーがチャットで明示的に承認した後に限り**
//      コマンドへ GATE_BYPASS_APPROVED_BY_USER="<承認の中身>" を付ける。無断で付けるのは虚偽申告。
//
// ■ ★判定しないこと（過信しない）
//   - CLAUDE.md を読んだ「内容を理解して従ったか」。coord を読んだ「内容を踏まえたか」。
//   - bash -c "..." のように引用符の中に隠された操作、他のツール（MCP・Agent 経由）での外向き操作。
//   - 全文 Read は「見た」までの証拠。読んでも破る可能性は残る（だから他の hook・検査が別にある）。
//
// ■ fail-open の範囲: 入力が壊れている／transcript が読めない／リポが無い／CLAUDE.md が無い場合は止めない
//   （hook 自体の不具合でセッションを止めない）。ただし「読んだ形跡が無い」は止める側（fail-closed）。
//
// 標準入力(JSON): session_id, transcript_path, tool_name, tool_input.command, cwd

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  describeCoverageGap,
  findReadCoverage,
  findRepoRoot,
  normalizeWindowsPath,
  readStdin,
  transcriptTouchedPath,
} from './lib/transcript-reads.mjs';
import { recordOutcome } from './lib/record-outcome.mjs';

export const RISKY_PATTERNS = [
  { id: 'git push', re: /(^|[\s;&|(])git\s+(?:-C\s+\S+\s+)?push\b(?![^\n;&|]*--dry-run)/ },
  { id: 'gh pr merge', re: /(^|[\s;&|(])gh\s+pr\s+merge\b/ },
  { id: 'gh workflow run/enable', re: /(^|[\s;&|(])gh\s+workflow\s+(?:run|enable)\b/ },
  { id: 'gh secret set', re: /(^|[\s;&|(])gh\s+secret\s+set\b/ },
  { id: 'gh release', re: /(^|[\s;&|(])gh\s+release\s+(?:create|edit|delete)\b/ },
  { id: 'gh api (変更系)', re: /(^|[\s;&|(])gh\s+api\b[^\n;&|]*(?:-X|--method)[\s=]*(?:POST|PUT|PATCH|DELETE)\b/i },
  { id: 'vercel deploy', re: /(^|[\s;&|(])(?:npx\s+)?vercel\b[^\n;&|]*(?:--prod\b|\bdeploy\b)/ },
  { id: 'wrangler deploy', re: /(^|[\s;&|(])(?:npx\s+)?wrangler\s+(?:deploy|publish|secret\s+put|pages\s+deploy)\b/ },
  { id: 'npm publish', re: /(^|[\s;&|(])npm\s+publish\b/ },
  // ★2026-12-05: `npm run deploy:site` が上のどれにも当たらず門をすり抜け、worktree から本番 /hub/ を
  //   「未収集」ページで上書きした。中で wrangler を呼ぶ package スクリプトも外向き操作として扱う。
  //   npm/pnpm/yarn/bun の run・run-script と、yarn/pnpm/bun の直接呼び（`yarn deploy`）を拾う。
  //   公開せず本番と比べるだけの `deploy…:check` / `deploy…:dry-run` は外へ出さないので拾わない。
  {
    id: 'npm run deploy',
    re: /(^|[\s;&|(])(?:(?:npm|pnpm|yarn|bun)\b[^\n;&|]*?\s(?:run|run-script)|yarn|pnpm|bun)\s+deploy(?![\w:-]*:(?:check|dry-run)\b)[\w:-]*/,
  },
];

// heredoc の本文と、引用符の中身を落とす。コミットメッセージや PR 本文に「gh pr merge」と書いてあるだけで
// 止めない（誤検知を減らす）。★引用符に隠された本物の操作（bash -c "..."）は見逃す（上の「判定しないこと」）。
export function stripQuotedAndHeredocs(cmd) {
  let s = String(cmd ?? '');
  // heredoc: <<'EOF' / <<EOF / <<-EOF ... 終端行
  s = s.replace(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[^\n]*\n[\s\S]*?\n\s*\2\b/g, '<<HEREDOC');
  s = s.replace(/"(?:\\.|[^"\\])*"/g, '""');
  s = s.replace(/'[^']*'/g, "''");
  return s;
}

export function detectRisky(cmd) {
  const s = stripQuotedAndHeredocs(cmd);
  return RISKY_PATTERNS.filter((p) => p.re.test(s)).map((p) => p.id);
}

/** gh pr merge の対象 PR 番号とリポ(-R)を取り出す。取れなければ null。 */
/**
 * コマンド先頭の `cd <dir> &&` を取り出す。
 * ★gh はリポ指定が無いと**実行時のカレントディレクトリ**で PR 番号を解決するので、
 *   `cd <別リポ> && gh pr merge 79` を hook の cwd で判定すると**別リポの PR を見る**。
 */
export function parseLeadingCd(cmd) {
  const m = /^\s*cd\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s*&&/.exec(String(cmd));
  if (!m) return null;
  return m[1] || m[2] || m[3] || null;
}

/**
 * `git push` が「保護すべきブランチ」へ直接押そうとしていないか読む。
 *
 * ★なぜ要るか（2026-10-16 に実際に踏んだ）:
 *   `git push -u origin HEAD` を main 上で実行し、**PR を経ずに main が更新された**。
 *   これまで全て PR 経由だったのに、1回で作法から外れた。
 *   既存のガードは `git push` を検知していたが、**どのブランチへ押すかは見ていなかった**。
 *
 * ★リポ側のブランチ保護が本来の守りだが、実測（2026-10-16）では
 *   kimito-link 配下4リポのうち保護されているのは1リポだけだった。
 *   手元で止めるこの層にも意味がある（多層にする）。
 *
 * @returns {{ branch: string|null, explicit: boolean }}
 *   branch … 押す先のブランチ名（分からなければ null）
 *   explicit … 引数で明示していたか（HEAD や省略は false）
 */
export function parsePushTarget(cmd, currentBranch) {
  const s = stripQuotedAndHeredocs(String(cmd || ''));
  const m = /(^|[\s;&|(])git\s+(?:-C\s+\S+\s+)?push\b([^\n;&|]*)/.exec(s);
  if (!m) return { branch: null, explicit: false };

  const rest = (m[2] || '').trim();
  // フラグを落として「位置引数」だけにする（-u origin HEAD → origin HEAD）
  const args = rest
    .split(/\s+/)
    .filter(Boolean)
    .filter((a) => !a.startsWith('-'));

  // 形: git push [remote] [refspec]
  const ref = args.length >= 2 ? args[1] : null;
  if (!ref) return { branch: currentBranch || null, explicit: false };

  // HEAD / HEAD:main / local:remote
  if (/^HEAD$/i.test(ref)) return { branch: currentBranch || null, explicit: false };
  const colon = ref.split(':');
  const dst = colon.length > 1 ? colon[1] : colon[0];
  if (/^HEAD$/i.test(dst)) return { branch: currentBranch || null, explicit: false };
  return { branch: dst.replace(/^refs\/heads\//, ''), explicit: true };
}

/** 直接 push してはいけないブランチ。★リポごとに名前が違うので両方見る。 */
export const PROTECTED_BRANCHES = Object.freeze(['main', 'master']);

/**
 * コマンドの中の git push が、すべて「既定ブランチ以外」へ押すものだと読み切れるか。
 * 読み切れたら true（coord に触れていなくても通してよい）。1つでも main/master へ押す・押し先が読めないなら false。
 * ★fail-closed: 分からないものは「正本を動かすかもしれない」側に倒す。
 *   - `git -C <dir> push` で押し先を明示していない（今いるブランチが別リポのものになる）
 *   - --all / --mirror / --tags（どのブランチ・タグが動くか、この文字列だけでは決まらない）
 *   - 今いるブランチ名が取れない（detached HEAD・git が無い）
 * @param {string} cmd @param {string|null} currentBranch
 */
export function pushTargetsOnlyWorkBranches(cmd, currentBranch) {
  const s = stripQuotedAndHeredocs(String(cmd || ''));
  const re = /(^|[\s;&|(])git\s+(-C\s+\S+\s+)?push\b([^\n;&|]*)/g;
  let m;
  let found = 0;
  while ((m = re.exec(s))) {
    found++;
    const viaC = Boolean(m[2]);
    const rest = (m[3] || '').trim();
    const tokens = rest.split(/\s+/).filter(Boolean);
    if (tokens.some((t) => /^--(all|mirror|tags)$/.test(t))) return false;
    const refs = tokens.filter((t) => !t.startsWith('-')).slice(1);
    const targets = [];
    if (refs.length === 0) {
      if (viaC) return false;
      targets.push(currentBranch);
    } else {
      for (const ref of refs) {
        const r = ref.replace(/^\+/, '');
        const parts = r.split(':');
        let dst = parts.length > 1 ? parts[1] : parts[0];
        if (/^HEAD$/i.test(dst)) {
          if (viaC) return false;
          dst = currentBranch;
        }
        targets.push(dst ? dst.replace(/^refs\/heads\//, '') : null);
      }
    }
    for (const t of targets) {
      if (!t || PROTECTED_BRANCHES.includes(t) || /^refs\//.test(t)) return false;
    }
  }
  return found > 0;
}


export function parsePrMerge(cmd) {
  const s = stripQuotedAndHeredocs(cmd);
  const m = /gh\s+pr\s+merge\b([^\n;&|]*)/.exec(s);
  if (!m) return null;
  const rest = m[1];
  const num = /(?:^|\s)(\d+)(?=\s|$)/.exec(rest);
  const repo = /(?:-R|--repo)[\s=]+([\w.-]+\/[\w.-]+)/.exec(rest);
  // ★cd は引用符を剥がす前の原文から取る（stripQuotedAndHeredocs が中身を潰すため）。
  return { number: num ? num[1] : null, repo: repo ? repo[1] : null, cd: parseLeadingCd(cmd) };
}

/** チェック結果(gh pr checks --json name,bucket)から、失敗している名前を返す。 */
export function failingChecks(checks) {
  if (!Array.isArray(checks)) return [];
  return checks.filter((c) => c && (c.bucket === 'fail' || c.state === 'FAILURE')).map((c) => String(c.name || '(無名)'));
}

/**
 * そのディレクトリの git リポが GitHub のどのリポかを返す（owner/repo）。
 * ★取れなければ null。null は「分からない」であって「問題なし」ではない。
 */
function resolveRepoAt(dir) {
  try {
    const out = execFileSync('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], {
      cwd: dir || undefined,
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const name = String(out).trim();
    return /^[\w.-]+\/[\w.-]+$/.test(name) ? name : null;
  } catch {
    return null;
  }
}

function fetchChecks(pr) {
  // 検証用: 環境変数で結果を差し込める（実 gh・ネットワーク無しでテストするため）。
  if (process.env.GUARD_TEST_CHECKS_JSON) {
    try {
      return JSON.parse(process.env.GUARD_TEST_CHECKS_JSON);
    } catch {
      return null;
    }
  }
  try {
    // ★リポを必ず明示する。-R が無いと gh は**カレントディレクトリのリポ**で
    //   PR 番号を解決し、別リポの同番号の PR を見てしまう（2026-10-14 に実際に起きた:
    //   surechigai #79 をマージしようとしたら kimitolink-linktree #79(closed) の
    //   赤を報告された）。★逆向き＝別リポの緑を見て赤い PR を通す事故も起こりうる。
    const repo = pr.repo || resolveRepoAt(pr.cd);
    // ★リポが確定しないなら「測れなかった」を返す（null＝緑にしない）。
    if (pr.number && !repo) return null;
    const args = ['pr', 'checks'];
    if (pr.number) args.push(pr.number);
    if (repo) args.push('-R', repo);
    args.push('--json', 'name,bucket,state');
    const out = execFileSync('gh', args, { encoding: 'utf8', timeout: 8000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    return JSON.parse(out);
  } catch (e) {
    // gh pr checks は失敗チェックがあると exit 1 でも stdout に JSON を出す。拾えるなら拾う。
    try {
      if (e && typeof e.stdout === 'string' && e.stdout.trim().startsWith('[')) return JSON.parse(e.stdout);
    } catch {
      /* fallthrough */
    }
    return null; // 取れない＝止めない（fail-open。ネットワーク不通で全マージが止まるのを避ける）
  }
}

function deny(reason, input, category) {
  // 結末台帳へ(観測・冪等・fail-open。記録の成否は判定に影響しない)。council §7 / P3。
  if (input && category) recordOutcome(input, { hook: 'guard-external-actions', reasonCategory: category });
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    })
  );
  process.exit(0);
}

function main() {
  let input;
  try {
    input = JSON.parse(readStdin());
  } catch {
    process.exit(0);
  }
  if (!input || input.tool_name !== 'Bash') process.exit(0);
  const cmd = input.tool_input && typeof input.tool_input.command === 'string' ? input.tool_input.command : '';
  if (!cmd) process.exit(0);

  const risky = detectRisky(cmd);
  if (risky.length === 0) process.exit(0);

  const cwd = normalizeWindowsPath(input.cwd) || process.cwd();
  const repoRoot = findRepoRoot(cwd);
  if (!repoRoot) process.exit(0);

  // 0. サブエージェントからの外向き操作は、ここでは検証できないので拒否する。
  //    ★公式仕様: PreToolUse の transcript_path は**親セッションの会話ログ**を指し、サブエージェント自身の
  //    Read・coord 参照はそこに残らない。agent_id があれば呼び出し元はサブエージェント
  //    （https://code.claude.com/docs/en/hooks 「Subagent-Specific Fields」「Transcript Path Behavior」）。
  //    2026-10-07、子エージェントが CLAUDE.md を全文 Read しても「Read していません」と拒否され続けた
  //    （Read しても解けない拒否を『Read せよ』と案内していたのが誤誘導）。外向きの操作は親セッションで、
  //    差分・チェックを確かめてから実行する運用にし、理由をそのまま伝える。緩めるのではなく、理由を正しく言う。
  if (input.agent_id) {
    deny(
      `外向き・取り消せない操作（${risky.join(' / ')}）は、サブエージェントからは実行できません。\n- ` +
        'このガードは親セッションの会話ログで「CLAUDE.md を全文 Read したか」「coord.md に触れたか」を確かめますが、' +
        'サブエージェント自身の Read はそこに残らないため、Read しても通りません（試さなくてよい）。\n- ' +
        '作業は commit までで止め、push・マージ・デプロイは親セッションに引き継いでください' +
        '（親が差分とチェックを確かめてから実行します）。バイパス変数や別シェルでの迂回はしないこと。' +
        '\n（このガードは .claude/hooks/guard-external-actions.mjs）',
      input,
      'subagent'
    );
  }

  const reasons = [];
  /** @type {string[]} reasons と対になる結末カテゴリ(台帳用・先頭を主因として記録)。 */
  const categories = [];

  // 1. CLAUDE.md を現在の内容のまま全文 Read したか
  const claudeMdPath = join(repoRoot, 'CLAUDE.md');
  if (existsSync(claudeMdPath)) {
    let currentText = null;
    try {
      currentText = readFileSync(claudeMdPath, 'utf8');
    } catch {
      currentText = null;
    }
    if (currentText !== null) {
      const coverage = findReadCoverage(input.transcript_path, resolve(claudeMdPath), currentText);
      if (!coverage.complete) {
        reasons.push(
          (coverage.readAny
            ? 'CLAUDE.md の一部が、未読、または最後に Read した後に更新されています。'
            : 'このセッションで CLAUDE.md を Read していません。') +
            ` ${claudeMdPath} — ${describeCoverageGap(coverage)}`
        );
        categories.push('no-claude-md-read');
      }
    }
  }

  // git push の押し先を読むための「今いるブランチ」。2（coord）と4（保護ブランチ）で使う。
  // ★どのリポのブランチを見るかは「コマンドが cd する先」で決める。
  //   input.cwd（セッションの作業ディレクトリ）で読むと、
  //   `cd <別リポ> && git push` のとき**別リポのブランチ名**を見てしまう。
  //   2026-10-16、この実装自身がそれで誤判定した（gh pr checks の -R 問題と同じ型）。
  let cur = null;
  if (risky.includes('git push')) {
    try {
      cur = execFileSync('git', ['branch', '--show-current'], {
        cwd: parseLeadingCd(cmd) || repoRoot, encoding: 'utf8', timeout: 8000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
      }).trim() || null;
    } catch {
      cur = null; // ★読めなければ「分からない」。分からないまま通さない方へ倒す
    }
  }

  // 2. coord.md に触れたか（並列セッション協調プロトコル）。
  //    ★正本を動かす操作だけに求める: 既定ブランチ以外への git push だけのコマンドは対象外（上の説明・核の表）。
  const onlyWorkBranchPush = risky.every((id) => id === 'git push') && pushTargetsOnlyWorkBranches(cmd, cur);
  const coordPath = join(repoRoot, '.agent', 'coord.md');
  if (!onlyWorkBranchPush && existsSync(coordPath) && !transcriptTouchedPath(input.transcript_path, '.agent/coord.md')) {
    reasons.push(
      `${coordPath} にこのセッションで一度も触れていません。write_lock と他セッションの files を読み、` +
        '自分の session 行を書いてから進めてください（並列セッション協調プロトコル）。'
    );
    categories.push('no-coord');
  }

  // 3. gh pr merge: チェックに失敗が無いか（Gate を迂回して成功扱いにしない）
  if (risky.includes('gh pr merge') && !/GATE_BYPASS_APPROVED_BY_USER\s*=/.test(cmd)) {
    const pr = parsePrMerge(cmd);
    if (pr) {
      const failing = failingChecks(fetchChecks(pr));
      if (failing.length > 0) {
        reasons.push(
          `この PR のチェックに失敗があります: ${failing.join(', ')}。直してからマージしてください。` +
            'ユーザーがチャットで明示的にバイパスを承認した場合に限り、コマンドの先頭に ' +
            'GATE_BYPASS_APPROVED_BY_USER="<承認の中身>" を付けてください（無断で付けるのは虚偽申告）。'
        );
        categories.push('pr-check-red');
      }
    }
  }

  // 4. git push: 保護ブランチへ直接押していないか（★PR を経ずに main が動く事故を止める）
  if (risky.includes('git push') && !/GATE_BYPASS_APPROVED_BY_USER\s*=/.test(cmd)) {
    // 今いるブランチ（cur）は上で1回だけ読んだものを使う。
    const target = parsePushTarget(cmd, cur);
    if (target.branch && PROTECTED_BRANCHES.includes(target.branch)) {
      reasons.push(
        `★${target.branch} へ直接 push しようとしています` +
          (target.explicit ? '' : `（${cur ? `今いるのが ${cur} である` : 'ブランチ名を明示していない'}ため）`) +
          '。PR を経ずに正本が動くと、レビューも CI の必須チェックも飛ばせてしまいます。' +
          ' ブランチを切ってから push し、PR でマージしてください。' +
          ' 2026-10-16 に `git push -u origin HEAD` を main 上で実行して実際に踏みました。' +
          ' ★意図的に直接 push する場合に限り、ユーザーがチャットで承認したうえで' +
          ' GATE_BYPASS_APPROVED_BY_USER="<承認の中身>" を付けてください（無断で付けるのは虚偽申告）。'
      );
      categories.push('protected-branch');
    }
  }


  if (reasons.length === 0) process.exit(0);

  deny(
    `外向き・取り消せない操作（${risky.join(' / ')}）の前に、CLAUDE.md が求める手順が踏まれていません:\n- ` +
      reasons.join('\n- ') +
      '\n（このガードは .claude/hooks/guard-external-actions.mjs。「読んだか・触れたか・チェックが緑か」という事実だけを見ます）',
    input,
    categories[0] || 'blocked'
  );
}

// import（テスト）時は main を走らせない。
const isMain = Boolean(process.argv[1]) && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) main();
