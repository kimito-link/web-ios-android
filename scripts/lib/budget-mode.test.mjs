// vitest（npm test）と node --test（dispatch の verify）の両方で走らせる。
// VITEST が立っているときだけ vitest を読み、無ければ node:test＋最小の expect 代替え（assert だけ）に落とす。
import assert from "node:assert/strict";
import { STALE_MS, budgetMode, budgetNotice, paceLine, brainsLine, freeResetsLeft, restartOf, workMs } from "../../site/hub/usage/budget-mode.mjs";

function shimExpect(actual) {
  const show = (v) => String(JSON.stringify(v) ?? v).slice(0, 200);
  const check = (pass, msg) => { if (!pass) throw new assert.AssertionError({ message: msg, actual }); };
  const make = (neg) => ({
    toBe: (e) => check(neg ? !Object.is(actual, e) : Object.is(actual, e), `expected ${show(actual)} ${neg ? "not " : ""}toBe ${show(e)}`),
    toEqual: (e) => { let eq = true; try { assert.deepEqual(actual, e); } catch { eq = false; } check(neg ? !eq : eq, `expected ${show(actual)} ${neg ? "not " : ""}toEqual ${show(e)}`); },
    toContain: (e) => { const has = typeof actual === "string" ? actual.includes(e) : actual?.includes?.(e); check(neg ? !has : !!has, `expected ${show(actual)} ${neg ? "not " : ""}toContain ${show(e)}`); },
    toBeTruthy: () => check(neg ? !actual : !!actual, `expected ${show(actual)} toBeTruthy`),
    toBeFalsy: () => check(neg ? !!actual : !actual, `expected ${show(actual)} toBeFalsy`),
    toBeLessThan: (e) => check(neg ? !(actual < e) : actual < e, `expected ${show(actual)} toBeLessThan ${show(e)}`),
  });
  return { ...make(false), not: make(true) };
}
const vt = process.env.VITEST ? await import("vitest") : null;
const nt = vt ? null : await import("node:test");
const describe = vt?.describe ?? nt.describe;
const it = vt?.it ?? nt.it;
const expect = vt?.expect ?? shimExpect;

const NOW = Date.parse("2026-11-26T00:00:00.000Z");
const RESET = "2026-11-29T06:59:59.744Z"; // 11/25 の実際の戻り時刻
const usage = (weekly, fable, { updatedAt = "2026-11-25T22:00:00.000Z", resetsAt = RESET } = {}) => ({
  updatedAt,
  current: {
    windows: {
      ...(weekly === null ? {} : { weekly: { percentUsed: weekly, resetsAt } }),
      ...(fable === null ? {} : { fable: { percentUsed: fable, resetsAt } }),
    },
  },
});

describe("budgetMode", () => {
  it("11/25 の実数(週75%・Fable98%)は、ペースが危ないので強い節約・Fable 止め", () => {
    const m = budgetMode(usage(75, 98), NOW);
    expect(m.fable).toBe("off");
    expect(m.level).toBe("strict");
    expect(m.stale).toBe(false);
  });
  it("週の段階: 49→ふつう / 50→節約 / 80→強い節約 / 95→ほぼ空(ペースが穏やかな時)", () => {
    const late = "2026-11-26T05:00:00.000Z"; // 枠の終わり近く=時間の割に使いすぎではない
    const at = (p) => budgetMode(usage(p, 0, { resetsAt: late }), NOW).level;
    expect([at(49), at(50), at(80), at(95)]).toEqual(["normal", "save", "strict", "empty"]);
  });
  it("時間の割に先に使っているほど強く締める（%が低くても）", () => {
    // 枠が始まって1日(経過14%)で40% → 26ポイント先行 → 強い節約（前は「節約」止まりだった）
    const resetsAt = new Date(NOW + 6 * 86400000).toISOString();
    expect(budgetMode(usage(40, 0, { resetsAt }), NOW).level).toBe("strict");
  });
  it("12/1 の実数: 火曜夜 47%(経過33%)は強い節約、月曜夜 23%(経過14%)で節約", () => {
    const resetsAt = "2026-12-06T06:59:59.634Z";
    const tue = Date.parse("2026-12-01T14:41:00Z");
    expect(budgetMode({ updatedAt: "2026-12-01T14:00:00Z", current: { windows: { weekly: { percentUsed: 47, resetsAt } } } }, tue).level).toBe("strict");
    const mon = Date.parse("2026-11-30T07:21:50Z");
    expect(budgetMode({ updatedAt: "2026-11-30T07:00:00Z", current: { windows: { weekly: { percentUsed: 23, resetsAt } } } }, mon).level).toBe("save");
  });
  it("ペースどおり(使用%≒経過%)なら%の段階だけで決める", () => {
    const resetsAt = "2026-12-06T06:59:59.634Z";
    const wed = Date.parse("2026-12-02T07:00:00Z"); // 経過 42.9%
    expect(budgetMode({ updatedAt: "2026-12-02T06:00:00Z", current: { windows: { weekly: { percentUsed: 44, resetsAt } } } }, wed).level).toBe("normal");
  });
  it("Fable: 69→ok / 70→limit / 95→off", () => {
    const f = (p) => budgetMode(usage(10, p), NOW).fable;
    expect([f(69), f(70), f(95)]).toEqual(["ok", "limit", "off"]);
  });
  it("戻り時刻を過ぎた古い数字では締め付けない", () => {
    const m = budgetMode(usage(99, 99, { resetsAt: "2026-11-25T23:00:00.000Z" }), NOW);
    expect(m.level).toBe("normal");
    expect(m.fable).toBe("ok");
  });
  it("5時間より古い記録・週の数字が空・読めない記録は stale", () => {
    expect(budgetMode(usage(10, 10, { updatedAt: "2026-11-25T10:00:00.000Z" }), NOW).stale).toBe(true);
    expect(budgetMode(usage(null, null), NOW).stale).toBe(true);
    expect(budgetMode(null, NOW).stale).toBe(true);
  });
  it("記録が1回抜けたら古い（鮮度の上限5時間・#585。直しを12時間に戻すとこの検査が赤になる）", () => {
    expect(STALE_MS).toBe(5 * 60 * 60 * 1000);
    // 4時間前（ちょうど次の記録が来る頃）までは fresh、5時間ちょうども fresh
    expect(budgetMode(usage(36, 10, { updatedAt: "2026-11-25T20:00:00.000Z" }), NOW).stale).toBe(false);
    expect(budgetMode(usage(36, 10, { updatedAt: "2026-11-25T19:00:00.000Z" }), NOW).stale).toBe(false);
    // 5時間を超えたら stale。8時間前＝4時間ごとの記録が1回抜けた状態（12/28 19:22Z の記録のあと 23:22Z が抜けた形）
    expect(budgetMode(usage(36, 10, { updatedAt: "2026-11-25T18:59:00.000Z" }), NOW).stale).toBe(true);
    expect(budgetMode(usage(36, 10, { updatedAt: "2026-11-25T16:00:00.000Z" }), NOW).stale).toBe(true);
  });
  it("1回抜けた古い記録では、古い%から尽きる日・1日の目安を言い切らない（#585 の実地形）", () => {
    // 12/15 のペースが出る実数（週49%・1日9%）でも、記録が8時間前なら fresh として案内しない
    const fresh = { updatedAt: "2026-12-15T01:20:00.000Z", current: { windows: { weekly: { percentUsed: 49, resetsAt: "2026-12-20T06:59:59.000Z" } } } };
    const now = Date.parse("2026-12-15T01:27:00.000Z");
    expect(paceLine(budgetMode(fresh, now))).toContain("1日あたり9%");
    const missed = { ...fresh, updatedAt: "2026-12-14T17:27:00.000Z" };
    const m = budgetMode(missed, now);
    expect(m.stale).toBe(true);
    expect(paceLine(m)).toBe("");
    const t = budgetNotice(m);
    expect(t).toContain("8時間前で止まっている");
    expect(t).toContain("record-claude-usage");
    expect(t).not.toContain("週 49%");
    expect(t).not.toContain("1日あたり");
    expect(t).not.toContain("尽きます");
  });
});

describe("brainsLine", () => {
  const b = (updatedAt) => ({ updatedAt, brains: [
    { id: "muse", role: "agent", status: "ok" }, { id: "grok", role: "agent", status: "degraded" },
    { id: "groq", role: "text", status: "ok" }, { id: "glm", role: "agent", status: "quota" } ] });
  it("brains.json の実測から使える頭脳と止まっている頭脳を出す（順番・名前を文に書き込まない）", () => {
    const t = budgetNotice(budgetMode(usage(88, 0), NOW), { brains: b(new Date(NOW - 3600e3).toISOString()), now: NOW });
    expect(t).toContain("手を動かす=muse");
    expect(t).toContain("文章=groq");
    expect(t).toContain("止まっている=glm");
    expect(t).toContain("直近の1回が失敗（自動では使う）=grok"); // dispatch の auto は quota・down だけ飛ばす（#461）
    expect(t).not.toContain("止まっている=grok");
    expect(t).not.toContain("Codex が先頭");
  });
  it("brains.json が古い・無いときは何も言わない", () => {
    expect(brainsLine(b(new Date(NOW - 13 * 3600e3).toISOString()), NOW)).toBe("");
    expect(brainsLine(null, NOW)).toBe("");
  });
});

describe("budgetNotice", () => {
  it("ふつうでも振り分けの基本（無料・定額が先）を出す。司令塔の決まりは出さない（プロジェクト指示10）", () => {
    const t = budgetNotice(budgetMode(usage(10, 10), NOW));
    expect(t).toContain("ふつう");
    expect(t).toContain("安い手段が先");
    expect(t).toContain("dispatch.py");
    expect(t).not.toContain("既にあるスレッドへ回せないか");
    expect(t).not.toContain("サブエージェントを立てない");
  });
  it("強い節約では、節約の決まりも含めて Codex・dot・Fable 止めを伝える", () => {
    const t = budgetNotice(budgetMode(usage(75, 98), NOW));
    expect(t).toContain("強い節約");
    expect(t).toContain("dispatch.py");
    expect(t).toContain("--verify");
    expect(t).toContain("--out");
    expect(t).toContain("dot");
    expect(t).toContain("プランモードに入らない");
    expect(t).toContain("11/29");
  });
  it("節約以上では、スレッドを立てる側（司令塔）にも決まりを渡す", () => {
    expect(budgetNotice(budgetMode(usage(55, 10, { resetsAt: "2026-11-26T12:00:00.000Z" }), NOW))).toContain("既にあるスレッドへ回せないか");
    expect(budgetNotice(budgetMode(usage(75, 98), NOW))).toContain("ワークフロー・deep research を新しく立てない");
    expect(budgetNotice(budgetMode(usage(96, 98), NOW))).toContain("司令塔は新しいスレッドを立てない");
  });
  it("クラウドでは dispatch の行き先を会社PC（Remote Control）と dot に言い換える", () => {
    const m = budgetMode(usage(75, 98), NOW);
    expect(budgetNotice(m)).not.toContain("start_remote_control");
    expect(budgetNotice(m, { cloud: true })).toContain("start_remote_control");
    expect(budgetNotice(budgetMode(usage(10, 10), NOW), { cloud: true })).toContain("start_remote_control");
  });
  it("ほぼ空では週の枠と別の財布（月$200のAPIクレジット＝dispatch --brain claude-api）へ回し、Claude Code への API キーは禁じる", () => {
    const t = budgetNotice(budgetMode(usage(96, 50), NOW));
    expect(t).toContain("--brain claude-api");
    expect(t).toContain("Claude Code に API キーを入れて続けるのは禁止");
    expect(budgetNotice(budgetMode(usage(60, 10), NOW))).not.toContain("--brain claude-api");
  });
  it("記録が止まっていれば、それを言い、節約として振る舞わせる", () => {
    const t = budgetNotice(budgetMode(usage(null, null), NOW));
    expect(t).toContain("record-claude-usage");
    expect(t).toContain("dispatch.py");
  });
});

describe('日割りと、りんくへ先に伝える1行（2026-12-15）', () => {
  // 12/15 10:27 JST の実画面: 週49%・7日中2日目・「木曜午前に尽きる見込み」
  const usage = {
    updatedAt: '2026-12-15T01:20:00.000Z',
    current: { windows: { weekly: { percentUsed: 49, resetsAt: '2026-12-20T06:59:59.000Z' } } },
  };
  const now = Date.parse('2026-12-15T01:27:00.000Z');
  it('尽きる見込みの時刻と、1日あたりの目安を出す', () => {
    const m = budgetMode(usage, now);
    expect(m.hitAt).toBeTruthy();
    expect(new Date(m.hitAt).getUTCDay()).toBe(3); // 水曜(UTC)=木曜の朝(JST)
    expect(m.perDay).toBe(9); // 残り51% ÷ 約5.2日
    expect(paceLine(m)).toContain('1日あたり9%');
  });
  it('段階が上がったときは、りんくへの返事に添える1行を Claude に渡す', () => {
    const text = budgetNotice(budgetMode(usage, now));
    expect(text).toContain('りんくへの次の返事の最後に');
  });
  it('尽きない見込みなら何も言わない', () => {
    const calm = { ...usage, current: { windows: { weekly: { percentUsed: 20, resetsAt: '2026-12-20T06:59:59.000Z' } } } };
    expect(paceLine(budgetMode(calm, now))).toBe('');
  });
});

describe('無料リセットを入れて段階を決める（2026-12-23 りんく「リセット前提ならまだいける」）', () => {
  // 12/23 18:47 JST の実画面: 週76%・戻りは 12/27 16:00 JST・無料リセット1回（12/25 16:59 JST まで）
  const usage = {
    updatedAt: '2026-12-23T09:30:00.000Z',
    current: { windows: { weekly: { percentUsed: 76, resetsAt: '2026-12-27T07:00:00.000Z' } } },
  };
  const now = Date.parse('2026-12-23T09:47:00.000Z');
  const plan = { freeResets: [{ expiresAt: '2026-12-25T07:59:00.000Z' }] };
  it('リセットが無ければ今までどおり（経過44%で76%使用＝32ポイント先なので「ほぼ空」）', () => {
    expect(budgetMode(usage, now).level).toBe('empty');
    expect(budgetMode(usage, now).freeResets).toBe(0);
  });
  it('リセットが1回残っていれば、2枠分に対する%（38%）で決める', () => {
    const m = budgetMode(usage, now, plan);
    expect(m.freeResets).toBe(1);
    expect(m.level).toBe('normal');
    expect(m.weekly).toBe(76); // 見せる数字は素の週%のまま
    expect(m.perDay).toBe(31); // (200-76) ÷ 約3.9日
    expect(budgetNotice(m)).toContain('無料リセットが1回残っている');
  });
  it('期限を過ぎたリセット・使ったリセットは数えない', () => {
    expect(budgetMode(usage, Date.parse('2026-12-25T08:00:00.000Z'), plan).freeResets).toBe(0);
    expect(budgetMode(usage, now, { freeResets: [{ expiresAt: '2026-12-25T07:59:00.000Z', usedAt: '2026-12-24T00:00:00Z' }] }).freeResets).toBe(0);
    expect(budgetMode(usage, now, { freeResets: 'x' }).freeResets).toBe(0);
  });
  it('尽きる見込みの1行は、期限までにリセットを押す前提と言う', () => {
    const fast = { ...usage, current: { windows: { weekly: { percentUsed: 90, resetsAt: '2026-12-27T07:00:00.000Z' } } } };
    const line = paceLine(budgetMode(fast, now, plan));
    expect(line).toContain('12/25 16時までに無料リセット1回を押す前提');
  });
  it('素の週%が95%を超えたら、リセット込みでも「強い節約」より下げず、区切りで止めるよう言う', () => {
    const high = { ...usage, current: { windows: { weekly: { percentUsed: 97, resetsAt: '2026-12-27T07:00:00.000Z' } } } };
    const m = budgetMode(high, now, plan);
    expect(m.level).toBe('strict');
    expect(budgetNotice(m)).toContain('素の週%が95%を超えた');
  });
  it('押した後に usedAt を書き忘れても、記録した後に週%が10ポイント以上下がったら数えない', () => {
    const p = { freeResets: [{ expiresAt: '2026-12-25T07:59:00.000Z', recordedAt: '2026-12-23T10:30:00.000Z' }] };
    const after = (w) => ({
      updatedAt: '2026-12-24T03:00:00.000Z',
      history: [{ t: '2026-12-23T07:21:00Z', weekly: 74 }, { t: '2026-12-23T11:21:00Z', weekly: 80 }, { t: '2026-12-23T15:21:00Z', weekly: 88 }],
      current: { windows: { weekly: { percentUsed: w, resetsAt: '2026-12-27T07:00:00.000Z' } } },
    });
    const t = Date.parse('2026-12-24T03:10:00.000Z');
    expect(freeResetsLeft(p, t, after(3)).count).toBe(0);   // 88 → 3: 押された
    expect(freeResetsLeft(p, t, after(90)).count).toBe(1);  // 上がり続けている: まだ
    expect(freeResetsLeft(p, t, after(82)).count).toBe(1);  // 6ポイントの揺れは押したと見なさない
    // 記録の直後に押した（記録前の最後の点 76% → 記録後の最初の点 3%）も気づく
    const right = { updatedAt: '2026-12-23T15:00:00.000Z', history: [{ t: '2026-12-23T07:21:00Z', weekly: 76 }], current: { windows: { weekly: { percentUsed: 3, resetsAt: '2026-12-27T07:00:00.000Z' } } } };
    expect(freeResetsLeft(p, t, right).count).toBe(0);
    // 記録より前の下がり（前の週の区切り）は数えない
    const old = { ...after(90), history: [{ t: '2026-12-20T06:00:00Z', weekly: 95 }, { t: '2026-12-20T08:00:00Z', weekly: 1 }, ...after(90).history] };
    expect(freeResetsLeft(p, t, old).count).toBe(1);
  });
  it('記録が古い（stale）ときはリセットで割らない', () => {
    const old = { ...usage, updatedAt: '2026-12-22T09:00:00.000Z' };
    const m = budgetMode(old, now, plan);
    expect(m.stale).toBe(true);
    expect(m.freeResets).toBe(0);
    expect(m.level).toBe('empty');
  });
  it('一番早い期限を返し（表記が混ざっても時刻で比べる）、週が戻った後は数えた扱いにしない', () => {
    expect(freeResetsLeft({ freeResets: [{ expiresAt: '2026-12-25T16:59:00+09:00' }, { expiresAt: '2026-12-25T09:00:00Z' }] }, now).expiresAt).toBe('2026-12-25T16:59:00+09:00');
    expect(freeResetsLeft({ freeResets: [{ expiresAt: '2026-12-26T00:00:00Z' }, { expiresAt: '2026-12-25T07:59:00Z' }] }, now).expiresAt).toBe('2026-12-25T07:59:00Z');
    const m = budgetMode(usage, Date.parse('2026-12-27T08:00:00Z'), plan);
    expect(m.countedResets).toBeFalsy();
    expect(budgetNotice(m)).not.toContain('無料リセット');
  });
});

describe('押したリセットの後と、2倍の期間（2026-12-24 りんく「最適化して」）', () => {
  const plan = {
    freeResets: [{ expiresAt: '2026-12-25T07:59:00.000Z', usedAt: '2026-12-23T23:21:00.000Z' }],
    promos: [{ start: '2026-12-21T19:00:00.000Z', end: '2027-01-04T00:00:00.000Z', factor: 2 }],
  };
  // 12/25 4:25 JST の実数: リセット後20時間で 4%→43%
  const usage = {
    updatedAt: '2026-12-24T19:25:00.000Z',
    history: [
      { t: '2026-12-23T19:24:36.687Z', weekly: 92 },
      { t: '2026-12-23T23:21:47.823Z', weekly: 4 },
      { t: '2026-12-24T15:22:21.576Z', weekly: 38 },
    ],
    current: { windows: { weekly: { percentUsed: 43, resetsAt: '2026-12-27T07:00:00.000Z' } } },
  };
  const now = Date.parse('2026-12-24T20:20:00.000Z');
  it('リセットの後は、そこからの時間で見込む（週の頭からだと「ふつう・安全」に見えていた）', () => {
    const m = budgetMode(usage, now, plan);
    expect(m.level).toBe('strict');
    expect(m.pace).toBe('danger');
    expect(Date.parse(m.hitAt)).toBeLessThan(Date.parse('2026-12-26T03:00:00.000Z'));
  });
  it('usedAt を書き忘れても、history の下がりで数え直す', () => {
    expect(budgetMode(usage, now, { promos: plan.promos }).level).toBe('strict');
    expect(restartOf(null, usage, Date.parse('2026-12-20T07:00:00Z'), now)).toEqual({ t: Date.parse('2026-12-23T19:24:36.687Z'), base: 0 });
  });
  it('リセット後の点がまだ history に無くても、今の値の下がりで数え直す（grok の指摘）', () => {
    const u = { ...usage, history: [{ t: '2026-12-23T19:24:36.687Z', weekly: 92 }] };
    const m = budgetMode(u, now, { promos: plan.promos });
    expect(m.level).not.toBe('normal');
    expect(m.pace).toBe('danger');
  });
  it('リセット直後の少しの%だけで danger にしない（起点の%から数える）', () => {
    const u = { updatedAt: '2026-12-23T23:30:00.000Z', history: [{ t: '2026-12-23T19:24:36.687Z', weekly: 92 }], current: { windows: { weekly: { percentUsed: 4, resetsAt: '2026-12-27T07:00:00.000Z' } } } };
    const m = budgetMode(u, Date.parse('2026-12-23T23:40:00.000Z'), {});
    expect(m.level).toBe('normal');
  });
  it('2倍の時間は半分に数える', () => {
    expect(workMs(Date.parse('2027-01-03T07:00:00Z'), Date.parse('2027-01-04T03:00:00Z'), plan.promos)).toBe(11.5 * 3600000);
    expect(workMs(0, 3600000, [])).toBe(3600000);
    // 重なっても半分より小さくしない
    const twice = [...plan.promos, plan.promos[0]];
    expect(workMs(Date.parse('2026-12-29T00:00:00Z'), Date.parse('2026-12-29T02:00:00Z'), twice)).toBe(3600000);
  });
  it('1/3 16:00 JST に始まる週は、頭の2倍の時間を見て見込みを甘くしない', () => {
    const u = { updatedAt: '2027-01-04T03:00:00Z', current: { windows: { weekly: { percentUsed: 15, resetsAt: '2027-01-10T07:00:00.000Z' } } } };
    const t = Date.parse('2027-01-04T03:00:00Z');
    expect(Date.parse(budgetMode(u, t, plan).hitAt)).toBeLessThan(Date.parse(budgetMode(u, t, {}).hitAt));
  });
  it('2倍の途中で見ても、終わった後は通常の速さで減ると見込む', () => {
    const u = { updatedAt: '2027-01-03T20:00:00Z', current: { windows: { weekly: { percentUsed: 10, resetsAt: '2027-01-10T07:00:00.000Z' } } } };
    const t = Date.parse('2027-01-03T20:00:00Z');
    // 今の倍率（2倍）を週末まで続けると見込むと、2倍なしの直線と同じ時刻になる。それより早いこと
    expect(Date.parse(budgetMode(u, t, plan).hitAt)).toBeLessThan(Date.parse(budgetMode(u, t, {}).hitAt));
  });
  it('期間を丸ごと含む週は、2倍があっても見込みは変わらない', () => {
    const u = { updatedAt: '2026-12-29T07:00:00Z', current: { windows: { weekly: { percentUsed: 40, resetsAt: '2027-01-03T07:00:00.000Z' } } } };
    const t = Date.parse('2026-12-29T07:00:00Z');
    expect(budgetMode(u, t, plan).hitAt).toBe(budgetMode(u, t, {}).hitAt);
    expect(budgetMode(u, t, plan).level).toBe(budgetMode(u, t, {}).level);
  });
});
