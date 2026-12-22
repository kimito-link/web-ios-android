#!/usr/bin/env node
// PreToolUse(AskUserQuestion) ガード。非ブロッキング警告のみ(fail-open)。
//
// CLAUDE.md「あらゆる調査を尽くす」節(2026-09-24確立)は、AskUserQuestionで
// 選択肢を出す前にGrep/Glob/WebFetch/WebSearch/Agentで調査したかを自問せよ
// と定める。だがこれは文章のルールのままで、機械検査が伴っていなかった
// (このキット自身の実損: Cloudflareトークン操作を拒否された際、代替手段を
// 1つも試さず即座に人間へ判断を投げ返した)。
//
// このhookは「調査ツールを呼んだ回数」という客観的事実だけを検出する
// (call-before-ask heuristic。詳細: ../../_docs/DESIGN-claude-md-decay-2026-09-24.md)。
// 「調査の質」「本当に調べ尽くしたか」は意味判断であり検出できない
// (偽陽性: 無関係な調査を数回叩けば通過する。偽陰性: 正当に「事実として
// 存在しない」と判断した質問でも、調査回数が少なければ警告が出る)。
// この限界ゆえブロックしない — permissionDecisionは常にallowで、
// statusMessageで気づきを促すだけに留める。
//
// ★2026-09-28追加: 設計方針キーワード検査(soushin-suggest.link実損)。
//   CLAUDE.md「選択肢を出して止まらない」節は、「CVR/LTV最大化」「100年
//   メンテナンスのいらない設計」を**自分で判断に迷ったときに使う判定基準**
//   として定めている。ところが実損では、この基準そのもの（「100年後安心
//   できる設計」）をAskUserQuestionの選択肢ラベルとして人間に提示していた
//   ——判定基準を、判定基準を使って自分で決めるべき場面で、選択肢に
//   すり替えてしまった。これは「選択肢の文言に設計方針キーワードが
//   含まれるか」という客観的事実（文字列マッチ）で検出できる。
//   意味判断（「本当にユーザーの決定が必要か」）は検出できないが、
//   このキーワード自体が選択肢に出てくること自体が強いシグナルであるため、
//   「無理に自動化しない」対象ではなく機械化する（指摘を受けて即日実装）。
// ★2026-10-22: 1本目の軸を「事業指標の束」(docs/ai-rules/07_GROWTH_METRICS.md)へ広げたので、束の名前も同じ扱いにする。
//   誤検知を避けるため、日常語(継続率・評価など)は入れず、物差しとしてしか出てこない略語・言い回しだけを足す。
const DESIGN_PRINCIPLE_KEYWORDS = [
  '100年', 'CVR', 'LTV', 'メンテナンスフリー', 'メンテナンスのいらない',
  'CPA', 'ROAS', 'ARPU', 'NPS', 'バイラル係数', '回収期間', '事業指標',
];

// ★理由タグの判定はここでは持たない（2026-12-05 一本化）。2026-10-18〜12-05 はこの hook が独自に
//   「確認が必要な理由: 事実不在／取り消せない操作／好みのみ」を求めて拒否していたが、2026-11-16 の本人決定
//   「人間に確認を求めない。止まってよいのは お金・消す・戻せない だけ」で check-human-handoff.mjs が
//   「確認が要る理由: お金／消す／戻せない」を AskUserQuestion にも求めるようになり、2つの拒否が食い違った
//   （片方の言う通りに書くと、もう片方に止められる）。タグの判定は check-human-handoff.mjs の
//   CONFIRM_REASON_RE 1か所だけにし、この hook は本来の役目「調べた形跡なしで聞こうとしていないか」の注意に戻す。
//   「好みのみ」「事実不在」は、聞いてよい理由ではなくなった（基準で自分が決めて実行→報告）。

import { CONFIRM_REASON_RE } from './check-human-handoff.mjs';
import { collectRecentToolNames, readStdin } from './lib/transcript-reads.mjs';

const RESEARCH_TOOLS = new Set(['Grep', 'Glob', 'WebFetch', 'WebSearch', 'Agent', 'Task']);
const LOOKBACK_TOOL_USES = 20;

// AskUserQuestionのtool_inputから、question・header・options[].label・
// options[].descriptionのテキストを全て集め、設計方針キーワードを含むかを見る。
// 大文字小文字は区別しない(CVR/LTVは英字表記されうるため)。
function extractQuestionTexts(toolInput) {
  const texts = [];
  const questions = toolInput && Array.isArray(toolInput.questions) ? toolInput.questions : [];
  for (const q of questions) {
    if (typeof q.question === 'string') texts.push(q.question);
    if (typeof q.header === 'string') texts.push(q.header);
    const options = Array.isArray(q.options) ? q.options : [];
    for (const o of options) {
      if (typeof o.label === 'string') texts.push(o.label);
      if (typeof o.description === 'string') texts.push(o.description);
    }
  }
  return texts;
}

export function findDesignPrincipleKeyword(texts) {
  for (const text of texts) {
    for (const keyword of DESIGN_PRINCIPLE_KEYWORDS) {
      if (text.toUpperCase().includes(keyword.toUpperCase())) return keyword;
    }
  }
  return null;
}

/** 質問群のどこかに、聞いてよい理由（check-human-handoff と同じ「確認が要る理由: お金／消す／戻せない」）があるか。 */
export function hasConfirmReason(texts) {
  return texts.some((t) => CONFIRM_REASON_RE.test(t));
}

async function main() {
  const stdin = readStdin();
  let input;
  try {
    input = JSON.parse(stdin);
  } catch {
    process.exit(0);
  }

  if (input.tool_name !== 'AskUserQuestion') {
    process.exit(0);
  }

  const messages = [];

  // 検査1: 設計方針キーワードが選択肢に紛れ込んでいないか（調査の有無を問わず常に見る）。
  const questionTexts = extractQuestionTexts(input.tool_input);
  const categories = [];
  const matchedKeyword = findDesignPrincipleKeyword(questionTexts);
  if (matchedKeyword) {
    messages.push(
      '★この質問の選択肢/説明文に設計方針キーワード「' + matchedKeyword + '」が含まれています。' +
      'CLAUDE.md「選択肢を出して止まらない」節は、CVR/LTV最大化・100年メンテナンスのいらない設計を' +
      '「自分で判断に迷ったときに、確認を取らず自分で決める判定基準」と定めています。' +
      '判定基準そのものを選択肢として人間に投げるのは、この基準の趣旨と逆です' +
      '（2026-09-28、soushin-suggest.linkの実損）。'
    );
    categories.push('design-keyword');
  }

  // 検査2: 直近に調査ツールを呼んだか（call-before-ask heuristic）。
  const recentNames = collectRecentToolNames(input.transcript_path, LOOKBACK_TOOL_USES);
  const hasResearch = recentNames.some((name) => RESEARCH_TOOLS.has(name));
  if (!hasResearch) {
    messages.push(
      '★直近' + LOOKBACK_TOOL_USES + '回のツール呼び出しにGrep/Glob/WebFetch/WebSearch/Agentが見当たりません。' +
      'CLAUDE.md「あらゆる調査を尽くす」の4項目を確認しましたか。' +
      (hasConfirmReason(questionTexts)
        ? '（お金・消す・戻せない操作の確認でも、調べれば分かる前提は先に調べてから聞く）'
        : '（そもそも聞いてよいのは「確認が要る理由: お金／消す／戻せない」の操作だけ。それ以外は基準で自分が決めて実行し、あとで報告する）')
    );
    categories.push('no-research');
  }

  if (messages.length === 0) {
    process.exit(0);
  }

  // 結末台帳へ(観測・冪等・fail-open)。注意を出した事実だけを残す(従ったかは別に測る)。
  // 台帳の部品は注意を出すときだけ読む（黙って通る大半の呼び出しで読み込み時間を払わない）。fail-open。
  await import('./lib/record-outcome.mjs').then((m) => m.recordOutcome(input, { hook: 'check-ask-preceded-by-research', decision: 'warn', reasonCategory: categories[0] })).catch(() => {});

  // 非ブロッキング: permissionDecisionは明示的にallow、additionalContextで
  // モデルのコンテキストへ警告を注入する（2026-12-16 #477: 前は入れ子の systemMessage で、Claude に届いていなかった）(statusMessageはスピナー表示用の
  // 別フィールドで、モデルには渡らない — 実装前にclaude-code-guideサブ
  // エージェントで公式仕様を裏取り済み)。
  // fail-open — このhook自体が壊れていても質問をブロックしてはいけない。
  const output = {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      additionalContext: messages.join(' '),
    },
  };
  process.stdout.write(JSON.stringify(output));
  process.exit(0);
}

if (import.meta.url === new URL(process.argv[1], 'file:').href || process.argv[1]?.endsWith('check-ask-preceded-by-research.mjs')) main();
