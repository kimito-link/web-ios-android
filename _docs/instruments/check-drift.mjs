#!/usr/bin/env node
/**
 * check-drift.mjs — ★計器の土台が【実コードとして】割れていないか見る。
 *
 * ───────────────────────────────────────────────────────────────────────────
 * ■ ★何を見て、何を見ないか
 *   見る   : 実コード（コメント・空行を除いたもの）
 *   ★見ない: コメント
 *
 *   ★理由: 各リポは自分が踏んだ事故をヘッダに書く。それは**正しい**
 *   （読む人が自分の事故で理解できる）。コメントまで一致を強制すると、
 *   ★各リポが自分の事例を書けなくなり、土台が「読めないもの」になる。
 *   実測(2026-08-21): tsuioku とキットは ★コメント66行違い・実コード71行一致。
 *
 * ■ 終了コード（この土台自身の3値規約に従う）
 *   0 = 一致 / 1 = ★実コードが割れている / ★2 = 測れなかった(ファイルが無い等)
 *
 * ■ ★コピーのファイルが無いとき（2026-10-05 追加）
 *   PAIRS の copies に書いたファイルが存在しないと、その本は比較されずに飛ばされる。
 *   以前は「比較できた本数>0 なら pass」で、飛ばされたことが本文に出なかった
 *   （voice のコピーが未存在のまま ✅ と表示され、別の担当が『本物の一致ではない』と気づいた）。
 *   ⟹ 未存在が1本でもあれば、その項目に `⚠ 未存在 N本: <パス>` を【本文として】出す。
 *   判定は変えない（kit の CI には兄弟リポが無く、fail にすると CI が常に赤になるため）。
 *   ローカルで人が回すときは --strict-copies で、未存在を1本でも fail にできる。
 *
 * ■ 使い方
 *   node _docs/instruments/check-drift.mjs
 *   node _docs/instruments/check-drift.mjs --strict-copies  ★未存在のコピーが1本でもあれば fail（ローカル用）
 *   node _docs/instruments/check-drift.mjs --selftest   ★毒を入れて赤くなるか確認
 * ───────────────────────────────────────────────────────────────────────────
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const KIT_ROOT = resolve(HERE, '../..');
const GH_ROOT = resolve(KIT_ROOT, '..');

const EXIT = Object.freeze({ PASS: 0, FAIL: 1, INCONCLUSIVE: 2 });

/**
 * ★放置日数の上限（ラチェット）。これを【超えたときだけ】鳴らす。
 *
 * ■ ★なぜ上限が要るか（2026-08-29）
 *   放置日数を出すようにしたら、最長★51日のものが見つかった。
 *   だが上限が無いと、51日が 100日・1000日になっても
 *   ★出力は同じ「🔴」のまま＝悪化に気づけない。
 *   100年後には全部が真っ赤で、誰も読まない紙になる。
 *
 * ■ ★なぜ「N日で即赤」にしないか
 *   割れているのは【他リポ】であって、このリポではない。
 *   他リポの事情でこのリポの作業を止めるのは正しくない
 *   （だから割れは門ではなく報にしてある）。
 *   ⟹ ★「いまの最長」を上限として固定し、**それより悪化したときだけ**鳴らす。
 *     既存の51日は許容する。減らすのは自由（減らしたらこの数も下げる）。
 *
 * ■ ★この数を下げるとき
 *   実際に放置が解消したら、この値も一緒に下げること。
 *   下げないと「上限に余裕がある」状態が続き、また静かに伸びる。
 *   （check-selftest-coverage.mjs の KNOWN_MISSING_SELFTEST_MAX と同じ運用）
 */
export const KNOWN_MAX_STALE_DAYS = 7;
/*
 * ★履歴（下げた記録を残す。上げるときも必ず理由を書くこと）
 *   2026-08-29  51 → 7
 *     51日だったのは tsuioku の check-tracked-imports。寄せる前に測ったら
 *     ★単に古いのではなく【別実装】（ロジックを src/lib/ へ切り出し・専用テストあり・
 *     実測で緑）だった。正本で上書きすると構造が壊れるので比較対象から外した。
 *     ＝★「一番古い＝一番壊れている」ではない。測ってから決める。
 */

/*
 * ★isMain（2026-08-28 追加）: PAIRS を他の検査から import できるようにしたので、
 *   読まれただけで本体や selftest が走らないようにする。
 *   ★手作りのパス文字列比較は使わない — Windows + 日本語パスだと
 *     「デスクトップ」がURLエンコードのまま比較され必ず false になり、
 *     本体が丸ごとスキップされたまま緑を返す（sakkino.link で実際に踏んだ実損）。
 */
const isMain = Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;

/*
 * ★isMain を掛けるのを忘れると、この検査を import した別の検査が --selftest を
 *   付けて実行されたとき【こちらの selftest が横取りして緑を出す】。
 *   ＝呼んだ側の検査は一度も走らないのに緑になる。実際に踏んだ（2026-08-28）。
 */
const SELFTEST = isMain && process.argv.includes('--selftest');
const STRICT_COPIES = isMain && process.argv.includes('--strict-copies');

/**
 * ★正本（キット側）と、追随するコピー。
 *
 * ★1ファイルしか見ていないと、配った他の実体は★黙って割れる。
 *   実際 2026-08-22 に台帳を配るまで、ここは instrument-core.mjs だけを見ていた。
 *   ★配る実体を増やしたら、必ずここに足すこと。
 *
 * ★`copies: []` は「まだ誰もコピーを持っていない」＝正常。
 *   ただし★正本が消えていたら赤（配ったはずのものが無い）。
 */
/**
 * ★2026-08-28: export した。登録漏れを機械に見つけさせるため（check-drift-coverage.mjs が読む）。
 *   ★この表は【手で書く】ので、必ず書き忘れる。実際にキット自身の
 *     scripts/lib/instrument-core.mjs が登録されないまま古い土台で動いていた。
 *   ⟹ 表そのものを検査対象にする。
 */
export const PAIRS = [
  {
    label: '計器の土台',
    canonical: resolve(KIT_ROOT, 'templates/scripts/lib/instrument-core.mjs'),
    /*
     * ★kimitolink-linktree は 2026-08-24 に採用（＝この土台の★収穫元でもあるリポ）。
     *   normalizeProbeResult の核（根拠なき pass の降格）は元々
     *   kimitolink-linktree/scripts/lib/diag-core.mjs:18 から収穫したもの。
     *   ★発明はあちらが先で、キットが汎用化して selftest/limitation を足した。
     *   採用の動機は、その良い型が★自リポ内では diag.mjs 1本にしか適用されておらず、
     *   他20本以上の計器が恩恵ゼロだったこと。
     */
    copies: [
      resolve(GH_ROOT, 'tsuioku-no-kirameki.com/scripts/lib/instrument-core.mjs'),
      resolve(GH_ROOT, 'kimitolink-linktree/scripts/lib/instrument-core.mjs'),
      /*
       * ★surechigai-romi.link は 2026-08-27 に登録。
       *   ここは★逆方向だった: surechigai の方が正本より進んでおり、
       *   証拠の古さを測る stale 検知（3件のテスト付き）を独自に持っていた。
       *   ★実コードを比べたら「正本にしか無い行」はゼロ＝完全な上位互換だったので、
       *   消すのではなく★正本へ取り込んでから登録した。
       *   ＝ 割れているコピーを見つけたら、どちらが正しいかを先に測ること。
       */
      resolve(GH_ROOT, 'surechigai-romi.link/scripts/lib/instrument-core.mjs'),
      /*
       * ★2026-08-28 追加（check-drift-coverage.mjs が見つけた登録漏れ）。
       *   ★KIT_ROOT/scripts/ は【このキット自身が使っているコピー】。
       *     登録されていなかったため、正本より12行古い土台のまま止まっており、
       *     しかもキットの検査4本がそれを import していた
       *     ＝★配る側が古い土台で自分を検査していた。
       *   ★best-trust.biz は当時たまたま実コードが一致していたが未登録だった
       *     ＝次に正本が動いた瞬間に無言で割れる時限爆弾。
       */
      resolve(KIT_ROOT, 'scripts/lib/instrument-core.mjs'),
      resolve(GH_ROOT, 'best-trust.biz/scripts/lib/instrument-core.mjs'),
      /*
       * ★2026-09-04 追加（check-drift-coverage.mjs が再び登録漏れを検出）。
       *   soushin-suggest.link は【配っているのに台帳に無い】状態が続いていた。
       *   ★登録時点で正本と実コードが完全一致（diff ゼロ）＝まだ割れていないが、
       *     これは安全の証拠ではなく★「次に正本が動いた瞬間に無言で割れる」形。
       *     best-trust.biz と同じ時限爆弾で、同じ理由で登録する。
       */
      resolve(GH_ROOT, 'soushin-suggest.link/scripts/lib/instrument-core.mjs'),
      // ★2026-10-14 追加（登録漏れ）。金型とバイト一致を実測して登録。
      resolve(GH_ROOT, 'best-trust/scripts/lib/instrument-core.mjs'),
      resolve(GH_ROOT, 'kimito-Link-Voice/scripts/lib/instrument-core.mjs'),
      // ★2026-10-14 追加（登録漏れ）。差は【コメントのみ】で実コードは同一
      //   （export 6個が一致・コメントを除いた diff が0行）。doin 側にだけ
      //   実損の記録が書かれている＝金型の方が説明を取りこぼしている。
      resolve(GH_ROOT, 'doin-challenge.com/scripts/lib/instrument-core.mjs')
    ]
  },
  {
    label: '進化台帳（判定）',
    canonical: resolve(KIT_ROOT, 'templates/scripts/lib/improvement-ledger.mjs'),
    /*
     * ★キット自身が使っているコピー（2026-08-23〜。配る側が使わない仕組みは死ぬ）。
     *
     * ★tsuioku の src/lib/improvementLedger.js は【表を内蔵する旧世代】なので
     *   ここには入れていない。キット版は★表を引数で受け取る形に変えてある
     *   （空の表で偽の緑になる穴を塞ぐため・2026-08-22 に実測で確認）。
     *   tsuioku をキット版へ寄せたときに、そのパスもここへ足す。
     */
    copies: [
      resolve(KIT_ROOT, 'scripts/lib/improvement-ledger.mjs'),
      // ★kimitolink-linktree は 2026-08-24 に採用（キット外で初の採用先）。
      resolve(GH_ROOT, 'kimitolink-linktree/scripts/lib/improvement-ledger.mjs'),
      // ★2026-08-28 追加（登録漏れ）。配っていたのに表に無かった。
      resolve(GH_ROOT, 'surechigai-romi.link/scripts/lib/improvement-ledger.mjs'),
      // ★2026-10-14 追加（登録漏れ）。金型とバイト一致を実測して登録。
      resolve(GH_ROOT, 'kimito-Link-Voice/scripts/lib/improvement-ledger.mjs')
      /*
       * ★soushin-suggest.link は 2026-09-04 に【登録から外した】。
       *   1日 放置・正本にしか無い行 70・コピーにしか無い行 178 と出ていたが、
       *   ★実際に両方を読むと「古いコピー」ではなく別物だった:
       *     正本   … 依存ゼロの【ライブラリ】。表を引数で受け取り関数を export する
       *     soushin … dist/soushin-suggest.exe を見る【単体の実行スクリプト】
       *   ★名前が同じだけで役割が違うので、どちらへ寄せても片方が壊れる。
       *   tsuioku の improvementLedger.js を「旧世代だから入れない」と判断したのと
       *   同じ扱い（上のコメント参照）。
       *   ★寄せるなら先に soushin 側を「ライブラリ＋薄い実行部」に分ける作業が要る。
       *   それをやったときに、このパスをここへ戻すこと。
       */
    ]
  },
  {
    // ★2026-10-18 追加。App Store 版ローカライズの属性決定(ファイル優先)。malwarecheck の改名提出事故の修正で配った。
    //   コピー先は malwarecheck.site の PR 未マージの間は存在しないため、非 strict では飛ばされる。
    label: 'ASC ローカライズ属性決定',
    canonical: resolve(KIT_ROOT, 'templates/scripts/lib/asc-localization-attrs.mjs'),
    copies: [resolve(GH_ROOT, 'malwarecheck.site/scripts/lib/asc-localization-attrs.mjs')]
  },
  {
    // ★2026-10-16 追加。タイムライン（起きたこと→やったこと→数字の動き）の純ロジック。
    //   他リポへはまだ配っていない（キット自身のコピーだけ）。配るときはここへ追記する。
    label: '進化台帳（タイムライン・純ロジック）',
    canonical: resolve(KIT_ROOT, 'templates/scripts/lib/improvement-timeline.mjs'),
    copies: [resolve(KIT_ROOT, 'scripts/lib/improvement-timeline.mjs')]
  },
  {
    // ★2026-12-23 追加。別の AI のレビューの門。PR は diagnostics 版（no-regression の正本取得は templates/diagnostics だけ）、
    //   出す前の lint CHECK 43 は scripts 版（配布先の scripts/ から diagnostics を import できない）。意図的な写し。
    label: '別の AI のレビューの門',
    canonical: resolve(KIT_ROOT, 'templates/diagnostics/check-cross-review.mjs'),
    copies: [resolve(KIT_ROOT, 'templates/scripts/check-cross-review.mjs')]
  },
  {
    label: '進化台帳（タイムライン・CLI）',
    canonical: resolve(KIT_ROOT, 'templates/scripts/improvement-timeline.mjs'),
    copies: [resolve(KIT_ROOT, 'scripts/improvement-timeline.mjs')]
  },
  {
    label: '進化台帳（鮮度）',
    canonical: resolve(KIT_ROOT, 'templates/scripts/lib/improvement-staleness.mjs'),
    copies: [
      resolve(GH_ROOT, 'kimitolink-linktree/scripts/lib/improvement-staleness.mjs'),
      // ★2026-08-28 追加（登録漏れ）。★キット自身のコピーが抜けていた。
      resolve(KIT_ROOT, 'scripts/lib/improvement-staleness.mjs'),
      resolve(GH_ROOT, 'surechigai-romi.link/scripts/lib/improvement-staleness.mjs'),
      // ★2026-10-14 追加（登録漏れ）。金型とバイト一致を実測して登録。
      resolve(GH_ROOT, 'kimito-Link-Voice/scripts/lib/improvement-staleness.mjs')
    ]
  },
  {
    label: '進化台帳（門番）',
    canonical: resolve(KIT_ROOT, 'templates/scripts/check-improvement.mjs'),
    copies: [
      resolve(KIT_ROOT, 'scripts/check-improvement.mjs'),
      resolve(GH_ROOT, 'kimitolink-linktree/scripts/check-improvement.mjs'),
      // ★2026-08-28 追加（登録漏れ）。
      resolve(GH_ROOT, 'surechigai-romi.link/scripts/check-improvement.mjs'),
      // ★2026-10-14 追加（登録漏れ）。金型とバイト一致を実測して登録。
      resolve(GH_ROOT, 'kimito-Link-Voice/scripts/check-improvement.mjs')
      /*
       * ★2026-10-05 KEEP_SEPARATE: tsuioku-no-kirameki.com/scripts/check-improvement.mjs を外した。
       *   割れ(正本のみ97行/コピーのみ46行)の中身は設定値の差ではなく【依存する台帳ライブラリの世代差】:
       *     正本   … scripts/improvement-{history,metrics}.mjs を動的に読み、表を引数で渡す
       *              lib/improvement-ledger.mjs(undeclaredRows を export)に判定を任せる
       *     tsuioku … src/lib/improvementLedger.js(表を内蔵・L0層・vitest 22件)と
       *              src/lib/improvementHistory.js を静的 import し、undeclaredRows を自前で持つ
       *   ＝上の「進化台帳（判定）」で tsuioku の improvementLedger.js を旧世代として
       *     登録していないのと同じ理由。門番だけ正本に揃えると、台帳ライブラリが無い
       *     （scripts/improvement-*.mjs も scripts/lib/improvement-ledger.mjs も tsuioku に無い）ので
       *     「台帳がありません」の黄になり、いま緑で動いている検査(selftest OK・--check pass・
       *     2026-10-05 実測)が止まる。寄せるなら台帳ライブラリ側の世代を揃えてから門番を戻す。
       *   除外の理由は check-drift-coverage.mjs の EXCLUDED にも書いた。
       */
    ]
  },
  {
    label: '進化台帳（記録の口）',
    canonical: resolve(KIT_ROOT, 'templates/scripts/record-improvement.mjs'),
    copies: [
      resolve(KIT_ROOT, 'scripts/record-improvement.mjs'),
      resolve(GH_ROOT, 'kimitolink-linktree/scripts/record-improvement.mjs'),
      // ★2026-08-28 追加（登録漏れ）。
      resolve(GH_ROOT, 'surechigai-romi.link/scripts/record-improvement.mjs'),
      // ★2026-10-14 追加（登録漏れ）。Voice 側は 2026-09-04 版で金型(10-05)より古い＝
      //   ここが赤くなるのは正しい。揃える作業は Voice 側で別途（隠さず見えるようにする）。
      resolve(GH_ROOT, 'kimito-Link-Voice/scripts/record-improvement.mjs')
      /*
       * ★2026-10-05 KEEP_SEPARATE: tsuioku-no-kirameki.com/scripts/record-improvement.mjs を外した。
       *   台帳ライブラリが旧世代（src/lib/improvementLedger.js／improvementHistory.js を静的 import）で、
       *   正本の scripts/improvement-history.mjs・improvement-metrics.mjs 決め打ち（無ければ exit 2）と
       *   噛み合わない。tsuioku の gate-selftest（audit-gates --json の rows を集計）は正本の auto 種別
       *   （file-size-kb / file-count / command-number / commit-body-matches）で表現できない。
       *   揃えるなら台帳3点（history / metrics / ledger）ごと移行する別作業。上の「進化台帳（門番）」の
       *   check-improvement と同じ判断。除外の理由は check-drift-coverage.mjs の EXCLUDED にも書いた。
       */
    ]
  },
  {
    label: '検査の実行記録（4つ目の状態）',
    canonical: resolve(KIT_ROOT, 'templates/scripts/check-instrument-ran.mjs'),
    copies: [
      resolve(KIT_ROOT, 'scripts/check-instrument-ran.mjs'),
      // ★2026-08-28 追加（登録漏れ）。
      resolve(GH_ROOT, 'surechigai-romi.link/scripts/check-instrument-ran.mjs'),
      // ★2026-10-14 追加（登録漏れ）。金型とバイト一致を実測して登録。
      resolve(GH_ROOT, 'kimito-Link-Voice/scripts/check-instrument-ran.mjs')
    ]
  },
  {
    /*
     * ★2026-08-24 追加。kimitolink-linktree が毒テストで実損を見つけ、
     *   キット版でも同じ毒（signingConfig 行のコメントアウト）で exit 0 を
     *   再現してから両方直した。★配る側が壊れていると全新規アプリに配られる。
     *
     * ★実コードは同一だが import パスだけ違う（キットは ./lib、
     *   プロダクトは scripts/app 配下なので ../lib）。
     *   codeOnly 比較はこの1行の差を「割れ」と見なすため、ここには入れない。
     *   ★入れるなら先にパスの持ち方を揃えること。
     */
    label: '署名ゲート（★パス差のため比較対象外・手で同期）',
    canonical: resolve(KIT_ROOT, 'templates/scripts/verify-android-signing-config.mjs'),
    copies: []
  },
  {
    /*
     * ★未コミット import ゲート。2026-08-25 に kimitolink-linktree が採用。
     *   このファイルは lib/ を import しないので、パス差が無く★そのまま比較できる。
     *
     * ★採用時に配布元の欠陥が見つかった: コメント内の使用例（JSDoc の
     *   `import ... from "./x"`）を実物と誤読して★嘘の赤を出していた。
     *   linktree の実リポで実測して発覚 → 正本を直してから配った。
     *   ＝ 配る前に「実物のリポで走らせる」と、配布物の欠陥が見つかる。
     */
    label: '未コミット import ゲート',
    canonical: resolve(KIT_ROOT, 'templates/scripts/check-tracked-imports.mjs'),
    /*
     * ★sakkino.link は 2026-08-27 に同期（それまで★検査が1行も走っていなかった）。
     *   isMain の判定が手作りのパス比較で、Windows + 日本語パスだと
     *   「デスクトップ」がURLエンコードのまま比較され必ず false になり、
     *   ★本体が丸ごとスキップされたまま exit 0 を返していた。
     *   ＝ 出力ゼロの緑。実測で発覚。
     *
     * ★surechigai-romi.link は既に pathToFileURL 版で正しく走っているため、
     *   実コードが一致するかをここで見る。
     */
    copies: [
      resolve(GH_ROOT, 'kimitolink-linktree/scripts/check-tracked-imports.mjs'),
      resolve(GH_ROOT, 'sakkino.link/scripts/check-tracked-imports.mjs'),
      // ★2026-08-28 追加（登録漏れ）。上のコメントが「surechigai は正しく走っている」と
      //   書いているのに、★実際には登録されていなかった＝見ていなかった。
      resolve(GH_ROOT, 'surechigai-romi.link/scripts/check-tracked-imports.mjs'),
      // ★2026-10-14 追加（登録漏れ）。金型とバイト一致を実測して登録。
      resolve(GH_ROOT, 'kimito-Link-Voice/scripts/check-tracked-imports.mjs'),
      // ★2026-10-14 追加（登録漏れ）。差はコメント文言6行のみ（check-drift はコメント差を見ない）。
      resolve(GH_ROOT, 'doin-challenge.com/scripts/check-tracked-imports.mjs')
      /*
       * ★tsuioku-no-kirameki.com は【外した】（2026-08-29・実測して判断）。
       *
       *   放置日数 51日で最長だったので直そうとしたが、寄せる前に測ったら
       *   ★単に古いのではなく【別実装】だった:
       *     正本 340行 / tsuioku 79行。判定ロジックを src/lib/trackedImports.js に
       *     切り出し、★専用テスト(trackedImports.test.js)まで持っている。
       *   実測: `npm run check:tracked-imports` は緑（782ファイル・未追跡0件）。
       *   ＝壊れて放置されていたのではなく、リファクタされた別系統。
       *
       *   ★正本で上書きすると、切り出した構造とテストが壊れる。
       *   ⟹ 行比較の対象から外す（署名ゲートと同じ扱い）。
       *
       *   ★ただし tsuioku 側には --selftest が無い（毒で赤くなるか誰も確かめていない）。
       *     これは別途 tsuioku 側で足すべき宿題として残す。
       *     ここに登録し直すのは、両者の構造を揃える判断をしたときだけ。
       */
    ]
  },
  {
    /*
     * ★lockfile 照合。2026-08-27 に「対象外(skip)」を exit 0 → exit 2 に変えた。
     *   surechigai は pnpm 運用のため package-lock.json が無く、
     *   ★一度も照合していないのに緑を返していた（実測）。
     */
    label: 'lockfile 照合',
    canonical: resolve(KIT_ROOT, 'templates/diagnostics/check-lockfile-sync.mjs'),
    copies: [
      resolve(GH_ROOT, 'kimitolink-linktree/scripts/diagnostics/check-lockfile-sync.mjs'),
      resolve(GH_ROOT, 'surechigai-romi.link/scripts/diagnostics/check-lockfile-sync.mjs'),
      // ★2026-08-28 追加（登録漏れ）。
      resolve(GH_ROOT, 'soushin-suggest.link/scripts/check-lockfile-sync.mjs')
    ]
  },
  {
    label: '全文脈と判断の進化台帳（入口）',
    canonical: resolve(KIT_ROOT, 'templates/scripts/context-engine.mjs'),
    // ★2026-08-28: 「コピー0件」ではなかった。実際には配られていたのに未登録だった。
    copies: [
      resolve(GH_ROOT, 'surechigai-romi.link/scripts/context-engine.mjs'),
      // ★2026-10-14 追加（登録漏れ）。Voice 側は 2026-09-04 版で金型(10-05)より古い＝
      //   ここが赤くなるのは正しい。揃える作業は Voice 側で別途（隠さず見えるようにする）。
      resolve(GH_ROOT, 'kimito-Link-Voice/scripts/context-engine.mjs')
    ]
  },
  {
    label: '完全版の計器（統合入口）',
    canonical: resolve(KIT_ROOT, 'templates/scripts/run-instruments.mjs'),
    // ★2026-08-28: 同上。配っていたのに表が「0件」と言っていた。
    copies: [
      resolve(GH_ROOT, 'surechigai-romi.link/scripts/run-instruments.mjs'),
      // ★2026-10-14 追加（登録漏れ）。Voice 側は 2026-09-04 版で金型(10-05)より古い＝
      //   ここが赤くなるのは正しい。揃える作業は Voice 側で別途（隠さず見えるようにする）。
      resolve(GH_ROOT, 'kimito-Link-Voice/scripts/run-instruments.mjs')
    ]
  },
  {
    label: '本体の診断・進化進捗ページ（生成器）',
    canonical: resolve(KIT_ROOT, 'templates/scripts/generate-shindan-version.mjs'),
    /*
     * ★2026-10-05 KEEP_SEPARATE: soushin-suggest.link/scripts/generate-shindan-version.mjs を外した。
     *   2026-09-04 の記録（正本 440行/コピー 221行。CANONICAL_URL 等の直書きが理由で寄せず、
     *   「生成結果を実ページと突き合わせてから入れ替える」が宿題）を今回実物で突き合わせた:
     *     正本を soushin に当てた出力 … 3/26 (12%)、段階 install/measurement/evolution/
     *                                  continuity/publishing/splash/security（キット計器の導入進捗）
     *     soushin の実レポート        … 20/21 (95%)、段階 release/diagnosis/verification/
     *                                  context/publishing（AutoHotkey 製品の公開版・診断・出荷検証）
     *   ＝直書き定数の差ではなく【測っている対象が別】。soushin 側の report.json は
     *     evidence{verificationScriptCount,diagnosticProbeCount,releaseZipCount}を持ち
     *     LP の summary.js がそれを読む。正本は index.html も書くので、soushin の手書き
     *     診断ページ(1,215行・CSP付き)を 79行の生成物で上書きする。
     *   「登録を外さない＝割れが見える方が安全」は、いつか寄せるコピーに対する判断だった。
     *   別責務だと分かった今は、鳴り続ける赤が本物の割れを埋める側に回るので外す。
     *   ★正本の行は残す（copies: [] ＝正本の存在確認と、coverage の監視名の供給は続ける）。
     *   除外の理由は check-drift-coverage.mjs の EXCLUDED にも書いた。
     */
    copies: [
      
      // ★2026-10-14 追加（登録漏れ）。金型とバイト一致を実測して登録。
      resolve(GH_ROOT, 'kimito-Link-Voice/scripts/generate-shindan-version.mjs')
    ]
  },
  {
    /*
     * ★2026-09-08 追加（売上ダッシュボード実装で発覚した登録漏れ）。
     *   templates/scripts/lib/asc-api.mjs は partnership_program_website 発の
     *   ASC(App Store Connect) API ヘルパで、9プロジェクトへ既に配布されていたが
     *   PAIRS未登録だった。今回 fetchSalesReportRaw() を正本に追加したので、
     *   登録しないと「配る側が新機能を追加したのに、9本のコピーは古いまま」の
     *   時限爆弾になる（instrument-core.mjs と同じ構図）。
     */
    label: 'App Store Connect API ヘルパ',
    canonical: resolve(KIT_ROOT, 'templates/scripts/lib/asc-api.mjs'),
    copies: [
      resolve(GH_ROOT, 'compass/scripts/lib/asc-api.mjs'),
      resolve(GH_ROOT, 'doin-challenge.com/scripts/lib/asc-api.mjs'),
      resolve(GH_ROOT, 'kimito-Link-Voice/scripts/lib/asc-api.mjs'),
      resolve(GH_ROOT, 'malwarecheck.site/scripts/lib/asc-api.mjs'),
      resolve(GH_ROOT, 'partnership_program_website/scripts/lib/asc-api.mjs'),
      resolve(GH_ROOT, 'sakkino.link/scripts/lib/asc-api.mjs'),
      resolve(GH_ROOT, 'surechigai-romi.link/scripts/lib/asc-api.mjs'),
      resolve(GH_ROOT, 'web-health-check-app/scripts/lib/asc-api.mjs'),
      resolve(GH_ROOT, 'yukkuri-exosome.link/scripts/lib/asc-api.mjs'),
      // ★2026-09-09 追加。check-drift-coverage.mjs(深さ5階層走査)が検出した、
      //   トップレベルのfindでは見つからなかった深い配置場所3件。
      resolve(GH_ROOT, 'henshin-hisho/ios-app/scripts/lib/asc-api.mjs'),
      resolve(GH_ROOT, 'kimitolink-linktree/scripts/app/lib/asc-api.mjs'),
      resolve(GH_ROOT, 'resend.kimito-link.com-/app-shell/scripts/lib/asc-api.mjs')
    ]
  },
  {
    // ★2026-09-08 追加。同上の経緯。play-api.mjs も同じ9プロジェクトに配布済みだった。
    label: 'Google Play Developer API ヘルパ',
    canonical: resolve(KIT_ROOT, 'templates/scripts/lib/play-api.mjs'),
    copies: [
      resolve(GH_ROOT, 'compass/scripts/lib/play-api.mjs'),
      resolve(GH_ROOT, 'doin-challenge.com/scripts/lib/play-api.mjs'),
      resolve(GH_ROOT, 'kimito-Link-Voice/scripts/lib/play-api.mjs'),
      resolve(GH_ROOT, 'malwarecheck.site/scripts/lib/play-api.mjs'),
      resolve(GH_ROOT, 'partnership_program_website/scripts/lib/play-api.mjs'),
      resolve(GH_ROOT, 'sakkino.link/scripts/lib/play-api.mjs'),
      resolve(GH_ROOT, 'surechigai-romi.link/scripts/lib/play-api.mjs'),
      resolve(GH_ROOT, 'web-health-check-app/scripts/lib/play-api.mjs'),
      resolve(GH_ROOT, 'yukkuri-exosome.link/scripts/lib/play-api.mjs'),
      // ★2026-09-09 追加。asc-api.mjsと同じ経緯で発覚した3件。
      resolve(GH_ROOT, 'henshin-hisho/ios-app/scripts/lib/play-api.mjs'),
      resolve(GH_ROOT, 'kimitolink-linktree/scripts/app/lib/play-api.mjs'),
      resolve(GH_ROOT, 'resend.kimito-link.com-/app-shell/scripts/lib/play-api.mjs')
    ]
  },
  {
    /*
     * ★2026-09-09 追加。CLAUDE.md基準⑤の実例として書かれているsite-chrome
     *   （共通ヘッダー・フッター金型）自体が、check-drift.mjsのPAIRSに
     *   未登録だった＝配っているのに台帳に無い、他エントリと同じ時限爆弾。
     *   line-botセッションから「同じ部品を使うルールも守られない」という
     *   指摘を受けて調査したところ、site-chrome.js/.cssのCore本体は
     *   実際にはline-bot・soushin-suggest.link・キット自身で完全一致
     *   （diffゼロ）だった。ルール自体は守られていたが、機械検査が
     *   無かったため「次に正本が動いた瞬間に無言で割れる」構造は同じ
     *   だったので登録する（soushin-suggest.linkの登録漏れと同じ理由）。
     *   ★theme.css/layout.cssはsite-chrome.config.jsonから決定論的に
     *   生成される各サイト固有ファイルなのでdrift対象外（Coreの.js/.css
     *   だけが「無改変でコピー」される契約）。
     */
    label: 'site-chrome（共通ヘッダー・フッター, JS）',
    canonical: resolve(KIT_ROOT, 'templates/web/site-chrome/core/site-chrome.js'),
    copies: [
      resolve(KIT_ROOT, 'site/scripts/site-chrome.js'),
      resolve(GH_ROOT, 'line-bot/apps/lp/site-chrome.js'),
      resolve(GH_ROOT, 'soushin-suggest.link/public/site-chrome.js')
    ]
  },
  {
    label: 'site-chrome（共通ヘッダー・フッター, CSS）',
    canonical: resolve(KIT_ROOT, 'templates/web/site-chrome/core/site-chrome.css'),
    copies: [
      resolve(KIT_ROOT, 'site/scripts/site-chrome.css'),
      resolve(GH_ROOT, 'line-bot/apps/lp/site-chrome.css'),
      resolve(GH_ROOT, 'soushin-suggest.link/public/site-chrome.css')
    ]
  },
  {
    /*
     * ★2026-10-02 追加。Next.js+Clerk 認証金型のうち【無改変でコピーされる】4ファイル
     *   （/auth/kimito-link 中継: 純関数・部品・ページ・テスト）。
     *   surechigai-romi.link/apps/web が正本の収穫元で、金型 .example は実物のバイト一致コピー。
     *   ★ブランド依存で各サービスが書き換える auth-brand.config / clerk-appearance /
     *     clerk-localization / auth-page-intro 等は「無改変コピー」の契約ではないのでdrift対象外。
     *   ★金型は .example 拡張子、配布先は実名。比較は中身のバイト一致のみ。
     */
    label: 'Next.js認証金型: kimito-link-redirect（純関数）',
    canonical: resolve(KIT_ROOT, 'templates/web/auth-mode/nextjs/kimito-link-redirect.ts.example'),
    copies: [resolve(GH_ROOT, 'surechigai-romi.link/apps/web/lib/kimito-link-redirect.ts')]
  },
  {
    label: 'Next.js認証金型: KimitoLinkRedirect（部品）',
    canonical: resolve(KIT_ROOT, 'templates/web/auth-mode/nextjs/KimitoLinkRedirect.tsx.example'),
    copies: [resolve(GH_ROOT, 'surechigai-romi.link/apps/web/components/KimitoLinkRedirect.tsx')]
  },
  {
    label: 'Next.js認証金型: /auth/kimito-link ページ',
    canonical: resolve(KIT_ROOT, 'templates/web/auth-mode/nextjs/auth-guide-page.tsx.example'),
    copies: [resolve(GH_ROOT, 'surechigai-romi.link/apps/web/app/(auth)/auth/kimito-link/page.tsx')]
  },
  {
    label: 'Next.js認証金型: kimito-link-redirect テスト',
    canonical: resolve(KIT_ROOT, 'templates/web/auth-mode/nextjs/kimito-link-redirect.test.ts.example'),
    copies: [resolve(GH_ROOT, 'surechigai-romi.link/__tests__/kimito-link-redirect.test.ts')]
  },
  {
    /*
     * ★2026-10-02 追加。ログイン済み＋auto=x で来た人をトップへ戻す判定（純関数）とそのテスト、
     *   および本体の AutoAdvanceToX（金型と surechigai が同系統で、差分ゼロを確認して登録）。
     *   auto=x 無しのログイン済みは戻さない（アカウント切り替え導線を壊さない）が核心。
     */
    label: 'Next.js認証金型: signed-in-bounce（純関数）',
    canonical: resolve(KIT_ROOT, 'templates/web/auth-mode/nextjs/signed-in-bounce.ts.example'),
    copies: [resolve(GH_ROOT, 'surechigai-romi.link/apps/web/lib/signed-in-bounce.ts')]
  },
  {
    label: 'Next.js認証金型: signed-in-bounce テスト',
    canonical: resolve(KIT_ROOT, 'templates/web/auth-mode/nextjs/signed-in-bounce.test.ts.example'),
    copies: [resolve(GH_ROOT, 'surechigai-romi.link/__tests__/signed-in-bounce.test.ts')]
  },
  {
    label: 'Next.js認証金型: AutoAdvanceToX（Xワンタップ本体）',
    canonical: resolve(KIT_ROOT, 'templates/web/auth-mode/nextjs/AutoAdvanceToX.tsx.example'),
    copies: [resolve(GH_ROOT, 'surechigai-romi.link/apps/web/components/AutoAdvanceToX.tsx')]
  },
  {
    /*
     * ★2026-10-04追加。素の clerk-js サイト向けの「ログイン画面の日本語化＋見た目」の設定部品。
     *   exosome が無改変コピーで使う（サービス名は KimitoClerkUiConfig で渡す）。
     *   ★kimito-Link-Voice の js/modules/clerk-ui-options.js も 2026-10-05 に金型へ揃えて登録した
     *     （サービス名は clerk-auth-client.js が KimitoClerkUiConfig で渡す）。
     */
    label: 'Clerk日本語化の設定部品（素のclerk-js版）',
    canonical: resolve(KIT_ROOT, 'templates/web/clerk-ja/clerk-ui-options.js.example'),
    copies: [
      resolve(GH_ROOT, 'yukkuri-exosome.link/src/js/clerk-ui-options.js'),
      resolve(GH_ROOT, 'kimito-Link-Voice/js/modules/clerk-ui-options.js')
    ]
  },
  {
    /*
     * ★2026-10-04追加。kimito.link系の全LPで共通の「運営表記＋利用規約・プライバシー」フッター
     *   （素のJS部品）。静的LPの3サービスが無改変コピーで使う。
     *   ★doin は Expo(React Native) のため同じ文言・順序の別実装（lib/legal-footer-content.ts）で、
     *     バイト一致の対象外。文言の一致は doin 側のテストが見張る。
     */
    label: 'LP共通フッター（静的サイト版 Vanilla JS）',
    canonical: resolve(KIT_ROOT, 'templates/web/legal-footer/kimito-legal-footer.js.example'),
    copies: [
      resolve(GH_ROOT, 'surechigai-romi.link/public/lp/kimito-legal-footer.js'),
      resolve(GH_ROOT, 'yukkuri-exosome.link/src/js/kimito-legal-footer.js'),
      resolve(GH_ROOT, 'kimito-Link-Voice/js/modules/kimito-legal-footer.js')
    ]
  },
  {
    /*
     * ★2026-10-04 追加。静的サイト向け Vanilla JS 版の Xワンタップ部品。
     *   exosome は auth.js が openSignIn() の直後に triggerAutoXClick() を呼ぶ形で取り込んだ
     *   （yukkuri-exosome.link/src/js/auth.js、配線は test/x-one-tap-wiring.test.mjs が見る）。
     *   ★kimito-Link-Voice/js/modules/x-one-tap-signin.js も 2026-10-05 に金型へ揃えて登録した
     *     （それまでは先頭コメントとタイムアウト時の警告が金型と違っていた）。
     */
    label: 'Xワンタップ部品（静的サイト版 Vanilla JS）',
    canonical: resolve(KIT_ROOT, 'templates/web/auth-mode/x-one-tap-signin.js.example'),
    copies: [
      resolve(GH_ROOT, 'yukkuri-exosome.link/src/js/x-one-tap-signin.js'),
      resolve(GH_ROOT, 'kimito-Link-Voice/js/modules/x-one-tap-signin.js')
    ]
  },
  {
    /*
     * ★2026-10-05 追加。姉妹サービス（surechigai / exosome / doin / voice）から本家マイページ
     *   https://kimito.link/dashboard/ へ「ログイン中だけ」出す導線。本家 HeaderNav.tsx の
     *   「マイページ」→ /dashboard/ を写した金型。姉妹4サービスは利用状況の書き込み
     *   （/api/hub/summary）まで実装済みなのに見に行く入口が無かった（4リポともリンク0件）。
     *   ★copies は配布後に埋める（`copies: []` は「まだ誰もコピーを持っていない」＝正常）。
     *   契約テスト（kimito-dashboard-link.contract.test.mjs.example）は配布先でパス候補を
     *   足して使うため、バイト一致の対象にしない。
     */
    label: '本家マイページ導線（Vanilla JS）',
    canonical: resolve(KIT_ROOT, 'templates/web/auth-mode/kimito-dashboard-link.js.example'),
    copies: [
      // 2026-10-05 配布（exosome: 共通ヘッダー app.js が読み込む／voice: index.html・try/index.html が読み込む）
      resolve(GH_ROOT, 'yukkuri-exosome.link/src/js/kimito-dashboard-link.js'),
      resolve(GH_ROOT, 'kimito-Link-Voice/js/modules/kimito-dashboard-link.js')
    ]
  },
  /*
   * ★2026-10-05 追加: ログイン画面のちらつきゼロ契約（templates/web/auth-mode/README.md ④、
   * _docs/DESIGN-signin-no-flicker-2026-10-05.md）。本家 kimitolink-linktree で確立した実装を
   * 金型化（PR #30）し、本家を金型版に揃えた（kimitolink PR #384）。13 本とも正本↔本家がバイト一致。
   * 本家固有の AuthPageShell / auth-brand.config / clerk-localization は責務が別なので登録しない。
   */
  ...[
    ['ペイント前の認証モード確定（head スニペット）', 'head-snippet.html.example', 'lib/auth-mode/head-snippet.html'],
    ['ペイント前の認証モード確定（CSS 契約）', 'auth-mode.css.example', 'app/auth-mode.css'],
    ['認証モードの裏取り（純関数）', 'nextjs/auth-mode.ts.example', 'lib/auth-mode.ts'],
    ['認証モードの裏取り（純関数テスト）', 'nextjs/auth-mode.test.ts.example', 'lib/auth-mode.test.ts'],
    ['認証モードの裏取り（Clerk 読込後）', 'nextjs/AuthModeSync.tsx.example', 'components/AuthModeSync.tsx'],
    ['Clerk JS 版固定', 'nextjs/clerk-script-versions.ts.example', 'lib/clerk-script-versions.ts'],
    ['Clerk JS 版固定（SDK 整合テスト）', 'nextjs/clerk-script-versions.test.ts.example', 'lib/clerk-script-versions.test.ts'],
    ['head スニペットの Next.js 埋め込み', 'nextjs/auth-mode-head-script.ts.example', 'lib/auth-mode-head-script.ts'],
    ['head スニペットの Next.js 埋め込み（テスト）', 'nextjs/auth-mode-head-script.test.ts.example', 'lib/auth-mode-head-script.test.ts'],
    ['Clerk 同寸プレースホルダ', 'nextjs/ClerkMountFallback.tsx.example', 'components/ClerkMountFallback.tsx'],
    ['ブラウザセッション注意書き（SSR 先出し）', 'nextjs/AuthBrowserSessionNotice.tsx.example', 'components/AuthBrowserSessionNotice.tsx'],
    ['ログイン画面 初回描画の契約テスト', 'nextjs/AuthPageShell.first-paint.test.tsx.example', 'components/AuthPageShell.first-paint.test.tsx'],
    ['ログイン画面 ちらつきゼロ e2e', 'nextjs/e2e/sign-in-no-flicker.spec.ts.example', 'e2e/sign-in-no-flicker.spec.ts']
  ].map(([label, tpl, copy]) => ({
    label: `${label}（auth-mode）`,
    canonical: resolve(KIT_ROOT, 'templates/web/auth-mode', tpl),
    copies: [resolve(GH_ROOT, 'kimitolink-linktree', copy)]
  })),
  {
    label: '本家マイページ導線（React）',
    canonical: resolve(KIT_ROOT, 'templates/web/auth-mode/nextjs/KimitoDashboardLink.tsx.example'),
    copies: [
      // 2026-10-05 配布（surechigai PR #72 / doin PR #71）。配線側の header-kimito-dashboard-link.tsx は各リポ固有なので対象外
      resolve(GH_ROOT, 'surechigai-romi.link/components/auth/kimito-dashboard-link.tsx'),
      resolve(GH_ROOT, 'doin-challenge.com/components/auth/kimito-dashboard-link.tsx')
    ]
  },
  {
    /*
     * ★2026-09-10 追加。line-botセッションからの指摘で判明した登録漏れ。
     *   deploy-cloudflare-pages.mjsは配布先1件(kimito-Link-Voice)を
     *   持つが、check-drift.mjsのPAIRSに未登録だった。--branch明示化
     *   (2026-09-09)・デプロイ後反映確認機構(2026-09-10)という重要な
     *   fail-closed機構が入ったスクリプトなので、配布先が追随しないと
     *   同じ実害（成功ログが出ているのに本番未反映）を再発しうる。
     */
    label: 'Cloudflare Pages デプロイスクリプト',
    canonical: resolve(KIT_ROOT, 'templates/scripts/deploy-cloudflare-pages.mjs'),
    copies: [
      resolve(GH_ROOT, 'kimito-Link-Voice/scripts/deploy-cloudflare-pages.mjs')
    ]
  },
  {
    /*
     * ★2026-09-27追加。Superpowers知見の取り込み検討会議（会議→Fable設計）の産物。
     *   Personal(~/.claude/skills/)がProject(.claude/skills/)より優先される
     *   （Claude Code公式仕様、2026-09-27にWebFetchで裏取り済み）ため、
     *   実際に動くのは~側だが、repoにも正本を置きOneDrive経由で共有する。
     *   2箇所が割れると「片方だけ更新して呼び出し内容が古いまま」の
     *   時限爆弾になる（instrument-core.mjs等の既存エントリと同じ構図）。
     */
    label: 'self-verificationスキル',
    canonical: resolve(KIT_ROOT, '.claude/skills/self-verification/SKILL.md'),
    copies: [
      resolve(homedir(), '.claude/skills/self-verification/SKILL.md')
    ]
  },
  {
    /*
     * ★2026-10-26追加。2026-10-21 の Guideline 2.3.4 却下対応で作った
     *   personal スキルを repo へ格上げした（前例: 上の self-verification、
     *   _docs/DESIGN-self-verification-skill-2026-09-27.md）。実際に動くのは
     *   Personal(~)側なので、正本(repo)と割れると古い手順で呼ばれる。
     */
    label: 'appstore-preview-videoスキル',
    canonical: resolve(KIT_ROOT, '.claude/skills/appstore-preview-video/SKILL.md'),
    copies: [
      resolve(homedir(), '.claude/skills/appstore-preview-video/SKILL.md')
    ]
  },
  {
    /*
     * ★2026-10-31追加。Anthropic 公式スキル frontend-design（anthropics/skills、Apache-2.0）を
     *   無改変で取り込んだ。全プロジェクトで効かせるには Personal(~)側にも置く。
     *   公式が更新されたら repo 側を先に差し替え、~側をそろえる
     *   （手順: _docs/DESIGN-frontend-design-skill-2026-10-31.md）。
     */
    label: 'frontend-designスキル（Anthropic公式）',
    canonical: resolve(KIT_ROOT, '.claude/skills/frontend-design/SKILL.md'),
    copies: [
      resolve(homedir(), '.claude/skills/frontend-design/SKILL.md')
    ]
  },
  {
    /*
     * ★2026-11-23追加。anything-frontend-art-direction（RNA4219、MIT）を無改変で取り込んだ。
     *   参考資料が多いスキルなので、ずれの目印は SKILL.md と UPSTREAM.md（取り込んだ版の記録）の2つ。
     *   ~側へは templates/hooks-relay/install.mjs がスキル一式を写す
     *   （手順: _docs/DESIGN-anything-frontend-skill-2026-11-23.md）。
     */
    label: 'anything-frontend-art-directionスキル（SKILL.md）',
    canonical: resolve(KIT_ROOT, '.claude/skills/anything-frontend-art-direction/SKILL.md'),
    copies: [
      resolve(homedir(), '.claude/skills/anything-frontend-art-direction/SKILL.md')
    ]
  },
  {
    label: 'anything-frontend-art-directionスキル（取り込んだ版 UPSTREAM.md）',
    canonical: resolve(KIT_ROOT, '.claude/skills/anything-frontend-art-direction/UPSTREAM.md'),
    copies: [
      resolve(homedir(), '.claude/skills/anything-frontend-art-direction/UPSTREAM.md')
    ]
  },
  {
    /*
     * ★2026-10-05追加。PWA起動画面の検査。旧説（background_color を外す）を反転し、
     *   「background_color があり --expect-bg と一致」を合格にした金型。
     *   surechigai は APP_BASE_BG を埋め込んだ特化コピーをやめ、無改変コピー＋
     *   package.json の --expect-bg "#E2EDF7" に戻した（PR #63）。
     *   設計記録: _docs/DESIGN-pwa-launch-screen-2026-10-05.md
     */
    label: 'PWA起動画面の検査（check-pwa-splash）',
    canonical: resolve(KIT_ROOT, 'templates/scripts/check-pwa-splash.mjs'),
    copies: [
      resolve(GH_ROOT, 'surechigai-romi.link/scripts/check-pwa-splash.mjs')
      // ★2026-10-14: Voice の copies は外した。#56「配線が無い check-pwa-splash.mjs を削除」で
      //   ファイルごと消えており、登録したままだと ⚠ 未存在 が出続ける（配っていない実体）。
    ]
  },
  {
    /*
     * ★2026-11-18 追加（Issue #13/#14）。henshin-hisho と gmail-secretary-extension の
     *   triage.js / draft-gen.js に別々にコピーされていた JSON修復関数群とトーン定義を
     *   templates/shared/ai-triage/ に正本として抽出した（設計:
     *   _docs/DESIGN-ai-triage-shared-module-2026-09-08.md）。
     *   ★henshin-hisho 側（backend/src/ 直下がフラット構成か shared/ を切るか）および
     *   gmail-secretary-extension 側への実際のファイル配布・置き場所確定は別作業のため、
     *   現時点では `copies: []`（正本の存在確認と check-drift-coverage の監視名供給）として登録する。
     *   配布先パスが確定して配布した時点で copies に追加する（handoff.md に記録）。
     * ★2026-11-23（Issue #14）: henshin-hisho#3（PR henshin-hisho#9）で
     *   backend/src/shared/ai-triage/ に配布したので copies に登録した。
     *   gmail-secretary-extension は git リポジトリではない（置き場所が人の PC ごとに違う）ため登録しない。
     */
    label: 'AIトリアージ共有: JSON修復（json-repair）',
    canonical: resolve(KIT_ROOT, 'templates/shared/ai-triage/json-repair.mjs'),
    copies: [
      resolve(GH_ROOT, 'henshin-hisho/backend/src/shared/ai-triage/json-repair.mjs')
    ]
  },
  {
    label: 'AIトリアージ共有: 返信下書きトーン定義（draft-tone）',
    canonical: resolve(KIT_ROOT, 'templates/shared/ai-triage/draft-tone.mjs'),
    copies: [
      resolve(GH_ROOT, 'henshin-hisho/backend/src/shared/ai-triage/draft-tone.mjs')
    ]
  },
  {
    /*
     * ★2026-12-04 登録。動画の計器。ouenmovie は git リポではないので、正本（テスト付き）はこのキットに置き、
     *   会社PCの ouenmovie/bin へは写しを置く。AI が使い捨ての python -c で同じ確認を書き直さないための置き場所。
     */
    label: '動画の計器（check-video）',
    canonical: resolve(KIT_ROOT, 'templates/video-check/check-video.mjs'),
    copies: [
      resolve(GH_ROOT, 'ouenmovie/bin/check-video.mjs')
    ]
  }
];

/** ★selftest が単体で使う正本（土台）。 */
const CANONICAL = PAIRS[0].canonical;

/**
 * ★コメント・文字列内は触らず、行コメント/ブロックコメント/空行だけ落とす。
 * ★`templates/scripts/lib/instrument-proof.mjs` に同一ロジックの独立コピーがある。
 *   このファイルは配布物ではない（templates/配下ではない）ため import では
 *   共有できず、意図的に2箇所へ複製している。どちらかを変えたらもう片方も揃える。
 * ★2026-09-14: 行末インラインコメント（`break; // 説明`）も除去するよう拡張
 * （`templates/scripts/lib/instrument-proof.mjs`・`templates/diagnostics/check-shared-parts-used.mjs`
 * と3箇所同期）。
 * ★2026-10-05: 改行を先に LF へ正規化する（3箇所同期）。
 *   実損: 正本 templates/scripts/check-tracked-imports.mjs が CRLF、配布先 surechigai が
 *   .gitattributes（eol=lf）で LF。`.` は \r に一致しないため CRLF 側だけ行コメントが
 *   `//...$` で落ちず、`diff --strip-trailing-cr` が差分0なのに「正本にしか無い行 52」と出た。
 *   改行の違いは実コードの違いではない。
 */
export function codeOnly(text) {
  const noBlock = String(text || '').replace(/\r\n?/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '');
  return noBlock
    .split('\n')
    .map((l) => l.replace(/^\s*\/\/.*$/, ''))
    .map((l) => l.replace(/\s+\/\/(?!\/).*$/, ''))
    .filter((l) => l.trim() !== '')
    .map((l) => l.trimEnd())
    .join('\n');
}

function rel(p) {
  return p.split(GH_ROOT).join("").replace(/^[\/]+/, "");
}

/**
 * ★割れの「向き」を測る。どちらが進んでいるかを読み手に渡すため。
 *
 * ■ ★なぜ要るか（2026-08-28 に実際に踏んだ）
 *   この検査は割れを見つけると「正本に合わせる」と書く。だが 2026-08-27 は
 *   ★正本が遅れている側だった（surechigai が pnpm 照合を先に実装していた）。
 *   指示どおり正本に寄せると【測定能力が消える】ところだった。
 *   同じ日の記録にも「★割れているコピーを見つけたら、どちらが正しいかを先に測ること」
 *   と書いてあるのに、出力にはその手掛かりが一つも無かった。
 *
 * ■ ★判定は変えない（掟⑥: レポートにする。一括強制のゲートにしない）
 *   向きは「手掛かり」であって証明ではない。行が増えた＝進んだ、とは限らない。
 *   だから verdict は fail のままにして、★読み手に測る材料だけを渡す。
 *
 * @param {string} base codeOnly 済みの正本
 * @param {string} copy codeOnly 済みのコピー
 * @returns {{onlyCanonical:number, onlyCopy:number}} 片側にしか無い行数
 */
/**
 * ★割れが「いつから放置されているか」を git から測る。
 *
 * ■ ★なぜ必要か（2026-08-28 に登録漏れ22件を塞いだ直後に直面した）
 *   登録を増やした瞬間、隠れていた割れが14件まとめて見えた。
 *   ★14件の赤が毎回出続けると、人は必ず読まなくなる（掟⑥のオオカミ少年）。
 *   かといって数を上限で抑えると「消えた」事故になる（掟⑨）。
 *
 *   ⟹ ★割れの「件数」ではなく【放置された時間】を見る。
 *     割れること自体は正常（各リポが独自に育つのは健全）。
 *     異常なのは★割れたまま誰も気づかないこと。
 *
 * ■ ★台帳を作らない
 *   「いつ割れたか」を手で書く表にすると、必ず腐る（オプトインの台帳は必ず死ぬ）。
 *   git が既に答えを持っているので、★毎回そこから計算する。
 *
 * @param {string} filePath
 * @returns {string|null} 最終更新日(YYYY-MM-DD)。git で追えなければ null
 */
function lastCommitDate(filePath) {
  const repoRoot = findRepoRoot(filePath);
  if (!repoRoot) return null;
  try {
    const out = execFileSync(
      'git',
      ['-C', repoRoot, 'log', '-1', '--format=%ad', '--date=short', '--', filePath],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 }
    ).trim();
    return out || null;
  } catch {
    return null;
  }
}

/** ★.git を持つ最も近い親を探す（git 管理外なら null）。 */
function findRepoRoot(filePath) {
  let dir = dirname(resolve(filePath));
  for (let i = 0; i < 12; i += 1) {
    if (existsSync(resolve(dir, '.git'))) return dir;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

/** ★2つの日付の差を日数で返す。どちらか測れなければ null（0を返さない）。 */
function daysBetween(a, b) {
  if (!a || !b) return null;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return null;
  return Math.round(Math.abs(ta - tb) / 86400000);
}

function driftDirection(base, copy) {
  const baseLines = new Set(base.split('\n').map((l) => l.trim()));
  const copyLines = new Set(copy.split('\n').map((l) => l.trim()));
  let onlyCanonical = 0;
  let onlyCopy = 0;
  for (const l of baseLines) if (l && !copyLines.has(l)) onlyCanonical += 1;
  for (const l of copyLines) if (l && !baseLines.has(l)) onlyCopy += 1;
  return { onlyCanonical, onlyCopy };
}

/**
 * ★未存在のコピーを結果に載せ、strict のときは fail にする。
 *   通常は判定を変えない（見えるようにするだけ）。strict は未存在1本で fail。
 */
function compare(canonicalPath, copies, { strict = false } = {}) {
  const r = compareCore(canonicalPath, copies);
  const missing = copies.filter((p) => !existsSync(p));
  if (missing.length) r.missing = missing;
  if (strict && missing.length && existsSync(canonicalPath)) {
    r.verdict = 'fail';
    r.howToFix = '★--strict-copies: 兄弟リポを clone して揃えるか、PAIRS の copies から外す。'
      + (r.howToFix ? `\n    ${r.howToFix}` : '');
  }
  return r;
}

function compareCore(canonicalPath, copies) {
  if (!existsSync(canonicalPath)) {
    return {
      verdict: 'inconclusive',
      detail: `正本が見つかりません: ${rel(canonicalPath)}`,
      howToFix: '★配っているはずの実体が欠けています。キット側のファイルを復旧する'
    };
  }
  const base = codeOnly(readFileSync(canonicalPath, 'utf8'));
  const checked = [];
  const drifted = [];
  const missing = [];

  for (const p of copies) {
    if (!existsSync(p)) { missing.push(p); continue; }
    checked.push(p);
    if (codeOnly(readFileSync(p, 'utf8')) !== base) drifted.push(p);
  }

  /*
   * ★「コピーを1本も宣言していない」と「宣言したのに見つからない」を分ける。
   *   ★前者は正常（まだ誰も持っていない実体。正本があることは確かめた）。
   *   ★後者は【測れなかった】＝緑にしない（掟⑤: 測れなかったを素通しさせない）。
   *   ここを一緒にすると、配ったばかりの実体で常に🟡が出て★読み手が慣れてしまう。
   */
  if (copies.length === 0) {
    return {
      verdict: 'pass',
      evidence: { 正本: 1, コピー: 0 },
      limitation: '★まだ追随するコピーがありません（正本の存在だけを確かめました）'
    };
  }
  if (checked.length === 0) {
    return {
      verdict: 'inconclusive',
      detail: `比較できたコピーが0本（見つからない: ${missing.length}本）`,
      howToFix: 'copies のパスを実在するものに直す。リポを clone していないなら、それは正常'
    };
  }
  if (drifted.length) {
    // ★向きと「放置された日数」を測って読み手に渡す（判定は変えない）。
    const canonDate = lastCommitDate(canonicalPath);
    const dirs = drifted.map((p) => {
      const copyDate = lastCommitDate(p);
      return {
        path: p,
        ...driftDirection(base, codeOnly(readFileSync(p, 'utf8'))),
        staleDays: daysBetween(canonDate, copyDate)
      };
    });
    // ★正本にしか無い行が0＝正本側に足りないものがある＝コピーが上位互換の疑い。
    const aheadCopies = dirs.filter((d) => d.onlyCanonical === 0 && d.onlyCopy > 0);
    // ★古い順に出す。件数で殴らず「どれが一番放置されているか」を先頭に置く。
    dirs.sort((a, b) => (b.staleDays ?? -1) - (a.staleDays ?? -1));
    const lines = dirs.map((d) => {
      // ★測れなかったときに 0 日と書かない（測れなかったを緑に混ぜない）。
      const age = d.staleDays === null ? '放置日数★測れず' : `★${d.staleDays}日 放置`;
      return `    ${rel(d.path)} … ${age} / 正本にしか無い行 ${d.onlyCanonical} / このコピーにしか無い行 ${d.onlyCopy}`;
    });
    const howToFix = aheadCopies.length
      ? '★寄せる前に測ること。下の「正本にしか無い行 0」のコピーは【正本より進んでいる】疑いが'
        + '濃厚です（正本に足りない行がありません）。そのまま正本に寄せると機能が消えます。'
        + '\n    ⟹ 進んでいる実装を正本へ取り込み、そのうえで他のコピーを揃える'
      : '正本(キット側)の実コードに合わせる。★コメントは各リポの事例のままでよい';
    const measured = dirs.filter((d) => d.staleDays !== null).map((d) => d.staleDays);
    const worstStale = measured.length ? Math.max(...measured) : null;
    return {
      verdict: 'fail',
      evidence: {
        比較: checked.length,
        割れ: drifted.length,
        上位互換の疑い: aheadCopies.length,
        // ★測れなかったものは 0 にせず「測れず」の件数として別に出す。
        最長放置日数: worstStale === null ? '★測れず' : worstStale,
        放置日数を測れず: dirs.length - measured.length
      },
      detail: `★実コードが割れています（★放置が長い順）:\n${lines.join('\n')}`,
      howToFix,
      limitation: '★実コードの一致だけを見ます。土台の中身が正しいかは見ません。'
        + '★行数は手掛かりであって証明ではありません（行が増えた＝進んだ、とは限らない）。'
        + '★放置日数は「正本とコピーの最終コミット日の差」です'
        + '（コミットしていない手元の変更は見えません）'
    };
  }
  return {
    verdict: 'pass',
    evidence: { 比較: checked.length, 割れ: 0, 未存在: missing.length },
    limitation: '★実コードの一致だけを見ます。土台の中身が正しいかは見ません'
  };
}

/** ★未存在のコピーを本文に出す1行（無ければ空文字）。 */
function formatMissingLine(r) {
  if (!r.missing || !r.missing.length) return '';
  return `⚠ 未存在 ${r.missing.length}本: ${r.missing.map(rel).join(', ')}`;
}

/* ── --selftest: ★毒を食わせ、赤が出ることを確認する ───────────────── */
if (SELFTEST) {
  const fails = [];

  // 毒1: 実コードが違うコピーを渡す → fail になるべき
  const poisonFile = resolve(HERE, '.drift-poison.tmp.mjs');
  const { writeFileSync, rmSync } = await import('node:fs');
  try {
    writeFileSync(poisonFile, readFileSync(CANONICAL, 'utf8') + '\nexport const POISON = 1;\n');
    const r = compare(CANONICAL, [poisonFile]);
    if (r.verdict !== 'fail') fails.push(`実コードの差を検知できない(得た: ${r.verdict})`);
  } finally {
    try { rmSync(poisonFile, { force: true }); } catch { /* 復帰は best-effort */ }
  }

  // 毒2: ★コメントだけ違うコピー → pass のままであるべき(誤検知しない)
  const commentFile = resolve(HERE, '.drift-comment.tmp.mjs');
  try {
    writeFileSync(commentFile, '// ★このリポ固有の事故の記録\n' + readFileSync(CANONICAL, 'utf8'));
    const r = compare(CANONICAL, [commentFile]);
    if (r.verdict !== 'pass') fails.push(`★コメント差を割れと誤検知した(得た: ${r.verdict})`);
  } finally {
    try { rmSync(commentFile, { force: true }); } catch { /* 復帰は best-effort */ }
  }

  // 毒2b: ★改行だけ違う（CRLF）コピー → pass のままであるべき(2026-10-05 実損: 52行の嘘の割れ)
  const crlfFile = resolve(HERE, '.drift-crlf.tmp.mjs');
  try {
    const lf = readFileSync(CANONICAL, 'utf8').replace(/\r\n?/g, '\n');
    writeFileSync(crlfFile, lf.replace(/\n/g, '\r\n'));
    const r = compare(CANONICAL, [crlfFile]);
    if (r.verdict !== 'pass') fails.push(`★改行コード(CRLF)の差を割れと誤検知した(得た: ${r.verdict})`);
    if (codeOnly('a();\r\n// c\r\nb(); // d\r\n') !== 'a();\nb();') fails.push('★CRLF の行コメントを落とせない');
  } finally {
    try { rmSync(crlfFile, { force: true }); } catch { /* 復帰は best-effort */ }
  }

  // 毒3: ★1本も存在しない → inconclusive であるべき(緑にしない)
  const r3 = compare(CANONICAL, [resolve(HERE, '.nope-does-not-exist.mjs')]);
  if (r3.verdict !== 'inconclusive') fails.push(`★0本を緑にした(得た: ${r3.verdict})`);

  /*
   * 毒3b: ★未存在のコピーがあると missing に載る（⚠行の元）／pass は変えない／
   *   --strict-copies なら fail になる。★未存在が無ければ missing は出ない。
   */
  {
    const cFile = resolve(HERE, '.drift-same.tmp.mjs');
    const ghost = resolve(HERE, '.nope-ghost-copy.mjs');
    try {
      writeFileSync(cFile, readFileSync(CANONICAL, 'utf8'));
      const rOk = compare(CANONICAL, [cFile]);
      if (rOk.missing) fails.push('★未存在が無いのに missing が出た');
      const rMix = compare(CANONICAL, [cFile, ghost]);
      if (rMix.verdict !== 'pass') fails.push(`★未存在があるだけで判定が変わった(得た: ${rMix.verdict})`);
      if (!rMix.missing || rMix.missing.length !== 1) fails.push('★未存在のコピーを missing に載せていない');
      const rStrict = compare(CANONICAL, [cFile, ghost], { strict: true });
      if (rStrict.verdict !== 'fail') fails.push(`★--strict-copies で未存在が fail にならない(得た: ${rStrict.verdict})`);
      const rStrictOk = compare(CANONICAL, [cFile], { strict: true });
      if (rStrictOk.verdict !== 'pass') fails.push(`★--strict-copies が未存在なしでも赤い(得た: ${rStrictOk.verdict})`);
      if (!formatMissingLine(rMix).startsWith('⚠ 未存在 1本')) fails.push('★⚠ 未存在の行が本文に出ない');
    } finally {
      try { rmSync(cFile, { force: true }); } catch { /* 復帰は best-effort */ }
    }
  }

  /*
   * 毒4: ★放置日数が「測れなかった」ときに 0 を返してはいけない。
   *
   *   ★実データでは全ファイルが git 管理下にあるため、この経路は【一度も通らない】。
   *     ＝実行して緑でも、この穴は塞がっていない。
   *     （最大入力に無い項目は、網羅ゲートを素通しする — 実際に踏んだ型）
   *   ⟹ ここで直接その分岐を撃つ。
   *
   *   ★なぜ致命的か: 0日 は「今日同期された」という意味になる。
   *     測れていないものを「今日同期済み」と読ませるのは、
   *     ★最も危険な嘘（測れなかったを緑に混ぜる）。
   */
  if (daysBetween(null, '2026-08-28') !== null) fails.push('★片方が測れないのに日数を返した');
  if (daysBetween('2026-08-28', null) !== null) fails.push('★片方が測れないのに日数を返した(逆)');
  if (daysBetween('壊れた日付', '2026-08-28') !== null) fails.push('★解釈できない日付で日数を返した');
  if (daysBetween('2026-08-21', '2026-08-27') !== 6) fails.push('★日数の計算が合わない');
  if (daysBetween('2026-08-27', '2026-08-21') !== 6) fails.push('★順序を入れ替えると日数が変わる');

  /*
   * 毒5: ★放置日数のラチェットが機能しているか。
   *   上限が無いと 51日→1000日 になっても出力が変わらず、悪化に気づけない。
   *   ★上限そのものが消える/緩む変更を検出する。
   */
  if (typeof KNOWN_MAX_STALE_DAYS !== 'number' || !Number.isFinite(KNOWN_MAX_STALE_DAYS)) {
    fails.push('★放置日数の上限が数値でない(ラチェットが効かない)');
  }
  if (KNOWN_MAX_STALE_DAYS > 365) {
    fails.push('★放置日数の上限が1年を超えている(事実上の無制限＝鳴らない)');
  }

  if (fails.length) {
    console.error('[check-drift] ★selftest 失敗（検知器が効いていません）:');
    for (const f of fails) console.error('  - ' + f);
    process.exit(EXIT.FAIL);
  }
  console.log('[check-drift] selftest OK（実コードの差を検知 / ★コメント差は誤検知しない / 0本を緑にしない / 未存在を ⚠ で出す・--strict-copies で fail）');
  process.exit(EXIT.PASS);
}

/*
 * ── ★配っている実体すべてを見る（1本だけ見ていると他は黙って割れる） ─────
 *
 * ★isMain ガード: 冒頭で定義済み。import されただけで本体が走るのを止める。
 */
let worst = EXIT.PASS;
let worstStaleDays = 0;
for (const pair of isMain ? PAIRS : []) {
  const r = compare(pair.canonical, pair.copies, { strict: STRICT_COPIES });
  const mark = r.verdict === 'pass' ? '✅' : r.verdict === 'fail' ? '🔴' : '🟡';
  console.log(`[check-drift] ${mark} ${pair.label} — ${r.verdict}`);
  if (r.evidence) console.log('  根拠: ' + JSON.stringify(r.evidence, null, 0));
  const missingLine = formatMissingLine(r);
  if (missingLine) console.log('  ' + missingLine);
  if (r.detail) console.log('  ' + r.detail);
  if (r.howToFix) console.log('  → 直し方: ' + r.howToFix);
  if (r.limitation) console.log('  → この検査の限界: ' + r.limitation);

  // ★放置日数の最長を覚えておく（下でラチェットに掛ける）。
  const s = r.evidence && r.evidence['最長放置日数'];
  if (typeof s === 'number' && s > worstStaleDays) worstStaleDays = s;

  // ★優先順は fail > inconclusive > pass（土台の computeExitCode と同じ規約）。
  if (r.verdict === 'fail') worst = EXIT.FAIL;
  else if (r.verdict === 'inconclusive' && worst === EXIT.PASS) worst = EXIT.INCONCLUSIVE;
}

if (isMain) {
  /*
   * ★放置のラチェット。既存の放置は許容し、【それより悪化したときだけ】鳴らす。
   *   上限が無いと 51日→1000日 になっても出力が変わらず、悪化に気づけない。
   */
  if (worstStaleDays > KNOWN_MAX_STALE_DAYS) {
    console.log('');
    console.log(`[check-drift] 🔴 ★放置が上限を超えました: ${worstStaleDays}日 `
      + `(上限 ${KNOWN_MAX_STALE_DAYS}日)`);
    console.log('  → 直し方: 一番古いものを揃えるか、'
      + `直せない理由があるなら KNOWN_MAX_STALE_DAYS を ${worstStaleDays} に上げて【理由をコメントに書く】。`);
    console.log('  ★数字を黙って上げないこと。上げた理由が残らないと、次の人は上げ続けます。');
    worst = EXIT.FAIL;
  } else if (worstStaleDays > 0) {
    console.log('');
    console.log(`[check-drift] ・ 最長の放置 ${worstStaleDays}日（上限 ${KNOWN_MAX_STALE_DAYS}日・まだ超えていません）`);
    console.log('  ★減らしたら KNOWN_MAX_STALE_DAYS も一緒に下げてください'
      + '（下げないと、また静かに伸びます）。');
  }
  process.exit(worst);
}
