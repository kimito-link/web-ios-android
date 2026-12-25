import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { collectRecentToolNames, collectRecentToolUses, coreLinesOf, describeCoverageGap, findReadCoverage } from "./transcript-reads.mjs";

// 合成した会話ログ: Read の tool_use と tool_result(行番号付き)を並べる。
const TARGET = resolve(join(tmpdir(), "CLAUDE.md"));
const lines = (n, f = (i) => `行${i}`) => Array.from({ length: n }, (_, i) => f(i + 1));
const numbered = (arr, start) => arr.map((t, i) => `${start + i}\t${t}`).join("\n");

function transcript(reads) {
  const rows = [];
  reads.forEach((r, k) => {
    const id = `t${k}`;
    rows.push({ message: { content: [{ type: "tool_use", id, name: "Read", input: { file_path: TARGET } }] } });
    rows.push({ message: { content: [{ type: "tool_result", tool_use_id: id, content: numbered(r.lines, r.start) }] } });
  });
  const dir = mkdtempSync(join(tmpdir(), "tr-"));
  const p = join(dir, "t.jsonl");
  writeFileSync(p, rows.map((r) => JSON.stringify(r)).join("\n"));
  return p;
}
const cur = lines(10).join("\n");

describe("findReadCoverage（読んだ行が今の内容と一致しているか）", () => {
  it("1回で全文を読めば complete", () => {
    const t = transcript([{ start: 1, lines: lines(10) }]);
    expect(findReadCoverage(t, TARGET, cur).complete).toBe(true);
  });
  it("後半を先に、前半を後に読んでも complete（以前は先頭から読み直すと後半が捨てられた）", () => {
    const t = transcript([{ start: 6, lines: lines(10).slice(5) }, { start: 1, lines: lines(10).slice(0, 5) }]);
    expect(findReadCoverage(t, TARGET, cur).complete).toBe(true);
  });
  it("一部だけ読んだなら、足りない行範囲を返す", () => {
    const t = transcript([{ start: 1, lines: lines(10).slice(0, 4) }]);
    const c = findReadCoverage(t, TARGET, cur);
    expect(c.complete).toBe(false);
    expect(c.readAny).toBe(true);
    expect(c.staleOrUnread).toEqual([[5, 10]]);
  });
  it("読んだ後に1行書き換わったら、その行だけを古いとして返す", () => {
    const t = transcript([{ start: 1, lines: lines(10) }]);
    const changed = lines(10, (i) => (i === 4 ? "書き換え後" : `行${i}`)).join("\n");
    expect(findReadCoverage(t, TARGET, changed).staleOrUnread).toEqual([[4, 4]]);
  });
  it("書き換え後に、その行だけ読み直せば complete（全文を読み直さなくてよい）", () => {
    const changedLines = lines(10, (i) => (i === 4 ? "書き換え後" : `行${i}`));
    const t = transcript([{ start: 1, lines: lines(10) }, { start: 4, lines: [changedLines[3]] }]);
    expect(findReadCoverage(t, TARGET, changedLines.join("\n")).complete).toBe(true);
  });
  it("一度も読んでいなければ readAny=false で全行が未読", () => {
    const t = transcript([]);
    const c = findReadCoverage(t, TARGET, cur);
    expect(c.readAny).toBe(false);
    expect(c.staleOrUnread).toEqual([[1, 10]]);
  });
  it("末尾に行が増えたら、増えた分だけを未読にする", () => {
    const t = transcript([{ start: 1, lines: lines(10) }]);
    expect(findReadCoverage(t, TARGET, lines(12).join("\n")).staleOrUnread).toEqual([[11, 12]]);
  });
  it("CRLF のファイルでも LF の読み取り結果と一致する", () => {
    const t = transcript([{ start: 1, lines: lines(3) }]);
    expect(findReadCoverage(t, TARGET, lines(3).join("\r\n")).complete).toBe(true);
  });
});

describe("describeCoverageGap（拒否文に出す案内）", () => {
  it("読むべき offset と limit を示し、全文の読み直しは不要と言う", () => {
    const msg = describeCoverageGap({ staleOrUnread: [[401, 900]] });
    expect(msg).toContain("offset=400");
    expect(msg).toContain("offset=800");
    expect(msg).toContain("全文を読み直す必要はありません");
    expect(msg).toContain("計 500 行");
  });
});

describe("核マーカー(core:end)", () => {
  const withMarker = [...lines(6), "<!-- core:end — ここまでが核 -->", ...lines(4, (i) => `核の外${i}`)].join("\n");
  const head = (k) => withMarker.split("\n").slice(0, k);
  it("マーカーが無ければ全行が対象(他プロジェクトの CLAUDE.md は従来どおり)", () => {
    expect(coreLinesOf(lines(10).join("\n"))).toHaveLength(10);
  });
  it("マーカーの行までが核。それ以降は対象外", () => {
    expect(coreLinesOf(withMarker)).toHaveLength(7);
  });
  it("核だけ読めば complete(核の外を読んでいなくてよい)", () => {
    expect(findReadCoverage(transcript([{ start: 1, lines: head(7) }]), TARGET, withMarker).complete).toBe(true);
  });
  it("核の中が未読なら、核の範囲だけを案内する(核の外は含めない)", () => {
    expect(findReadCoverage(transcript([{ start: 1, lines: head(3) }]), TARGET, withMarker).staleOrUnread).toEqual([[4, 7]]);
  });
  it("核の外が書き換わっても、核を読んでいれば通る(巨大な後半を読み直させない)", () => {
    const t = transcript([{ start: 1, lines: head(7) }]);
    expect(findReadCoverage(t, TARGET, withMarker.replace("核の外2", "核の外・書き換え")).complete).toBe(true);
  });
  it("coreOnly:false なら全行を要求する", () => {
    expect(findReadCoverage(transcript([{ start: 1, lines: head(7) }]), TARGET, withMarker, { coreOnly: false }).complete).toBe(false);
  });
});

describe("collectRecentToolUses / collectRecentToolNames（直近のツール呼び出しを新しい順に）", () => {
  const mk = (names) => {
    const dir = mkdtempSync(join(tmpdir(), "tu-"));
    const p = join(dir, "t.jsonl");
    const rows = names.map((n, i) => JSON.stringify({ message: { content: [{ type: "tool_use", id: `u${i}`, name: n, input: { i } }] } }));
    writeFileSync(p, rows.join("\n") + "\nこわれた行\n");
    return p;
  };
  it("末尾から limit 件だけ、入力ごと返す（壊れた行は飛ばす）", () => {
    const p = mk(["Grep", "Read", "Bash"]);
    expect(collectRecentToolNames(p, 2)).toEqual(["Bash", "Read"]);
    expect(collectRecentToolUses(p, 1)).toEqual([{ name: "Bash", input: { i: 2 } }]);
  });
  it("transcript が無ければ空", () => {
    expect(collectRecentToolNames(join(tmpdir(), "nai-no.jsonl"), 5)).toEqual([]);
  });
});

// Grok（xAI Grok Build）の会話ログ。形は会社PC の ~/.grok/sessions/… の実物（2026-12-25）に合わせた。
function writeRows(rows) {
  const dir = mkdtempSync(join(tmpdir(), "grok-"));
  const p = join(dir, "t.jsonl");
  writeFileSync(p, rows.map((r) => JSON.stringify(r)).join("\n"));
  return p;
}
// Grok の行番号: 「N→」を1行目と10の倍数の行にだけ付ける。
const arrowed = (arr, start) => arr.map((t, i) => (i === 0 || (start + i) % 10 === 0 ? `${start + i}→${t}` : t)).join("\n");

// updates.jsonl（transcript_path が指す更新の流れ）: tool_call → tool_call_update(rawOutput.FileContent)
function grokUpdates(reads, { name = "read_file", path = TARGET } = {}) {
  const rows = [];
  reads.forEach((r, k) => {
    const id = `call-${k}`;
    rows.push({ method: "session/update", params: { update: { sessionUpdate: "tool_call", toolCallId: id, title: name, rawInput: { target_file: path, limit: 400 }, _meta: { "x.ai/tool": { name, kind: "read" } } } } });
    const text = arrowed(r.lines, r.start);
    rows.push({ method: "session/update", params: { update: { sessionUpdate: "tool_call_update", toolCallId: id, status: "completed", content: [{ type: "content", content: { type: "text", text } }], rawOutput: { type: "ReadFile", FileContent: { content: text, absolute_path: path, offset: null, raw_output: r.lines.join("\n"), total_lines: r.lines.length } } } } });
  });
  return writeRows(rows);
}
// chat_history.jsonl: tool_calls[].arguments が JSON 文字列、結果は tool_call_id と文字列 content
function grokChat(reads, { name = "read_file", path = TARGET } = {}) {
  const rows = [];
  reads.forEach((r, k) => {
    const id = `call-${k}-0`;
    rows.push({ type: "assistant", content: "", tool_calls: [{ id, name, arguments: JSON.stringify({ target_file: path, offset: r.start - 1, limit: 400 }) }] });
    rows.push({ type: "tool_result", tool_call_id: id, content: arrowed(r.lines, r.start) });
  });
  return writeRows(rows);
}

describe("Grok の会話ログでも「読んだ」を数える（読んでいなければ止めるのは同じ）", () => {
  const cur25 = lines(25).join("\n");
  for (const [label, make] of [["updates.jsonl", grokUpdates], ["chat_history.jsonl", grokChat]]) {
    it(`${label}: 全文を読めば complete`, () => {
      expect(findReadCoverage(make([{ start: 1, lines: lines(25) }]), TARGET, cur25).complete).toBe(true);
    });
    it(`${label}: 分けて読んでも complete`, () => {
      const t = make([{ start: 11, lines: lines(25).slice(10) }, { start: 1, lines: lines(25).slice(0, 10) }]);
      expect(findReadCoverage(t, TARGET, cur25).complete).toBe(true);
    });
    it(`${label}: 一部だけなら足りない範囲を返す`, () => {
      const c = findReadCoverage(make([{ start: 1, lines: lines(25).slice(0, 12) }]), TARGET, cur25);
      expect(c.complete).toBe(false);
      expect(c.staleOrUnread).toEqual([[13, 25]]);
    });
    it(`${label}: 読んだ後に書き換わった行は古いとして止める`, () => {
      const c = findReadCoverage(make([{ start: 1, lines: lines(25) }]), TARGET, lines(25, (i) => (i === 20 ? "変更" : `行${i}`)).join("\n"));
      expect(c.complete).toBe(false);
      expect(c.staleOrUnread).toEqual([[20, 20]]);
    });
    it(`${label}: 別のファイル・別のツールを読んだだけでは数えない`, () => {
      expect(findReadCoverage(make([{ start: 1, lines: lines(25) }], { path: resolve(join(tmpdir(), "OTHER.md")) }), TARGET, cur25).readAny).toBe(false);
      expect(findReadCoverage(make([{ start: 1, lines: lines(25) }], { name: "grep" }), TARGET, cur25).readAny).toBe(false);
    });
  }
  it("chat_history: 本文が「3→」で始まる行を行番号と取り違えて削らない", () => {
    const body = lines(12, (i) => (i === 3 ? "3→矢印で始まる本文" : `行${i}`));
    expect(findReadCoverage(grokChat([{ start: 1, lines: body }]), TARGET, body.join("\n")).complete).toBe(true);
  });
  it("updates: 開始行が分からない結果は数えない（fail-closed）", () => {
    const rows = [
      { method: "session/update", params: { update: { sessionUpdate: "tool_call", toolCallId: "c", title: "read_file", rawInput: { target_file: TARGET } } } },
      { method: "session/update", params: { update: { sessionUpdate: "tool_call_update", toolCallId: "c", status: "completed", rawOutput: { FileContent: { content: "番号なし", raw_output: lines(10).join("\n") } } } } },
    ];
    expect(findReadCoverage(writeRows(rows), TARGET, cur).readAny).toBe(false);
  });
});

describe("Grok: 読んでいない行を読んだと数える穴を作らない（別AIレビュー neon 12/26 の指摘）", () => {
  const upd = (id, extra, fc) => [
    { method: "session/update", params: { update: { sessionUpdate: "tool_call", toolCallId: id, title: "read_file", rawInput: { target_file: TARGET, ...extra } } } },
    { method: "session/update", params: { update: { sessionUpdate: "tool_call_update", toolCallId: id, status: "completed", rawOutput: { FileContent: fc } } } },
  ];
  it("番号付きの本文と raw_output が食い違えば数えない（部分読みなのに raw_output が全文、など）", () => {
    const t = writeRows(upd("c", {}, { content: arrowed(lines(4), 1), absolute_path: TARGET, raw_output: lines(10).join("\n") }));
    expect(findReadCoverage(t, TARGET, cur).readAny).toBe(false);
  });
  it("0→ で始まる偽の本文は数えない", () => {
    const t = writeRows([
      { type: "assistant", tool_calls: [{ id: "x", name: "read_file", arguments: JSON.stringify({ target_file: TARGET }) }] },
      { type: "tool_result", tool_call_id: "x", content: ["0→偽", ...lines(10)].join("\n") },
    ]);
    expect(findReadCoverage(t, TARGET, cur).readAny).toBe(false);
  });
  it("10の倍数の行に番号が無ければ（行のずれ）数えない", () => {
    const t = writeRows([
      { type: "assistant", tool_calls: [{ id: "x", name: "read_file", arguments: JSON.stringify({ target_file: TARGET }) }] },
      { type: "tool_result", tool_call_id: "x", content: ["1→行1", ...lines(12).slice(1)].join("\n") },
    ]);
    expect(findReadCoverage(t, TARGET, lines(12).join("\n")).readAny).toBe(false);
  });
  it("末尾の改行・CRLF で余分な空行を読んだことにしない／CRLF でも一致する", () => {
    const t = writeRows([
      { type: "assistant", tool_calls: [{ id: "x", name: "read_file", arguments: JSON.stringify({ target_file: TARGET }) }] },
      { type: "tool_result", tool_call_id: "x", content: arrowed(lines(4), 1).replace(/\n/g, "\r\n") + "\r\n" },
    ]);
    const c = findReadCoverage(t, TARGET, [...lines(4), ""].join("\n") + "\n行6");
    expect(c.staleOrUnread).toEqual([[5, 6]]);
  });
  it("id が空・無い呼び出しは、id の無い結果と結びつけない", () => {
    const t = writeRows([
      { type: "assistant", tool_calls: [{ id: "", name: "read_file", arguments: JSON.stringify({ target_file: TARGET }) }] },
      { type: "tool_result", tool_call_id: "", content: arrowed(lines(10), 1) },
      { type: "assistant", tool_calls: [{ name: "read_file", arguments: JSON.stringify({ target_file: TARGET }) }] },
      { message: { content: [{ type: "tool_result", content: numbered(lines(10), 1) }] } },
    ]);
    expect(findReadCoverage(t, TARGET, cur).readAny).toBe(false);
  });
  it("相対パスの読み取りは chat_history では数えない（どこから見た相対か分からない）", () => {
    const t = writeRows([
      { type: "assistant", tool_calls: [{ id: "x", name: "read_file", arguments: JSON.stringify({ target_file: "CLAUDE.md" }) }] },
      { type: "tool_result", tool_call_id: "x", content: arrowed(lines(10), 1) },
    ]);
    expect(findReadCoverage(t, TARGET, cur).readAny).toBe(false);
  });
  it("updates では相対パスでも、結果の absolute_path が対象なら数える／別のファイルなら数えない", () => {
    const fc = (abs) => ({ content: arrowed(lines(10), 1), absolute_path: abs, raw_output: lines(10).join("\n") });
    const rel = (abs) => writeRows([
      { method: "session/update", params: { update: { sessionUpdate: "tool_call", toolCallId: "c", title: "read_file", rawInput: { target_file: "CLAUDE.md" } } } },
      { method: "session/update", params: { update: { sessionUpdate: "tool_call_update", toolCallId: "c", status: "completed", rawOutput: { FileContent: fc(abs) } } } },
    ]);
    expect(findReadCoverage(rel(TARGET), TARGET, cur).complete).toBe(true);
    expect(findReadCoverage(rel(resolve(join(tmpdir(), "x", "CLAUDE.md"))), TARGET, cur).readAny).toBe(false);
    expect(findReadCoverage(writeRows(upd("c", {}, fc(resolve(join(tmpdir(), "x", "CLAUDE.md"))))), TARGET, cur).readAny).toBe(false);
  });
});
