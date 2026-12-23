import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'pc-disk-low-'));
process.env.NOTICE_ONCE_DIR = join(dir, 'once');
const { diskLowNotice, run } = await import('./inject-pc-disk-low.mjs');
const NOW = Date.parse('2026-12-24T03:00:00Z');
const status = (over = {}) => ({
  at: '2026-12-24T02:00:00Z',
  lowBelowGB: 30,
  keptTop: [{ path: 'C:\\Users\\info\\github\\_scratch\\big', gb: 4.2, reason: 'git: uncommitted changes' }],
  profilesKeptTop: [{ path: 'C:\\Users\\info\\AppData\\Local\\Temp\\claude\\p\\s\\scratchpad\\prof', gb: 12.5, reason: 'in use (1 process)' }],
  ...over,
});

describe('inject-pc-disk-low（#522）', () => {
  it('空きが足りていれば何も出さない', () => {
    expect(diskLowNotice(45, status(), NOW)).toBeNull();
    expect(diskLowNotice(null, status(), NOW)).toBeNull();
  });
  it('30GB 未満なら空きと、掃除の後も残る大きなものを大きい順に出す', () => {
    const t = diskLowNotice(8.3, status(), NOW);
    expect(t).toContain('8.3GB');
    expect(t.indexOf('prof')).toBeLessThan(t.indexOf('big'));
    expect(t).toContain('D:\\ai-scratch');
    expect(t).toContain('確認が要る理由: 消す');
  });
  it('掃除の結果が古ければ、残りの一覧は出さず試運転を促す', () => {
    const t = diskLowNotice(8.3, status({ at: '2026-12-20T00:00:00Z' }), NOW);
    expect(t).not.toContain('prof');
    expect(t).toContain('試運転');
  });
  it('結果のファイルが無くても空きが少なければ知らせる', () => {
    expect(diskLowNotice(2, null, NOW)).toContain('2GB');
  });
  it('同じセッション・同じ5GB の段では1回だけ、段が下がればもう一度', () => {
    const f = join(dir, 'status.json');
    writeFileSync(f, JSON.stringify(status({ at: new Date().toISOString() })));
    const env = { PC_DISK_STATUS_FILE: f, PC_DISK_FREE_GB: '12' };
    expect(run({ session_id: 's1' }, env)).toContain('12GB');
    expect(run({ session_id: 's1' }, { ...env, PC_DISK_FREE_GB: '11' })).toBeNull();
    expect(run({ session_id: 's1' }, { ...env, PC_DISK_FREE_GB: '4' })).toContain('4GB');
  });
  it('hook として走らせると additionalContext で渡し、常に exit 0', () => {
    const hook = fileURLToPath(new URL('./inject-pc-disk-low.mjs', import.meta.url));
    const out = execFileSync('node', [hook], {
      input: JSON.stringify({ session_id: 'proc-1' }),
      env: { ...process.env, PC_DISK_FREE_GB: '3', PC_DISK_STATUS_FILE: join(dir, 'none.json') },
    }).toString();
    expect(JSON.parse(out).hookSpecificOutput.additionalContext).toContain('3GB');
    const quiet = execFileSync('node', [hook], { input: '{}', env: { ...process.env, PC_DISK_FREE_GB: '99' } }).toString();
    expect(quiet).toBe('');
  });
});
