#!/usr/bin/env node
// Stop ガード（拒否・fail-open）: 本人が決まりを言った・忘れを指摘したターンで、AI がどこにも書かずに返事を終えるのを止める。
//
// なぜ要るか（2026-12-24 会社PCの会話記録 14日＋届いた発言779件の実測、りんく「なんかわすれっぽいので調査して会議して改善して」）:
//   本人が忘れを指摘した24件のうち11件は、その決まりが CLAUDE.md・decisions.json・memory のどこにも書かれていなかった。
//   例: 12/23 人の表示の決まりを本人が1日に7回伝えたのに未記録。書くかどうかが AI の気分しだいで、書かれないものは次の会話で必ず消える。
//   会議（12/24・19席中17回答）は「言葉で拾って台帳へ自動で書く」を推したが、同じ言葉に当たる本人の発言は14日で154〜498件、
//   本当の忘れの指摘は24件（約85%は別の話）で、自動で書くと台帳がゴミで埋まる。そこで「書く中身の判断は AI・書いたかは機械」にする。
//
// 判定（形だけ）:
//   直近の本人の発言が STANDING_RE（全体設定・今後は・毎回・二度と・ルールに・忘れ・何度も…）に当たる →
//     そのターン（本人の発言より後）に、次のどれかがあれば通す:
//       (a) 決まりの置き場所への書き込み: decisions.json・CLAUDE.md・AGENTS.md・docs/ai-rules/・memory（MEMORY.md・/memory/）
//           を Edit/Write した、Bash のコマンドがそれらを書いた、memory の道具（mcp__memory__memory_write 等）を呼んだ
//       (b) 返事に「記録済み: <場所>」か「記録不要: <理由>」がある（一度きりの依頼・すでに書いてある、など）
//     どれも無い → 終わらせない（exit 2。理由は Claude に渡り、書くか理由を書いて終える）
//   stop_hook_active（この hook で一度止めた後の再停止）は通す＝無限に止めない。会話ログが読めないときは通す（fail-open）。
// 無効化: 環境変数 DECISION_RECORD_CHECK_OFF=1。
// 標準入力(JSON): transcript_path / stop_hook_active / last_assistant_message / session_id / cwd

import { pathToFileURL } from 'node:url';
import { readStdin, readTranscriptEntries } from './lib/transcript-reads.mjs';
import { recordOutcome } from './lib/record-outcome.mjs';
import { ownWords } from './lib/decision-triggers.mjs';

export { ownWords };

export const STANDING_RE = /(全体設定|全体設計|全体ルール|共通ルール|全アプリ共通|全部のアプリ|今後は|これからは|次からは|毎回|二度と|ルールに|ルール化|ルール(を)?(まも|守)|るーる|決まりに|決まりとして|(まも|守)ってない|やぶって|破って|覚えておいて|おぼえて|おぼえてない|覚えてない|忘れ|わすれ|何度も|なんども|何度(同じ|おなじ|言|いっ|いわ)|なんど(同じ|おなじ|言|いっ|いわ)|前にも言|前もいっ|前も言|言ったのに|いったのに|いったよね|言ったよね|おなじこと|同じこと(を)?(くりかえ|繰り返)|再発|(なお|直)ったはず|(なお|直)したはず|また.{0,24}(でた|出た|でて|出て|はしる|走る|この状態|同じ|おなじ|ちかちか|チカチカ))/;
export const RECORD_PATH_RE = /(decisions\.json|(^|[\\/])CLAUDE\.md|(^|[\\/])AGENTS\.md|docs[\\/]ai-rules[\\/]|MEMORY\.md|[\\/]memory[\\/])/i;
export const MEMORY_TOOL_RE = /^mcp__memory__memory_(write|append|str_replace)$/;
export const DECLARED_RE = /(記録済み|記録不要)\s*[:：]\s*\S/;
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
// Bash で決まりの置き場所へ「書いた」か。名前が出てくるだけ（rg … CLAUDE.md 2>&1・git commit -m "…CLAUDE.md"）では数えない
// （2026-12-24 別AIレビュー grok の指摘）。書き込み先として置き場所が来る形だけを見る。
const REC = String.raw`[^\s'"]*(decisions\.json|CLAUDE\.md|AGENTS\.md|MEMORY\.md|docs[\\/]ai-rules[\\/][^\s'"]*|[\\/]memory[\\/][^\s'"]*)`;
export const BASH_WRITE_RES = [
  new RegExp(String.raw`(^|[^0-9&])>>?\s*['"]?` + REC, 'i'), // > file・>> file（2>&1 は除く）
  new RegExp(String.raw`\btee\s+(-a\s+)?['"]?` + REC, 'i'),
  new RegExp(String.raw`\bsed\s+-i\S*\s+(?:-e\s+)?(?:'[^']*'|"[^"]*"|\S+)\s+['"]?` + REC, 'i'),
  new RegExp(String.raw`\b(Set-Content|Out-File|Add-Content)\b[^|;]*` + REC, 'i'),
  new RegExp(String.raw`open\(\s*['"]` + REC + String.raw`['"]\s*,\s*['"][wa]`, 'i'), // python open(..., 'w')
  new RegExp(String.raw`(writeFileSync|appendFileSync|writeFile)\(\s*['"\`]` + REC, 'i'),
];
export const bashWritesRecord = (cmd) => BASH_WRITE_RES.some((re) => re.test(cmd));

/** 人が打った発言の本文（tool_result だけの user 行・compact の要約は null）。 */
export function humanText(entry) {
  if (!entry || entry.type !== 'user' || entry.isMeta || entry.isCompactSummary) return null;
  const c = entry.message && entry.message.content;
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return null;
  if (c.some((b) => b && b.type === 'tool_result')) return null;
  const t = c.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n');
  return t || null;
}

/**
 * 判定（純関数）。entries は会話ログの行（古い順）。
 * @returns {{block:boolean, reason?:string, prompt?:string}}
 */
export function judge(entries, lastAssistantMessage = '') {
  let i = entries.length - 1;
  for (; i >= 0; i--) if (humanText(entries[i]) !== null) break;
  if (i < 0) return { block: false };
  const prompt = ownWords(humanText(entries[i]));
  // 貼り付けられた長い資料（引き継ぎ文など）は本人の決まりの発言とは限らないので、先頭だけを見る
  // （600字の外にだけ言葉があった167件のうち本人の言葉は4件で、4件とも貼り付けた資料だった。2026-12-24 実測）
  const head = prompt.slice(0, 600);
  if (!STANDING_RE.test(head)) return { block: false };
  if (DECLARED_RE.test(lastAssistantMessage || '')) return { block: false };
  for (const e of entries.slice(i + 1)) {
    const c = e && e.message && e.message.content;
    if (!Array.isArray(c)) continue;
    for (const b of c) {
      if (!b) continue;
      if (b.type === 'text' && e.type === 'assistant' && DECLARED_RE.test(b.text || '')) return { block: false };
      if (b.type !== 'tool_use') continue;
      const inp = b.input || {};
      if (MEMORY_TOOL_RE.test(b.name)) return { block: false };
      if (EDIT_TOOLS.has(b.name) && RECORD_PATH_RE.test(String(inp.file_path || inp.notebook_path || ''))) return { block: false };
      if (b.name === 'Bash' && bashWritesRecord(String(inp.command || ''))) return { block: false };
      // 返事そのもの（スレッドの post_message 等）に宣言を書いた場合
      if (typeof inp.text === 'string' && DECLARED_RE.test(inp.text)) return { block: false };
    }
  }
  const m = head.match(STANDING_RE);
  return {
    block: true,
    prompt: head.slice(0, 120),
    reason: [
      `【決まりの記録漏れ】本人の発言に「${m ? m[0] : ''}」があり、決まり・忘れの指摘の可能性があるのに、このターンでどこにも書いていません。`,
      '- 新しい決まり・言い直しなら: decisions.json（止める検査つき。台帳の決まりは docs/ai-rules/11_NO_REGRESSION.md「決めたこと台帳」）か、プロジェクトの memory に書いてから終える。',
      '- 忘れの指摘なら: 忘れた決まりが書いてあったかを grep で確かめ、無ければ書く。書いてあったのに出てこなかったなら、その件の triggers（どの作業のとき差し込むか）を足す。',
      '- 書く必要が無いなら（一度きりの依頼・すでに書いてある）: 返事に「記録不要: <理由>」か「記録済み: <場所>」を1行書いて終える。',
    ].join('\n'),
  };
}

export function main(raw = readStdin(), env = process.env) {
  if (env.DECISION_RECORD_CHECK_OFF === '1') return { block: false };
  let input;
  try {
    input = JSON.parse(raw || '{}');
  } catch {
    return { block: false };
  }
  if (input.stop_hook_active) return { block: false };
  const entries = readTranscriptEntries(input.transcript_path);
  if (entries.length === 0) return { block: false };
  const r = judge(entries, input.last_assistant_message || '');
  if (r.block) {
    recordOutcome({ ...input, tool_use_id: `stop-${entries.length}` }, { hook: 'guard-decision-recorded', decision: 'deny', reasonCategory: 'decision-not-recorded' });
  }
  return r;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  let r = { block: false };
  try {
    r = main();
  } catch {
    // fail-open
  }
  if (r.block) {
    process.stderr.write(r.reason + '\n');
    process.exit(2);
  }
  process.exit(0);
}
