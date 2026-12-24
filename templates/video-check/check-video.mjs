/**
 * 動画の品質を機械的に測る計器（項目の意味の正本: ouenmovie/VIDEO-QUALITY-CHANGELOG.md。このファイルの正本: web-ios-android/templates/video-check/check-video.mjs（ouenmovie/bin へは写し。_docs/instruments/check-drift.mjs の PAIRS で見張る））。
 *
 *   node bin/check-video.mjs <mp4> [--script <lines.py>] [--sub <sub.ass>] [--wide] [--sheet <out.jpg>]
 *
 * ★2026-12-03 追加: 黒い画面・音量（大きすぎ／小さすぎ／音割れ）・止まった画面を機械で見る。
 *   --sheet で全体を等間隔に並べた「まとめ画像」1枚を書き出す。AI はフレームを1枚ずつ Read せず、
 *   この計器の結果とまとめ画像1枚だけで判断する（12/3 実測: 1本の動画で画像375枚・同じ画像を最大56回見ていた。
 *   決まった確認は計器、判断だけ AI。正本 web-ios-android の MULTI-BRAIN-HOWTO §1b「決まった処理はプログラムへ」）。
 *   --wide は横型 1920x1080 の本編用（縦型・3分以内の判定を横型・尺は問わないに替える）。
 *
 * ★「良くなった気がする」で出荷しない。★印の項目を数字で判定する。
 * ★スコアは毎回 bin/_video-scores.json に追記され、**前回との差**を出す。
 *   これで「どんどんクオリティが上がっている」ことが目に見える。
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";


// ── ffmpeg の出力を読む純関数（テスト: check-video.test.mjs） ──────────
/** blackdetect の stderr → 黒い区間 [[開始秒, 終了秒]]。冒頭・末尾0.3秒のフェードは除く。 */
export function parseBlack(stderr, dur) {
  return [...String(stderr).matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)]
    .map((m) => [+m[1], +m[2]])
    .filter(([a, b]) => b > 0.3 && a < dur - 0.3);
}
/** freezedetect の stderr → 止まった区間 [[開始秒, 長さ秒]]。
 *  ★最後まで止まったままだと freeze_duration が出ない（ffmpeg の仕様）ので、その時は dur までを長さにする。 */
export function parseFreeze(stderr, dur) {
  const ev = [...String(stderr).matchAll(/freeze_(start|duration): ([\d.]+)/g)];
  const out = [];
  for (let i = 0; i < ev.length; i++) {
    if (ev[i][1] !== 'start') continue;
    const start = +ev[i][2];
    const next = ev[i + 1];
    if (next && next[1] === 'duration') out.push([start, +next[2]]);
    else if (Number.isFinite(dur) && dur - start >= 8) out.push([start, +(dur - start).toFixed(2)]);
  }
  return out;
}
/** ebur128=peak=true の stderr → { I: 統合ラウドネス LUFS, P: 真のピーク dBTP }（読めなければ NaN）。 */
export function parseLoudness(stderr) {
  const s = String(stderr);
  const I = parseFloat((s.match(/Integrated loudness:[\s\S]*?I:\s*(-?[\d.]+)/) || [])[1]);
  const P = parseFloat((s.match(/True peak:[\s\S]*?Peak:\s*(-?[\d.]+)/) || [])[1]);
  return { I, P };
}

function main() {
const mp4 = process.argv[2];
if (!mp4 || !fs.existsSync(mp4)) {
  console.error("使い方: node bin/check-video.mjs <mp4>");
  process.exit(2);
  return;
}

const ff = (args) =>
  execFileSync("ffprobe", args, { encoding: "utf8" }).trim();

const dur = parseFloat(
  ff(["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", mp4]),
);
const [w, h] = ff([
  "-v", "error", "-select_streams", "v:0",
  "-show_entries", "stream=width,height", "-of", "csv=p=0", mp4,
]).split(",").map(Number);
const hasAudio = ff([
  "-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_name",
  "-of", "csv=p=0", mp4,
]).length > 0;

const results = [];
const check = (id, label, ok, detail) => {
  results.push({ id, label, ok, detail });
  console.log(`  ${ok ? "OK " : "★NG"} ${label}${detail ? " — " + detail : ""}`);
};

console.log(`\n${path.basename(mp4)}  ${w}x${h}  ${dur.toFixed(1)}s\n`);

const wide = process.argv.includes("--wide");
if (wide) {
  // 1'. 横型の本編
  check("wide", "横型 1920x1080", w === 1920 && h === 1080, `${w}x${h}`);
} else {
  // 1. 縦型であること
  check("vertical", "縦型 1080x1920", w === 1080 && h === 1920, `${w}x${h}`);

  // 2. #shorts に出せる尺（3分以内）
  check("shorts", "3分以内（#shorts可）", dur <= 180, `${dur.toFixed(1)}s`);
}

// 3. 音声トラックがある（★BGM/効果音を入れ忘れる事故が実際にあった）
check("audio", "音声トラックあり", hasAudio);

// 4. 冒頭が「その動画固有の絵」か
//    → 冒頭フレームと中盤フレームのファイルサイズ差で「別の絵」であることを見る。
//      同一だと一覧で1本にしか見えない。
const tmp = fs.mkdtempSync(path.join(process.env.TEMP || "/tmp", "vchk-"));
const grab = (t, name) => {
  const p = path.join(tmp, name);
  execFileSync("ffmpeg", ["-v", "error", "-ss", String(t), "-i", mp4,
    "-frames:v", "1", "-vf", "scale=320:-1", p, "-y"]);
  return fs.statSync(p).size;
};
const first = grab(0.3, "a.png");
const mid = grab(dur / 2, "b.png");
check("titlecard", "冒頭が固有の絵（中盤と別）",
  Math.abs(first - mid) / Math.max(first, mid) > 0.08,
  `冒頭${(first / 1024).toFixed(0)}KB / 中盤${(mid / 1024).toFixed(0)}KB`);

// 5. 静止しすぎていないか（★紙芝居検出）
//    連続フレームの差分を測る。動きが無い区間が長いと「止まって見える」。
let motion = null;
try {
  const out = execFileSync("ffmpeg", ["-v", "error", "-i", mp4,
    "-vf", "select='gt(scene,0.02)',metadata=print:file=-", "-an", "-f", "null", "-"],
    { encoding: "utf8" });
  const scenes = (out.match(/scene_score/g) || []).length;
  motion = scenes;
  // 10秒に1回以上は画が変わってほしい
  check("motion", "画の切り替わりが十分",
    scenes >= Math.floor(dur / 10), `${scenes}回 / 目安${Math.floor(dur / 10)}回以上`);
} catch {
  console.log("  --  画の切り替わり: 測れなかった");
}

// 6. 台本の禁句（--script が渡されたときだけ）
// ★引数を渡さないと「その検査が分母から消えて100点」になっていた（実測: 9/9=100点）。
//   安全側の検査を飛ばして緑が出るのは最悪の型なので、**未実施は赤**にする。
const si = process.argv.indexOf("--script");
if (si > 0 && process.argv[si + 1] && fs.existsSync(process.argv[si + 1])) {
  const src = fs.readFileSync(process.argv[si + 1], "utf8");
  const NG = ["恐怖", "危険", "怖い", "ヤバい"];
  const hit = NG.filter((n) => src.includes(`"${n}`) || src.includes(n + "な"));
  check("words", "恐怖語なし", hit.length === 0, hit.join("/") || "なし");
} else {
  check("words", "恐怖語なし", false, "★未実施（--script <lines.py> を渡す）");
}

// 7. 字幕の検査（--sub <ass> が渡されたときだけ）
//
// ★VIDEO-QUALITY-CHANGELOG の項目2「音声オフでも読める字幕」を機械で測る。
//   電車での無音再生が主戦場なので、**読み切れるか**が最重要。
const ai = process.argv.indexOf("--sub");
const hasSub = ai > 0 && process.argv[ai + 1] && fs.existsSync(process.argv[ai + 1]);
if (!hasSub) {
  // ★未実施を緑にしない（--script と同じ理由）
  for (const [id, label] of [
    ["sub-speed", "字幕が読み切れる速さ（4字/秒以内）"],
    ["sub-punct", "行頭に句読点が落ちていない"],
    ["sub-bleed", "強調が改行をまたいでいない"],
    ["sub-emphasis", "強調が付いている割合（25〜60%）"],
  ]) {
    check(id, label, false, "★未実施（--sub <sub.ass> を渡す）");
  }
}
if (hasSub) {
  const ass = fs.readFileSync(process.argv[ai + 1], "utf8");
  const ev = ass.split(/\r?\n/).filter((l) => l.startsWith("Dialogue"));
  const BRK = "\\" + "N";
  const toSec = (t) => {
    const m = t.match(/(\d+):(\d\d):(\d\d(?:\.\d+)?)/);
    return m ? +m[1] * 3600 + +m[2] * 60 + parseFloat(m[3]) : 0;
  };
  // ★基準は「1秒4文字」。放送字幕(NHK/民放)の目安は4〜6字/秒、
  //   Netflixの日本語ガイドラインは約4字/秒。**電車で確実に読み切る**のが
  //   目的なので、その厳しい側(4)を採る。5.0だと緩すぎて基準を満たしたと言えない。
  //   ★端数の丸めで4.0ちょうどが弾かれるのを避けるため 4.2 を上限とする
  //   （4.2 = 4字/秒 + 5%の許容。それ以上は本当に読み切れない）。
  const CPS_LIMIT = 4.2;
  const NO_HEAD = "。、！？」）";
  let slow = 0, head = 0, bleed = 0, emph = 0, worst = 0;

  for (const line of ev) {
    const f = line.split(",");
    const dur = toSec(f[2]) - toSec(f[1]);
    // ★Dialogue は前9フィールドが固定。最初の ",," で切ると Name の空欄に
    //   当たって "0,0,0,," まで本文に混ざる（実際に混ざり、速さを誤検出した）。
    const body = line.split(",").slice(9).join(",");
    const segs = body.split(BRK);

    // 読む速さ（タグを除いた文字数 ÷ 表示秒）
    const plain = body.replace(/\{[^}]*\}/g, "").split(BRK).join("");
    const cps = dur > 0 ? plain.length / dur : 0;
    if (cps > CPS_LIMIT) slow++;
    worst = Math.max(worst, cps);

    // 行頭の禁則
    for (const seg of segs) {
      const t = seg.replace(/\{[^}]*\}/g, "");
      if (t && NO_HEAD.includes(t[0])) head++;
    }
    // 強調が改行をまたいでいないか（開いたまま改行すると次行まで残る）
    for (const seg of segs.slice(0, -1)) {
      const o = (seg.match(/fs96/g) || []).length;
      const c = (seg.match(/fs62/g) || []).length;
      if (o > c) bleed++;
    }
    if (/fs96/.test(body)) emph++;
  }

  check("sub-speed", "字幕が読み切れる速さ（4字/秒以内）", slow === 0,
    "超過" + slow + "件 / 最速" + worst.toFixed(1) + "字/秒");
  check("sub-punct", "行頭に句読点が落ちていない", head === 0, head + "件");
  check("sub-bleed", "強調が改行をまたいでいない", bleed === 0, bleed + "件");
  const ratio = ev.length ? emph / ev.length : 0;
  check("sub-emphasis", "強調が付いている割合（25〜60%）",
    ratio >= 0.25 && ratio <= 0.6,
    Math.round(ratio * 100) + "% (" + emph + "/" + ev.length + ")");
}

fs.rmSync(tmp, { recursive: true, force: true });

// 8. 1画面が20秒を超えていないか（CHANGELOG項目4）
//
// ★motion は切替の**総回数**しか見ないので、前半に集中して後半が長く静止しても通る。
//   「最長の1カット」を直接測って、紙芝居の再発を検知する。
const ci = process.argv.indexOf("--cuts");
if (ci > 0 && process.argv[ci + 1] && fs.existsSync(process.argv[ci + 1])) {
  const cuts = fs.readFileSync(process.argv[ci + 1], "utf8")
    .trim()
    .split(/\r?\n/)
    .map((l) => parseFloat(l.split(/\s+/)[1]))
    .filter((x) => !isNaN(x));
  const longest = cuts.length ? Math.max(...cuts) : 0;
  check("cut-length", "1画面が20秒を超えていない", longest <= 20,
    "最長" + longest.toFixed(1) + "s");
}

// 9. 黒い画面・止まった画面・音量（2026-12-03、目視の代わり）
{
  const err = (args) => spawnSync("ffmpeg", args, { encoding: "utf8", maxBuffer: 64 << 20 }).stderr || "";
  // 黒い画面（0.5秒以上）。冒頭・末尾の0.3秒のフェードは数えない
  const bl = parseBlack(err(["-v", "info", "-i", mp4, "-vf", "blackdetect=d=0.5:pix_th=0.10", "-an", "-f", "null", "-"]), dur);
  check("black", "黒い画面が0.5秒以上続かない", bl.length === 0,
    bl.length ? bl.slice(0, 3).map(([a, b]) => `${a.toFixed(1)}〜${b.toFixed(1)}s`).join(", ") : "なし");
  // ★2026-12-24 追加: 絵が抜けて黒地にキャラと字幕だけが乗った画面。上の検査は「画面の98%が黒」でしか鳴らないので見落とした
  // （スシモン動画 64〜66秒、Muse の指摘で発覚）。画面の85%以上が黒い状態が1.5秒以上で NG。
  // 1.5秒にしたのは、わざと暗いターミナル画面が最長1.4秒だった rh-sites-demo v6b を誤検知しないため（12/24 実測）。
  const nb = parseBlack(err(["-v", "info", "-i", mp4, "-vf", "blackdetect=d=1.5:pix_th=0.10:pic_th=0.85", "-an", "-f", "null", "-"]), dur);
  check("near-black", "絵が抜けた黒地（画面の85%以上が黒）が1.5秒以上続かない", nb.length === 0,
    nb.length ? nb.slice(0, 3).map(([a, b]) => `${a.toFixed(1)}〜${b.toFixed(1)}s`).join(", ") : "なし");
  // 止まった画面（8秒以上まったく動かない）
  const fr = parseFreeze(err(["-v", "info", "-i", mp4, "-vf", "freezedetect=n=0.001:d=8", "-an", "-f", "null", "-"]), dur);
  check("freeze", "8秒以上止まった画面がない", fr.length === 0,
    fr.length ? fr.slice(0, 3).map(([a, d]) => `${a.toFixed(1)}s〜(${d.toFixed(1)}s)`).join(", ") : "なし");
  // 音量（YouTube は -14 LUFS に揃える。-20〜-10 を合格、音割れは真のピーク -1 dBTP 超え）
  if (hasAudio) {
    const lo = err(["-v", "info", "-i", mp4, "-af", "ebur128=peak=true", "-f", "null", "-"]);
    const { I, P } = parseLoudness(lo);
    check("loudness", "音量が -20〜-10 LUFS", I >= -20 && I <= -10, isNaN(I) ? "測れなかった" : `${I} LUFS`);
    check("clip", "音割れなし（真のピーク -1 dBTP 以下）", P <= -1, isNaN(P) ? "測れなかった" : `${P} dBTP`);
  }
  // まとめ画像（--sheet <out.jpg>）: 等間隔12枚を4x3に並べ、各コマに秒数を焼く
  const si2 = process.argv.indexOf("--sheet");
  if (si2 > 0 && process.argv[si2 + 1]) {
    const out = process.argv[si2 + 1];
    const n = 12;
    const step = Math.max(dur / n, 0.1);
    const cell = wide ? "480:-1" : "270:-1";
    spawnSync("ffmpeg", ["-v", "error", "-y", "-i", mp4, "-vf",
      `fps=1/${step.toFixed(3)},scale=${cell},drawtext=text='%{pts\\:hms}':x=6:y=6:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.6,tile=4x3`,
      "-frames:v", "1", "-q:v", "4", out]);
    console.log(fs.existsSync(out) ? `  まとめ画像: ${out}（AI はこの1枚だけ見る）` : "  まとめ画像: 作れなかった");
  }
}

// ── スコアと前回比 ───────────────────────────────
const passed = results.filter((r) => r.ok).length;
const score = Math.round((passed / results.length) * 100);
// ★日本語パスは URL エンコードされるので pathname を直に使わない（ENOENTになる）
const store = path.join(path.dirname(fileURLToPath(import.meta.url)),
  "_video-scores.json");
let hist = [];
try { hist = JSON.parse(fs.readFileSync(store, "utf8")); } catch { /* 初回 */ }
const prev = hist.filter((x) => x.file === path.basename(mp4)).at(-1);

console.log(`\nスコア ${passed}/${results.length}（${score}点）`);
if (prev) {
  const d = score - prev.score;
  console.log(`前回 ${prev.score}点 → ${d > 0 ? "+" : ""}${d}点  (${prev.at})`);
} else {
  console.log("（この動画の記録は初回）");
}

hist.push({
  file: path.basename(mp4), score, passed, total: results.length,
  dur: +dur.toFixed(1), motion,
  ng: results.filter((r) => !r.ok).map((r) => r.id),
  at: new Date().toISOString().slice(0, 16).replace("T", " "),
});
fs.writeFileSync(store, JSON.stringify(hist, null, 2));

if (passed < results.length) {
  console.error("\n[NG] 未達の項目がある。VIDEO-QUALITY-CHANGELOG.md の該当節を読む。");
  process.exit(1);
}
console.log("\n[OK] すべて達成");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
