// hooks-relay のテスト。一時ディレクトリを HOME・~/.claude に見立てる（本物の ~/.claude には触らない）。
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isValidHookName, candidateRoots, findHook, gitTop, matcherHits, projectWiredHook, canRunInProcess, delegateTarget, mirrorRoot, refreshMirrorIfDue, MIRROR_STAMP } from './web-ios-android-relay.mjs';
import { verifyInstalled, ensureMainMirror, findBrokenHooks, projectHookEntries, applyHooks, applyEnv, ENV_DEFAULTS, SUPERSEDED_ENV, compactHeadroom, MIN_COMPACT_HEADROOM, applyModel, MODEL_DEFAULT, install, repoSkillNames, REPO_ROOT, relayCommand } from './install.mjs';
import { loadRules } from '../auto-mode/install.mjs';
import { readdirSync } from 'node:fs';

const RELAY = fileURLToPath(new URL('./web-ios-android-relay.mjs', import.meta.url));

let tmp;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'hooks-relay-'));
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

/** 偽の web-ios-android checkout を作る。hook は stdin をそのまま書き、引数の終了コードで終わる。 */
function fakeCheckout(dir, name = 'web-ios-android') {
  mkdirSync(join(dir, '.claude', 'hooks'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name }));
  writeFileSync(
    join(dir, '.claude', 'hooks', 'echo-hook.mjs'),
    "import { readFileSync } from 'node:fs';\nconst s = readFileSync(0, 'utf8');\nprocess.stdout.write('OUT:' + s);\nprocess.stderr.write('ERR:' + process.argv.slice(2).join(','));\nprocess.exit(Number(JSON.parse(s).code ?? 0));\n",
  );
  return dir;
}

function runRelay(args, { input = '', env = {}, cwd = tmp } = {}) {
  return spawnSync(process.execPath, [RELAY, ...args], {
    input,
    cwd,
    encoding: 'utf8',
    env: { ...process.env, HOME: join(tmp, 'home'), USERPROFILE: join(tmp, 'home'), WEB_IOS_ANDROID_DIR: '', CLAUDE_PROJECT_DIR: '', ...env },
  });
}

describe('relay: 引数', () => {
  it('ファイル名だけを受け付ける', () => {
    expect(isValidHookName('guard-external-actions.mjs')).toBe(true);
    expect(isValidHookName('../evil.mjs')).toBe(false);
    expect(isValidHookName('a/b.mjs')).toBe(false);
    expect(isValidHookName('a\\b.mjs')).toBe(false);
    expect(isValidHookName('x..mjs')).toBe(false);
    expect(isValidHookName('/abs.mjs')).toBe(false);
    expect(isValidHookName('noext')).toBe(false);
    expect(isValidHookName(undefined)).toBe(false);
  });
  it('不正な引数では何も起動せず exit 0（fail-open）', () => {
    const r = runRelay(['../echo-hook.mjs'], { input: '{"code":2}' });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toMatch(/不正/);
  });
});

describe('relay: checkout を探す', () => {
  it('環境変数 → cwd の祖先と兄弟 → 記録 → 決まった置き場所 → ~/.claude/web-ios-android の順', () => {
    // 期待値も relay と同じく resolve()/join() で組み立てる（Windows では '/x/wia' が 'C:\x\wia' になるため）。
    const c = candidateRoots({ env: { WEB_IOS_ANDROID_DIR: '/x/wia' }, cwds: ['/g/line-bot'], home: '/h', relayDir: null });
    expect(c[0]).toBe(resolve('/x/wia'));
    const lineBot = c.indexOf(resolve('/g/line-bot'));
    expect(lineBot).toBeGreaterThan(0);
    expect(c.indexOf(join(resolve('/g'), 'web-ios-android'))).toBeGreaterThan(lineBot);
    expect(c.at(-1)).toBe(join('/h', '.claude', 'web-ios-android'));
  });
  it('兄弟リポの形（github/line-bot から github/web-ios-android）で見つかる', () => {
    fakeCheckout(join(tmp, 'github', 'web-ios-android'));
    mkdirSync(join(tmp, 'github', 'line-bot'), { recursive: true });
    const f = findHook('echo-hook.mjs', { env: {}, cwds: [join(tmp, 'github', 'line-bot')], home: join(tmp, 'home') });
    expect(f?.root).toBe(join(tmp, 'github', 'web-ios-android'));
  });
  it('package.json の name が違うフォルダは checkout と見なさない', () => {
    fakeCheckout(join(tmp, 'other'), 'line-bot');
    expect(findHook('echo-hook.mjs', { env: {}, cwds: [join(tmp, 'other')], home: join(tmp, 'home') })).toBeNull();
  });
  it('~/.claude/web-ios-android（浅い clone）で見つかる', () => {
    fakeCheckout(join(tmp, 'home', '.claude', 'web-ios-android'));
    const f = findHook('echo-hook.mjs', { env: {}, cwds: [join(tmp, 'elsewhere')], home: join(tmp, 'home') });
    expect(f?.root).toBe(join(tmp, 'home', '.claude', 'web-ios-android'));
  });
});

describe('relay: 起動', () => {
  it('stdin・stdout・stderr・終了コードをそのまま通す（stdin の cwd から兄弟を探す）', () => {
    fakeCheckout(join(tmp, 'github', 'web-ios-android'));
    const input = JSON.stringify({ cwd: join(tmp, 'github', 'line-bot'), code: 2 });
    const r = runRelay(['echo-hook.mjs', 'a1'], { input });
    expect(r.stdout).toBe('OUT:' + input);
    expect(r.stderr).toBe('ERR:a1');
    expect(r.status).toBe(2);
  });
  it('WEB_IOS_ANDROID_DIR で場所を指定できる', () => {
    const root = fakeCheckout(join(tmp, 'anywhere', 'wia'));
    const r = runRelay(['echo-hook.mjs'], { input: '{"code":0}', env: { WEB_IOS_ANDROID_DIR: root } });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('OUT:{"code":0}');
  });
  it('共通部品の readStdin で読む hook は同じ node の中で走る（stdin・引数・終了コードはそのまま）', () => {
    const root = fakeCheckout(join(tmp, 'github', 'web-ios-android'));
    mkdirSync(join(root, '.claude', 'hooks', 'lib'), { recursive: true });
    writeFileSync(join(root, '.claude', 'hooks', 'lib', 'transcript-reads.mjs'), readFileSync(join(REPO_ROOT, '.claude', 'hooks', 'lib', 'transcript-reads.mjs')));
    writeFileSync(join(root, '.claude', 'hooks', 'lib', 'session-log.mjs'), readFileSync(join(REPO_ROOT, '.claude', 'hooks', 'lib', 'session-log.mjs'))); // transcript-reads が読む（2026-12-30）
    writeFileSync(
      join(root, '.claude', 'hooks', 'lib-hook.mjs'),
      "import { readStdin } from './lib/transcript-reads.mjs';\nimport { fileURLToPath } from 'node:url';\nconst s = readStdin();\nconst direct = fileURLToPath(import.meta.url) === process.argv[1];\nprocess.stdout.write('OUT:' + s + ':' + direct + ':' + process.ppid);\nprocess.stderr.write('ERR:' + process.argv.slice(2).join(','));\nprocess.exit(Number(JSON.parse(s).code ?? 0));\n",
    );
    const input = JSON.stringify({ cwd: join(tmp, 'github', 'line-bot'), code: 2 });
    const r = runRelay(['lib-hook.mjs', 'a1'], { input });
    expect(r.stdout.startsWith('OUT:' + input + ':true:')).toBe(true);
    expect(r.stderr).toBe('ERR:a1');
    expect(r.status).toBe(2);
    // 親が relay を起動した node（このテスト）なら同じ node の中、relay なら別の node
    expect(Number(r.stdout.split(':').pop())).toBe(process.pid);
    const s = runRelay(['lib-hook.mjs', 'a1'], { input, env: { WIA_RELAY_SPAWN: '1' } });
    expect(s.status).toBe(2);
    expect(Number(s.stdout.split(':').pop())).not.toBe(process.pid);
  });
  it('同じ node で走らせてよいかはソースの形で決める（stdin を自分で読む hook は別の node）', () => {
    expect(canRunInProcess("import { readStdin } from './lib/transcript-reads.mjs';")).toBe(true);
    expect(canRunInProcess("import { readFileSync } from 'node:fs'; readFileSync(0, 'utf8');")).toBe(false);
    expect(canRunInProcess("import { readStdin } from './lib/transcript-reads.mjs'; for await (const c of process.stdin) {}")).toBe(false);
    expect(canRunInProcess(null)).toBe(false);
    // このリポの hook のうち、読む部品を使うものは全部同じ node で走れる
    const dir = join(REPO_ROOT, '.claude', 'hooks');
    const inproc = readdirSync(dir).filter((f) => /\.mjs$/.test(f) && !/\.test\./.test(f)).filter((f) => canRunInProcess(readFileSync(join(dir, f), 'utf8')));
    expect(inproc).toContain('guard-fable-manual-work.mjs');
    expect(inproc).toContain('warn-large-tool-output.mjs');
    expect(inproc).toContain('guard-external-actions.mjs');
  });
  it('checkout も hook も無ければ素通し（exit 0）', () => {
    const r = runRelay(['echo-hook.mjs'], { input: '{"code":2}' });
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/見つからない/);
  });
});

describe('install: 配線', () => {
  const project = {
    hooks: {
      PreToolUse: [
        { matcher: 'Bash', hooks: [{ type: 'command', command: 'node "${CLAUDE_PROJECT_DIR}/.claude/hooks/guard-external-actions.mjs"', timeout: 10 }] },
        { matcher: 'Edit', hooks: [{ type: 'command', command: 'node "${CLAUDE_PROJECT_DIR}/.claude/hooks/require-claude-md-read.mjs"', timeout: 10 }] },
      ],
      UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node "${CLAUDE_PROJECT_DIR}/.claude/hooks/warn-long-running-session.mjs"' }] }],
    },
  };
  it('プロジェクトの配線から hook 名を取り出す', () => {
    expect(projectHookEntries(project).map((e) => e.hookName)).toEqual([
      'guard-external-actions.mjs',
      'require-claude-md-read.mjs',
      'warn-long-running-session.mjs',
    ]);
  });
  it('既存の設定は残し、2回目は増えない。直接コピー・旧 relay の古い行は relay 行1本に置き換える', () => {
    const user = {
      autoMode: { allow: ['$defaults'] },
      hooks: {
        PreToolUse: [
          { matcher: 'Bash', hooks: [{ type: 'command', command: 'node "/root/.claude/hooks/guard-external-actions.mjs"' }, { type: 'command', command: 'node mine.mjs' }] },
          { matcher: 'Edit', hooks: [{ type: 'command', command: 'node "C:\\Users\\x\\old\\web-ios-android-relay.mjs" require-claude-md-read.mjs' }] },
        ],
      },
    };
    const entries = projectHookEntries(project);
    const relay = '/r/web-ios-android-relay.mjs';
    const once = applyHooks(user, entries, relay);
    expect(once.replaced.map((r) => r.hookName)).toEqual(['guard-external-actions.mjs', 'require-claude-md-read.mjs']);
    expect(once.added.map((e) => e.hookName)).toEqual(['guard-external-actions.mjs', 'require-claude-md-read.mjs', 'warn-long-running-session.mjs']);
    expect(once.settings.autoMode).toEqual(user.autoMode);
    // 本人の別の hook（mine.mjs）は残し、古い行は消えて relay 行だけになる
    expect(once.settings.hooks.PreToolUse[0].hooks.map((h) => h.command)).toEqual(['node mine.mjs', relayCommand(relay, 'guard-external-actions.mjs')]);
    expect(JSON.stringify(once.settings)).not.toMatch(/root\/\.claude\/hooks\/guard-external-actions|old\\\\web-ios-android-relay/);
    const twice = applyHooks(once.settings, entries, relay);
    expect(twice.added).toEqual([]);
    expect(twice.replaced).toEqual([]);
    expect(twice.settings).toEqual(once.settings);
  });
  it('同じ relay 行が2本あれば1本にする', () => {
    const relay = '/r/web-ios-android-relay.mjs';
    const cmd = relayCommand(relay, 'warn-long-running-session.mjs');
    const user = { hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: cmd }] }, { hooks: [{ type: 'command', command: cmd }] }] } };
    const r = applyHooks(user, projectHookEntries(project).filter((e) => e.event === 'UserPromptSubmit'), relay);
    expect(r.settings.hooks.UserPromptSubmit).toEqual([{ hooks: [{ type: 'command', command: cmd }] }]);
  });
  it('一時 HOME に入れる: relay を置き、バックアップを取り、--dry-run は何も書かない', () => {
    const claudeDir = join(tmp, 'home', '.claude');
    mkdirSync(claudeDir, { recursive: true });
    writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify({ theme: 'dark' }));
    const quiet = () => {};

    const dry = install({ claudeDir, processEnv: {}, dryRun: true, log: quiet });
    expect(dry.wrote).toBe(false);
    expect(existsSync(join(claudeDir, 'hooks'))).toBe(false);
    expect(JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf8'))).toEqual({ theme: 'dark' });

    const r1 = install({ claudeDir, processEnv: {}, log: quiet });
    expect(r1.added.length).toBeGreaterThan(0);
    expect(existsSync(join(claudeDir, 'hooks', 'web-ios-android-relay.mjs'))).toBe(true);
    expect(r1.backup).toMatch(/settings\.json\.bak-hooks-relay-\d{8}-\d{6}$/);
    expect(JSON.parse(readFileSync(r1.backup, 'utf8'))).toEqual({ theme: 'dark' });
    const after1 = readFileSync(join(claudeDir, 'settings.json'), 'utf8');
    expect(JSON.parse(after1).theme).toBe('dark');
    expect(after1).toMatch(/web-ios-android-relay\.mjs\\" guard-external-actions\.mjs/);
    expect(JSON.parse(readFileSync(join(claudeDir, 'hooks', 'web-ios-android-relay.json'), 'utf8')).root).toBe(REPO_ROOT);

    const r2 = install({ claudeDir, processEnv: {}, log: quiet });
    expect(r2.added).toEqual([]);
    expect(r2.wrote).toBe(false);
    expect(r2.backup).toBeNull();
    expect(readFileSync(join(claudeDir, 'settings.json'), 'utf8')).toBe(after1);
    expect(readdirSync(claudeDir).filter((n) => n.startsWith('settings.json.bak'))).toHaveLength(1);
  });
  it('呼んでいるファイルが無い hook を見つける（文字化けしたパス等）。変数入り・相対パスは判定しない', () => {
    const s = {
      hooks: {
        PostToolUse: [
          {
            matcher: '*',
            hooks: [
              { type: 'command', command: 'node "C:/Users/x/繧ｭ/hook.cjs"' },
              { type: 'command', command: 'node "/home/u/ok.mjs" a' },
              { type: 'command', command: 'node "${CLAUDE_PROJECT_DIR}/.claude/hooks/a.mjs"' },
            ],
          },
        ],
      },
    };
    const b = findBrokenHooks(s, (f) => f === '/home/u/ok.mjs');
    expect(b.map((x) => x.file)).toEqual(['C:/Users/x/繧ｭ/hook.cjs']);
  });
  it('if 付きの行は (matcher, if) ごとに1本入り、if の無い古い relay 行は置き換わる・2回目は何も変えない', () => {
    const relay = '/home/u/.claude/hooks/web-ios-android-relay.mjs';
    const project = {
      hooks: {
        PreToolUse: [
          {
            matcher: 'Bash',
            hooks: [
              { type: 'command', if: 'Bash(*push*)', command: 'node "${CLAUDE_PROJECT_DIR}/.claude/hooks/guard-external-actions.mjs"', timeout: 10 },
              { type: 'command', if: 'Bash(*merge*)', command: 'node "${CLAUDE_PROJECT_DIR}/.claude/hooks/guard-external-actions.mjs"', timeout: 10 },
            ],
          },
        ],
      },
    };
    const user = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: relayCommand(relay, 'guard-external-actions.mjs') }] }] } };
    const once = applyHooks(user, projectHookEntries(project), relay);
    expect(once.replaced).toHaveLength(1);
    expect(once.settings.hooks.PreToolUse[0].hooks.map((h) => h.if)).toEqual(['Bash(*push*)', 'Bash(*merge*)']);
    const twice = applyHooks(once.settings, projectHookEntries(project), relay);
    expect(twice.added).toHaveLength(0);
    expect(twice.replaced).toHaveLength(0);
    expect(twice.settings).toEqual(once.settings);
  });
  it('1本の入口で、プロジェクトに配線された hook 全部・env・auto mode の許可が入る', () => {
    const claudeDir = join(tmp, 'home-all', '.claude');
    install({ claudeDir, processEnv: {}, log: () => {} });
    const s = JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf8'));
    const want = projectHookEntries(JSON.parse(readFileSync(join(REPO_ROOT, '.claude', 'settings.json'), 'utf8')));
    const relay = join(claudeDir, 'hooks', 'web-ios-android-relay.mjs');
    for (const e of want) {
      // (matcher, if) ごとにちょうど1本。if もプロジェクトと同じものが付く（関係ないコマンドで node を起動しない）
      const same = s.hooks[e.event].flatMap((g) =>
        g.hooks.filter((h) => g.matcher === e.matcher && h.command === relayCommand(relay, e.hookName) && (h.if ?? null) === (e.if ?? null)),
      );
      expect(same, `${e.hookName} ${e.if ?? ''}`).toHaveLength(1);
    }
    expect(s.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe(ENV_DEFAULTS.CLAUDE_CODE_AUTO_COMPACT_WINDOW);
    const rules = loadRules();
    expect(s.autoMode.allow).toEqual(['$defaults', ...rules.allow]);
    expect(s.autoMode.environment).toEqual(['$defaults', ...rules.environment]);
  });
  it('--dry-run は置き換える古い行を出し、何も書かない', () => {
    const claudeDir = join(tmp, 'home-old', '.claude');
    mkdirSync(claudeDir, { recursive: true });
    const old = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node "/root/.claude/hooks/guard-unrequested-removal.mjs"', timeout: 15 }] }] } };
    writeFileSync(join(claudeDir, 'settings.json'), JSON.stringify(old));
    const lines = [];
    const dry = install({ claudeDir, processEnv: {}, dryRun: true, log: (l) => lines.push(l) });
    expect(dry.replaced.map((r) => r.command)).toEqual(['node "/root/.claude/hooks/guard-unrequested-removal.mjs"']);
    expect(lines.join('\n')).toMatch(/古い行を消す: PreToolUse guard-unrequested-removal\.mjs/);
    expect(JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf8'))).toEqual(old);
  });
  it('先頭に BOM が付いた settings.json（PowerShell で書いたもの）も読めて、書き戻すと BOM が外れる', () => {
    const claudeDir = join(tmp, 'home-bom', '.claude');
    mkdirSync(claudeDir, { recursive: true });
    writeFileSync(join(claudeDir, 'settings.json'), '﻿' + JSON.stringify({ theme: 'dark' }));
    const quiet = () => {};
    expect(install({ claudeDir, processEnv: {}, dryRun: true, log: quiet }).added.length).toBeGreaterThan(0);
    install({ claudeDir, processEnv: {}, log: quiet });
    const after = readFileSync(join(claudeDir, 'settings.json'), 'utf8');
    expect(after.charCodeAt(0)).not.toBe(0xfeff);
    expect(JSON.parse(after).theme).toBe('dark');
  });

  it('リポの .claude/skills/ を ~/.claude/skills/ へ写す（その PC だけの個人スキルには触らない・--dry-run は写さない）', () => {
    const claudeDir = join(tmp, 'home', '.claude');
    mkdirSync(join(claudeDir, 'skills', 'my-own'), { recursive: true });
    writeFileSync(join(claudeDir, 'skills', 'my-own', 'SKILL.md'), 'mine');
    const names = repoSkillNames(REPO_ROOT);
    expect(names).toContain('frontend-design');
    expect(names).toContain('anything-frontend-art-direction');

    const dry = install({ claudeDir, processEnv: {}, dryRun: true, log: () => {} });
    expect(dry.skills).toEqual(names);
    expect(existsSync(join(claudeDir, 'skills', 'frontend-design'))).toBe(false);

    install({ claudeDir, processEnv: {}, log: () => {} });
    for (const n of names) {
      expect(readFileSync(join(claudeDir, 'skills', n, 'SKILL.md'), 'utf8')).toBe(readFileSync(join(REPO_ROOT, '.claude', 'skills', n, 'SKILL.md'), 'utf8'));
    }
    expect(existsSync(join(claudeDir, 'skills', 'anything-frontend-art-direction', 'references', 'visual-direction.md'))).toBe(true);
    expect(readFileSync(join(claudeDir, 'skills', 'my-own', 'SKILL.md'), 'utf8')).toBe('mine');
  });
  it('入れた relay が、このリポの本物の hook を起動できる（記録した checkout の場所を使う）', () => {
    const claudeDir = join(tmp, 'home', '.claude');
    install({ claudeDir, processEnv: {}, log: () => {} });
    const r = spawnSync(process.execPath, [join(claudeDir, 'hooks', 'web-ios-android-relay.mjs'), 'guard-agent-desktop.mjs'], {
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: join(tmp, 'elsewhere') }),
      cwd: tmp,
      encoding: 'utf8',
      env: { ...process.env, HOME: join(tmp, 'home'), USERPROFILE: join(tmp, 'home'), WEB_IOS_ANDROID_DIR: '', CLAUDE_PROJECT_DIR: '' },
    });
    expect(r.status).toBe(0);
    expect(r.stderr).not.toMatch(/見つからない/);
  });
  it('日本語を含むパス（OneDrive\\デスクトップ 等）でも、書いた relay 行のファイルが実在し、そのまま起動できる（reply-suggest #796 と同じ壊れ方の防止）', () => {
    const base = join(tmp, 'OneDrive', 'デスクトップ', 'Resilio', 'github');
    const repoRoot = join(base, 'web-ios-android');
    fakeCheckout(repoRoot);
    writeFileSync(
      join(repoRoot, '.claude', 'settings.json'),
      JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node "${CLAUDE_PROJECT_DIR}/.claude/hooks/echo-hook.mjs"' }] }] } }),
    );
    const claudeDir = join(base, 'ホーム', '.claude');
    install({ claudeDir, repoRoot, processEnv: {}, log: () => {} });
    const written = JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf8'));
    const cmd = written.hooks.PreToolUse.flatMap((g) => g.hooks).find((h) => h.command.includes('echo-hook.mjs')).command;
    const relayPath = /^node "([^"]+)"/.exec(cmd)[1];
    expect(relayPath).toBe(join(claudeDir, 'hooks', 'web-ios-android-relay.mjs'));
    expect(relayPath).toContain('デスクトップ');
    expect(existsSync(relayPath)).toBe(true);
    expect(findBrokenHooks(written)).toEqual([]);
    expect(JSON.parse(readFileSync(join(claudeDir, 'hooks', 'web-ios-android-relay.json'), 'utf8')).root).toBe(resolve(repoRoot));
    const r = spawnSync(process.execPath, [relayPath, 'echo-hook.mjs'], {
      input: JSON.stringify({ code: 0, cwd: join(tmp, 'elsewhere') }),
      cwd: tmp,
      encoding: 'utf8',
      env: { ...process.env, HOME: join(tmp, 'nohome'), USERPROFILE: join(tmp, 'nohome'), WEB_IOS_ANDROID_DIR: '', CLAUDE_PROJECT_DIR: '' },
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('OUT:');
  });
  it('書いた後に relay 行の指すファイルが無ければ install は失敗する（文字化けしたパスを書いたまま成功にしない・Issue #353）', () => {
    const claudeDir = join(tmp, 'home', '.claude');
    mkdirSync(join(claudeDir, 'hooks'), { recursive: true });
    const relayPath = join(claudeDir, 'hooks', 'web-ios-android-relay.mjs');
    writeFileSync(relayPath, '');
    writeFileSync(join(claudeDir, 'hooks', 'web-ios-android-relay.json'), JSON.stringify({ root: REPO_ROOT }));
    const target = join(claudeDir, 'settings.json');
    writeFileSync(target, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node "/繧ｭ/web-ios-android-relay.mjs" x.mjs' }] }] } }));
    expect(() => verifyInstalled({ target, relayPath, repoRoot: REPO_ROOT })).toThrow(/在るはずのファイルが無い/);
    writeFileSync(target, '\uFEFF' + JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: relayCommand(relayPath, 'x.mjs') }] }] } }));
    expect(() => verifyInstalled({ target, relayPath, repoRoot: REPO_ROOT })).not.toThrow();
    writeFileSync(join(claudeDir, 'hooks', 'web-ios-android-relay.json'), JSON.stringify({ root: join(tmp, 'gone') }));
    expect(() => verifyInstalled({ target, relayPath, repoRoot: REPO_ROOT })).toThrow(/gone/);
  });
  it('文字化けしたパス（デスクトップ を CP932 で読んだもの）の hook は findBrokenHooks が拾う', () => {
    const good = join(tmp, 'デスクトップ', 'hook.cjs');
    mkdirSync(join(tmp, 'デスクトップ'), { recursive: true });
    writeFileSync(good, '');
    const garbled = join(tmp, '繝・せ繧ｯ繝医ャ繝・', 'hook.cjs');
    const s = { hooks: { PostToolUse: [{ hooks: [{ type: 'command', command: `node "${good}"` }, { type: 'command', command: `node "${garbled}"` }] }] } };
    expect(findBrokenHooks(s).map((b) => b.file)).toEqual([garbled]);
  });
});

describe('relay: プロジェクトが同じ hook を直接配線しているときは走らせない（二重実行の防止）', () => {
  /** relay が見つける本体（偽の web-ios-android）と、それを直接配線した別プロジェクトを作る。 */
  function setup({ copySame = true, matcher = 'Bash' } = {}) {
    const wia = fakeCheckout(join(tmp, 'wia'));
    const proj = join(tmp, 'proj');
    mkdirSync(join(proj, '.git'), { recursive: true });
    mkdirSync(join(proj, '.claude', 'hooks'), { recursive: true });
    const body = readFileSync(join(wia, '.claude', 'hooks', 'echo-hook.mjs'), 'utf8');
    writeFileSync(join(proj, '.claude', 'hooks', 'echo-hook.mjs'), copySame ? body : body + '\n// old copy\n');
    writeFileSync(
      join(proj, '.claude', 'settings.json'),
      JSON.stringify({ hooks: { PreToolUse: [{ matcher, hooks: [{ type: 'command', command: 'node "${CLAUDE_PROJECT_DIR}/.claude/hooks/echo-hook.mjs"' }] }] } }),
    );
    return { wia, proj };
  }
  const input = (proj, extra = {}) => JSON.stringify({ cwd: join(proj, 'sub'), hook_event_name: 'PreToolUse', tool_name: 'Bash', code: 2, ...extra });

  it('同じ中身の hook を同じイベント・matcher で配線していれば、relay は起動せず exit 0', () => {
    const { wia, proj } = setup();
    const r = runRelay(['echo-hook.mjs'], { input: input(proj), env: { WEB_IOS_ANDROID_DIR: wia, CLAUDE_PROJECT_DIR: proj } });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
  });
  it('CLAUDE_PROJECT_DIR が無ければ stdin の cwd の git の最上位を見る', () => {
    const { wia, proj } = setup();
    mkdirSync(join(proj, 'sub'), { recursive: true });
    expect(gitTop(join(proj, 'sub'))).toBe(proj);
    const r = runRelay(['echo-hook.mjs'], { input: input(proj), env: { WEB_IOS_ANDROID_DIR: wia } });
    expect(r.stdout).toBe('');
    expect(r.status).toBe(0);
  });
  it('matcher が当たらない tool・別のイベントなら、relay が走らせる', () => {
    const { wia, proj } = setup();
    const env = { WEB_IOS_ANDROID_DIR: wia, CLAUDE_PROJECT_DIR: proj };
    const edit = runRelay(['echo-hook.mjs'], { input: input(proj, { tool_name: 'Edit' }), env });
    expect(edit.status).toBe(2);
    expect(edit.stdout).toMatch(/^OUT:/);
    const ups = runRelay(['echo-hook.mjs'], { input: input(proj, { hook_event_name: 'UserPromptSubmit', tool_name: undefined }), env });
    expect(ups.status).toBe(2);
  });
  it('プロジェクトの hook が古いコピー（中身が違う）なら、正本も走らせる', () => {
    const { wia, proj } = setup({ copySame: false });
    const r = runRelay(['echo-hook.mjs'], { input: input(proj), env: { WEB_IOS_ANDROID_DIR: wia, CLAUDE_PROJECT_DIR: proj } });
    expect(r.status).toBe(2);
    expect(r.stdout).toMatch(/^OUT:/);
  });
  it('プロジェクトが web-ios-android の checkout 自身なら、中身が違っても（別の checkout の本体でも）走らせない', () => {
    const { wia } = setup();
    const self = fakeCheckout(join(tmp, 'wia-worktree'));
    writeFileSync(join(self, '.claude', 'hooks', 'echo-hook.mjs'), '// branch version\n');
    writeFileSync(join(self, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'node "${CLAUDE_PROJECT_DIR}/.claude/hooks/echo-hook.mjs"' }] }] } }));
    const r = runRelay(['echo-hook.mjs'], { input: input(self), env: { WEB_IOS_ANDROID_DIR: wia, CLAUDE_PROJECT_DIR: self } });
    expect(r.stdout).toBe('');
    expect(r.status).toBe(0);
  });
  it('relay 経由の行は「直接の配線」と数えない（数えると誰も走らせなくなる）', () => {
    const { proj } = setup();
    writeFileSync(join(proj, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ command: 'node "/h/.claude/hooks/web-ios-android-relay.mjs" echo-hook.mjs' }] }] } }));
    expect(projectWiredHook({ projectRoot: proj, hookName: 'echo-hook.mjs', event: 'PreToolUse', toolName: 'Bash' })).toBeNull();
  });
  it('Windows の区切り（\\）で書いた配線も見つける・matcher は正規表現で当てる', () => {
    const { proj } = setup();
    writeFileSync(join(proj, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Edit|Bash', hooks: [{ command: 'node "C:\\g\\proj\\.claude\\hooks\\echo-hook.mjs"' }] }] } }));
    expect(projectWiredHook({ projectRoot: proj, hookName: 'echo-hook.mjs', event: 'PreToolUse', toolName: 'Bash' })).toBe(join(proj, '.claude', 'hooks', 'echo-hook.mjs'));
    expect(matcherHits('Edit|Bash', 'Bash')).toBe(true);
    expect(matcherHits('Edit|Bash', 'BashOutput')).toBe(false);
    expect(matcherHits(undefined, 'X')).toBe(true);
  });
});

describe('install: env（長いセッションの読み直しに上限）', () => {
  it('無ければ足し、人が決めた値は上書きしない', () => {
    expect(applyEnv({}).settings.env).toEqual({ ...ENV_DEFAULTS });
    const kept = applyEnv({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '500000', FOO: '1' } });
    expect(kept.added).toEqual([]);
    expect(kept.settings.env).toEqual({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '500000', FOO: '1' });
  });
  it('以前の既定値（200000）は人の決めた値ではないので新しい既定へ置き換える', () => {
    expect(SUPERSEDED_ENV.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toContain('200000');
    const r = applyEnv({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000' } });
    expect(r.settings.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe('300000');
    expect(r.added).toContain('CLAUDE_CODE_AUTO_COMPACT_WINDOW');
  });
  it('走らせている環境に値があれば足さない（クラウドの 500000 を settings.json で上書きしない）', () => {
    const r = applyEnv({}, ENV_DEFAULTS, { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '500000' });
    expect(r.added).toEqual([]);
    expect(r.settings.env).toBeUndefined();
  });
  it('環境の値が以前の既定値（200000）なら、settings.json から受け継いだだけなので置き換える', () => {
    const r = applyEnv({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000' } }, ENV_DEFAULTS, { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000' });
    expect(r.settings.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe('300000');
  });
  it('既定の窓は、要約の後も土台の上に十分な空きが残る（20万で要約143回・$50が1.5時間で尽きた 2026-12-10）', () => {
    expect(compactHeadroom(ENV_DEFAULTS.CLAUDE_CODE_AUTO_COMPACT_WINDOW)).toBeGreaterThanOrEqual(MIN_COMPACT_HEADROOM);
    expect(compactHeadroom(200000)).toBeLessThan(MIN_COMPACT_HEADROOM);
    for (const v of SUPERSEDED_ENV.CLAUDE_CODE_AUTO_COMPACT_WINDOW) expect(v).not.toBe(ENV_DEFAULTS.CLAUDE_CODE_AUTO_COMPACT_WINDOW);
  });
  it('元のオブジェクトを書き換えない', () => {
    const src = { model: 'x' };
    applyEnv(src);
    expect(src).toEqual({ model: 'x' });
  });
});

describe('install: 既定のモデル（決定 opus-default-fable-plan）', () => {
  it('model が無い PC には Opus を足す', () => {
    const r = applyModel({ theme: 'dark' }, MODEL_DEFAULT, {});
    expect(r.added).toBe(true);
    expect(r.settings).toEqual({ theme: 'dark', model: 'claude-opus-5-5' });
  });
  it('人が決めた model・ANTHROPIC_MODEL・クラウド（CLAUDE_CODE_REMOTE=true）では足さない', () => {
    expect(applyModel({ model: 'x' }, MODEL_DEFAULT, {}).settings.model).toBe('x');
    expect(applyModel({}, MODEL_DEFAULT, { ANTHROPIC_MODEL: 'y' }).added).toBe(false);
    expect(applyModel({}, MODEL_DEFAULT, { CLAUDE_CODE_REMOTE: 'true' }).settings.model).toBeUndefined();
  });
  it('install が settings.json に入れ、2回目は書かない', () => {
    const claudeDir = join(tmp, 'home2', '.claude');
    mkdirSync(claudeDir, { recursive: true });
    const r1 = install({ claudeDir, processEnv: {}, log: () => {} });
    expect(r1.modelAdded).toBe(true);
    expect(JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf8')).model).toBe(MODEL_DEFAULT);
    expect(install({ claudeDir, processEnv: {}, log: () => {} }).modelAdded).toBe(false);
  });
});

describe('relay: 写しは checkout の最新の relay へ処理を渡す（Issue #335）', () => {
  function installedCopy(root, relaySrc) {
    const hooksDir = join(tmp, 'home', '.claude', 'hooks');
    mkdirSync(hooksDir, { recursive: true });
    writeFileSync(join(hooksDir, 'web-ios-android-relay.mjs'), readFileSync(RELAY));
    writeFileSync(join(hooksDir, 'web-ios-android-relay.json'), JSON.stringify({ root }));
    mkdirSync(join(root, 'templates', 'hooks-relay'), { recursive: true });
    if (relaySrc !== undefined) writeFileSync(join(root, 'templates', 'hooks-relay', 'web-ios-android-relay.mjs'), relaySrc);
    return join(hooksDir, 'web-ios-android-relay.mjs');
  }
  const runCopy = (file, env = {}) => spawnSync(process.execPath, [file, 'echo-hook.mjs'], {
    input: '{"code":0}', cwd: tmp, encoding: 'utf8',
    env: { ...process.env, HOME: join(tmp, 'home'), USERPROFILE: join(tmp, 'home'), WEB_IOS_ANDROID_DIR: '', CLAUDE_PROJECT_DIR: '', ...env },
  });
  it('記録した checkout に新しい relay があれば、そちらの main を呼ぶ', () => {
    const root = fakeCheckout(join(tmp, 'wia'));
    const file = installedCopy(root, "export async function main() { process.stdout.write('FRESH'); }\n");
    const r = runCopy(file);
    expect(r.stdout).toBe('FRESH');
    expect(r.status).toBe(0);
  });
  it('WIA_RELAY_NO_DELEGATE=1・先が main を持たない・先が無いときは、写し自身が動く', () => {
    const root = fakeCheckout(join(tmp, 'wia'));
    let file = installedCopy(root, "export async function main() { process.stdout.write('FRESH'); }\n");
    expect(runCopy(file, { WIA_RELAY_NO_DELEGATE: '1' }).stdout).toBe('OUT:{"code":0}');
    file = installedCopy(root, "export const x = 1;\n");
    expect(runCopy(file).stdout).toBe('OUT:{"code":0}');
    rmSync(join(root, 'templates', 'hooks-relay', 'web-ios-android-relay.mjs'));
    expect(runCopy(file).stdout).toBe('OUT:{"code":0}');
  });
  it('記録が無いときは、今の探し方で見つけた checkout の relay へ渡す', () => {
    const root = fakeCheckout(join(tmp, 'github', 'web-ios-android'));
    mkdirSync(join(root, 'templates', 'hooks-relay'), { recursive: true });
    const target = join(root, 'templates', 'hooks-relay', 'web-ios-android-relay.mjs');
    writeFileSync(target, "export async function main() { process.stdout.write('FOUND'); }\n");
    const hooksDir = join(tmp, 'home', '.claude', 'hooks');
    mkdirSync(hooksDir, { recursive: true });
    const copy = join(hooksDir, 'web-ios-android-relay.mjs');
    writeFileSync(copy, readFileSync(RELAY)); // 記録（web-ios-android-relay.json）は置かない
    expect(delegateTarget({ selfFile: copy, relayDir: hooksDir, env: {}, cwds: [join(tmp, 'github', 'line-bot')], home: join(tmp, 'home') })).toBe(target);
    const r = runCopy(copy, { CLAUDE_PROJECT_DIR: join(tmp, 'github', 'line-bot') });
    expect(r.stdout).toBe('FOUND');
    // 記録が壊れた先を指していても、探し方で見つけた方へ渡す
    writeFileSync(join(hooksDir, 'web-ios-android-relay.json'), JSON.stringify({ root: join(tmp, 'gone') }));
    expect(runCopy(copy, { CLAUDE_PROJECT_DIR: join(tmp, 'github', 'line-bot') }).stdout).toBe('FOUND');
  });
  it('自分自身・記録なしには渡さない（ループしない）', () => {
    expect(delegateTarget({ selfFile: RELAY, relayDir: join(tmp, 'none'), env: {}, cwds: [], home: join(tmp, 'home') })).toBe(null);
    expect(delegateTarget({ selfFile: RELAY, relayDir: join(tmp, 'none'), env: {}, cwds: [resolve(RELAY, '..')], home: join(tmp, 'home') })).toBe(null);
    const root = resolve(RELAY, '..', '..', '..');
    mkdirSync(join(tmp, 'side'), { recursive: true });
    writeFileSync(join(tmp, 'side', 'web-ios-android-relay.json'), JSON.stringify({ root }));
    expect(delegateTarget({ selfFile: RELAY, relayDir: join(tmp, 'side') })).toBe(null);
  });
});

describe('main だけを置く専用の worktree（main-latest）から hook を読む（#292・Issue #335 の決定）', () => {
  const git = (cwd, ...args) => {
    const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  function sidecar(root, extra = {}) {
    const hooksDir = join(tmp, 'home', '.claude', 'hooks');
    mkdirSync(hooksDir, { recursive: true });
    writeFileSync(join(hooksDir, 'web-ios-android-relay.json'), JSON.stringify({ root, ...extra }));
    return hooksDir;
  }

  it('記録が mirror なら、作業フォルダの祖先（古い本体）より先に main-latest を選ぶ', () => {
    const old = fakeCheckout(join(tmp, 'github', 'web-ios-android'));
    const mirror = fakeCheckout(join(tmp, 'github', '_worktrees', 'web-ios-android', 'main-latest'));
    const relayDir = sidecar(mirror, { mirror: true });
    const opts = { env: {}, cwds: [join(tmp, 'github', 'line-bot')], home: join(tmp, 'home'), relayDir };
    expect(candidateRoots(opts).indexOf(mirror)).toBeLessThan(candidateRoots(opts).indexOf(old));
    expect(findHook('echo-hook.mjs', opts).root).toBe(mirror);
    expect(candidateRoots({ ...opts, env: { WEB_IOS_ANDROID_DIR: old } })[0]).toBe(old); // 環境変数はその前のまま
    // mirror の印が無い古い記録は今までどおり（祖先が先）
    sidecar(mirror);
    expect(mirrorRoot(relayDir)).toBe(null);
    expect(findHook('echo-hook.mjs', opts).root).toBe(old);
  });

  it('mirror の root が無い・壊れているときは今までの順に戻る（fail-open）', () => {
    const old = fakeCheckout(join(tmp, 'github', 'web-ios-android'));
    const relayDir = sidecar(join(tmp, 'github', '_worktrees', 'web-ios-android', 'main-latest'), { mirror: true });
    expect(findHook('echo-hook.mjs', { env: {}, cwds: [join(tmp, 'github', 'line-bot')], home: join(tmp, 'home'), relayDir }).root).toBe(old);
    const r = spawnSync(process.execPath, [RELAY, 'echo-hook.mjs'], {
      input: JSON.stringify({ code: 0, cwd: join(tmp, 'github', 'line-bot') }), cwd: tmp, encoding: 'utf8',
      env: { ...process.env, HOME: join(tmp, 'home'), USERPROFILE: join(tmp, 'home'), WEB_IOS_ANDROID_DIR: '', CLAUDE_PROJECT_DIR: '', WIA_RELAY_NO_DELEGATE: '1' },
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^OUT:/);
  });

  // origin と本体は1回だけ。各テストは worktree だけ作り直す（Windows の git 起動が1回数百ms のため）。
  describe('install --main-mirror と鮮度（origin と本体は describe で1回）', () => {
    let gitTmp;
    let seed;
    let root;
    /** origin（bare）と、その clone の本体 checkout（github/web-ios-android）を作る。 */
    function gitCheckout() {
      seed = fakeCheckout(join(gitTmp, 'seed'));
      writeFileSync(join(seed, '.claude', 'settings.json'), JSON.stringify({ hooks: {} }));
      writeFileSync(join(seed, '.gitignore'), '.keep-worktree\n');
      git(seed, 'init', '-q');
      git(seed, 'add', '-A');
      git(seed, 'commit', '-qm', 'seed');
      git(gitTmp, 'clone', '-q', '--bare', seed, join(gitTmp, 'origin.git'));
      git(gitTmp, 'clone', '-q', join(gitTmp, 'origin.git'), join(gitTmp, 'github', 'web-ios-android'));
      root = join(gitTmp, 'github', 'web-ios-android');
      return { seed, root };
    }
    function dropMirror() {
      const mirror = join(gitTmp, 'github', '_worktrees', 'web-ios-android', 'main-latest');
      try { git(root, 'worktree', 'remove', '--force', mirror); } catch {
        if (existsSync(mirror)) rmSync(mirror, { recursive: true, force: true });
        spawnSync('git', ['-C', root, 'worktree', 'prune'], { encoding: 'utf8' });
      }
    }
    beforeAll(() => {
      gitTmp = mkdtempSync(join(tmpdir(), 'hooks-relay-git-'));
      gitCheckout();
    }, 30_000); // 本物の git（init・commit・clone 2回）。Windows の git は1回数百ms かかるため、この準備だけ枠を取る
    afterAll(() => {
      try { dropMirror(); } catch { /* 掃除 */ }
      rmSync(gitTmp, { recursive: true, force: true });
    });
    beforeEach(() => {
      dropMirror();
      git(root, 'checkout', '-q', '-B', 'main', 'origin/main');
      spawnSync('git', ['-C', root, 'branch', '-D', 'claude/old-work'], { encoding: 'utf8' });
    });

    it('install --main-mirror: main-latest を切り離した worktree で作り、.keep-worktree を置き、記録に mirror を書く。付けずに走らせ直しても外れない', () => {
      git(root, 'checkout', '-qb', 'claude/old-work'); // 本体は作業ブランチにいる
      const claudeDir = join(tmp, 'home', '.claude');
      install({ claudeDir, repoRoot: root, processEnv: {}, log: () => {}, mainMirror: true });
      const mirror = join(gitTmp, 'github', '_worktrees', 'web-ios-android', 'main-latest');
      const rec = JSON.parse(readFileSync(join(claudeDir, 'hooks', 'web-ios-android-relay.json'), 'utf8'));
      expect(rec).toEqual({ root: mirror, mirror: true });
      expect(existsSync(join(mirror, '.keep-worktree'))).toBe(true);
      expect(git(mirror, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD'); // 切り離し
      expect(git(mirror, 'rev-parse', 'HEAD')).toBe(git(root, 'rev-parse', 'origin/main'));
      install({ claudeDir, repoRoot: root, processEnv: {}, log: () => {} });
      expect(JSON.parse(readFileSync(join(claudeDir, 'hooks', 'web-ios-android-relay.json'), 'utf8'))).toEqual({ root: mirror, mirror: true });
      // 2回目の --main-mirror は作り直さず origin/main に合わせるだけ
      expect(ensureMainMirror({ repoRoot: root, log: () => {} })).toBe(mirror);
    }, 15_000); // 本物の git（worktree add・fetch・checkout）。Windows の git は1回数百ms かかるため、この1件だけ枠を取る

    it('1日1回だけ裏で origin/main に合わせる（印のファイルでしぼる・hook は待たせない）', () => {
      const mirror = ensureMainMirror({ repoRoot: root, log: () => {} });
      const relayDir = sidecar(mirror, { mirror: true });
      writeFileSync(join(seed, 'new.txt'), 'x');
      git(seed, 'add', '-A');
      git(seed, 'commit', '-qm', 'next');
      git(seed, 'push', '-q', join(gitTmp, 'origin.git'), 'HEAD:main');
      const calls = [];
      // 裏の node を待って結果を見るため、spawn の代わりに同期で走らせる
      const spawnFn = (cmd, args, opts) => { calls.push(args); spawnSync(cmd, args, { stdio: 'ignore' }); return { unref() {}, on() {} }; };
      const now = Date.now();
      expect(refreshMirrorIfDue({ relayDir, now, spawnFn, env: {} })).toBe(true);
      expect(git(mirror, 'rev-parse', 'HEAD')).toBe(git(seed, 'rev-parse', 'HEAD'));
      expect(existsSync(join(relayDir, MIRROR_STAMP))).toBe(true);
      // ここから先は「起動するか」だけを見る。本物の fetch を毎回走らせると Windows の git で5秒を超える（12/22 会社PCで 5.5 秒）ため、記録だけの spawn にする。
      const recordOnly = (cmd, args) => { calls.push(args); return { unref() {}, on() {} }; };
      expect(refreshMirrorIfDue({ relayDir, now: now + 60_000, spawnFn: recordOnly, env: {} })).toBe(false); // 1日以内は起動しない
      expect(refreshMirrorIfDue({ relayDir, now: now + 25 * 3600_000, spawnFn: recordOnly, env: {} })).toBe(true);
      expect(refreshMirrorIfDue({ relayDir, now: now + 50 * 3600_000, spawnFn: recordOnly, env: { WIA_RELAY_NO_REFRESH: '1' } })).toBe(false);
      expect(calls.length).toBe(2);
      sidecar(mirror); // mirror でない記録では何もしない
      expect(refreshMirrorIfDue({ relayDir, now: now + 99 * 3600_000, spawnFn: recordOnly, env: {} })).toBe(false);
    }, 15_000); // 本物の git（worktree add・commit・push・fetch）。Windows の git は1回数百ms かかるため、この1件だけ枠を取る

    it('記録した main-latest が消えていたら、本体の checkout から作り直す（2026-12-31 会社PCで消えて古い hook が動き続けた）', () => {
      const mirror = ensureMainMirror({ repoRoot: root, log: () => {} });
      const relayDir = sidecar(mirror, { mirror: true });
      dropMirror();
      expect(existsSync(join(mirror, '.git'))).toBe(false);
      const spawnFn = (cmd, args) => { spawnSync(cmd, args, { stdio: 'ignore' }); return { unref() {}, on() {} }; };
      expect(refreshMirrorIfDue({ relayDir, now: Date.now(), spawnFn, env: { CLAUDE_PROJECT_DIR: root } })).toBe(true);
      expect(existsSync(join(mirror, '.git'))).toBe(true);
      expect(git(mirror, 'rev-parse', 'HEAD')).toBe(git(root, 'rev-parse', 'origin/main'));
      expect(existsSync(join(mirror, '.keep-worktree'))).toBe(true); // 片づけ役に消されない目印も戻す
    }, 15_000); // 本物の git（worktree add・fetch）

    it('合わせるたびに、登録済みの片づけ役の写し（claude-ops/disk-janitor.ps1）を main の版に追いつかせる', () => {
      const mirror = ensureMainMirror({ repoRoot: root, log: () => {} });
      mkdirSync(join(mirror, 'templates', 'pc-janitor'), { recursive: true });
      writeFileSync(join(mirror, 'templates', 'pc-janitor', 'disk-janitor.ps1'), 'new-version');
      mkdirSync(join(mirror, 'templates', 'hooks-relay'), { recursive: true });
      writeFileSync(join(mirror, 'templates', 'hooks-relay', 'web-ios-android-relay.mjs'), 'new-relay');
      const relayDir = sidecar(mirror, { mirror: true });
      writeFileSync(join(relayDir, 'web-ios-android-relay.mjs'), 'old-relay');
      const home = mkdtempSync(join(tmpdir(), 'janitor-home-'));
      mkdirSync(join(home, 'claude-ops'));
      writeFileSync(join(home, 'claude-ops', 'disk-janitor.ps1'), 'old-1204');
      const spawnFn = (cmd, args) => { spawnSync(cmd, args, { stdio: 'ignore', env: { ...process.env, USERPROFILE: home, HOME: home } }); return { unref() {}, on() {} }; };
      expect(refreshMirrorIfDue({ relayDir, now: Date.now(), spawnFn, env: {} })).toBe(true);
      // fetch→checkout で作業木の未追跡ファイルは残る
      expect(readFileSync(join(home, 'claude-ops', 'disk-janitor.ps1'), 'utf8')).toBe('new-version');
      expect(readFileSync(join(relayDir, 'web-ios-android-relay.mjs'), 'utf8')).toBe('new-relay'); // 入っている relay も追いつく
      rmSync(home, { recursive: true, force: true });
    }, 15_000);
  });
});
