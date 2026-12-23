import { describe, expect, it } from 'vitest';
import { detectDeploy, judgeDeployGuard, judgeRequired, judgeTestsRun } from './rollout-status.mjs';

describe('rollout-status: 公開の道', () => {
  it('wrangler pages deploy は Cloudflare Pages', () => {
    expect(detectDeploy({ files: [], workflowsText: 'run: npx wrangler pages deploy site', pkg: {} })).toEqual(['Cloudflare Pages']);
  });
  it('wrangler.toml だけなら Workers、Vercel の本番デプロイ記録があれば Vercel も', () => {
    expect(detectDeploy({ files: ['wrangler.toml'], workflowsText: '', pkg: {}, hasProdDeployments: true })).toEqual(['Cloudflare Workers', 'Vercel']);
  });
  it('道が無ければ空', () => {
    expect(detectDeploy({ files: ['README.md'], workflowsText: '', pkg: {} })).toEqual([]);
  });
});

describe('rollout-status: 段2 公開の守り', () => {
  it('Pages で compare-production が無ければ赤、あれば緑', () => {
    expect(judgeDeployGuard({ ways: ['Cloudflare Pages'], workflowsText: '', pkg: {} }).status).toBe('fail');
    expect(judgeDeployGuard({ ways: ['Cloudflare Pages'], workflowsText: '', pkg: { scripts: { deploy: 'node templates/deploy-guard/compare-production.mjs --dir site' } } }).status).toBe('pass');
  });
  it('Vercel は SMOKE_URL が空なら赤、入っていれば緑', () => {
    expect(judgeDeployGuard({ ways: ['Vercel'], workflowsText: '', pkg: {}, noRegressionText: "env:\n  SMOKE_URL: ''" }).status).toBe('fail');
    expect(judgeDeployGuard({ ways: ['Vercel'], workflowsText: '', pkg: {}, noRegressionText: "env:\n  SMOKE_URL: 'https://a.example'", smokeCount: 1 }).status).toBe('pass');
  });
  it('SMOKE_URL があっても features.json の smoke が0件なら赤（本番を1ページも開いていない）', () => {
    expect(judgeDeployGuard({ ways: ['Vercel'], workflowsText: '', pkg: {}, noRegressionText: "env:\n  SMOKE_URL: 'https://a.example'", smokeCount: 0 }).status).toBe('fail');
  });
  it('道が無ければ対象外', () => {
    expect(judgeDeployGuard({ ways: [], workflowsText: '', pkg: {} }).status).toBe('skip');
  });
});

describe('rollout-status: 段4 必須チェック', () => {
  it('protection の contexts に no-regression があれば緑', () => {
    expect(judgeRequired({ protection: { contexts: ['no-regression', 'test'] }, rules: [] }).status).toBe('pass');
  });
  it('ruleset の必須チェックでも緑', () => {
    expect(judgeRequired({ protection: { error: 'Branch not protected' }, rules: [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'no-regression' }] } }] }).status).toBe('pass');
  });
  it('非公開で有料プランが要るなら blocked', () => {
    expect(judgeRequired({ protection: { error: 'Upgrade to GitHub Pro or make this repository public to enable this feature.' }, rules: [] }).status).toBe('blocked');
  });
  it('保護設定を読めない（権限不足）は測れない扱い', () => {
    expect(judgeRequired({ protection: { error: 'gh: Resource not accessible by integration (HTTP 403)' }, rules: [] }).status).toBe('unmeasured');
  });
  it('必須チェックが無くても、60日で PR が2本未満の休眠リポは対象外（動き出したら赤に戻る）', () => {
    expect(judgeRequired({ protection: { error: 'Branch not protected' }, rules: [], recentPrs: 1 }).status).toBe('skip');
    expect(judgeRequired({ protection: { error: 'Branch not protected' }, rules: [], recentPrs: 2 }).status).toBe('fail');
    expect(judgeRequired({ protection: { contexts: ['no-regression'] }, rules: [], recentPrs: 0 }).status).toBe('pass');
  });
  it('判定の順番: 読めない・有料プラン・ほかの必須がある休眠リポは休眠にしない', () => {
    expect(judgeRequired({ protection: { error: 'gh: Resource not accessible by integration (HTTP 403)' }, rules: [], recentPrs: 0 }).status).toBe('unmeasured');
    expect(judgeRequired({ protection: { error: 'Upgrade to GitHub Pro or make this repository public to enable this feature.' }, rules: [], recentPrs: 0 }).status).toBe('blocked');
    const other = judgeRequired({ protection: { contexts: ['build'] }, rules: [], recentPrs: 0 });
    expect(other.status).toBe('fail');
    expect(other.note).toContain('build');
  });
  it('知らないエラー（5xx など）は休眠にも「無い」にもしない', () => {
    expect(judgeRequired({ protection: { error: 'gh: Server Error (HTTP 502)' }, rules: [], recentPrs: 1 }).status).toBe('unmeasured');
  });
  it('保護はあるが必須チェックが無い（Required status checks not enabled）は「必須が無い」扱い', () => {
    expect(judgeRequired({ protection: { error: 'gh: Required status checks not enabled (HTTP 404)' }, rules: [], recentPrs: 2 }).status).toBe('fail');
    expect(judgeRequired({ protection: { error: 'gh: Required status checks not enabled (HTTP 404)' }, rules: [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'no-regression' }] } }] }).status).toBe('pass');
  });
  it('保護なし以外の 404・ruleset を読めない・保護を読めず ruleset にほかの必須だけ、は測れない扱い', () => {
    expect(judgeRequired({ protection: { error: 'gh: Not Found (HTTP 404)' }, rules: [], recentPrs: 1 }).status).toBe('unmeasured');
    expect(judgeRequired({ protection: { error: 'gh: Branch not found (HTTP 404)' }, rules: [], recentPrs: 5 }).status).toBe('unmeasured');
    expect(judgeRequired({ protection: { error: 'Branch not protected' }, rules: { error: 'gh: Server Error (HTTP 502)' }, recentPrs: 1 }).status).toBe('unmeasured');
    expect(judgeRequired({ protection: { error: 'Branch not protected' }, rules: { error: 'Upgrade to GitHub Pro or make this repository public to enable this feature.' }, recentPrs: 1 }).status).toBe('skip');
    const rulesOnly = [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'build' }] } }];
    expect(judgeRequired({ protection: { error: 'gh: Server Error (HTTP 502)' }, rules: rulesOnly }).status).toBe('unmeasured');
    expect(judgeRequired({ protection: { error: 'gh: Resource not accessible by integration (HTTP 403)' }, rules: rulesOnly }).status).toBe('unmeasured');
  });
  it('PR 一覧を読めない（null）・数でない値は休眠にせず、読めなかったと書く', () => {
    const r = judgeRequired({ protection: { error: 'Branch not protected' }, rules: [], recentPrs: null });
    expect(r.status).toBe('fail');
    expect(r.note).toContain('PR 一覧を読めず');
    expect(judgeRequired({ protection: { error: 'Branch not protected' }, rules: [], recentPrs: Infinity }).status).toBe('fail');
  });
  it('ほかの必須だけ・何も無いは赤', () => {
    expect(judgeRequired({ protection: { contexts: ['build'] }, rules: [] }).status).toBe('fail');
  });
});

describe('rollout-status: 段3 テスト必走', () => {
  const base = { files: ['a.test.mjs'], pkg: { scripts: { test: 'vitest run' } }, config: null, configName: null, unreadableConfig: null, verifyAllSrc: '' };
  it('vitest は check-tests-are-run と同じ判定（CI で走らなければ赤）', () => {
    expect(judgeTestsRun({ ...base, workflowsText: 'run: npm test' }).status).toBe('pass');
    expect(judgeTestsRun({ ...base, workflowsText: 'run: npm run build' }).status).toBe('fail');
  });
  it('設定が .ts で読めなくても、CI が vitest を走らせているかで判定する', () => {
    expect(judgeTestsRun({ ...base, unreadableConfig: 'vitest.config.ts', workflowsText: 'run: npx vitest run' }).status).toBe('pass');
    expect(judgeTestsRun({ ...base, unreadableConfig: 'vitest.config.ts', workflowsText: 'run: npm run build' }).status).toBe('fail');
  });
  it('jest の npm test が CI で呼ばれなければ赤', () => {
    expect(judgeTestsRun({ ...base, pkg: { scripts: { test: 'jest' } }, workflowsText: 'run: npm run build' }).status).toBe('fail');
    expect(judgeTestsRun({ ...base, pkg: { scripts: { test: 'jest' } }, workflowsText: 'run: npm test' }).status).toBe('pass');
  });
  it('Python のテストは pytest / unittest を CI が呼べば緑', () => {
    expect(judgeTestsRun({ ...base, files: ['tests/test_a.py'], pkg: {}, workflowsText: 'run: python -m pytest' }).status).toBe('pass');
    expect(judgeTestsRun({ ...base, files: ['tests/test_a.py'], pkg: {}, workflowsText: '' }).status).toBe('fail');
  });
  it('npm 既定の test やテスト無しは対象外', () => {
    expect(judgeTestsRun({ ...base, files: [], pkg: { scripts: { test: 'echo "Error: no test specified" && exit 1' } }, workflowsText: '' }).status).toBe('skip');
    expect(judgeTestsRun({ ...base, files: [], pkg: {}, workflowsText: '' }).status).toBe('skip');
  });
});
