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

/**
 * @param {{updatedAt?:string, current?:{windows?:object}}|null} usage usage.json の中身
 * @param {number} nowMs
 * @returns {{level:"normal"|"save"|"strict"|"empty", fable:"ok"|"limit"|"off", weekly:number|null,
 *            fablePct:number|null, pace:string, stale:boolean, ageHours:number|null, resetsAt:string|null}}
 */
export function budgetMode(usage, nowMs) {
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
  };
  // 枠は resetsAt を過ぎたら戻っている。古い数字で締め付けない。
  const reset = weeklyWin && Date.parse(weeklyWin.resetsAt) <= nowMs;
  if (!weeklyWin || reset) return { ...base, level: "normal", fable: "ok", pace: "unknown" };

  const pct = weeklyWin.percentUsed;
  const pace = statusOf(weeklyWin, WINDOW_MS.weekly, nowMs);
  const byPct = pct >= WEEKLY_STEPS.empty ? 3 : pct >= WEEKLY_STEPS.strict ? 2 : pct >= WEEKLY_STEPS.save ? 1 : 0;
  const ahead = pct - paceOf(weeklyWin, WINDOW_MS.weekly, nowMs).elapsedPct;
  const byAhead = ahead >= AHEAD_STEPS.empty ? 3 : ahead >= AHEAD_STEPS.strict ? 2 : ahead >= AHEAD_STEPS.save ? 1 : 0;
  const i = Math.max(byPct, byAhead);

  const f = fableWin && Date.parse(fableWin.resetsAt) > nowMs ? fableWin.percentUsed : 0;
  const fable = f >= FABLE_STEPS.off ? "off" : f >= FABLE_STEPS.limit ? "limit" : "ok";
  const { projectedHitAt } = paceOf(weeklyWin, WINDOW_MS.weekly, nowMs);
  const daysLeft = Math.max(0, (Date.parse(weeklyWin.resetsAt) - nowMs) / 86400000);
  // 日割り（2026-12-15 りんく「途中でまったくつかえないのはつらい」）: 残りを戻るまでの日数で割った、1日に使ってよい%。
  const perDay = daysLeft >= 0.5 ? Math.max(0, Math.floor((100 - pct) / daysLeft)) : null;
  return { ...base, level: LEVELS[i], fable, pace, hitAt: projectedHitAt, perDay };
}

/** りんくに伝える1行（週の途中で急に止まらないよう、尽きる見込みと1日の目安を先に知らせる）。言うことが無ければ "" */
export function paceLine(m) {
  if (m.stale || !m.hitAt || m.perDay === null) return "";
  const at = new Date(m.hitAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", weekday: "short", month: "numeric", day: "numeric", hour: "numeric" });
  return `Claude の週の枠は${m.weekly}%で、このペースだと${at}ごろに尽きます。戻るまで1日あたり${m.perDay}%に抑えると最後まで使えます。重い作業は無料のAIに回します。`;
}

/** 段階ごとの振り分け（セッションに渡す文）。上の段階は下の段階の決まりも含む。 */
const LEVEL_LINES = {
  save: [
    "実装・テスト追加・定型修正は自分で書かず `python docs/ai-workflows/tools/dispatch.py --cwd <dir> --verify \"<合否を決めるコマンド>\" \"<やること>\"`（auto の順番は dispatch.py の `auto_chain()` が決め、無料期間の頭脳を先に・枠切れの頭脳は自動で飛ばす。いま使える頭脳は下の「頭脳の今」の行）へ。自分で直すのは1〜2ファイル・10分ほどのものだけ。",
    "1ファイルで済む単体テスト・型付けは `dispatch.py --out <ファイル> --context <元のファイル> --verify \"<そのテスト>\"`（無料の Groq → Ollama → Gemini。通るまで dispatch が確かめる。外に出せないコードは `--brain ollama`）へ。",
    "合否をコマンドで決められない仕事（設計・見た目・審査・法令）は渡さない（dispatch も断る）。自分でやる。",
    "文章だけの仕事（要約・翻訳・下書き）は `dispatch.py --text`（Gemini・Groq の無料枠）へ。",
  ],
  strict: [
    "調べ物もサブエージェントを立てない（Claude の枠を使う）。ファイルの読み回しも `dispatch.py`（auto。下の「頭脳の今」で使えるものへ）、PC が要らない調べ物・見張りは dot（Issue にラベル `dot` だけ）、文章は `--text` へ。",
    "Claude（自分）は、判断・差分の検品・マージ・報告だけにする。読むときは grep・jq で要る行だけ。",
  ],
  empty: [
    "週の枠が尽きても手を動かす仕事は止めない: `dispatch.py --brain claude-api --cwd <dir> --verify \"…\" \"…\"`（月$200のAPIクレジット＝週の枠と別の財布。Agent SDK＋Opus 5.5・1回$5まで）へ。★Claude Code に API キーを入れて続けるのは禁止（クレジットの対象外で、購入残高を使ってから止まる）。",
    "API クレジットも尽きたら（dispatch が「上限に達した」と飛ばす）、新しい作業は始めない。手を動かす仕事は dot の Issue か夜の一括（job-runner・`brain: local`）に積み、検品は枠が戻ってから。",
  ],
};
/**
 * スレッド・サブエージェントを立てる側（司令塔）への決まり。2026-11-27 りんく「全体の容量かんがえてうごくようにして」
 * （Opus の丸が赤なのに、司令塔は残りを見ずにスレッドを立て、スレッドも Claude の枠で手を動かしていた）。
 */
const SPAWN_LINES = {
  save: "スレッド・サブエージェントを新しく立てる前に、既にあるスレッドへ回せないか見る。立てるなら、指示に「節約中: 手を動かす仕事は dispatch・dot へ」と書く。",
  strict: "スレッド・サブエージェント・ワークフロー・deep research を新しく立てない（どれも Claude の枠を使う）。司令塔は既にあるスレッドへ回すか、dot・dispatch に積む。",
  empty: "司令塔は新しいスレッドを立てない。依頼は dot の Issue か夜の一括に積み、りんくには「枠が戻る日時に再開する」と1行で伝える。動いているスレッドも、区切りでPRにして止める。",
};
/**
 * クラウドのスレッド・司令塔には dispatch の頭脳（Codex・Antigravity・Ollama）が無い。
 * そのままでは「dispatch へ」と言われても Claude が自分で手を動かしてしまうので、行き先を言い換える。
 */
const CLOUD_LINES = [
  "ここはクラウド（dispatch の頭脳が無い）。手を動かす仕事は会社PCへ: `start_remote_control` の指示を「`dispatch.py --verify …` を1回走らせて結果のPRを報告するだけ」にする（PC 側で Codex・Neon・Groq・Ollama が書く）。PC が要らない調べ物・見張りは dot の Issue（ラベル `dot` だけ）。",
];
const FABLE_LINES = {
  limit: "Fable が上限の7割を超えた: プランモード（Fable）は「方針が割れていて、間違えると戻すのが大変な設計」だけ。それ以外は Opus のまま計画する。",
  off: "Fable がほぼ上限: プランモードに入らない（入ると Fable を使う）。計画も Opus で立てる。",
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
        "会社PCの定期タスク record-claude-usage が動いているか確かめる。数字が無い間は「節約」として振る舞う。",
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
  if (level === "normal") out.push("- 枠に余裕があっても、同じ結果なら安い手段が先（プロジェクト指示10）。");
  const steps = ["save", "strict", "empty"];
  const upto = level === "normal" ? 0 : steps.indexOf(level);
  for (const s of steps.slice(0, upto + 1)) out.push(...LEVEL_LINES[s].map((t) => `- ${t}`));
  if (SPAWN_LINES[level]) out.push(`- ${SPAWN_LINES[level]}`);
  if (cloud) out.push(...CLOUD_LINES.map((t) => `- ${t}`));
  // 2026-12-15: 知らせが Claude にだけ届き、りんくは使用量の画面で「木曜に尽きる」と初めて知った。会話の相手に先に伝える。
  const told = paceLine(m);
  if (told && level !== "normal") out.push(`- りんくへの次の返事の最後に、この1行をそのまま添える（この段階のあいだ1回だけ）: 「${told}」`);
  if (m.fable !== "ok") out.push(`- ${FABLE_LINES[m.fable]}`);
  const live = brainsLine(brains, now);
  if (live) out.push(`- ${live}`);
  out.push("- 正本: docs/ai-workflows/MULTI-BRAIN-HOWTO.md §1g");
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
  const agentOk = pick("agent", true), textOk = pick("text", true), down = list.filter((b) => b.status !== "ok").map((b) => b.id);
  const when = new Date(at).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    `頭脳の今（${when} の実測）: 手を動かす=${agentOk.join("・") || "なし"}／文章=${textOk.join("・") || "なし"}` +
    `${down.length ? `／止まっている=${down.join("・")}` : ""}。` +
    "ここに無い頭脳（codex・neon・agy・claude-api）は dispatch が PC の枠記録で判断して飛ばす。名指し（--brain）は使える頭脳だけにする。"
  );
}
