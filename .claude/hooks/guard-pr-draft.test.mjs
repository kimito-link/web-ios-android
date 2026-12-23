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
  it('関係ないコマンドは止めない', () => {
    expect(B('git push -u origin claude/a')).toBeNull();
    expect(decide('Read', { file_path: 'a' })).toBeNull();
  });
});
