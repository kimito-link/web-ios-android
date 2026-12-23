/**
 * budget-mode.mjs — Claude の残り枠から「いまの節約の段階」と「仕事の振り分け先」を決める純関数。
 *
 * なぜ要るか（2026-11-25 りんく「かなり減ってきたので、無料のものとかをバランスを使って、全体設定で」）:
 *   振り分けの目安（週50%で実装は Codex へ等）は MULTI-BRAIN-HOWTO §1e に書いてあったが、
 *   AI が自分で使用量の画面を見に行かない限り効かなかった。実際 11/25 は週75%・Fable 98% なのに、
 *   どのセッションにも知らせが届いていなかった。数字（usage-data ブランチの usage.json）から段階を
 *   機械で決め、hook（.claude/hooks/inject-ai-budget-mode.mjs）が各セッションへ配る。
 *
 * 使い方:
 *   import { budgetMode, budgetNotice } from "./budget-mode.mjs";
 *   const mode = budgetMode(usageJson, Date.now());   // usageJson = usage.json の中身（読めなければ null）
 *   const text = budgetNotice(mode);                  // セッションに渡す数行の日本語
 *
 * 依存は usage-history.mjs（paceOf/statusOf/WINDOW_MS）だけ。fs/ネットワークは使わない。
 * 振り分け先の順番そのものは dispatch.py の AUTO_CHAIN / TEXT_CHAIN が正本（ここに複製しない）。
 */
import { WINDOW_MS, paceOf, statusOf } from "./usage-history.mjs";

/** 記録がこれより古ければ「止まっている」と知らせる（定期タスクは4時間ごと。2回分の取りこぼしまで許す）。 */
export const STALE_MS = 12 * 60 * 60 * 1000;

/** 週全体の段階のしきい値(%)。50 は MULTI-BRAIN-HOWTO §1e の既定（2026-11-12）と同じ。 */
export const WEEKLY_STEPS = Object.freeze({ save: 50, strict: 80, empty: 95 });
/**
 * 時間の割にどれだけ先に使っているか（使用% − 経過%、ポイント）のしきい値。2026-12-01 追加。
 * 前は「使用%が50に届くまでは、尽きるペースでも一段（節約）しか上げない」だったため、週の頭に
 * 長い動画制作セッションが1日で20%以上使っても「節約」の言葉が出るだけで、火曜夜に 47%（経過33%）＝
 * 金曜午後に尽きる見込みまで進んだ。先に使った分が大きいほど強く締める（%の段階と強い方を取る）。
 */
export const AHEAD_STEPS = Object.freeze({ save: 3, strict: 10, empty: 30 });
/** Fable の段階のしきい値(%)。70 は同 §1e。95 以上はプランモード自体に入らない。 */
export const FABLE_STEPS = Object.freeze({ limit: 70, off: 95 });

const LEVELS = ["normal", "save", "strict", "empty"];

/** 週%がこれだけ下がったら、無料リセットが押されたと見なす（記録の揺れ・丸めは数ポイント）。 */
export const RESET_DROP_PT = 10;

/**
 * まだ使える無料リセット（usage-plan.json の freeResets）。期限が過ぎた物・使った物は数えない。
 * 2026-12-23: 無料リセットが1回残っていて、りんくは「リセット前提ならまだいける」と言っていたのに、
 * 段階は素の週%だけで決まり、会社PCのセッションは「強い節約」で動いていた。リセット1回＝週の枠がもう1つ分ある。
 * ★押した後に usedAt を書き忘れても緩みすぎないよう、書いた時刻（recordedAt）より後に週%が RESET_DROP_PT 以上
 *   下がっていれば、押されたと見なして数えない（usage.json の history から。週の区切りで下がった時も数えなくなるが、締める側の誤りなので許す）。
 * @param {{freeResets?:Array<{expiresAt:string, usedAt?:string, recordedAt?:string}>}|null} plan
 * @param {number} nowMs
 * @param {{history?:Array<{t:string, weekly:number}>, current?:object}|null} [usage]
 * @returns {{count:number, expiresAt:string|null}} expiresAt は一番早い期限
 */
export function freeResetsLeft(plan, nowMs, usage = null) {
  const list = Array.isArray(plan?.freeResets) ? plan.freeResets : [];
  const points = (Array.isArray(usage?.history) ? usage.history : [])
    .map((h) => ({ t: Date.parse(h?.t), w: h?.weekly }))
    .filter((h) => Number.isFinite(h.t) && typeof h.w === 'number');
  const cur = usage?.current?.windows?.weekly?.percentUsed;
  if (typeof cur === 'number') points.push({ t: Date.parse(usage.updatedAt) || nowMs, w: cur });
  points.sort((a, b) => a.t - b.t);
  const droppedSince = (sinceMs) => {
    // 記録した時の週%（記録より前の最後の点）から数える。押したのが記録の直後でも、その次の点の下がりで気づく
    let peak = -Infinity;
    for (const p of points) {
      if (p.t < sinceMs) { peak = p.w; continue; }
      if (peak - p.w >= RESET_DROP_PT) return true;
      peak = Math.max(peak, p.w);
    }
    return false;
  };
  const left = list.filter((r) => {
    if (!r || r.usedAt || !(Date.parse(r.expiresAt) > nowMs)) return false;
    const since = Date.parse(r.recordedAt);
    return !(Number.isFinite(since) && droppedSince(since));
  });
  const first = left.map((r) => r.expiresAt).sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
  return { count: left.length, expiresAt: first };
}

/**
 * @param {{updatedAt?:string, current?:{windows?:object}}|null} usage usage.json の中身
 * @param {number} nowMs
 * @param {object|null} [plan] usage-plan.json の中身（無料リセットなど。読めなければ null）
 * @returns {{level:"normal"|"save"|"strict"|"empty", fable:"ok"|"limit"|"off", weekly:number|null,
 *            fablePct:number|null, pace:string, stale:boolean, ageHours:number|null, resetsAt:string|null}}
 */
export function budgetMode(usage, nowMs, plan = null) {
  const updated = usage && Date.parse(usage.updatedAt);
  const ageMs = Number.isFinite(updated) ? nowMs - updated : null;
  const w = (usage && usage.current && usage.current.windows) || {};
  const weeklyWin = w.weekly && typeof w.weekly.percentUsed === "number" ? w.weekly : null;
  const fableWin = w.fable && typeof w.fable.percentUsed === "number" ? w.fable : null;
  // 記録が古い、または週の数字が無い＝数字を信用できない。その場合も「止まっている」ことを知らせる。
  const stale = ageMs === null || ageMs > STALE_MS || !weeklyWin;
  const base = {
    weekly: weeklyWin ? weeklyWin.percentUsed : null,
    fablePct: fableWin ? fableWin.percentUsed : null,
    stale,
    ageHours: ageMs === null ? null : Math.round(ageMs / 3600000),
    resetsAt: weeklyWin ? weeklyWin.resetsAt : null,
    freeResets: 0,
    freeResetsUntil: null,
  };
  const fr = freeResetsLeft(plan, nowMs, usage);
  // 枠は resetsAt を過ぎたら戻っている。古い数字で締め付けない。
  const reset = weeklyWin && Date.parse(weeklyWin.resetsAt) <= nowMs;
  if (!weeklyWin || reset) return { ...base, level: "normal", fable: "ok", pace: "unknown" };

  // 記録が古い（stale）ときはリセットで割らない（古い%で緩めない。素の週%で決める）
  base.freeResets = stale ? 0 : fr.count;
  base.freeResetsUntil = fr.expiresAt;
  const pct = weeklyWin.percentUsed;
  // 無料リセットが残っていれば、使える量は (1+回数) 枠分。段階・ペース・尽きる見込みは「全部の枠に対する%」で決める。
  const capacity = 1 + base.freeResets;
  const effWin = { ...weeklyWin, percentUsed: pct / capacity };
  const effPct = effWin.percentUsed;
  const pace = statusOf(effWin, WINDOW_MS.weekly, nowMs);
  const byPct = effPct >= WEEKLY_STEPS.empty ? 3 : effPct >= WEEKLY_STEPS.strict ? 2 : effPct >= WEEKLY_STEPS.save ? 1 : 0;
  const ahead = effPct - paceOf(effWin, WINDOW_MS.weekly, nowMs).elapsedPct;
  const byAhead = ahead >= AHEAD_STEPS.empty ? 3 : ahead >= AHEAD_STEPS.strict ? 2 : ahead >= AHEAD_STEPS.save ? 1 : 0;
  // ★リセットを押すまでは、今の枠は 100% で止まる。素の週%が 95% を超えたら、リセット込みでも「強い節約」より下げない。
  const byRaw = base.freeResets && pct >= WEEKLY_STEPS.empty ? 2 : 0;
  const i = Math.max(byPct, byAhead, byRaw);

  const f = fableWin && Date.parse(fableWin.resetsAt) > nowMs ? fableWin.percentUsed : 0;
  const fable = f >= FABLE_STEPS.off ? "off" : f >= FABLE_STEPS.limit ? "limit" : "ok";
  const { projectedHitAt } = paceOf(effWin, WINDOW_MS.weekly, nowMs);
  const daysLeft = Math.max(0, (Date.parse(weeklyWin.resetsAt) - nowMs) / 86400000);
  // 日割り（2026-12-15 りんく「途中でまったくつかえないのはつらい」）: 残りを戻るまでの日数で割った、1日に使ってよい%。
  const perDay = daysLeft >= 0.5 ? Math.max(0, Math.floor((100 * capacity - pct) / daysLeft)) : null;
  return { ...base, level: LEVELS[i], fable, pace, hitAt: projectedHitAt, perDay, rawPct: pct, countedResets: base.freeResets > 0 };
}

const untilJst = (iso) => new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "numeric" });

/** りんくに伝える1行（週の途中で急に止まらないよう、尽きる見込みと1日の目安を先に知らせる）。言うことが無ければ "" */
export function paceLine(m) {
  if (m.stale || !m.hitAt || m.perDay === null) return "";
  const at = new Date(m.hitAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", weekday: "short", month: "numeric", day: "numeric", hour: "numeric" });
  const withReset = m.countedResets ? `（${untilJst(m.freeResetsUntil)}までに無料リセット${m.freeResets}回を押す前提）` : "";
  return `Claude の週の枠は${m.weekly}%で、このペースだと${withReset}${at}ごろに尽きます。戻るまで1日あたり${m.perDay}%に抑えると最後まで使えます。重い作業は無料のAIに回します。`;
}

/** 段階ごとの振り分け（セッションに渡す文）。上の段階は下の段階の決まりも含む。 */
const LEVEL_LINES = {
  save: [
    "実装・テスト追加・定型修正は `python docs/ai-workflows/tools/dispatch.py --cwd <dir> --verify \"<合否のコマンド>\" \"<やること>\"` へ（順番は dispatch が決める）。自分で直すのは1〜2ファイル・10分ほどまで。",
    "1ファイルの単体テスト・型付けは `dispatch.py --out <ファイル> --context <元> --verify \"<そのテスト>\"`（外に出せないコードは `--brain ollama`）。",
    "合否をコマンドで決められない仕事（設計・見た目・審査・法令）は自分でやる。文章だけの仕事は `dispatch.py --text` へ。",
  ],
  strict: [
    "調べ物もサブエージェントを立てず、`dispatch.py`（auto）か dot（Issue にラベル `dot`）へ。",
    "Claude は判断・検品・マージ・報告だけ。読むのは grep・jq で要る行だけ。",
  ],
  empty: [
    "手を動かす仕事は `dispatch.py --brain claude-api --cwd <dir> --verify \"…\" \"…\"`（APIクレジット＝週の枠と別。1回$5まで）へ。★Claude Code に API キーを入れて続けるのは禁止（購入残高を使ってしまう）。",
    "API クレジットも尽きたら新しい作業は始めず、dot の Issue か夜の一括（`brain: local`）に積む。",
  ],
};
/**
 * スレッド・サブエージェントを立てる側（司令塔）への決まり。2026-11-27 りんく「全体の容量かんがえてうごくようにして」
 * （Opus の丸が赤なのに、司令塔は残りを見ずにスレッドを立て、スレッドも Claude の枠で手を動かしていた）。
 */
const SPAWN_LINES = {
  save: "スレッド・サブエージェントを立てる前に、既にあるスレッドへ回せないか見る。",
  strict: "スレッド・サブエージェント・ワークフロー・deep research を新しく立てない。既にあるスレッドか dot・dispatch へ。",
  empty: "司令塔は新しいスレッドを立てない。依頼は dot か夜の一括に積み、動いているスレッドも区切りでPRにして止める。",
};
/**
 * クラウドのスレッド・司令塔には dispatch の頭脳（Codex・Antigravity・Ollama）が無い。
 * そのままでは「dispatch へ」と言われても Claude が自分で手を動かしてしまうので、行き先を言い換える。
 */
const CLOUD_LINES = [
  "クラウドには dispatch が無い。手を動かす仕事は `start_remote_control` で会社PCに「`dispatch.py --verify …` を走らせてPRを報告」させる。PC が要らない調べ物は dot へ。",
];
const FABLE_LINES = {
  limit: "Fable 7割超: プランモードは戻すのが大変な設計だけ。ほかは Opus で計画する。",
  off: "Fable ほぼ上限: プランモードに入らない。計画も Opus で。",
};

const LABEL = { normal: "ふつう", save: "節約", strict: "強い節約", empty: "ほぼ空" };

/**
 * セッションに渡す文。「ふつう」でも振り分けの基本を出す（2026-12-03 から。hook が同じ段階のあいだは二度出さない）。
 * @param {ReturnType<typeof budgetMode>} m
 * @param {{cloud?: boolean}} [opts] cloud: クラウドのセッション（CLAUDE_CODE_REMOTE=true）なら行き先を PC・dot に言い換える
 */
export function budgetNotice(m, { cloud = false, brains = null, now = Date.now() } = {}) {
  const out = [];
  if (m.stale) {
    out.push(
      `[AIの枠] 使用量の記録が${m.ageHours === null ? "読めない" : `${m.ageHours}時間前で止まっている`}（または週の数字が空）。` +
        "会社PCの定期タスク record-claude-usage を確かめる。それまでは「節約」で動く。",
    );
  }
  const level = m.stale && m.level === "normal" ? "save" : m.level;
  if (!m.stale) {
    const reset = m.resetsAt ? `（${new Date(m.resetsAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "numeric" })}に戻る）` : "";
    out.push(
      `[AIの枠] いま「${LABEL[level]}」: 週 ${m.weekly}%・Fable ${m.fablePct ?? "?"}%${reset}${m.pace === "danger" ? "・このペースだと戻る前に尽きる" : ""}。`,
    );
  }
  // 「ふつう」でも振り分けの基本（save の行）は出す。プロジェクト指示10（2026-11-24 りんく「コスパ考えてうごいて」）は
  // 枠が減ったときだけでなく常の決まり。2026-12-03 までは「ふつう」で何も言わず、枠に余裕がある週は Claude が手を動かしていた。
  if (!m.stale && m.countedResets) {
    out.push(`- 無料リセットが${m.freeResets}回残っている（${untilJst(m.freeResetsUntil)}まで）ので、その分も入れて段階を決めた（素の週%では決めていない）。押すのはりんく。りんくに枠の確認は頼まない。`);
    if (m.rawPct >= WEEKLY_STEPS.empty) out.push("- 素の週%が95%を超えた。リセットを押すまで今の枠は100%で止まるので、重い作業は区切りで止める。");
  }
  if (level === "normal") out.push("- 同じ結果なら安い手段が先。");
  const steps = ["save", "strict", "empty"];
  const upto = level === "normal" ? 0 : steps.indexOf(level);
  for (const s of steps.slice(0, upto + 1)) out.push(...LEVEL_LINES[s].map((t) => `- ${t}`));
  if (SPAWN_LINES[level]) out.push(`- ${SPAWN_LINES[level]}`);
  if (cloud) out.push(...CLOUD_LINES.map((t) => `- ${t}`));
  // 2026-12-15: 知らせが Claude にだけ届き、りんくは使用量の画面で「木曜に尽きる」と初めて知った。会話の相手に先に伝える。
  const told = paceLine(m);
  if (told && level !== "normal") out.push(`- りんくへの次の返事の最後に1回だけ添える: 「${told}」`);
  if (m.fable !== "ok") out.push(`- ${FABLE_LINES[m.fable]}`);
  const live = brainsLine(brains, now);
  if (live) out.push(`- ${live}`);
  return out.join("\n");
}

/** brains.json（usage-data ブランチ。会社PCの record-brain-status が4時間ごとに書く）がこれより古ければ出さない。 */
export const BRAINS_STALE_MS = 12 * 60 * 60 * 1000;

/**
 * 「頭脳の今」の1行。順番や頭脳名を文に書き込むと、無料期間の頭脳（Muse 等）が先頭に来たり Codex が枠切れになったり
 * したとき古い案内のまま残る（2026-12-10: 週88% のとき案内は「Codex が先頭」だったが、実際は Codex・Neon 枠切れで
 * Muse が先頭だった）。だから名前は brains.json の実測から毎回作る。読めない・古いときは何も言わない。
 * @param {{updatedAt?:string, brains?:Array<{id:string,label?:string,role?:string,status?:string,kind?:string}>}|null} brains
 * @param {number} now
 */
export function brainsLine(brains, now = Date.now()) {
  const list = Array.isArray(brains?.brains) ? brains.brains : null;
  const at = Date.parse(brains?.updatedAt || "");
  if (!list || !list.length || !Number.isFinite(at) || now - at > BRAINS_STALE_MS) return "";
  const pick = (role, ok) => list.filter((b) => (b.role || "agent") === role && (b.status === "ok") === ok).map((b) => b.id);
  // ★「止まっている」は dispatch の auto が飛ばすもの（quota・down）と鍵が無いものだけ。直近の1回が失敗しただけ（degraded）は
  //   auto も飛ばさないので別に言う（2026-12-23 #461: degraded の grok を「止まっている」と出し、冷却ファイルが無いのと食い違って見えた）。
  const ids = (sts) => list.filter((b) => sts.includes(b.status)).map((b) => b.id);
  const agentOk = pick("agent", true), textOk = pick("text", true), down = ids(["quota", "down", "nokey"]), shaky = ids(["degraded"]);
  const when = new Date(at).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    `頭脳（${when}）: 手を動かす=${agentOk.join("・") || "なし"}／文章=${textOk.join("・") || "なし"}` +
    `${down.length ? `／止まっている=${down.join("・")}` : ""}` +
    `${shaky.length ? `／直近の1回が失敗（自動では使う）=${shaky.join("・")}` : ""}。` +
    "--brain の名指しは使えるものだけ。"
  );
}
