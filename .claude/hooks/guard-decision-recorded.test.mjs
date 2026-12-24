import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { judge, STANDING_RE } from './guard-decision-recorded.mjs';

process.env.HOOK_OUTCOME_LEDGER_OFF = '1';
const user = (text) => ({ type: 'user', message: { role: 'user', content: text } });
const toolResult = () => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] } });
const said = (text) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const use = (name, input) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'x', name, input }] } });

describe('guard-decision-recorded（2026-12-24 忘れの指摘24件のうち11件が未記録）', () => {
  it('本人の決まり・忘れの指摘の言い回しを拾う', () => {
    for (const t of ['これも全体設定に', 'おぼえてない　100年後安心できる設計で', 'なんどもいいますが', '今後はこうして', 'その話わすれた？', 'おなじことくりかえして対処療法ではないですか？'])
      expect(STANDING_RE.test(t), t).toBe(true);
    // 2026-12-24 会社PCの再生で拾えなかった本物の言い回し
    for (const t of ['何度同じこと言わせるの？', 'URLだすルールまもってない', '元から動いていたものを壊すというるーるもやぶっている', 'ディスク容量の警告がまたでた', 'またチカチカが再発してる', 'いちどなおったはず'])
      expect(STANDING_RE.test(t), t).toBe(true);
    for (const t of ['PR をマージして', 'ログイン画面を直して', 'また明日', 'またね']) expect(STANDING_RE.test(t), t).toBe(false);
  });
  it('★決まりを言われたのにどこにも書かずに終えると止める', () => {
    const r = judge([user('人を出すときは押すと kimito.link へ。全体設定に'), said('直しました')]);
    expect(r.block).toBe(true);
    expect(r.reason).toContain('記録不要');
  });
  it('関係ない発言では止めない', () => {
    expect(judge([user('このバグ直して'), said('直しました')]).block).toBe(false);
  });
  it('decisions.json・memory・CLAUDE.md に書けば通す', () => {
    const p = user('全体設定にして');
    expect(judge([p, use('Edit', { file_path: '/r/decisions.json' }), toolResult(), said('済み')]).block).toBe(false);
    expect(judge([p, use('mcp__memory__memory_write', { path: '/channel_private/x.md' }), toolResult()]).block).toBe(false);
    expect(judge([p, use('Write', { file_path: 'C:\\Users\\info\\.claude\\projects\\x\\memory\\rule.md' })]).block).toBe(false);
    expect(judge([p, use('Bash', { command: "python3 - <<'E'\njson.dump(d, open('decisions.json','w'))\nE" })]).block).toBe(false);
    expect(judge([p, use('Bash', { command: 'cat >> ~/.claude/projects/x/memory/rule.md <<EOF\n決まり\nEOF' })]).block).toBe(false);
    expect(judge([p, use('Bash', { command: "sed -i 's/a/b/' decisions.json" })]).block).toBe(false);
  });
  it('★読んだだけ・名前が出るだけでは通さない（grok の指摘）', () => {
    for (const command of ['cat decisions.json', 'rg 人の表示 CLAUDE.md 2>&1', 'git commit -m "CLAUDE.md を直す"', 'grep -n x decisions.json > /tmp/out.txt'])
      expect(judge([user('全体設定にして'), use('Bash', { command }), toolResult(), said('読みました')]).block, command).toBe(true);
  });
  it('「記録不要: 理由」「記録済み: 場所」を返事に書けば通す（スレッドの post_message の本文でもよい）', () => {
    expect(judge([user('毎回これやって'), said('やりました。\n記録不要: 今回だけの作業の言い回し')]).block).toBe(false);
    expect(judge([user('毎回これやって')], '記録済み: decisions.json の pr-sweep').block).toBe(false);
    expect(judge([user('忘れてる'), use('mcp__hearthbot__post_message', { text: '直しました。\n記録済み: memory forgetting-2026-12-24' })]).block).toBe(false);
  });
  it('本人の発言より前の書き込みは数えない（そのターンで書く）', () => {
    expect(judge([use('Edit', { file_path: 'decisions.json' }), toolResult(), user('全体設定に'), said('はい')]).block).toBe(true);
  });
  it('貼り付けた長い資料の奥の言葉では止めない（先頭600字だけ見る）', () => {
    expect(judge([user('この引き継ぎを読んで\n' + 'あ'.repeat(700) + '今後は')]).block).toBe(false);
  });
  it('★スレッドの wake・relay は本人の言葉の枠の中だけを見る（外側のスレッド名・説明文では止めない）', () => {
    const relayOnly = '<coordinator-relay><relay from="coordinator"><note>スレッド「管理者の確認を毎回出さない」が終わりました</note></relay></coordinator-relay>';
    expect(judge([user(relayOnly), said('了解')]).block).toBe(false);
    const cited = '<coordinator-relay><relay><cited author="user" name="りんく">これも全体設定に</cited><note>お願いします</note></relay></coordinator-relay>';
    expect(judge([user(cited), said('了解')]).block).toBe(true);
    const wake = '<wake reason="mention"><project><thread><message trigger="true" from="human" trust="principal">なんどもいいますが</message></thread></project><system-note>Thread state: 毎回</system-note></wake>';
    expect(judge([user(wake)]).block).toBe(true);
    expect(judge([user('<wake reason="x"><system-note>今後は</system-note></wake>')]).block).toBe(false);
  });
  it('compact の後の要約は本人の発言に数えない', () => {
    expect(judge([user('This session is being continued from a previous conversation. 本人「全体設定に」')]).block).toBe(false);
    expect(judge([{ ...user('全体設定に'), isCompactSummary: true }]).block).toBe(false);
  });
  it('実際の起動: 止めるときは exit 2 と理由、stop_hook_active なら通す', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gdr-'));
    const tp = join(dir, 't.jsonl');
    writeFileSync(tp, [user('全体設定に'), said('はい')].map((e) => JSON.stringify(e)).join('\n'));
    const hook = fileURLToPath(new URL('./guard-decision-recorded.mjs', import.meta.url));
    const run = (extra) => spawnSync(process.execPath, [hook], { input: JSON.stringify({ hook_event_name: 'Stop', transcript_path: tp, session_id: 's', ...extra }), encoding: 'utf8', env: { ...process.env } });
    const a = run({});
    expect(a.status).toBe(2);
    expect(a.stderr).toContain('決まりの記録漏れ');
    expect(run({ stop_hook_active: true }).status).toBe(0);
    expect(run({ transcript_path: join(dir, 'none.jsonl') }).status).toBe(0);
  });
});
