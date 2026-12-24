/**
 * 投稿前の動画を Muse（Meta Muse Ember 1.1）に見せ、「見ないと分からないこと」だけを秒数つきで返させる。
 * 正本: web-ios-android/templates/video-check/muse-review.mjs（ouenmovie/bin へは写し）。
 *
 *   node muse-review.mjs <mp4> (--pay | --public) [--title "<タイトル案>"] [--desc <説明欄.txt>] [--script <台本・テロップ>] [--out <review.json>]
 *
 * 分担（2026-12-24 りんく「動画系のチェックは muse がよさげ」）:
 *   - 黒い画面・止まった画面・音量・音割れ・尺・字幕の速さ … check-video.mjs（機械・無料）。先にこちらを通す
 *   - ぼやけ・写り込み・テロップと絵のずれ・読み取れる QR や個人情報・見せたい物が見えていない … このスクリプト（Muse）
 *   AI は結果の JSON を1回読むだけ。フレームを1枚ずつ見ない。
 *
 * ★お金: Muse の API は 2026-12-16 で無料期間が終わり有料（$0.07 入力 / $0.35 出力・100万トークンあたり）。
 *   だから --pay が無いと送らない（終了コード 4）。1回の実費は応答の usage.cost を円にして必ず表示する。
 * ★送り先: OpenRouter の meta/muse-ember-1.1（中身は Azure）。Meta の有料の通常モードは「学習に使わない」と明記
 *   （dev.meta.ai/docs/pricing-rate-limits）。無料版・Contributor モード（学習に使う）には送らない＝モデル名の ":free" を拒否する。
 * ★機密でない動画（グルメ・お店の応援など公開する物）は --public: 無料で動画を受けるモデル（PUBLIC_MODELS）を順に試す。
 *   学習に使われうるが、りんくの決め（2026-12-24）で公開する動画ならよい。機密の動画（未公開の画面・お客さんの情報など）は --pay の Muse。
 * ★送る前に 480px 幅・音声つきの軽い写しを作る（顔や画面の文字は読める大きさ。元の mp4 は触らない）。
 *
 * 終了コード: 0＝指摘なし／1＝指摘あり（review.json を読んで直す）／2＝使い方の誤り／3＝送れなかった・読めなかった／4＝--pay も --public も無い
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_MODEL = "meta/muse-ember-1.1";
// 機密でない動画（グルメ・お店の応援など、どうせ公開する物）用の無料の経路。送った動画が学習に使われてもよい物だけ。
// 2026-12-24 りんく「べつに機密性の高い動画のときだけでいいかと」「グルメ動画とかそんなに機密性たかくない」。
// 無料で動画を受ける Muse は無い（OpenRouter の :free は 12/16 に消えた）ので、無料で動画を受けるモデルを順に試す。
// 先に Gemini API の無料枠（GEMINI_API_KEY・動画を直接受ける）。OpenRouter の :free は「動画は残高 $1 以上」で 402 になる（12/24 実測）ので後ろ。
// ★flash-lite は入れない: 12/24 スシモン動画で 64〜66秒の黒地すら拾わず「指摘0件」を4トークンで返した（見ていない）。
export const PUBLIC_MODELS = ["gemini:gemini-3.8-flash", "nvidia/nemotron-3.5-super-vl:free", "google/gemma-4-31b-it:free"];
export const USD_JPY = 155; // 表示用の目安。請求は OpenRouter の usage.cost（ドル）が正

export const KINDS = ["ぼやけ", "写り込み", "テロップと絵のずれ", "読み取れる情報", "見せたい物が見えない", "黒・空白", "その他"];

/** Muse への頼み文。check-video が測る項目は返させない（重複を払わない）。 */
export function buildPrompt({ title = "", desc = "", script = "" } = {}) {
  return [
    "あなたは縦型ショート動画の投稿前チェック係です。添付の動画を最初から最後まで見て、投稿前に直すべき所だけを返してください。",
    "見る観点:",
    "1. ぼやけ・ピンぼけで、写っている文字や物が読み取れないカット",
    "2. 写り込み（掃除用品・ゴミ・生活感のある物・お客さんや通行人の顔・関係ない看板）",
    "3. テロップや声の内容と、そのとき映っている絵が合っていない所",
    "4. 読み取れてしまう QR コード・電話番号・車のナンバー・個人名・画面の個人情報",
    "5. 見せたい物（料理の柄・メニュー・看板など）が裏側や端しか写っていないカット",
    "6. 絵が無く黒地や無地に字幕だけが乗っている所",
    "黒い画面・音量・字幕の速さ・尺は別の機械検査で測っているので、6以外は書かないでください。",
    "直し方は「替えるカットの例」か「何秒に短くするか」まで具体的に書いてください。問題が無いカットは書かないでください。",
    title ? `タイトル案: ${title}（動画の中身と合っていなければ other で指摘）` : "",
    desc ? `説明欄の下書き:\n${desc}` : "",
    script ? `台本・テロップ（秒数つきなら参考に）:\n${script}` : "",
    "見た証拠として、動画を最初から最後まで約10秒おきに区切り、各区間で映っている物を scenes に1行ずつ書いてください（指摘の有無に関係なく必須）。",
    "出力は JSON だけ。形式: {\"scenes\":[{\"t\":秒,\"seen\":\"映っている物\"}],\"issues\":[{\"start\":秒,\"end\":秒,\"kind\":\"" + KINDS.join("|") + "\",\"what\":\"何が問題か\",\"fix\":\"どう直すか\"}]}",
    "指摘が無ければ issues は []（scenes は必ず書く）。",
  ].filter(Boolean).join("\n");
}

/** 見た証拠（scenes）が少なすぎる返事は「見ていない」として null にする最小数。 */
export const MIN_SCENES = 3;

/** Muse の返事（前後に文章や ```json が付くことがある）から issues を取り出す。
 *  読めない・見た証拠（scenes）が MIN_SCENES 未満なら null（合格にしない。12/24 に flash-lite が見ずに [] だけ返した）。 */
export function parseReview(text) {
  const s = String(text ?? "");
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return null;
  let o;
  try { o = JSON.parse(m[0]); } catch { return null; }
  if (!o || !Array.isArray(o.issues)) return null;
  if (!Array.isArray(o.scenes) || o.scenes.filter((x) => x && String(x.seen ?? "").trim()).length < MIN_SCENES) return null;
  return o.issues
    .filter((x) => x && typeof x === "object")
    .map((x) => ({
      start: Number(x.start), end: Number(x.end),
      kind: KINDS.includes(x.kind) ? x.kind : "その他",
      what: String(x.what ?? ""), fix: String(x.fix ?? ""),
    }))
    .sort((a, b) => (a.start || 0) - (b.start || 0));
}

/** 有料モデル以外（無料版・学習に使われる版）を送り先にしない。 */
export function refuseModel(model, { isPublic = false } = {}) {
  if (isPublic) return /:free$/.test(model) || /^gemini:/.test(model) ? null : `--public は無料の経路だけ（${model} は有料なので --public を外して --pay で送る）`;
  if (/:free$/.test(model)) return `無料版 ${model} は送った動画が学習に使われうるので、機密の動画には使わない（公開してよい動画なら --public）`;
  if (!/^meta\/muse-/.test(model)) return `Muse 以外のモデル ${model} はこのスクリプトでは使わない`;
  return null;
}

export function costLine(usage) {
  const usd = Number(usage?.cost);
  if (!Number.isFinite(usd)) return "費用: 応答に usage.cost が無かった（OpenRouter の Activity で確認）";
  return `費用: $${usd.toFixed(5)}（約${(usd * USD_JPY).toFixed(2)}円）・入力${usage.prompt_tokens ?? "?"}・出力${usage.completion_tokens ?? "?"}トークン`;
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}
const readMaybe = (p) => (p && fs.existsSync(p) ? fs.readFileSync(p, "utf8") : p || "");

/** 1つのモデルへ送る。{ ok, status, error, text, usage } を返す（投げない）。 */
async function send(model, prompt, b64, isPublic) {
  try {
    if (model.startsWith("gemini:")) {
      const key = process.env.GEMINI_API_KEY;
      if (!key) return { ok: false, status: 0, error: "GEMINI_API_KEY が無い" };
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model.slice(7)}:generateContent`, {
        method: "POST", headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ parts: [{ inline_data: { mime_type: "video/mp4", data: b64 } }, { text: prompt }] }],
          generationConfig: { maxOutputTokens: 4000, responseMimeType: "application/json" } }),
      });
      const j = await res.json();
      if (!res.ok) return { ok: false, status: res.status, error: JSON.stringify(j?.error ?? j).slice(0, 400) };
      return { ok: true, text: (j.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join(""), usage: j.usageMetadata };
    }
    const key = process.env.OPENROUTER_API_KEY;
    if (!key) return { ok: false, status: 0, error: "OPENROUTER_API_KEY が無い" };
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        ...(isPublic ? {} : { provider: { data_collection: "deny" } }), // 機密の動画は学習・保存をする提供元に回さない
        usage: { include: true },
        messages: [{ role: "user", content: [
          { type: "text", text: prompt },
          { type: "video_url", video_url: { url: `data:video/mp4;base64,${b64}` } },
        ] }],
        max_tokens: 4000,
      }),
    });
    const j = await res.json();
    if (!res.ok) return { ok: false, status: res.status, error: JSON.stringify(j?.error ?? j).slice(0, 400) };
    return { ok: true, text: j.choices?.[0]?.message?.content ?? "", usage: j.usage };
  } catch (e) {
    return { ok: false, status: 0, error: `${e.message}${e.cause ? "（" + (e.cause.code || e.cause.message || e.cause) + "）" : ""}` };
  }
}

async function main() {
  const mp4 = process.argv[2];
  if (!mp4 || !fs.existsSync(mp4)) { console.error("使い方: node muse-review.mjs <mp4> (--pay | --public) [--title ..] [--desc ..] [--script ..] [--out ..]"); return 2; }
  const isPublic = process.argv.includes("--public");
  const models = arg("--model") ? [arg("--model")] : isPublic ? PUBLIC_MODELS : [DEFAULT_MODEL];
  for (const m of models) { const bad = refuseModel(m, { isPublic }); if (bad) { console.error("★" + bad); return 2; } }
  if (!isPublic && !process.argv.includes("--pay")) {
    console.error("★Muse の API は有料（1本数円以下の見込み・OpenRouter は動画に残高$1以上が要る）。機密の動画はりんくの OK を取って --pay、公開する普通の動画は --public（無料）で走らせる。");
    return 4;
  }

  // 軽い写し（480px 幅・コマ数は元のまま・音声 AAC 64k）。元の mp4 は触らない
  const tmp = path.join(os.tmpdir(), `muse-review-${process.pid}.mp4`);
  const ff = spawnSync("ffmpeg", ["-v", "error", "-y", "-i", mp4, "-vf", "scale=480:-2", "-c:v", "libx264", "-crf", "30", "-preset", "veryfast",
    "-c:a", "aac", "-b:a", "64k", tmp], { encoding: "utf8" });
  if (ff.status !== 0) { console.error("★軽い写しを作れなかった: " + ff.stderr); return 3; }
  const b64 = fs.readFileSync(tmp).toString("base64");
  fs.rmSync(tmp, { force: true });

  const prompt = buildPrompt({ title: arg("--title"), desc: readMaybe(arg("--desc")), script: readMaybe(arg("--script")) });
  let r, model;
  for (model of models) {
    r = await send(model, prompt, b64, isPublic);
    if (r.ok) break;
    console.error(`★${model} が断った (${r.status}): ${r.error}`);
  }
  if (!r?.ok) return 3;
  const j = { usage: r.usage };
  const text = r.text;
  console.log("見たモデル: " + model);
  console.log(model.startsWith("gemini:") || model.endsWith(":free") ? "費用: 無料の経路（0円）" : costLine(j.usage));
  const issues = parseReview(text);
  if (!issues) { console.error("★返事を読めなかった、または見た証拠（scenes）が足りない（合格扱いにしない）:\n" + String(text).slice(0, 800)); return 3; }

  const out = arg("--out") || mp4.replace(/\.mp4$/i, "") + ".muse-review.json";
  fs.writeFileSync(out, JSON.stringify({ video: path.basename(mp4), model, at: new Date().toISOString(), usage: j.usage, issues }, null, 2));
  if (!issues.length) { console.log("[OK] Muse の指摘なし → " + out); return 0; }
  for (const x of issues) console.log(`  ★${x.start}〜${x.end}s [${x.kind}] ${x.what} → ${x.fix}`);
  console.log(`\n[NG] 指摘 ${issues.length} 件 → ${out}`);
  return 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().then((c) => process.exit(c));
}
