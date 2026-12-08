/**
 * task-route-core.mjs — 作業を「誰がやるか」に振り分ける、キーワード規則の純関数（ネットワークを使わない）。
 *
 *   existing-script … レジストリに既存のスクリプトがある（または候補が複数ある）
 *   muse            … 小さくて作業がはっきりしたコーディング
 *   codex           … それ以外のコーディング（既定）
 *   other-agent     … 大きな設計、原因のわからない難しいバグ
 *
 * キーワードの見方: 既存スクリプト → 大きな設計・難しいバグ → 小さい・はっきり → Codex。
 * 頼む順番（安い順）は ESCALATION_ORDER。無料の段が設定されていれば、有料より先にそちらを勧める（chooseAssignee）。
 * Jeff があるときは scripts/route-task.mjs が先に Jeff に聞き、だめならここに戻る。
 */
import { LOOKUP, lookup, normalize } from './script-registry-core.mjs';

export const ROUTE = Object.freeze({
  EXISTING: 'existing-script',
  FREE_LOCAL: 'free-local',
  FREE_API: 'free-api',
  MUSE: 'muse',
  CODEX: 'codex',
  OTHER: 'other-agent'
});

/**
 * 頼む順番（安い順）:
 *   1. existing-script（AI なし）
 *   2. free-local（手元の無料モデル: Jeff は選択の判定、Ollama / LM Studio などは文章・コード）
 *   3. free-api（無料枠の API）
 *   4. 有料のエージェント: muse → codex → other-agent
 */
export const ESCALATION_ORDER = Object.freeze([
  ROUTE.EXISTING,
  ROUTE.FREE_LOCAL,
  ROUTE.FREE_API,
  ROUTE.MUSE,
  ROUTE.CODEX,
  ROUTE.OTHER
]);

export const OTHER_AGENT_WORDS = Object.freeze([
  '大きな設計', '大規模', '設計を見直', '設計し直', 'アーキテクチャ設計', '全体設計', '作り直し', '全面改修',
  '原因不明', '原因がわから', '原因のわから', '原因が分から', '原因の分から', '難しいバグ', '再現しない', 'たまに落ちる',
  'large design', 'architecture design', 'redesign', 'hard bug', 'unknown cause', 'flaky'
]);

export const MUSE_WORDS = Object.freeze([
  '小さい', '小さな', 'ちょっと', '少しだけ', '文言', '誤字', ' typo', 'typo', '1行', '一行', '1ファイル',
  'small', 'minor', 'wording', 'one-line', 'well-defined'
]);

function hitWord(taskNorm, words) {
  return words.find((w) => taskNorm.includes(normalize(w))) || null;
}

/**
 * @param {{ scripts: object[] }} registry
 * @param {string} task
 */
export function routeByRules(registry, task) {
  const t = normalize(task);
  if (!t) {
    return { route: ROUTE.CODEX, reason: '作業の一文が空です（既定の Codex）', lookup: null };
  }
  const found = lookup(registry, task);
  if (found.status === LOOKUP.MATCH) {
    return {
      route: ROUTE.EXISTING,
      reason: `既存のスクリプト「${found.matches[0].name}」があります。AI に書かせず、これを実行してください`,
      lookup: found
    };
  }
  if (found.status === LOOKUP.AMBIGUOUS) {
    const names = found.matches.map((e) => e.name).join(', ');
    return {
      route: ROUTE.EXISTING,
      reason: `既存のスクリプトの候補が複数あります（${names}）。高いモデルはまだ呼ばず、候補から選んでください`,
      lookup: found
    };
  }
  const other = hitWord(t, OTHER_AGENT_WORDS);
  if (other) {
    return { route: ROUTE.OTHER, reason: `「${other}」があるので、大きな設計・難しいバグとして別のエージェントへ`, lookup: found };
  }
  const muse = hitWord(t, MUSE_WORDS);
  if (muse) {
    return { route: ROUTE.MUSE, reason: `「${muse}」があるので、小さくて作業がはっきりしたコーディングとして Muse へ`, lookup: found };
  }
  return { route: ROUTE.CODEX, reason: '既存のスクリプトが無く、小さいとも大きいとも読めないので Codex へ（既定）', lookup: found };
}

/** Jeff に渡す state。レジストリ照合の結果も添える。 */
export function routeState(task, ruleResult) {
  const found = ruleResult.lookup;
  let registryLine = 'registry lookup: no_match';
  if (found && found.status === LOOKUP.MATCH) registryLine = `registry lookup: match ${found.matches[0].name}`;
  if (found && found.status === LOOKUP.AMBIGUOUS) registryLine = `registry lookup: ambiguous ${found.matches.map((e) => e.name).join(', ')}`;
  return { registry: registryLine, task: String(task ?? '') };
}

const PAID = new Set([ROUTE.MUSE, ROUTE.CODEX, ROUTE.OTHER]);

/**
 * キーワード規則の結果から、実際に勧める担当を決める（AI を呼ばない）。
 * 既存スクリプトがあればそのまま。無ければ、設定されている無料の段を有料より先に勧める。
 * @param {{ route: string, reason: string }} rules
 * @param {{ localLlm: boolean, freeApi: boolean }} available 無料の段が設定されているか
 */
export function chooseAssignee(rules, available) {
  if (rules.route === ROUTE.EXISTING) return { route: rules.route, reason: rules.reason, paidWouldBe: null };
  if (available.localLlm) {
    return {
      route: ROUTE.FREE_LOCAL,
      reason: `${rules.reason}。ただし手元の無料ローカルモデル（LOCAL_LLM_ENDPOINT）が設定されているので、有料より先にそちらへ`,
      paidWouldBe: rules.route
    };
  }
  if (available.freeApi) {
    return {
      route: ROUTE.FREE_API,
      reason: `${rules.reason}。ただし無料枠の API（FREE_API_ENDPOINT）が設定されているので、有料より先にそちらへ`,
      paidWouldBe: rules.route
    };
  }
  return { route: rules.route, reason: rules.reason, paidWouldBe: null };
}

export function isPaidRoute(route) {
  return PAID.has(route);
}
