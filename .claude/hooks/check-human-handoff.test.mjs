// check-human-handoff.mjs の回帰テスト。
// 何を守るか: 2026-11-10 の実例（Git Bash に貼るコマンド・画面を送って・PC で最新にして会議を動かして）は拒否、
// 「人に頼む理由:」付き・引用での言及・ふつうの報告は通す、無効化変数と壊れた入力は通す(fail-open)。
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { findHumanHandoff, findTextFileAttachments, findConfirmationAsk, findCommandWithoutPlace, findWeakReason, findHandoffViolation, findResultHandoffViolation, findKeyAskWithoutMcp } from "./check-human-handoff.mjs";

const HOOK = fileURLToPath(new URL("./check-human-handoff.mjs", import.meta.url));
const run = (input, env = {}) =>
  spawnSync(process.execPath, [HOOK], { input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf8", env: { ...process.env, ...env } });
const post = (text) => ({ tool_name: "mcp__hearthbot__post_message", tool_input: { text } });
const decision = (r) => (r.stdout ? JSON.parse(r.stdout).hookSpecificOutput?.permissionDecision : undefined);

describe("結果文の判定入口（dispatch など hook が届かない頭脳向け）", () => {
  const checkText = (text, env = {}) =>
    spawnSync(process.execPath, [HOOK, "--check-text"], { input: text, encoding: "utf8", env: { ...process.env, ...env } });

  it("既存の判定部品で確認依頼と人への手作業依頼を拾う", () => {
    expect(findHandoffViolation({ texts: ["鍵の置き場所を教えてください。"] })?.kind).toBe("key_ask");
    expect(findResultHandoffViolation("鍵の置き場所を教えてください。")?.kind).toBe("key_ask");
    expect(findHandoffViolation({ texts: ["このまま進めてよいですか？"] })?.kind).toBe("confirmation_ask");
    expect(findResultHandoffViolation("このまま進めてよいですか？")?.kind).toBe("confirmation_ask");
    expect(findResultHandoffViolation("本番に反映したので画面を開いて確認してください")?.kind).toBe("human_handoff");
    expect(findResultHandoffViolation("実装と自動テストが完了しました。")).toBeNull();
  });

  it("標準入力の文を JSON で返し、無効化時は fail-open", () => {
    const hit = checkText("OKをください。");
    expect(hit.status).toBe(0);
    expect(JSON.parse(hit.stdout).violation.kind).toBe("confirmation_ask");
    expect(JSON.parse(checkText("OKをください。", { HUMAN_HANDOFF_CHECK_OFF: "1" }).stdout)).toEqual({ violation: null });
  });

  it("許された理由がある確認・手作業依頼は違反にしない", () => {
    expect(findResultHandoffViolation("本番DBを消してよいですか。確認が要る理由: 消す操作（本番DBの削除）")).toBeNull();
    expect(findResultHandoffViolation("ログイン画面で承認してください。人に頼む理由: 本人のログインが要るため")).toBeNull();
  });
});

describe("findHumanHandoff", () => {
  it("2026-11-10 の実例を拾う", () => {
    expect(findHumanHandoff(["Git Bash に次の1行を貼って実行してください\n```\nnpx wrangler deploy\n```"])).not.toBeNull();
    expect(findHumanHandoff(["wrangler login を実行してください。"])).not.toBeNull();
    expect(findHumanHandoff(["画面を送ってください"])).not.toBeNull();
    // 2026-11-16: LINE Bot の確認をスマホで頼む（LINEシミュレーションで AI がやる）
    expect(findHumanHandoff(["スマホのLINEでメニューを押して確かめてください"])).not.toBeNull();
    expect(findHumanHandoff(["LINEで「分身をつくる」と送ってみてください"])).not.toBeNull();
    expect(findHumanHandoff(["PCで tsuioku を git pull で最新にしてから会議を動かしてください"])).not.toBeNull();
    expect(findHumanHandoff(["下のコマンドを実行してください\n```\nnode scripts/x.mjs\n```"])).not.toBeNull();
  });
  it("ふつうの報告・引用での言及は拾わない", () => {
    expect(findHumanHandoff(["wrangler deploy まで自分で実行し、本番で確認しました。"])).toBeNull();
    expect(findHumanHandoff(["これからは「Git Bash に貼って実行して」と頼む前に止まります。"])).toBeNull();
    expect(findHumanHandoff(["マージしてよいか教えてください。"])).toBeNull();
    expect(findHumanHandoff(["LINEシミュレーションで本番の webhook に送って確かめました。39/39 です。"])).toBeNull();
  });
  it("テスト版・本番を人に確かめさせる依頼を拾う（2026-11-30 本人「テスト版のたしかめめんどう」・11-27 自動デバッグ）", () => {
    expect(findHumanHandoff(["TestFlight のテスト版を入れて確かめてください"])).not.toBeNull();
    expect(findHumanHandoff(["本番に反映したので画面を開いて確認してください"])).not.toBeNull();
    expect(findHumanHandoff(["直しました。本番で見てみてください"])).not.toBeNull();
    expect(findHumanHandoff(["Appium でテスト版を入れて確かめました。12/12 画面とも合格です。"])).toBeNull();
    expect(findHumanHandoff(["本番に反映し、Playwright で全ページ確認しました。"])).toBeNull();
  });
});

describe("hook", () => {
  it("理由なしの依頼は deny、理由ありは通す", () => {
    expect(decision(run(post("Git Bash に貼って実行してください")))).toBe("deny");
    expect(decision(run(post("Git Bash に貼って実行してください。人に頼む理由: 本人のログイン画面での承認が要るため")))).toBeUndefined();
  });
  it("request_decision の選択肢の中も見る", () => {
    const r = run({ tool_name: "mcp__hearthbot__request_decision", tool_input: { question: "どうしますか", options: [{ label: "自分で", consequence: "PowerShell で実行してください" }] } });
    expect(decision(r)).toBe("deny");
  });
  it("対象外のツール・無効化・壊れた入力は通す", () => {
    expect(decision(run({ tool_name: "Bash", tool_input: { command: "echo 貼って実行して Git Bash" } }))).toBeUndefined();
    expect(decision(run(post("Git Bash に貼って実行してください"), { HUMAN_HANDOFF_CHECK_OFF: "1" }))).toBeUndefined();
    expect(run("not json").status).toBe(0);
  });
});

describe("テキストのファイルの添付（08 §3.6、2026-11-11）", () => {
  const attach = (text, outs) => ({ tool_name: "mcp__hearthbot__post_message", tool_input: { text, attached_outputs: outs } });
  it(".md / .txt の添付だけを拾う", () => {
    expect(findTextFileAttachments({ attached_outputs: [{ kind: "file", ref: "/mnt/project-files/x/plan.md" }, { kind: "file", ref: "/mnt/project-files/a.png" }] })).toEqual(["/mnt/project-files/x/plan.md"]);
    expect(findTextFileAttachments({ attached_outputs: [{ kind: "link", ref: "https://claude.ai/artifact/x.md" }] })).toEqual([]);
    expect(findTextFileAttachments({ text: "x" })).toEqual([]);
  });
  it("理由なしの .md 添付は deny、理由ありは通す", () => {
    expect(decision(run(attach("手順をまとめました。", [{ kind: "file", ref: "/mnt/project-files/x/steps.md" }])))).toBe("deny");
    expect(decision(run(attach("設計書です。ファイルにする理由: 次のAIへの引き継ぎの正本", [{ kind: "file", ref: "/mnt/project-files/x/DESIGN.md" }])))).toBeUndefined();
  });
  it("画像・Artifact・リンクの添付は止めない", () => {
    expect(decision(run(attach("画面です。", [{ kind: "file", ref: "/mnt/project-files/x/shot.png" }, { kind: "frame", ref: "https://claude.ai/artifact/abc" }])))).toBeUndefined();
  });
});

describe("人に確認を求めない（2026-11-16 りんく「全体設定として人間に確認をもとめさせない」）", () => {
  it("2026-11-15 の実例（マージの一言をお願い）を拾う", () => {
    expect(findConfirmationAsk("mcp__hearthbot__post_message", ["りんくさんへのお願い: このスレッドに「tsuioku の #650 をマージして」と書いてください"])).not.toBeNull();
    expect(findConfirmationAsk("mcp__hearthbot__post_message", ["このまま進めてよいですか？"])).not.toBeNull();
    expect(findConfirmationAsk("mcp__hearthbot__post_message", ["A案とB案、どちらにしますか"])).not.toBeNull();
    expect(findConfirmationAsk("mcp__hearthbot__post_message", ["OKをください。"])).not.toBeNull();
  });
  it("ふつうの報告・取り消し線・引用は拾わない", () => {
    expect(findConfirmationAsk("mcp__hearthbot__post_message", ["2本ともマージしました。チェックは全部緑です。"])).toBeNull();
    expect(findConfirmationAsk("mcp__hearthbot__post_message", ["~~このスレッドに一言と書いてください~~ 不要になりました"])).toBeNull();
    // 2026-12-25: 説明の「と書いている」「と書いてある」は頼みではない（grok のレビューの答えを誤判定した）
    expect(findConfirmationAsk("mcp__hearthbot__post_message", ["プライバシー（privacy-policy.html:212）だけが無料と書いている"])).toBeNull();
    expect(findConfirmationAsk("mcp__hearthbot__post_message", ["規約には返金しないと書いてあります"])).toBeNull();
    expect(findConfirmationAsk("mcp__hearthbot__post_message", ["このスレッドに「OK」と書いていただけますか"])).not.toBeNull();
    // 別AIレビュー(grok) 12/26: 「書いておいて」「伝えてあげて」は頼み、「書いていない」は説明
    expect(findConfirmationAsk("mcp__hearthbot__post_message", ["このスレッドに「OK」と書いておいてください"])).not.toBeNull();
    expect(findConfirmationAsk("mcp__hearthbot__post_message", ["担当の人にマージしたと伝えてあげてください"])).not.toBeNull();
    expect(findConfirmationAsk("mcp__hearthbot__post_message", ["README には期限を書いていない"])).toBeNull();
    expect(findConfirmationAsk("mcp__hearthbot__post_message", ["「よろしいですか」と聞くのをやめました。"])).toBeNull();
  });
  it("選択肢カード・質問ツールは理由なしなら deny、お金／消す／戻せない の理由つきなら通す", () => {
    const card = (reason) => run({ tool_name: "mcp__hearthbot__request_decision", tool_input: { question: "有料プランにしますか", reason, options: [{ label: "はい", consequence: "月$20" }, { label: "いいえ", consequence: "無料のまま" }] } });
    expect(decision(card("おすすめ"))).toBe("deny");
    expect(decision(card("確認が要る理由: お金がかかる（月$20の有料プラン）"))).toBeUndefined();
    expect(decision(run({ tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "どの色？" }] } }))).toBe("deny");
  });
  it("確認が要る理由が お金／消す／戻せない 以外なら通さない", () => {
    expect(decision(run(post("進めてよいですか。確認が要る理由: 念のため")))).toBe("deny");
    expect(decision(run(post("本番DBを消してよいですか。確認が要る理由: 消す操作（本番DBの削除）")))).toBeUndefined();
  });
  it("使い方が変わる直しは、おすすめ付きで聞いてよい（2026-12-24 りんく、28_USER_WALKTHROUGH）", () => {
    const card = (reason) => run({ tool_name: "mcp__hearthbot__request_decision", tool_input: { question: "取り消しの入口をマイページへ移しますか", reason, options: [{ label: "移す", consequence: "入口が上に出る" }, { label: "今のまま", consequence: "3画面奥のまま" }] } });
    expect(decision(card("確認が要る理由: 使い方が変わる（取り消しの入口の場所）。おすすめ: 移す（3画面奥で見つからない人が多い）"))).toBeUndefined();
    expect(decision(card("見た目の好み"))).toBe("deny");
    // おすすめが無い・「変わるわけではない」は通さない（別AIレビュー grok の指摘）
    expect(decision(card("確認が要る理由: 使い方が変わる（取り消しの入口の場所）"))).toBe("deny");
    expect(decision(card("確認が要る理由: 使い方が変わるわけではない。おすすめ: 移す"))).toBe("deny");
  });
});

describe("人に渡すコマンドには場所を入れる（08 §3.7、2026-11-16 りんく「ディレクトリの位置も必ずいれる」）", () => {
  const F = "```";
  const good = `会社PCの PowerShell で、下を貼ってください。人に頼む理由: 本人のログイン画面での承認が要るため\n${F}powershell\ncd "C:\\Users\\info\\OneDrive\\デスクトップ\\Resilio\\github\\web-ios-android"\nnpm run deploy:site\n${F}`;
  it("場所・PC・シェルがそろっていれば null", () => {
    expect(findCommandWithoutPlace([good])).toBeNull();
    expect(findCommandWithoutPlace([`どちらのPCでも、PowerShell で。場所はどこでもよいです。\n${F}\nwinget upgrade --all\n${F}`])).toBeNull();
    expect(findCommandWithoutPlace([`会社PCで\n${F}powershell\ngit -C "C:\\x\\tsuioku" pull\n${F}`])).toBeNull();
  });
  it("欠けているものを返す", () => {
    expect(findCommandWithoutPlace([`${F}\nnpm run deploy:site\n${F}`])).toEqual(["フォルダ（cd \"<場所>\"）", "PC（会社PC／レッツノート）", "シェル（PowerShell 等）"]);
    expect(findCommandWithoutPlace([`会社PCの PowerShell で\n${F}\nnpm run deploy:site\n${F}`])).toEqual(["フォルダ（cd \"<場所>\"）"]);
  });
  it("コマンドでないコードブロック（Chrome の Claude に貼る文など）は見ない", () => {
    expect(findCommandWithoutPlace([`${F}\nApp Store Connect の「App のプライバシー」を開いて…\n${F}`])).toBeNull();
    expect(findCommandWithoutPlace(["コードブロックなし"])).toBeNull();
  });
  it("hook: 人に頼むコマンドで場所が無ければ deny、そろえば通す", () => {
    expect(decision(run(post(`PowerShell で実行してください。人に頼む理由: 本人のログインが要るため\n${F}\nnpm run deploy:site\n${F}`)))).toBe("deny");
    expect(decision(run(post(good)))).toBeUndefined();
  });
  it("hook: 自分で走らせた報告のコードブロックは止めない", () => {
    expect(decision(run(post(`本番に反映しました。\n${F}\nnpm run deploy:site\n${F}`)))).toBeUndefined();
  });
});

// 2026-12-03: 「人に頼む理由:」が通行証になっていた3件の実例（schtasks 登録・Vercel の申し込み解除・Claude アプリのフォルダ上限）。
describe("findWeakReason（理由の一行を通行証にしない）", () => {
  const schtasks = "会社PCで1行だけ貼ってください。\n人に頼む理由: タスクスケジューラへの登録を、PC側の安全判定がAIには許可しないためです。";
  const vercel = "画面からお願いします。\n人に頼む理由: 申し込みを外す操作は API に無く、画面からしかできないため";
  const folder = "人に頼む理由: Claudeアプリ自身の設定画面はAIから見えないため、1回だけお願いします。";
  it("12/2〜12/3 の3件は、塞ぐ手当て（PR/Issue）が無いので弱い", () => {
    expect(findWeakReason([schtasks])).toMatch(/塞ぐ手当て/);
    expect(findWeakReason([folder])).toMatch(/塞ぐ手当て/);
  });
  it("「画面でしか」は、内蔵ブラウザで試した形跡が無ければ弱い", () => {
    expect(findWeakReason([vercel])).toMatch(/内蔵ブラウザ/);
    expect(findWeakReason([vercel + "\n内蔵ブラウザ（Claude_Browser）でも押せなかった。塞ぐ手当て: #999"])).toBeNull();
  });
  it("塞ぐ手当ての番号か URL があれば通す", () => {
    expect(findWeakReason([schtasks + "\n塞ぐ手当て: #301"])).toBeNull();
    expect(findWeakReason([folder + "\n塞ぐ手当て: https://github.com/kimito-link/web-ios-android/issues/302"])).toBeNull();
    expect(findWeakReason([folder + "\n塞ぐ手当て: kimito-link/ai-hub#5"])).toBeNull();
  });
  it("本人しかできない種類（ログイン・鍵の発行・課金・2段階認証）は手当てなしで通す", () => {
    expect(findWeakReason(["人に頼む理由: 本人のログイン画面での承認が要るため"])).toBeNull();
    expect(findWeakReason(["人に頼む理由: スマホの認証アプリとつなぐ2段階認証は本人しかできないため"])).toBeNull();
    expect(findWeakReason(["人に頼む理由: 本番の鍵の発行ボタンは本人しか押せないため"])).toBeNull();
  });
  it("hook: 弱い理由は deny、手当て付きは通す", () => {
    expect(decision(run(post(schtasks)))).toBe("deny");
    expect(decision(run(post(schtasks + "\n塞ぐ手当て: #301")))).toBeUndefined();
  });
});

describe("findKeyAskWithoutMcp（鍵を人に聞かない・2026-12-05）", () => {
  it("2026-12-05 の実例を拾う", () => {
    expect(findKeyAskWithoutMcp(["Cloudflare の鍵(APIトークン)を、どこに保管しているか教えてください。"])).not.toBeNull();
    expect(findKeyAskWithoutMcp(["保管している所から鍵をコピーして「クリップボードから取って」と言ってください"])).not.toBeNull();
    expect(findKeyAskWithoutMcp(["トークンの入っているファイルを教えてください"])).not.toBeNull();
  });
  it("MCP を試した一行があれば通す・報告は拾わない", () => {
    expect(findKeyAskWithoutMcp(["鍵の置き場所を教えてください。\nMCPで試した: Cloudflare MCP で POST /user/tokens は権限なしの403"])).toBeNull();
    expect(findKeyAskWithoutMcp(["鍵は使わず、Cloudflare を GitHub に直接つなぎました。"])).toBeNull();
    expect(findKeyAskWithoutMcp(["これで鍵は一切いらなくなります。GitHub の許可を足してください。"])).toBeNull();
  });
  it("hook として「人に頼む理由:」があっても拒否する", () => {
    const r = run(post("鍵の置き場所を教えてください。\n人に頼む理由: PC の安全判定が止めるため。塞ぐ手当て: #386"));
    expect(decision(r)).toBe("deny");
    expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason).toMatch(/MCPで試した/);
  });
});
