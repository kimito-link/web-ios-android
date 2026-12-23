// guard-pr-draft の判定の試験（下書きでない PR の作成を止め、下書き・ほかの PR 操作・理由つきは通す）。
import { describe, it, expect } from 'vitest';
import { decide } from './guard-pr-draft.mjs';

const B = (command) => decide('Bash', { command });

describe('guard-pr-draft', () => {
  it('gh api で draft なしの PR 作成は止める', () => {
    expect(B('gh api repos/kimito-link/x/pulls -f title=t -f head=claude/a -f base=main -f body=b')).toMatch(/下書き/);
  });
  it('gh api で draft=true の PR 作成は通す', () => {
    expect(B('gh api repos/kimito-link/x/pulls -f title=t -f head=claude/a -f base=main -F draft=true')).toBeNull();
  });
  it('gh pr create は --draft が無ければ止め、あれば通す', () => {
    expect(B('gh pr create --title t --body b')).toMatch(/下書き/);
    expect(B('gh pr create --draft --title t')).toBeNull();
  });
  it('PR の一覧・更新・準備完了・コメントは止めない', () => {
    expect(B('gh api repos/kimito-link/x/pulls?state=open')).toBeNull();
    expect(B('gh api -X PATCH repos/kimito-link/x/pulls/12 -f body=b')).toBeNull();
    expect(B('gh api -X POST repos/kimito-link/x/pulls/12/ccr/ready_for_review')).toBeNull();
    expect(B('gh api repos/kimito-link/x/pulls/12/requested_reviewers -f "reviewers[]=kimito-link"')).toBeNull();
    expect(B('gh api repos/kimito-link/x/issues/3/comments -f body=b')).toBeNull();
  });
  it('理由つき NOT_DRAFT_REASON は通す・理由が短すぎれば止める', () => {
    expect(B('NOT_DRAFT_REASON="本番が止まっていて今すぐ検査を回す" gh api repos/o/r/pulls -f title=t -f head=h -f base=main')).toBeNull();
    expect(B('NOT_DRAFT_REASON=x gh api repos/o/r/pulls -f title=t -f head=h -f base=main')).toMatch(/下書き/);
  });
  it('GitHub MCP の PR 作成も draft が無ければ止める', () => {
    expect(decide('mcp__github__create_pull_request', { title: 't', draft: false })).toMatch(/下書き/);
    expect(decide('mcp__github__create_pull_request', { title: 't', draft: true })).toBeNull();
  });
  it('引用・heredoc の中に書いただけの「gh pr create」では止めない', () => {
    expect(B('git commit -m "gh pr create を止める hook"')).toBeNull();
    expect(B("cat <<'EOF' > a.md\ngh pr create --title t\nEOF")).toBeNull();
    expect(B('gh api repos/o/r/issues/3/comments -f body="gh api repos/o/r/pulls -f title=t"')).toBeNull();
  });
  it('書き方を変えた作成も拾う（gh --repo・gh.cmd・行の継ぎ・くっつけ書き・引用した道）', () => {
    expect(B('gh --repo o/r pr create --title t')).toMatch(/下書き/);
    expect(B('gh.cmd pr create --title t')).toMatch(/下書き/);
    expect(B('gh api repos/o/r/pulls \\\n  -f title=t -f head=h')).toMatch(/下書き/);
    expect(B('gh api "repos/o/r/pulls" -ftitle=t -fhead=h')).toMatch(/下書き/);
    expect(B('gh api repos/o/r/pulls --field=title=t --method=POST')).toMatch(/下書き/);
  });
  it('書き方を変えた下書き指定も通す', () => {
    expect(B('gh pr create --draft=true --title t')).toBeNull();
    expect(B('gh api repos/o/r/pulls -f title=t -F "draft=true"')).toBeNull();
    expect(B('gh api repos/o/r/pulls --field=title=t --field=draft=true')).toBeNull();
    expect(B('gh api repos/o/r/pulls -ftitle=t -Fdraft=true')).toBeNull();
    expect(B('gh api --method=GET repos/o/r/pulls -f state=open')).toBeNull();
  });
  it('NOT_DRAFT_REASON は区切りの頭の環境変数だけ（本文の中では通さない）', () => {
    expect(B('gh api repos/o/r/pulls -f title=t -f body="NOT_DRAFT_REASON=急ぎです"')).toMatch(/下書き/);
    expect(B('cd x && NOT_DRAFT_REASON="本番が止まっている" gh pr create --title t')).toBeNull();
  });
  it('落ちた検査の回し直しは止め、理由つきだけ通す', () => {
    expect(B('gh run rerun 123 --failed')).toMatch(/回し直/);
    expect(B('gh api -X POST repos/o/r/actions/runs/123/rerun-failed-jobs')).toMatch(/回し直/);
    expect(B('gh api -X POST repos/o/r/actions/jobs/9/rerun')).toMatch(/回し直/);
    expect(B('RERUN_REASON="GitHub の runner が落ちた" gh run rerun 123')).toBeNull();
    expect(B('gh run list')).toBeNull();
  });
  it('別の命令にある --draft・-X GET では作成を通さない', () => {
    expect(B('echo --draft && gh pr create --title t')).toMatch(/下書き/);
    expect(B('gh api -X GET repos/o/r/pulls && gh api repos/o/r/pulls -f title=t -f head=h')).toMatch(/下書き/);
    expect(B('gh pr create --title t --body "use --draft next time"')).toMatch(/下書き/);
  });
  it('関係ないコマンドは止めない', () => {
    expect(B('git push -u origin claude/a')).toBeNull();
    expect(decide('Read', { file_path: 'a' })).toBeNull();
  });
});
