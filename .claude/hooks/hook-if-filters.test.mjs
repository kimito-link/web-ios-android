// hook の `if`（関係あるコマンドのときだけ node を起動する条件）が、hook が実際に反応するコマンドを取りこぼしていないかの検査。
//
// なぜ要るか（2026-12-05）: Bash を1回使うたびに hook の数だけ node が起動し、会社PCで8セッション同時に動かすと
// CPU 約90% の一因になっていた。そこで「git push のときだけ」等の hook に `if` を付けて、関係ないコマンドでは起動しないようにした。
// ただし `if` を狭くしすぎると、止めるべき操作で hook が起動しない（=守りが消える）。hook の判定を変えたら、ここが赤になる。
//
// `if` の照合は Claude Code の権限ルールの書き方（`*` は任意の文字列）。ここでは「コマンド全体に `*` 付きの形が当たるか」で近似する
// （Claude Code は && ; | で分けた各部分にも当てるが、キーワードを含む部分は必ずあるので、含むかどうかの判定は同じ）。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectRisky } from './guard-external-actions.mjs';
import { classify } from './guard-unrequested-removal.mjs';
import { decide as decideScratch } from './guard-scratch-clone.mjs';
import { decide as decideAgentDesktop } from './guard-agent-desktop.mjs';
import { decide as decidePrDraft } from './guard-pr-draft.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const settings = JSON.parse(readFileSync(join(HERE, '..', 'settings.json'), 'utf8'));

/** settings.json から hook 名 → [{tool, re}]（if の一覧）。if の無い行がある hook は null（いつも走る）。
 * tool を渡すと、matcher がその道具に当たるグループだけを見る（同じ hook を Write 用に if なしで配線していても、Bash の if を測れるように）。 */
function ifRulesFor(hookName, tool) {
  const rules = [];
  let always = false;
  for (const groups of Object.values(settings.hooks)) {
    for (const g of groups) {
      if (tool && !(g.matcher && new RegExp(`^(${g.matcher})$`).test(tool))) continue;
      for (const h of g.hooks) {
        if (!h.command.includes(`/hooks/${hookName}`)) continue;
        if (!h.if) {
          always = true;
          continue;
        }
        const m = /^(\w+)\((.*)\)$/.exec(h.if);
        expect(m, `${hookName} の if の形: ${h.if}`).toBeTruthy();
        const re = new RegExp('^' + m[2].split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[\\s\\S]*') + '$');
        rules.push({ tool: m[1], re });
      }
    }
  }
  return always ? null : rules;
}

function runs(hookName, tool, command) {
  const rules = ifRulesFor(hookName, tool);
  if (rules === null) return true;
  return rules.some((r) => r.tool === tool && r.re.test(command));
}

// hook が反応しうるコマンドの見本（よくある形・前置き・つなぎ・Windows の書き方）
const CORPUS = [
  'git push', 'git push origin main', 'git push -u origin claude/x', 'git -C ../repo push origin main', 'cd "C:\\x" && git push',
  'timeout 60 git push origin HEAD', 'npm test; git push', 'git commit -m "x"', 'git -C repo commit -am x', 'GIT_X=1 git commit -m y',
  'gh pr merge 12 --squash', 'gh pr create --draft --title t', 'gh pr ready 3', 'gh workflow run ci.yml', 'gh workflow enable x',
  'gh secret set KEY', 'gh release create v1', 'gh api -X POST repos/a/b/pulls', 'gh api --method PATCH repos/a/b', 'gh api --method=DELETE x',
  'npx vercel --prod', 'vercel deploy', 'npx wrangler deploy', 'wrangler pages deploy dist', 'wrangler secret put K', 'npm publish',
  'git clone https://github.com/a/b /tmp/b', 'git -C repo worktree add /tmp/w', 'git worktree add ../_worktrees/x/y',
  'agent-desktop --force click', 'npx agent-desktop@1.2 snapshot', 'agent-desktop clipboard-get',
  'echo hi', 'ls -la', 'npm test', 'cat README.md',
];

describe('hook の if が、hook の反応するコマンドを取りこぼさない', () => {
  it('guard-external-actions（外向きの操作）', () => {
    for (const c of CORPUS) if (detectRisky(c).length) expect(runs('guard-external-actions.mjs', 'Bash', c), c).toBe(true);
  });
  it('guard-unrequested-removal（commit・push・PR 作成）', () => {
    for (const c of CORPUS) if (classify(c)) expect(runs('guard-unrequested-removal.mjs', 'Bash', c), c).toBe(true);
  });
  it('git commit の見本がある（commit で起動する hook の見本）', () => {
    expect(CORPUS.some((c) => /\bgit\s+commit\b/.test(c))).toBe(true);
  });
  it('guard-scratch-clone（clone・worktree add。Bash と PowerShell）', () => {
    for (const c of CORPUS) {
      for (const tool of ['Bash', 'PowerShell']) {
        if (decideScratch(tool, { command: c })) expect(runs('guard-scratch-clone.mjs', tool, c), `${tool}: ${c}`).toBe(true);
      }
    }
  });
  it('guard-pr-draft（下書きでない PR の作成。Bash と PowerShell）', () => {
    const cmds = ['gh api repos/o/r/pulls -f title=t -f head=h -f base=main', 'gh pr create --title t', 'gh.exe api "repos/o/r/pulls" -f title=t', 'gh run rerun 12 --failed', 'gh api -X POST repos/o/r/actions/runs/12/rerun-failed-jobs'];
    for (const c of cmds) {
      expect(decidePrDraft('Bash', { command: c }), c).toBeTruthy();
      for (const tool of ['Bash', 'PowerShell']) expect(runs('guard-pr-draft.mjs', tool, c), `${tool}: ${c}`).toBe(true);
    }
  });
  it('guard-agent-desktop', () => {
    for (const c of CORPUS) if (decideAgentDesktop('Bash', { command: c })) expect(runs('guard-agent-desktop.mjs', 'Bash', c), c).toBe(true);
  });
  it('guard-github-root（github 直下への書き出し。止める見本は guard-github-root.test.mjs と同じ）', () => {
    for (const c of [
      'python media.py > ../_audio-affiliate/log.txt',
      'node council.mjs --out ../_council-outputs/x.md',
      'mkdir ../_tmp_check',
      'mkdir _row-contract-2026-11-15',
      'npm run build > _scratch_build.log 2>&1',
      'cp a.zip _dl.zip',
      'mv x _y',
      'tee _z.log',
      'curl -o _dl.zip https://example.com/a.zip',
    ]) {
      expect(runs('guard-github-root.mjs', 'Bash', c), c).toBe(true);
    }
    expect(runs('guard-github-root.mjs', 'PowerShell', 'New-Item -ItemType Directory -Path _new-out')).toBe(true);
    for (const c of ['echo hi', 'ls -la', 'npm test', 'cat README.md']) expect(runs('guard-github-root.mjs', 'Bash', c), c).toBe(false);
  });
  it('見本の中に、実際に各 hook が反応するものがある（見本が古くなって素通りの検査にならない）', () => {
    expect(CORPUS.filter((c) => detectRisky(c).length).length).toBeGreaterThan(10);
    expect(CORPUS.filter((c) => classify(c)).length).toBeGreaterThan(5);
    expect(CORPUS.filter((c) => decideScratch('Bash', { command: c })).length).toBeGreaterThan(0);
    expect(CORPUS.filter((c) => decideAgentDesktop('Bash', { command: c })).length).toBeGreaterThan(0);
  });
  it('関係ないコマンド（echo・ls・npm test）では、これらの hook は起動しない（軽くした効果が消えていない）', () => {
    for (const c of ['echo hi', 'ls -la', 'npm test', 'cat README.md']) {
      for (const h of ['guard-external-actions.mjs', 'guard-unrequested-removal.mjs', 'guard-scratch-clone.mjs', 'guard-agent-desktop.mjs']) {
        expect(runs(h, 'Bash', c), `${h}: ${c}`).toBe(false);
      }
    }
  });
});
