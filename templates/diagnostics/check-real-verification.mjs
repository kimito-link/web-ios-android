#!/usr/bin/env node
/**
 * check-real-verification.mjs — ★「試さず完了」を止める門（配布用）。PR 本文に、実際の場所で動かした証拠が無ければ赤。
 *
 * ───────────────────────────────────────────────────────────────────────────
 * ■ なぜ要るか（2026-12-07 りんく「ちゃんとやったら裏どりしてできているかかくにんして　人間がつかってわかりやすいか
 *   うごくかどうかみたいに　これ無視された」）
 *   CLAUDE.md の核2「裏取りする」・基準4「完膚なきまでの裏取り」は 9月からあるのに、マージ済み PR 194 件のうち
 *   実際の場所（本番・実機・PC・ブラウザ）で動かした記述があったのは 41 件だけ。68 件は「確かめたこと」が単体テストと
 *   静的検査だけ、12 件は「状態: 確認待ち（PC で実行中）」のままマージされた（12/7 集計）。直前の例は PR #405:
 *   PC アプリの最大化を実際の画面で一度も試さずに完了報告した。
 *   原因: 「チェックが緑ならマージ」の運用で、緑の中に“実地で動かしたか”を見る検査が1つも無かった。
 *   唯一の hook（check-commit-preceded-by-verification）は注意だけで、Chrome・Remote Control の確認を数えなかった。
 *   ⟹ 必須チェック no-regression の中で、PR 本文の証拠の形を判定する。
 *
 * ■ 赤にする条件（文書だけの PR は見ない＝変わったファイルが全部 .md/.txt なら緑。
 *   ただし AI の動きを変える文書＝CLAUDE.md・AGENTS.md・SKILL.md・.claude/ の下は「動きが変わる」に数える）
 *   R1 `実地: <どこで何をした> → <見えた結果>` の行も、`未確認: <何を>（#Issue）` の行も無い
 *   R2 `実地:` の行が、単体テスト・静的検査・CI だけを指している（vitest・node --test・lint・selftest・run.mjs など）
 *      か、実際の場所（本番・実機・PC・画面・ブラウザ・Playwright・Appium・curl・API・URL …）を書いていないか、
 *      「→ 見えた結果」が無い。★検査・hook・CI 設定だけの PR は、その検査を本物のデータに当てた結果を実地に数える
 *      （行に変えたファイルの名前があり、単体テストだけを指していないこと）
 *   R2b 実地の行のどれにも差分の対象の名前（変えたファイルの名前・URL）が出ない＝関係ない確認で通そうとしている
 *   R3 `未確認:` の行に、開いている Issue（#番号）か、試せない理由の語（PC が切れている・実機が無い・ログインが要る …）が無い。
 *      クラウドから試せる Web の画面だけの変更（ネイティブのファイルを含まない）は未確認にできない（Playwright で撮れる）
 *   R3b 未確認の PR なのに、ほかの未確認の Issue（ラベル verify-pending）が 7 日を超えて開いている（溜めない。古いものを片づけてから）
 *      ★2026-12-09 見直し: 以前は「ほかの未確認が1件でも開いていれば赤」。前の PR の本番確認（マージ後にしかできないもの）が
 *        残っているだけで、関係ない次の PR まで止まり、本人の方針「聞かずにマージ」と合わなかった（linebot #345・linktree #614 で実際に詰まった）。
 *        7 日以内の未確認は W1（週1）と同じ基準で見守り、7 日を超えたものだけ新しい PR を止める。作成日が分からない Issue は古い扱い（止める側に倒す）。
 *        本番待ち: ラベル verify-awaiting-prod も付き、本文に「本番待ち期限: YYYY-MM-DD」（今日から31日以内）がある Issue は、その日の終わり（JST）まで R3b・W1 から外す。
 *        期限を過ぎた・期限が無い・読めない・31日より先は、今までどおり古い扱い（fail-closed）。2026-12-26 りんくが決定カードで選んだ。
 *        自分の PR の未確認に Issue と理由を書かせる R3 はそのまま。
 *      ★2026-12-26: リポ直下の `verify-pending-age-exclude.json` に書いた番号は R3b / W1 の「7日超」から外す（Issue は閉じない・ラベルは残す）。
 *        本番や実機でしか確かめられない確認待ちを、関係ない次の PR で止めないため（動員 #346・#348・#350、りんく「本番待ちとして外す」）。
 *        一覧に無い古い未確認はこれまでどおり止める。形: `{ "issues": [{ "number": 346, "reason": "本番待ち: …" }] }`。
 *   R4 画面のファイル（html/css/jsx/tsx/vue/svelte/astro/swift/kt/dart）が変わったのに、
 *      画面を見た `実地:` の行（画面・スクショ・Playwright・Appium・エミュレータ・ブラウザ）か `未確認:` が無い、
 *      または `分かりやすさ: <初めて見た人が何を分かり、次に何を押すか>` の行に、差分にある画面の文言の引用「…」が無い
 *   R5 `状態:` の行が「実行中・確かめ中・確認中」のまま（確かめ終わる前にマージしない）
 *   R6 画面のファイルが変わり画面を `実地:` で見たのに、`ユーザー目線: <立場・幅> → <見えたこと>` の行が無い、
 *      行に「スマホ」と「PC」の両方の幅が無い、または新しい画面のファイルを足したのに3つの立場
 *      （初めて来た人・中心になって使う人・2回目以降の人）が全部は出ていない
 *      （2026-12-24 りんく「作った人の目ではなく、初めて使う人になりきって、始めから終わりまで通しで使う」。正本 docs/ai-rules/28_USER_WALKTHROUGH.md）
 *   W1（週1の実行）ラベル verify-pending の Issue が 7 日を超えて開いている
 *
 * ■ ★この検査が判定しないこと（過信を防ぐ）
 *   ・書いた確認を本当にやったか。それは会話の中で hook guard-done-claim が見る（実地の道具を使った形跡が無い完了報告を拒否）。
 *   ・確認が十分か・結果が良いか。測れるのは「どこで・何をして・何が見えたか」を書いた形だけ。
 *   ・未確認の Issue が後で本当に確かめられたか。数えるのは「7 日を超えて開いている」まで（W1）。
 *   ・証拠のハッシュ・コミットとの照合はしない（本文の自己申告に書かせても偽れる。会話ログ側の
 *     guard-done-claim が「最後のコード編集より後に実地の道具を使ったか」を見る。2026-12-07 判断）。
 *
 * ■ 使い方
 *   node check-real-verification.mjs [対象ディレクトリ] --base origin/main --declare-env PR_BODY   # CI
 *   node check-real-verification.mjs . --body-file body.md                                       # 手元で PR 本文を試す
 *   node check-real-verification.mjs --weekly          # W1 だけ（GITHUB_TOKEN と GITHUB_REPOSITORY が要る）
 *   node check-real-verification.mjs --selftest
 *   GITHUB_TOKEN と GITHUB_REPOSITORY があれば verify-pending の Issue を GitHub に聞く（無ければ R3b・W1 は見ない）。
 *   終了コード: 0=合格 / 1=赤 / 2=測れない（git の差分が取れない）
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseUnifiedDiff, resolveBase } from './check-unrequested-removal.mjs';

export const EXIT = Object.freeze({ PASS: 0, FAIL: 1, INCONCLUSIVE: 2 });

// 文書だけ（動きが変わらない）とみなすファイル
export const DOC_ONLY_RE = /\.(md|txt)$|(^|\/)(LICENSE|CHANGELOG)(\.\w+)?$/i;
// ★2026-12-23: CI が作り直す生成物（prerendered/ など）は、元のソースを変えた PR で実地を確かめ済み。
//   生成物だけの PR（prerender.yml が GITHUB_TOKEN で出す bot/prerender）に PR 本文は無く、ここで赤にすると
//   最初に返る HTML の更新が止まる（partnership_program_website#471 が 12/7〜12/23 止まった・#509）。
//   削除の検査（check-unrequested-removal）・AIスロップの検査と同じ置き場所を対象外にそろえる。
export const GENERATED_RE = /(^|\/)(dist|build|\.next|\.vercel|out|prerendered)\//;
// ★2026-12-29: 別AIレビューの記録（.cross-review/*.json）と決めたことの記録は、動きを変えない記録。
//   記録だけの PR（#580）で「実地」を求めて赤になっていた。記録を作った実地は、元の直しの PR で確かめる。
export const RECORD_RE = /(^|\/)\.cross-review\/[^/]+\.json$|(^|\/)\.decision-receipts\.json$/;
// 文書でも AI の動きを変えるもの（読まれて行動が変わる）
export const BEHAVIOR_DOC_RE = /(^|\/)(CLAUDE|AGENTS|SKILL)\.md$|(^|\/)\.claude\//;
// 検査・hook・CI 設定（その検査を本物のデータに当てた結果を実地に数える）
export const TOOLING_RE = /(^|\/)(\.claude\/hooks|templates\/diagnostics|templates\/scripts|scripts|\.github\/workflows|templates\/workflows)\/|(^|\/)(decisions|features|verify-pending-age-exclude)\.json$|(^|\/)\.claude\/settings\.json$/;
// Playwright で撮れない画面（ネイティブ）
export const NATIVE_UI_RE = /\.(swift|kt|dart)$|(^|\/)res\/layout\//i;
// 試せない理由の語
export const CANNOT_TRY_RE = /(切れ|オフライン|つながらな|繋がらな|届かな|実機が無|実機がな|ログインが要|本人のログイン|審査|権限が無|権限がな|課金|お金|有料|鍵が無|鍵がな|待ち時間|時間がかか|日付|期限|来週|明日|マージ後|デプロイ後|デプロイで)/;
// ★2026-12-09: 「マージ後のデプロイで本番に出る」も試せない理由に数える（本番の確認はマージ前には物理的にできない）。
export const PENDING_LABEL = 'verify-pending';
/** 本番か実機での確認を待っている未確認。期限つきで R3b・W1 から外す（期限は本文の「本番待ち期限: YYYY-MM-DD」）。 */
export const AWAITING_PROD_LABEL = 'verify-awaiting-prod';
export const AWAITING_PROD_MAX_MS = 31 * 24 * 3600 * 1000;
const AWAITING_PROD_DEADLINE_RE = /本番待ち期限\s*[:：]\s*(\d{4})-(\d{2})-(\d{2})/;
// 画面のファイル
export const UI_FILE_RE = /\.(html?|css|scss|sass|less|jsx|tsx|vue|svelte|astro|swift|kt|dart)$|(^|\/)res\/layout\/.*\.xml$/i;

// ★2026-12-17: 拡張の画面を JS で組み立てるリポでは、画面の文言が .js の文字列で足される。
//   JS の差分から「画面に出る文字列」だけを取り出して、引用できる文言に数える（R4）。
export const JS_UI_FILE_RE = /\.m?js$/i;
// hook（.claude/hooks）は画面でなく道具。理由の文に「text:」があっても画面の文言に数えない（2026-12-29 #603 で hook を画面と誤判定）
export const JS_UI_SKIP_RE = /\.(test|spec)\.m?js$|(^|\/)(tests?|__tests__|e2e|scripts|tools|templates|node_modules|dist)\/|(^|\/)\.claude\/hooks\//i;
// 自動で作る地図（docs/layer-map.html）は画面ではないので、画面の文言に数えない
export const GENERATED_DOC_UI_RE = /(^|\/)layer-map\.html$/i;

const JS_VISIBLE_RES = [
  // el.textContent = '…' / grip.title = '…' / x.innerText = `…` / ariaLabel・placeholder・label・alt
  /\b(?:textContent|innerText|innerHTML|title|ariaLabel|placeholder|label|alt)\s*=\s*(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g,
  // setAttribute('title' | 'aria-label' | 'placeholder' | 'alt', '…')
  /setAttribute\(\s*(['"`])(?:title|aria-label|aria-description|placeholder|alt|aria-valuetext)\1\s*,\s*(['"`])((?:(?!\2)[^\\]|\\.)*)\2/g,
  // { title: '…', label: '…' } などの部品の文言
  /(?:^|[,{(]\s*)(?:title|label|ariaLabel|placeholder|text|caption|heading|tooltip)\s*:\s*(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g,
];

/** JS の足した行から、画面に出る文字列（引用・テンプレート文字列）を取り出す。コメント行は見ない。 */
export function jsVisibleStrings(lines = []) {
  const out = [];
  for (const raw of lines) {
    const l = String(raw);
    if (/^\s*(\/\/|\*|\/\*)/.test(l)) continue;
    for (const re of JS_VISIBLE_RES) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(l))) {
        const v = (m[3] ?? m[2] ?? '').trim();
        if (v) out.push(v);
      }
    }
  }
  return out;
}

// 実際の場所・実際に動かす道具（これが1つも無い「実地:」は認めない）
export const REAL_PLACE_RE = /(本番|実機|会社\s*PC|レッツノート|besttrust|\bPC\s*(で|の|上)|画面|ブラウザ|Chrome|Claude_Browser|内蔵ブラウザ|Playwright|Appium|エミュレータ|シミュレータ|curl|wget|https?:\/\/|\bAPI\b|Remote Control|RC\s*で|computer[ _-]?use|スクショ|スクリーンショット|プレビュー|TestFlight|実データ|実物|D1|DB|LINEシミュレーション|毒入り)/i;
// テスト・静的検査・CI（これだけを指す「実地:」は認めない）
export const TEST_ONLY_RE = /(vitest|jest|mocha|node\s+--test|--selftest|selftest|run\.mjs|run-instruments|lint|eslint|tsc|typecheck|型検査|単体テスト|ユニットテスト|テスト\s*\d+\s*件|\d+\s*件\s*(緑|合格|通過)|\bCI\b|チェックが緑|GitHub Actions)/i;
// 画面を見た証拠
export const SCREEN_SEEN_RE = /(画面|スクショ|スクリーンショット|Playwright|Appium|エミュレータ|シミュレータ|read_page|get_page_text|ブラウザ|見た目|表示)/i;

export const EVIDENCE_LINE_RE = /^\s*[-*>]?\s*実地\s*[:：]\s*(.*)$/gm;
export const PENDING_LINE_RE = /^\s*[-*>]?\s*未確認\s*[:：]\s*(.*)$/gm;
export const CLARITY_LINE_RE = /^\s*[-*>]?\s*分かりやすさ\s*[:：]\s*(.*)$/gm;
// R6 ユーザー目線（28_USER_WALKTHROUGH.md）
export const WALKTHROUGH_LINE_RE = /^\s*[-*>]?\s*ユーザー目線\s*[:：]\s*(.*)$/gm;
// ★幅と立場は「→」より前（<立場・幅>）だけで数える。数字だけの幅は (390)・390px・幅390 の形のときだけ数える
//   （#404 や #1280 のような Issue 番号・「→」の後の文で緑にしない。2026-12-24 別AIレビュー grok の指摘）
const WIDTH_NUM = (n) => `(?:[(（]\\s*(?:${n})\\s*(?:px)?\\s*[)）]|幅\\s*(?:${n})|(?<![#\\d])(?:${n})\\s*px\\b)`;
export const WIDTH_SP_RE = new RegExp(`(スマホ|スマートフォン|iPhone|Android|モバイル|${WIDTH_NUM('3[2-9]\\d|4\\d\\d')})`, 'i');
export const WIDTH_PC_RE = new RegExp(`(\\bPC\\b|パソコン|デスクトップ|${WIDTH_NUM('1\\d{3}|2\\d{3}')})`, 'i');
// 立場は「〜人」まで書いたときだけ数える（「画面の中心」「初めて押した」「前の画面に戻ってきた」では数えない）
export const PERSONAS = Object.freeze([
  ['初めて来た人', /(初めて[^・、。,→]{0,6}人|はじめて[^・、。,→]{0,6}人|初見の?人|新規(の人|ユーザー|利用者)|SNS\s*の?リンクから来た)/],
  ['中心になって使う人', /(中心[^・、。,→]{0,8}人|主に使う人|作る人|投稿する人|告知する人|主催者?|オーナー)/],
  ['2回目以降の人', /([2２二]\s*回目[^・、。,→]{0,6}人|再訪(者|の人)|戻ってきた人|リピーター|続きから使う人)/],
]);
/** 「ユーザー目線:」の行の「→」より前（立場・幅を書く所）だけを返す。 */
export function walkHead(line) {
  const m = ARROW_RE.exec(line);
  return m ? line.slice(0, m.index) : line;
}
// 足した画面のうち、3つの立場を求めるのは画面そのもの（スタイルシートだけの追加は除く）
export const NEW_SCREEN_SKIP_RE = /\.(css|scss|sass|less)$/i;
export const ISSUE_REF_RE = /(#\d+|[\w.-]+\/[\w.-]+#\d+|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+)/;
export const STATE_RUNNING_RE = /^\s*[-*>]?\s*状態\s*[:：][^\n]*(実行中|確かめ中|確認中|測定中|待っている最中)/m;

const QUOTE_RE = /「([^」]{2,40})」/g;

/**
 * 足した行に「画面に出る文言」があるか。コメントを外したうえで、日本語・タグの間の文字・
 * alt/title/aria-label/placeholder/label の値のどれかがあれば文言ありとみなす。
 * ★文言を1つも足していない画面の変更（width を足す・画像の読み方を変える・CSS の数値だけ等）は
 *   引用できる言葉が差分に無いので、R4 の「引用」を求めない（2026-12-08 kimitolink-linktree#609 で、
 *   表示速度の修正が引用できる文言なしで止まった）。`分かりやすさ:` の行そのものは引き続き要る。
 */
export function hasVisibleText(lines = []) {
  const strip = (l) => String(l)
    .replace(/\{\/\*.*?\*\/\}/g, '')
    .replace(/\/\*.*?\*\//g, '')
    .replace(/<!--.*?-->/g, '')
    .replace(/(^|\s)\/\/.*$/, '$1')
    .replace(/^\s*(\*|\/\*).*$/, '');
  return lines.map(strip).some((l) =>
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(l)
    || />[^<>{}]*[A-Za-z]{2,}[^<>{}]*</.test(l)
    || /\b(alt|title|aria-label|placeholder|label)\s*=\s*["'{][^"'}]*[A-Za-z]{2,}/.test(l));
}
const ARROW_RE = /(→|->|=>)\s*(\S.{2,})$/;

/** 1行の「実地:」を判定。問題があれば理由の文字列、良ければ null。 */
export function judgeEvidenceLine(body, { toolingNames = [] } = {}) {
  const t = String(body || '').trim();
  if (!t) return '中身が空';
  const m = ARROW_RE.exec(t);
  if (!m) return '「→ 見えた結果」が無い（どこで何をした → 何が見えた、の形で書く）';
  const action = t.slice(0, m.index);
  if (!REAL_PLACE_RE.test(action)) {
    const testOnly = TEST_ONLY_RE.test(action);
    // 検査・hook だけの PR: その検査を本物のデータに当てた結果は実地に数える（単体テストだけは不可）
    if (!testOnly && toolingNames.some((n) => action.includes(n))) return null;
    if (testOnly) return '単体テスト・静的検査・CI は実地の確認に数えない（それは「テスト」の欄へ。実際の場所で動かした結果を書く）';
    return '実際の場所（本番・実機・PC・画面・ブラウザ・Playwright・Appium・curl・API・URL など）が書かれていない';
  }
  // 実際の場所の言葉が、テスト名の中にしか無い（例「Playwright の単体テスト 12 件緑」）のは通す＝Playwright は実際の画面を開く。
  return null;
}

export function collect(re, text) {
  re.lastIndex = 0;
  const out = [];
  let m;
  while ((m = re.exec(text))) out.push(m[1].trim());
  return out;
}

/**
 * @param {{ files: string[], text: string }} o  files=変わったファイル、text=PR 本文＋コミット文
 */
export function nameOf(path) {
  const base = String(path).split('/').pop();
  return base.replace(/\.(test|spec)\.[^.]+$/, '').replace(/\.[^.]+$/, '');
}

/**
 * @param {{ files: string[], text: string, uiAdded?: string[], openPending?: {number:number}[] }} o
 *   files=変わったファイル、text=PR 本文＋コミット文、uiAdded=画面のファイルに足した行、openPending=開いている verify-pending の Issue
 */
export const STALE_PENDING_MS = 7 * 24 * 3600 * 1000;
/** 本番待ちの期限（その日の終わり JST の時刻）。ラベルが無い・期限が無い・読めない・31日より先なら null。 */
export function awaitingProdUntil(i, now = Date.now()) {
  const labels = (i?.labels || []).map((l) => (typeof l === 'string' ? l : l?.name));
  if (!labels.includes(AWAITING_PROD_LABEL)) return null;
  const m = AWAITING_PROD_DEADLINE_RE.exec(String(i?.body ?? ''));
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const end = Date.UTC(y, mo - 1, d + 1) - 9 * 3600 * 1000; // 翌日 0:00 JST
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  // 「今日（JST）から31日以内」を日付で数える。今日の終わり（翌日 0:00 JST）から期限日の終わりまでが31日以下。
  const DAY = 24 * 3600 * 1000;
  const todayEnd = Math.floor((now + 9 * 3600 * 1000) / DAY) * DAY + DAY - 9 * 3600 * 1000;
  if (end - todayEnd > AWAITING_PROD_MAX_MS) return null;
  return end;
}

/** リポ直下の除外一覧ファイル名（R3b / W1 の 7 日超止めから外す）。 */
export const AGE_EXCLUDE_FILE = 'verify-pending-age-exclude.json';

/**
 * `verify-pending-age-exclude.json` から、7日超止めの対象外にする Issue 番号を読む。
 * 無い・壊れている・空なら空の Set（これまでどおり全部見る）。
 * @param {string} root
 * @param {(path: string, enc: string) => string} [fsRead]
 * @returns {Set<number>}
 */
export function loadAgeExcludeNumbers(root = '.', fsRead = readFileSync) {
  try {
    const raw = fsRead(join(root, AGE_EXCLUDE_FILE), 'utf8');
    const j = JSON.parse(raw);
    const list = Array.isArray(j?.issues)
      ? j.issues
      : Array.isArray(j?.exclude)
        ? j.exclude.map((n) => ({ number: n }))
        : [];
    return new Set(list.map((i) => Number(i?.number ?? i)).filter((n) => Number.isFinite(n) && n > 0));
  } catch {
    return new Set();
  }
}

export function isStalePending(i, now = Date.now(), ageExclude = null) {
  if (ageExclude && ageExclude.has(Number(i?.number))) return false;
  const until = awaitingProdUntil(i, now);
  if (until != null && now < until) return false;
  const t = Date.parse(i?.createdAt ?? '');
  return !Number.isFinite(t) || now - t > STALE_PENDING_MS;
}

export function judge({ files, text, uiAdded = [], openPending = null, now = Date.now(), jsUiWithText = [], addedFiles = [], ageExclude = null }) {
  const problems = [];
  const behavior = files.filter((f) => (!DOC_ONLY_RE.test(f) || BEHAVIOR_DOC_RE.test(f)) && !GENERATED_RE.test(f) && !RECORD_RE.test(f));
  if (behavior.length === 0) return { exit: EXIT.PASS, problems, note: `文書・生成物・記録だけの変更（${files.length}ファイル）なので実地の確認は求めない` };
  const ui = behavior.filter((f) => UI_FILE_RE.test(f) && !GENERATED_DOC_UI_RE.test(f));
  for (const f of jsUiWithText) if (behavior.includes(f) && !ui.includes(f)) ui.push(f);
  const names = [...new Set(behavior.map(nameOf).filter((n) => n.length >= 3))];
  const toolingNames = behavior.every((f) => TOOLING_RE.test(f) || DOC_ONLY_RE.test(f)) ? names : [];

  const evidence = collect(EVIDENCE_LINE_RE, text);
  const pending = collect(PENDING_LINE_RE, text);
  const clarity = collect(CLARITY_LINE_RE, text);

  const goodEvidence = [];
  for (const e of evidence) {
    const why = judgeEvidenceLine(e, { toolingNames });
    if (why) problems.push({ id: 'R2', msg: `実地: 「${e.slice(0, 60)}」… ${why}` });
    else goodEvidence.push(e);
  }
  if (goodEvidence.length && !goodEvidence.some((e) => /https?:\/\/|[\w-]+\.(com|jp|link|site|app|dev)\b/.test(e) || names.some((n) => e.includes(n)))) {
    problems.push({ id: 'R2b', msg: `実地の行のどれにも、変えたもの（${names.slice(0, 4).join('・')} など）か URL の名前が出ていない。変えたものを実際に動かした結果を書く` });
  }
  const webOnlyUi = ui.length > 0 && !behavior.some((f) => NATIVE_UI_RE.test(f));
  for (const p of pending) {
    if (!ISSUE_REF_RE.test(p)) problems.push({ id: 'R3', msg: `未確認: 「${p.slice(0, 60)}」… 後で確かめる Issue（#番号）が無い。ラベル ${PENDING_LABEL} の Issue を立てて番号を書く` });
    if (!CANNOT_TRY_RE.test(p)) problems.push({ id: 'R3', msg: `未確認: 「${p.slice(0, 60)}」… 今は試せない理由（PC が切れている・実機が無い・本人のログインが要る など）が無い` });
  }
  if (pending.length && webOnlyUi && goodEvidence.length === 0) {
    problems.push({ id: 'R3', msg: 'Web の画面だけの変更はクラウドから Playwright で撮れるので、未確認にできない。撮って `実地:` に書く' });
  }
  if (pending.length && Array.isArray(openPending)) {
    const mine = new Set(pending.flatMap((p) => [...p.matchAll(/#(\d+)/g)].map((m) => Number(m[1]))));
    const others = openPending.filter((i) => !mine.has(i.number) && isStalePending(i, now, ageExclude));
    if (others.length) problems.push({ id: 'R3b', msg: `ほかの未確認 ${others.length} 件（${others.slice(0, 3).map((i) => '#' + i.number).join('・')}${others.length > 3 ? ' ほか' : ''}）が 7 日を超えて開いている。先に確かめて閉じてから、新しい未確認を足す` });
  }
  if (evidence.length === 0 && pending.length === 0) {
    problems.push({ id: 'R1', msg: '`実地: <どこで何をした> → <見えた結果>` の行も `未確認: <何を>（#Issue）` の行も無い。動きが変わる PR は、実際の場所で動かした結果を書く' });
  }
  if (ui.length) {
    const sawScreen = goodEvidence.some((e) => SCREEN_SEEN_RE.test(e)) || pending.length > 0;
    if (!sawScreen) problems.push({ id: 'R4', msg: `画面のファイルが変わった（${ui.slice(0, 3).join(', ')}${ui.length > 3 ? ' ほか' : ''}）のに、画面を見た \`実地:\` の行が無い（Playwright・スクショ・read_page など）` });
    const addedText = uiAdded.join('\n');
    const quoted = clarity.flatMap((c) => [...c.matchAll(QUOTE_RE)].map((m) => m[1]));
    if (clarity.length === 0) problems.push({ id: 'R4', msg: '画面が変わったのに `分かりやすさ: <初めて見た人が何を分かり、次に何を押すか>` の行が無い' });
    else if (hasVisibleText(uiAdded) && !quoted.some((q) => addedText.includes(q))) problems.push({ id: 'R4', msg: '`分かりやすさ:` の行に、差分で足した画面の文言（ボタン名・見出し）の引用「…」が無い。作文でなく実際の画面の言葉で書く' });
  }
  if (ui.length && goodEvidence.some((e) => SCREEN_SEEN_RE.test(e))) {
    const walk = collect(WALKTHROUGH_LINE_RE, text);
    const all = walk.map(walkHead).join('\n');
    if (walk.length === 0) problems.push({ id: 'R6', msg: '画面が変わったのに `ユーザー目線: <立場・幅> → <見えたこと>` の行が無い。初めて使う人になりきって、スマホと PC の幅で通しで使った結果を書く（正本 docs/ai-rules/28_USER_WALKTHROUGH.md）' });
    else {
      if (!walk.some((w) => ARROW_RE.test(w))) problems.push({ id: 'R6', msg: '`ユーザー目線:` に「→ 見えたこと（迷った所・直した所・問題なし）」が無い' });
      if (!WIDTH_SP_RE.test(all) || !WIDTH_PC_RE.test(all)) problems.push({ id: 'R6', msg: '`ユーザー目線:` にスマホと PC の両方の幅が無い（例: スマホ(390)と PC(1280)）' });
      const newUi = addedFiles.filter((f) => ui.includes(f) && !NEW_SCREEN_SKIP_RE.test(f));
      if (newUi.length) {
        const miss = PERSONAS.filter(([, re]) => !re.test(all)).map(([n]) => n);
        if (miss.length) problems.push({ id: 'R6', msg: `新しい画面（${newUi.slice(0, 2).join(', ')}）を足したのに、\`ユーザー目線:\` に ${miss.join('・')} の立場が無い。3つの立場で通しで使う` });
      }
    }
  }
  if (STATE_RUNNING_RE.test(text)) {
    problems.push({ id: 'R5', msg: '`状態:` が「実行中・確かめ中・確認中」のまま。確かめ終えて結果を `実地:` に書いてからマージする' });
  }
  return { exit: problems.length ? EXIT.FAIL : EXIT.PASS, problems, note: `動きが変わるファイル ${behavior.length}（画面 ${ui.length}）・実地 ${goodEvidence.length}・未確認 ${pending.length}` };
}

export function formatReport(r) {
  if (r.exit === EXIT.PASS) return `[check-real-verification] ✅ 合格（${r.note}）`;
  const lines = [`[check-real-verification] ❌ 試さず完了の形です（${r.note}）`];
  for (const p of r.problems) lines.push(`  ${p.id} ${p.msg}`);
  lines.push('  書き方（PR 本文）:');
  lines.push('    実地: 会社PCで Remote Control から <コマンド> を走らせた → <見えた結果>');
  lines.push('    未確認: <何を>（PC が切れていた。#123 で AI が確かめる）');
  lines.push('    分かりやすさ: 初めて来た人は「<差分にある見出し>」で何か分かり、「<ボタン名>」を押す（画面が変わったとき）');
  lines.push('    ユーザー目線: スマホ(390)と PC(1280)で、初めて来た人・中心の人・2回目の人として通しで使った → <迷った所と直したこと>（画面が変わったとき）');
  lines.push('  正本: docs/claude-md/11-verification-rules.md「完了の前に実地で試す」');
  return lines.join('\n');
}

function git(root, args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
}

/** 開いている verify-pending の Issue（GITHUB_TOKEN と GITHUB_REPOSITORY が無ければ null＝見ない）。 */
export async function fetchOpenPending(env = process.env) {
  const token = env.GITHUB_TOKEN || env.GH_TOKEN;
  const repo = env.GITHUB_REPOSITORY;
  if (!token || !repo) return null;
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/issues?state=open&labels=${PENDING_LABEL}&per_page=100`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'check-real-verification' },
    });
    if (!res.ok) return null;
    return (await res.json()).filter((i) => !i.pull_request).map((i) => ({ number: i.number, createdAt: i.created_at, title: i.title, labels: (i.labels || []).map((l) => l?.name ?? l), body: i.body || '' }));
  } catch {
    return null;
  }
}

export function judgeWeekly(openPending, now = Date.now(), ageExclude = null) {
  if (openPending == null) return { exit: EXIT.PASS, text: '[check-real-verification] 🟡 GITHUB_TOKEN か GITHUB_REPOSITORY が無い（または GitHub が答えない）ので未確認の Issue を数えていません' };
  const old = (openPending || []).filter((i) => isStalePending(i, now, ageExclude));
  const excluded = ageExclude && ageExclude.size ? `・本番待ち除外 ${ageExclude.size}件` : '';
  if (!old.length) return { exit: EXIT.PASS, text: `[check-real-verification] ✅ 7日を超えた未確認は無い（開いている ${PENDING_LABEL}: ${(openPending || []).length}件${excluded}）` };
  return { exit: EXIT.FAIL, text: `[check-real-verification] ❌ 7日を超えて確かめていない未確認がある: ${old.map((i) => `#${i.number} ${i.title}`).join(' / ')}。AI が実地で確かめて閉じる` };
}

export async function run(o) {
  const root = o.root || '.';
  let files;
  let text = '';
  let uiAdded = [];
  let jsUiWithText = [];
  let addedFiles = [];
  try {
    const base = resolveBase(root, o.base);
    files = git(root, ['diff', '--name-only', '-M', `${base}...HEAD`]).split('\n').map((s) => s.trim()).filter(Boolean);
    text += git(root, ['log', '--format=%B', `${base}..HEAD`]);
    addedFiles = git(root, ['diff', '--name-only', '--diff-filter=A', `${base}...HEAD`]).split('\n').map((s) => s.trim()).filter(Boolean);
    const diffFiles = parseUnifiedDiff(git(root, ['diff', '-M', '--unified=0', '--no-color', `${base}...HEAD`]));
    uiAdded = diffFiles.filter((f) => UI_FILE_RE.test(f.path) && !GENERATED_DOC_UI_RE.test(f.path)).flatMap((f) => f.added || []);
    uiAdded = uiAdded.concat(diffFiles.filter((f) => JS_UI_FILE_RE.test(f.path) && !JS_UI_SKIP_RE.test(f.path))
      .flatMap((f) => jsVisibleStrings(f.added || [])));
    jsUiWithText = diffFiles.filter((f) => JS_UI_FILE_RE.test(f.path) && !JS_UI_SKIP_RE.test(f.path) && jsVisibleStrings(f.added || []).length > 0).map((f) => f.path);
  } catch (e) {
    return { exit: EXIT.INCONCLUSIVE, text: `[check-real-verification] 🟡 測れませんでした（git の差分が取れない: ${String(e.message).split('\n')[0]}）` };
  }
  if (o.declareEnv && process.env[o.declareEnv]) text += '\n' + process.env[o.declareEnv];
  if (o.bodyFile) text += '\n' + readFileSync(o.bodyFile, 'utf8');
  const ageExclude = loadAgeExcludeNumbers(root);
  const openPending = PENDING_LINE_RE.test(text) ? await fetchOpenPending() : null;
  PENDING_LINE_RE.lastIndex = 0;
  const r = judge({ files, text, uiAdded, openPending, jsUiWithText, addedFiles, ageExclude });
  return { exit: r.exit, text: formatReport(r), result: r };
}

// ── selftest（★毒→赤・良い書き方→緑） ───────────────────────────────────

export function runSelftest() {
  const J = (files, text, extra = {}) => judge({ files, text, ...extra });
  const ids = (r) => r.problems.map((p) => p.id);
  const cases = [
    ['文書だけは見ない', () => J(['docs/a.md', 'README.md'], '').exit === EXIT.PASS],
    ['生成物(prerendered/)だけの作り直しは見ない（#509）', () => J(['prerendered/index.html', 'prerendered/lp/a/index.html'], '').exit === EXIT.PASS],
    ['別AIレビューの記録（.cross-review/*.json）だけは見ない（#580）', () => J(['.cross-review/20261229-67e620d2.json'], '').exit === EXIT.PASS],
    ['記録と一緒にコードが変われば赤のまま', () => ids(J(['.cross-review/a.json', 'src/app.mjs'], '')).includes('R1')],
    ['生成物と一緒にソースの画面が変われば赤のまま', () => ids(J(['prerendered/index.html', 'client/src/pages/A.tsx'], '')).includes('R1')],
    ['CLAUDE.md・SKILL.md は動きが変わるに数える', () => ids(J(['CLAUDE.md'], '')).includes('R1') && ids(J(['.claude/skills/x/SKILL.md'], '')).includes('R1')],
    ['R1 証拠なしは赤（#405 の形）', () => ids(J(['.claude/hooks/a.mjs'], '## 確かめたこと\n- `npx vitest run` 全部緑')).includes('R1')],
    ['R2 単体テストだけの実地は赤', () => ids(J(['src/app.mjs'], '実地: npx vitest run で 313 件 → 全部緑')).includes('R2')],
    ['R2 hook の PR でも単体テストだけは赤', () => ids(J(['.claude/hooks/guard-x.mjs'], '実地: guard-x の vitest 8 件 → 緑')).includes('R2')],
    ['R2 結果の無い実地は赤', () => ids(J(['src/app.mjs'], '実地: 会社PCで app を走らせた')).includes('R2')],
    ['R2 場所の無い実地は赤', () => ids(J(['src/app.mjs'], '実地: いろいろ試した → 大丈夫だった')).includes('R2')],
    ['R2b 関係ない確認は赤', () => ids(J(['src/billing.mjs'], '実地: 会社PCで別の道具を走らせた → 動いた')).includes('R2b')],
    ['実地（PC で動かした結果）は緑', () => J(['tools/runaway-guard.ps1'], '実地: 会社PCで Remote Control から runaway-guard.ps1 -DryRun → 止める対象は headless の 3 本だけ').exit === EXIT.PASS],
    ['実地（本番の URL）は緑', () => J(['templates/auto-debug/explore.mjs'], '実地: https://partner.example.com を explore で歩いた → 異常 0').exit === EXIT.PASS],
    ['検査だけの PR は本物のデータに当てた結果を実地に数える', () => J(['templates/diagnostics/check-x.mjs'], '実地: check-x をマージ済み PR 194 件の本文に当てた → 41 件が緑・残りが赤').exit === EXIT.PASS],
    ['R3 Issue の無い未確認は赤', () => ids(J(['src/app.mjs'], '未確認: PCアプリの最大化（PC が切れていた）')).includes('R3')],
    ['R3 理由の無い未確認は赤', () => ids(J(['src/app.mjs'], '未確認: PCアプリの最大化（#410）')).includes('R3')],
    ['未確認＋理由＋Issue は緑（正直に書けば通す）', () => J(['src/app.mjs'], '未確認: PCアプリの最大化（PC が切れていた。#410 で AI が確かめる）').exit === EXIT.PASS],
    ['R3 Web の画面だけの変更は未確認にできない', () => ids(J(['site/index.html'], '未確認: 見た目（PC が切れていた。#410）\n分かりやすさ: 「無料で始める」を押す', { uiAdded: ['<a>無料で始める</a>'] })).includes('R3')],
    ['R3b ほかの未確認が7日を超えて開いていれば赤', () => ids(J(['src/app.mjs'], '未確認: 最大化（PC が切れていた。#410）', { openPending: [{ number: 410 }, { number: 300, createdAt: '2026-01-01T00:00:00Z' }], now: Date.parse('2026-01-09T00:00:00Z') })).includes('R3b')],
    ['R3b ほかの未確認が7日以内なら止めない（前のPRの本番確認待ちで次のPRを止めない）', () => !ids(J(['src/app.mjs'], '未確認: 最大化（PC が切れていた。#410）', { openPending: [{ number: 410 }, { number: 300, createdAt: '2026-01-05T00:00:00Z' }], now: Date.parse('2026-01-09T00:00:00Z') })).includes('R3b')],
    ['R3 「マージ後のデプロイで本番に出る」は試せない理由に数える', () => !ids(J(['src/app.mjs'], '未確認: 本番のあいさつ（マージ後のデプロイで本番に出るため。#345）')).includes('R3')],
    ['R3b 作成日の分からない未確認は古い扱いで止める', () => ids(J(['src/app.mjs'], '未確認: 最大化（PC が切れていた。#410）', { openPending: [{ number: 410 }, { number: 300 }] })).includes('R3b')],
    ['R3b 本番待ちのラベルと期限内なら外す', () => !ids(J(['src/app.mjs'], '未確認: 最大化（PC が切れていた。#410）', { openPending: [{ number: 410 }, { number: 300, createdAt: '2026-01-01T00:00:00Z', labels: ['verify-pending', 'verify-awaiting-prod'], body: '本番待ち期限: 2026-01-20' }], now: Date.parse('2026-01-09T00:00:00Z') })).includes('R3b')],
    ['R3b 本番待ちでも期限を過ぎたら赤', () => ids(J(['src/app.mjs'], '未確認: 最大化（PC が切れていた。#410）', { openPending: [{ number: 410 }, { number: 300, createdAt: '2026-01-01T00:00:00Z', labels: ['verify-pending', 'verify-awaiting-prod'], body: '本番待ち期限: 2026-01-08' }], now: Date.parse('2026-01-09T00:00:00Z') })).includes('R3b')],
    ['R3b 本番待ちのラベルだけで期限が無いなら赤', () => ids(J(['src/app.mjs'], '未確認: 最大化（PC が切れていた。#410）', { openPending: [{ number: 410 }, { number: 300, createdAt: '2026-01-01T00:00:00Z', labels: ['verify-pending', 'verify-awaiting-prod'], body: '本番で確かめる' }], now: Date.parse('2026-01-09T00:00:00Z') })).includes('R3b')],
    ['R3b 期限があってもラベルが無いなら赤', () => ids(J(['src/app.mjs'], '未確認: 最大化（PC が切れていた。#410）', { openPending: [{ number: 410 }, { number: 300, createdAt: '2026-01-01T00:00:00Z', labels: ['verify-pending'], body: '本番待ち期限: 2026-01-20' }], now: Date.parse('2026-01-09T00:00:00Z') })).includes('R3b')],
    ['R3b 期限が31日より先なら赤（無期限の棚上げにしない）', () => ids(J(['src/app.mjs'], '未確認: 最大化（PC が切れていた。#410）', { openPending: [{ number: 410 }, { number: 300, createdAt: '2026-01-01T00:00:00Z', labels: ['verify-pending', 'verify-awaiting-prod'], body: '本番待ち期限: 2026-03-01' }], now: Date.parse('2026-01-09T00:00:00Z') })).includes('R3b')],
    ['R3b 存在しない日付の期限は赤', () => ids(J(['src/app.mjs'], '未確認: 最大化（PC が切れていた。#410）', { openPending: [{ number: 410 }, { number: 300, createdAt: '2026-01-01T00:00:00Z', labels: ['verify-pending', 'verify-awaiting-prod'], body: '本番待ち期限: 2026-01-32' }], now: Date.parse('2026-01-09T00:00:00Z') })).includes('R3b')],
    ['R3b 期限がちょうど今日から31日目なら外す（境界）', () => !ids(J(['src/app.mjs'], '未確認: 最大化（PC が切れていた。#410）', { openPending: [{ number: 410 }, { number: 300, createdAt: '2026-01-01T00:00:00Z', labels: ['verify-pending', 'verify-awaiting-prod'], body: '本番待ち期限: 2026-02-09' }], now: Date.parse('2026-01-09T00:00:00Z') })).includes('R3b')],
    ['R3b 期限が今日から32日目なら赤（境界）', () => ids(J(['src/app.mjs'], '未確認: 最大化（PC が切れていた。#410）', { openPending: [{ number: 410 }, { number: 300, createdAt: '2026-01-01T00:00:00Z', labels: ['verify-pending', 'verify-awaiting-prod'], body: '本番待ち期限: 2026-02-10' }], now: Date.parse('2026-01-09T00:00:00Z') })).includes('R3b')],
    ['W1 本番待ちの期限内は赤にしない', () => judgeWeekly([{ number: 1, createdAt: '2026-01-01T00:00:00Z', title: 'x', labels: [{ name: 'verify-pending' }, { name: 'verify-awaiting-prod' }], body: '本番待ち期限: 2026-01-20' }], Date.parse('2026-01-09T00:00:00Z')).exit === EXIT.PASS],
    ['自分の未確認だけなら R3b にしない', () => !ids(J(['src/app.mjs'], '未確認: 最大化（PC が切れていた。#410）', { openPending: [{ number: 410 }] })).includes('R3b')],
    ['R3b 本番待ち除外一覧の番号は7日超でも止めない', () => !ids(J(['src/app.mjs'], '未確認: 最大化（PC が切れていた。#410）', { openPending: [{ number: 410 }, { number: 300, createdAt: '2026-01-01T00:00:00Z' }], now: Date.parse('2026-01-09T00:00:00Z'), ageExclude: new Set([300]) })).includes('R3b')],
    ['R3b 除外に無い古い未確認はこれまでどおり止める', () => ids(J(['src/app.mjs'], '未確認: 最大化（PC が切れていた。#410）', { openPending: [{ number: 410 }, { number: 300, createdAt: '2026-01-01T00:00:00Z' }, { number: 301, createdAt: '2026-01-01T00:00:00Z' }], now: Date.parse('2026-01-09T00:00:00Z'), ageExclude: new Set([300]) })).includes('R3b')],
    ['loadAgeExcludeNumbers は issues[].number を読む', () => {
      const s = loadAgeExcludeNumbers('.', () => JSON.stringify({ issues: [{ number: 346, reason: '本番待ち' }, { number: 348 }] }));
      return s.has(346) && s.has(348) && s.size === 2;
    }],
    ['loadAgeExcludeNumbers は無い・壊れたら空', () => loadAgeExcludeNumbers('.', () => { throw new Error('no'); }).size === 0],
    ['R4 画面が変わったのに画面を見ていないのは赤', () => ids(J(['site/index.html'], '実地: curl https://kimito-skill.link → 200')).includes('R4')],
    ['R4 分かりやすさが無いのは赤', () => ids(J(['site/index.html'], '実地: Playwright で本番の index を撮った → ボタンが見える')).includes('R4')],
    ['R4 分かりやすさが作文（画面の文言の引用なし）は赤', () => ids(J(['site/index.html'], '実地: Playwright で本番の index を撮った → ボタンが見える\n分かりやすさ: 初めての人にも分かりやすい', { uiAdded: ['<a>無料で始める</a>'] })).includes('R4')],
    ['画面＋画面の文言を引いた分かりやすさは緑', () => J(['site/index.html'], '実地: Playwright で本番の index を撮った → ボタンが見える\n分かりやすさ: 初めて来た人は見出しで何か分かり、「無料で始める」を押す\nユーザー目線: スマホ(390)と PC(1280)で初めて来た人として通しで使った → 迷わない', { uiAdded: ['<a class="cta">無料で始める</a>'] }).exit === EXIT.PASS],
    ['文言を足していない画面の変更は引用を求めない（width だけ・コメントだけ）', () => J(['components/Badge.tsx'], '実地: 会社PCの Chrome で本番の Badge を撮った → 表示 124x48 で前と同じ\n分かりやすさ: 文言は足していない。写真が早く出るだけ\nユーザー目線: スマホ(390)と PC(1280)で初めて来た人として通しで使った → 迷わない', { uiAdded: ['              width={124}', '  // スマホは2列。1行目の2枚を先に読む', '  priority={i < 2}'] }).exit === EXIT.PASS],
    ['R4 文言を足したのに引用が無いのは赤（コメントの外の日本語）', () => ids(J(['components/Badge.tsx'], '実地: 会社PCの Chrome で本番の画面を撮った → 見えた\n分かりやすさ: 文言は足していない', { uiAdded: ['  <p>今すぐ登録</p> // 説明'] })).includes('R4')],
    ['R4 英語の文言・alt を足したのに引用が無いのは赤', () => ids(J(['site/index.html'], '実地: Playwright で本番の index を撮った → 見えた\n分かりやすさ: 文言は足していない', { uiAdded: ['<img alt="Get it on Google Play">'] })).includes('R4')],
    ['分かりやすさの行そのものは、文言なしの変更でも要る', () => ids(J(['components/Badge.tsx'], '実地: 会社PCの Chrome で本番の画面を撮った → 前と同じ', { uiAdded: ['width={124}'] })).includes('R4')],
    ['JS の title に足した文言を引けば緑（拡張の持ち手）', () => J(['src/extension/venueMoveDrag.js', 'docs/layer-map.html'], '実地: headless の Chrome で会場の持ち手を引いた → 動いた（venueMoveDrag）\n分かりやすさ: 持ち手に「つかんで動かす（ダブルクリックで元の位置）」と出る\nユーザー目線: スマホ(390)と PC(1280)で初めて来た人として通しで使った → 迷わない', { uiAdded: jsVisibleStrings(["  grip.title = 'つかんで動かす（ダブルクリックで元の位置）';"]) }).exit === EXIT.PASS],
    ['R4 JS の aria-label の文言を引かないのは赤', () => ids(J(['src/extension/venueGrip.js', 'site/index.html'], '実地: headless の Chrome で画面を撮った → 見えた\n分かりやすさ: 分かりやすい', { uiAdded: jsVisibleStrings(["  grip.setAttribute('aria-label', '会場を動かす');"]) })).includes('R4')],
    ['JS の aria-label の文言を引けば緑', () => J(['src/extension/venueGrip.js', 'site/index.html'], '実地: headless の Chrome で venueGrip.js の画面を撮った → 見えた\n分かりやすさ: 「会場を動かす」持ち手で動かせる\nユーザー目線: スマホ(390)と PC(1280)で初めて来た人として通しで使った → 迷わない', { uiAdded: jsVisibleStrings(["  grip.setAttribute('aria-label', '会場を動かす');"]) }).exit === EXIT.PASS],
    ['R4 JS の部品の label: の文言を引かないのは赤', () => ids(J(['src/extension/venueGrip.js', 'site/index.html'], '実地: Playwright で画面を撮った → 見えた\n分かりやすさ: 分かりやすい', { uiAdded: jsVisibleStrings(["  { label: 'ゆっくり上へ', id: 1 },"]) })).includes('R4')],
    ['JS のコメントだけの日本語は画面の文言に数えない', () => jsVisibleStrings(["  // grip.title = 'コメントの文言'", "  /* el.textContent = '説明' */"]).length === 0],
    ['JS の画面と関係ない文字列（保存の鍵など）は画面の文言に数えない', () => jsVisibleStrings(["  const KEY = 'nls_venue_move_pos';", "  console.log('debug');"]).length === 0],
    ['JS だけで画面の文言を足したら画面の変更として扱い、引用が無ければ R4 で赤', () => ids(J(['src/extension/venueGrip.js'], '実地: headless の Chrome で venueGrip.js の画面を撮った → 見えた\n分かりやすさ: 分かりやすい', { uiAdded: ['会場を動かす'], jsUiWithText: ['src/extension/venueGrip.js'] })).includes('R4')],
    ['JS だけで画面の文言を足し、その文言を引けば緑', () => J(['src/extension/venueGrip.js'], '実地: headless の Chrome で venueGrip.js の画面を撮った → 見えた\n分かりやすさ: 「会場を動かす」持ち手で動かせる\nユーザー目線: スマホ(390)と PC(1280)で初めて来た人として通しで使った → 迷わない', { uiAdded: ['会場を動かす'], jsUiWithText: ['src/extension/venueGrip.js'] }).exit === EXIT.PASS],
    ['自動で作る layer-map.html だけでは画面が変わった扱いにしない', () => !ids(J(['src/extension/venueGrip.js', 'docs/layer-map.html'], '実地: headless の Chrome で画面を撮った → 見えた')).includes('R4')],
    ['R6 画面を見たのにユーザー目線の行が無いのは赤', () => ids(J(['site/index.html'], '実地: Playwright で本番の index を撮った → ボタンが見える\n分かりやすさ: 「無料で始める」を押す', { uiAdded: ['<a>無料で始める</a>'] })).includes('R6')],
    ['R6 PC の幅だけは赤', () => ids(J(['site/index.html'], '実地: Playwright で本番の index を撮った → 見える\n分かりやすさ: 「無料で始める」を押す\nユーザー目線: PC(1280)で初めて来た人として使った → 迷わない', { uiAdded: ['<a>無料で始める</a>'] })).includes('R6')],
    ['R6 結果の無いユーザー目線は赤', () => ids(J(['site/index.html'], '実地: Playwright で本番の index を撮った → 見える\n分かりやすさ: 「無料で始める」を押す\nユーザー目線: スマホと PC で初めて来た人として使った', { uiAdded: ['<a>無料で始める</a>'] })).includes('R6')],
    ['R6 新しい画面で立場が1つだけは赤', () => ids(J(['app/new.tsx'], '実地: Playwright で本番の new を撮った → 見える\n分かりやすさ: 「作る」を押す\nユーザー目線: スマホ(390)と PC(1280)で初めて来た人として使った → 迷わない', { uiAdded: ['<b>作る</b>'], addedFiles: ['app/new.tsx'] })).includes('R6')],
    ['R6 新しい画面で3つの立場・2つの幅なら緑', () => J(['app/new.tsx'], '実地: Playwright で本番の new を撮った → 見える\n分かりやすさ: 「作る」を押す\nユーザー目線: スマホ(390)と PC(1280)で、初めて来た人・中心になって作る人・2回目の人（取り消し）として通しで使った → 取り消しの入口を足した', { uiAdded: ['<b>作る</b>'], addedFiles: ['app/new.tsx'] }).exit === EXIT.PASS],
    ['R6 Issue 番号（#404・#1280）や「→」の後の言葉は幅に数えない', () => ids(J(['site/index.html'], '実地: Playwright で本番の index を撮った → 見える\n分かりやすさ: 「無料で始める」を押す\nユーザー目線: 本番を開いた → #404 は無く #1280 で直した。スマホと PC でも同じ', { uiAdded: ['<a>無料で始める</a>'] })).includes('R6')],
    ['R6 立場の名前が無い文（画面の中心・初めて押した・戻ってきた）は立場に数えない', () => ids(J(['app/new.tsx'], '実地: Playwright で本番の new を撮った → 見える\n分かりやすさ: 「作る」を押す\nユーザー目線: スマホ(390)と PC(1280)で、初めてボタンを押すと画面の中心に出た。前の画面に戻ってきた → 迷わない', { uiAdded: ['<b>作る</b>'], addedFiles: ['app/new.tsx'] })).includes('R6')],
    ['R6 数字の幅は 480px・2560px も数える', () => J(['site/index.html'], '実地: Playwright で本番の index を撮った → 見える\n分かりやすさ: 「無料で始める」を押す\nユーザー目線: 480px と 2560px で初めて来た人として通しで使った → 迷わない', { uiAdded: ['<a>無料で始める</a>'] }).exit === EXIT.PASS],
    ['R6 スタイルシートだけを足したときは3つの立場を求めない', () => J(['site/new.css'], '実地: Playwright で本番の new.css を当てた画面を撮った → 見える\n分かりやすさ: 文言は足していない\nユーザー目線: スマホ(390)と PC(1280)で初めて来た人として通しで使った → 迷わない', { addedFiles: ['site/new.css'] }).exit === EXIT.PASS],
    ['R6 未確認だけ（画面を見ていない）なら求めない', () => !ids(J(['ios/App/View.swift'], '未確認: 画面（実機が無い。#410）\n分かりやすさ: 文言は足していない')).includes('R6')],
    ['R5 状態が実行中のままは赤（#392 の形）', () => ids(J(['tools/runaway-guard.ps1'], '状態: 確認待ち（会社PCで SelfTest と DryRun を実行中）\n実地: 会社PCで runaway-guard -SelfTest → 22 件合格')).includes('R5')],
    ['状態: 確認待ち（チェック緑ならマージ）は赤にしない', () => !ids(J(['src/app.mjs'], '状態: 確認待ち（チェック緑ならマージ）\n実地: 会社PCで app を走らせた → 出た')).includes('R5')],
    ['箇条書きの記号つきでも読む', () => J(['src/api.mjs'], '- 実地: 本番の api を叩いた → 200 と 3 件').exit === EXIT.PASS],
    ['W1 7日を超えた未確認は赤', () => judgeWeekly([{ number: 1, createdAt: '2026-01-01T00:00:00Z', title: 'x' }], Date.parse('2026-01-09T00:00:00Z')).exit === EXIT.FAIL],
    ['W1 6日なら緑', () => judgeWeekly([{ number: 1, createdAt: '2026-01-01T00:00:00Z', title: 'x' }], Date.parse('2026-01-07T00:00:00Z')).exit === EXIT.PASS],
    ['W1 本番待ち除外は7日超でも緑', () => judgeWeekly([{ number: 1, createdAt: '2026-01-01T00:00:00Z', title: 'x' }], Date.parse('2026-01-09T00:00:00Z'), new Set([1])).exit === EXIT.PASS],
  ];
  const failed = cases.filter(([, ok]) => { try { return !ok(); } catch { return true; } }).map(([n]) => n);
  if (failed.length) {
    console.error('[check-real-verification] ★selftest 失敗（検知器が効いていません）:');
    for (const n of failed) console.error(`  - ${n}`);
    process.exit(EXIT.FAIL);
  }
  console.log(`[check-real-verification] ✅ selftest 合格（${cases.length}件: 試さず完了は赤 / 実地・正直な未確認・文書だけは緑）`);
  process.exit(EXIT.PASS);
}

const isMain = Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const argv = process.argv.slice(2);
  if (argv.includes('--selftest')) runSelftest();
  const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const valueFlags = new Set(['--base', '--declare-env', '--body-file']);
  const positional = argv.filter((a, i) => !a.startsWith('--') && !valueFlags.has(argv[i - 1]));
  const weeklyRoot = positional[0] || '.';
  const r = argv.includes('--weekly')
    ? judgeWeekly(await fetchOpenPending(), Date.now(), loadAgeExcludeNumbers(weeklyRoot))
    : await run({ root: positional[0] || '.', base: opt('--base'), declareEnv: opt('--declare-env'), bodyFile: opt('--body-file') });
  (r.exit === EXIT.PASS ? console.log : console.error)(r.text);
  process.exit(r.exit);
}
