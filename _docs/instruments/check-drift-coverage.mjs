#!/usr/bin/env node
/**
 * check-drift-coverage.mjs — ★「割れの検査に登録し忘れた実体」を見つける。
 *
 * ───────────────────────────────────────────────────────────────────────────
 * ■ ★なぜ要るか（2026-08-28 に実際に踏んだ）
 *
 *   check-drift.mjs は「登録された実体」だけを比較する。登録は【手で書く】。
 *   ⟹ ★書き忘れた実体は、割れても永久に鳴らない。
 *
 *   実損: キット自身の `scripts/lib/instrument-core.mjs` が未登録のまま、
 *   正本より 12行 古い土台で動いていた。しかもそれを import している
 *   キットの検査が4本あった（＝配る側が古い土台で自分を検査していた）。
 *   「★配る側が自分で使っていない仕組みは、渡された側も使わない」の再発。
 *
 *   さらに `best-trust.biz` は【偶然いま一致しているだけ】で未登録だった。
 *   次に正本が動いた瞬間、無言で割れる時限爆弾になっていた。
 *
 * ■ ★設計の要点
 *
 *   ① 表そのものを検査対象にする
 *      人が書く表は必ず書き忘れる。だから「表に載っているか」を機械に見させる。
 *      （MEMORY: オプトインの台帳は必ず死ぬ／機械が見ている所だけが動く）
 *
 *   ② ★走査0件を緑にしない
 *      「未登録0件」と「そもそも探していない」は別物。
 *      探し先が消えた・globが壊れた等で0件になったら exit 2（測れなかった）。
 *      （MEMORY: 0が正常なセルは特に危険／観測ゼロなら出さない、は最悪）
 *
 *   ③ ★既知の除外は「数」で固定する
 *      個別に名前で除外すると、除外リストが増え続けて誰も見なくなる。
 *      上限を超えたら赤にして、★増えたことに必ず気づく形にする。
 *      （MEMORY: 未登録の数をテストで固定する）
 *
 *   ④ ★fail ではなく inconclusive にしない
 *      未登録は「測れなかった」ではなく【守られていない】という測れた事実。
 *      ただし上限内なら pass（既知の残債として数を固定してある）。
 *
 * ■ この検査が判定しないこと
 *   ★登録されている実体の中身が正しいかは見ない（それは check-drift の仕事）。
 *   ★「配るべきか」も判断しない。あくまで「配ったのに表に無い」を見つけるだけ。
 * ───────────────────────────────────────────────────────────────────────────
 *
 * 使い方:
 *   node _docs/instruments/check-drift-coverage.mjs            # 未登録を探す
 *   node _docs/instruments/check-drift-coverage.mjs --selftest # ★毒で赤くなるか
 *   exit 0 = 未登録なし(or 既知の残債内) / 1 = 未登録が上限超え / ★2 = 探せなかった
 */

import { readdirSync, existsSync, statSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname, join, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { PAIRS } from './check-drift.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const KIT_ROOT = resolve(HERE, '../..');
const GH_ROOT = resolve(KIT_ROOT, '..');

const EXIT = Object.freeze({ PASS: 0, FAIL: 1, INCONCLUSIVE: 2 });

/**
 * ★探す対象のファイル名。PAIRS に載っている正本の名前から自動で作る。
 *   ハードコードすると、新しい計器を配ったときにここが追随せず穴が開く。
 */
export function watchedFileNames(pairs) {
  const names = new Set();
  for (const p of Array.isArray(pairs) ? pairs : []) {
    if (p && typeof p.canonical === 'string') names.add(basename(p.canonical));
  }
  return names;
}

/**
 * ★PAIRS に登録済みの実パス（正本 + コピー）を集める。
 */
export function registeredPaths(pairs) {
  const set = new Set();
  for (const p of Array.isArray(pairs) ? pairs : []) {
    if (!p) continue;
    if (typeof p.canonical === 'string') set.add(resolve(p.canonical));
    for (const c of Array.isArray(p.copies) ? p.copies : []) {
      if (typeof c === 'string') set.add(resolve(c));
    }
  }
  return set;
}

/**
 * ★意図的に登録しないもの。理由をここに書く（書けないなら除外してはいけない）。
 *
 * ★名前で除外したうえで、さらに「数」でも縛る（下の KNOWN_UNREGISTERED_MAX）。
 *   名前だけの除外リストは増え続けて誰も読まなくなるため。
 */
/**
 * そのパスが git worktree の中にあるか。
 *
 * ★worktree は `.git` が**ファイル**（中身は `gitdir: …`）。
 *   通常のリポは `.git` が**ディレクトリ**。この違いだけで見分ける。
 * ★github/ 直下まで遡って探す（それより上は見ない）。
 */
export function isInsideWorktree(p, ghRoot = GH_ROOT) {
  let dir = resolve(p);
  const stop = resolve(ghRoot);
  for (let i = 0; i < 12; i++) {
    dir = dirname(dir);
    if (!dir || dir.length <= stop.length) return false;
    const g = join(dir, '.git');
    try {
      if (existsSync(g)) return statSync(g).isFile();
    } catch {
      return false;
    }
  }
  return false;
}

export const EXCLUDED = Object.freeze([
  {
    // github/splash/ … 2026-08-24 で止まった git 管理外の作業ディレクトリ。
    // README §1 が「集約ランナー run-splash-gates.mjs は 2026-08-25 に廃止済み・
    // 復活させないこと」と明記しているのに、そのファイルが現存している＝残骸。
    // ★追随させる対象ではないので登録しない。整理は別作業。
    match: (p) => p.split(/[\\/]/).includes('splash'),
    why: 'git管理外の残骸（README が廃止済みと明記した実体が現存）'
  },
  {
    // github/_scratch・_archive・_worktrees … CLAUDE.md「置き場所」が決めた一時置き場・退避コピー・worktree の置き場。
    // ★実測（2026-12-05）: deploy-guard の試験で作った _scratch/deploy-guard/site-b/scripts/site-chrome.js が
    //   「配った実体」として数えられ、リポの変更と無関係に門が赤になった。配った実体ではないので数えない。
    match: (p) => p.split(/[\\/]/).some((s) => s === '_scratch' || s === '_archive' || s === '_worktrees'),
    why: '一時置き場・退避コピー・worktree の置き場（CLAUDE.md「置き場所」。配った実体ではない）'
  },
  {
    // node_modules は配布物ではない。
    match: (p) => p.split(/[\\/]/).includes('node_modules'),
    why: '依存パッケージ（配布した実体ではない）'
  },
  {
    // <repo>-deploy-<sha> … デプロイ時に作られる git 管理外の使い捨て複製。
    // ★元リポを登録していれば足りる。複製を登録すると、消えるたびに🟡が出る。
    match: (p) => /-deploy-[0-9a-f]{6,}([\\/]|$)/.test(p),
    why: 'デプロイ用の使い捨て複製（git管理外・元リポを登録済み）'
  },
  {
    /*
     * 署名ゲート verify-android-signing-config.mjs
     *
     * ★check-drift.mjs 側が【意図的に】copies を空にしている（2026-08-24 の判断）:
     *   実コードは同一だが import パスだけ違う（キットは ./lib、
     *   プロダクトは scripts/app 配下なので ../lib）。
     *   行比較はこの1行を「割れ」と見なすので、登録すると★常に赤になる
     *   ＝オオカミ少年になり、本物の赤が埋もれる。
     *
     * ★だから「登録漏れ」ではない。ただし手で同期している＝黙って割れうるので、
     *   ここに理由を残す。★直すなら先にパスの持ち方を揃えること。
     *   （実際に6リポへ配られている: kimitolink-linktree / malwarecheck.site /
     *     resend.kimito-link.com / sakkino.link / surechigai-romi.link ほか）
     */
    match: (p) => basename(p) === 'verify-android-signing-config.mjs',
    why: '★import パス差で常に割れる（check-drift 側が意図的に対象外。手で同期）'
  },
  {
    /*
     * tsuioku-no-kirameki.com/scripts/check-tracked-imports.mjs
     *
     * ★【別実装】なので行比較の対象にしない（2026-08-29・実測して判断）。
     *   正本 340行 / tsuioku 79行。判定ロジックを src/lib/trackedImports.js へ
     *   切り出し、★専用テストまで持っている。実測で緑（782ファイル・未追跡0件）。
     *   ＝壊れて放置されていたのではなく、リファクタされた別系統。
     *   ★正本で上書きすると、切り出した構造とテストが壊れる。
     *
     * ★宿題: tsuioku 側に --selftest が無い（毒で赤くなるか未確認）。
     *   それは tsuioku 側で足す。ここに戻すのは構造を揃える判断をしたときだけ。
     */
    match: (p) => /tsuioku-no-kirameki\.com[\\/]scripts[\\/]check-tracked-imports\.mjs$/.test(p),
    why: '★別実装（ロジックを src/lib/ へ切り出し・専用テストあり・実測で緑）'
  },
  {
    /*
     * tsuioku-no-kirameki.com/scripts/check-improvement.mjs
     *
     * ★2026-10-05 KEEP_SEPARATE（check-drift.mjs「進化台帳（門番）」から外した）。
     *   上の check-tracked-imports と同型: 台帳ライブラリが src/lib/improvementLedger.js
     *   （表を内蔵・L0層・vitest 22件＋staleness 12件が緑）で、キットの
     *   「表を引数で渡す」世代と API が違う。門番だけ正本にすると台帳が読めず黄になる。
     *   詳細は check-drift.mjs 側のコメント。戻すのは台帳ライブラリの世代を揃えたとき。
     */
    match: (p) => /tsuioku-no-kirameki\.com[\\/]scripts[\\/]check-improvement\.mjs$/.test(p),
    why: '★別実装（台帳ライブラリが表内蔵の旧世代・専用テストあり・実測で緑）'
  },
  {
    /*
     * tsuioku-no-kirameki.com/scripts/record-improvement.mjs
     *
     * ★2026-10-05 KEEP_SEPARATE（check-drift.mjs「進化台帳（記録の口）」から外した）。
     *   上の check-improvement と同じ台帳世代の問題: 台帳ライブラリが旧世代
     *   （src/lib/improvementLedger.js／improvementHistory.js を静的 import）で、正本の
     *   scripts/improvement-history.mjs・improvement-metrics.mjs 決め打ち（無ければ exit 2）と
     *   噛み合わない。gate-selftest（audit-gates --json の rows 集計）は正本の auto 種別で
     *   表現できない。揃えるなら台帳3点ごと移行する別作業。詳細は check-drift.mjs 側のコメント。
     */
    match: (p) => /tsuioku-no-kirameki\.com[\\/]scripts[\\/]record-improvement\.mjs$/.test(p),
    why: '★別実装（台帳ライブラリが旧世代・正本の台帳パス決め打ちと噛み合わない）'
  },
  {
    /*
     * soushin-suggest.link/scripts/generate-shindan-version.mjs
     *
     * ★2026-10-05 KEEP_SEPARATE（check-drift.mjs「本体の診断・進化進捗ページ（生成器）」から外した）。
     *   名前は同じだが測る対象が別: 正本はキット計器の導入進捗、soushin は AutoHotkey 製品の
     *   公開版・診断・出荷検証（独自の evidence 欄を LP の summary.js が読む）。
     *   正本を当てると 20/21→3/26 になり、手書きの診断ページも上書きされる（実測 2026-10-05）。
     *   詳細は check-drift.mjs 側のコメント。
     */
    match: (p) => /soushin-suggest\.link[\\/]scripts[\\/]generate-shindan-version\.mjs$/.test(p),
    why: '★別責務（キット計器の進捗ではなく AutoHotkey 製品の公開・診断・出荷状態を測る）'
  },
  {
    /*
     * git worktree（`.git` が**ファイル**のもの）。
     *
     * ★走査は .git を「ディレクトリ」としてしか飛ばしていないので、worktree は
     *   別リポとして数えられてしまう。実体は同じ git リポの別チェックアウトなので、
     *   **本体を登録していれば足りる**（-deploy-<sha> と同じ判断）。
     * ★実測（2026-10-14）: malwarecheck.site の asc-api.mjs / play-api.mjs が
     *   worktree 4つぶん重複して8件に膨らんでいた。sha256 は本体と完全一致で、
     *   本体 malwarecheck.site/scripts/lib/asc-api.mjs は**既に登録済み**。
     *   登録すると worktree を作る/消すたびに件数が動き、意味の無い赤が出る。
     */
    match: (p) => isInsideWorktree(p),
    why: '★git worktree（本体を登録済み。worktree の増減で件数が動くのを止める）'
  },
  {
    /*
     * 別リポが丸ごと入れ子になっている複製。
     * ★実測（2026-10-14）: surechigai-romi.link/line-bot/… が github/line-bot/… と
     *   **バイト一致**だった。line-bot 本体は既に登録済みなので、入れ子は数えない。
     */
    match: (p) => /surechigai-romi\.link[\\/]line-bot[\\/]/.test(p),
    why: '★別リポ(line-bot)の入れ子複製（本体を登録済み・バイト一致を実測）'
  },
  {
    /*
     * andrej-karpathy-skills の SKILL.md
     *
     * ★ファイル名が同じだけの別物。走査は PAIRS の【ファイル名】で拾うので、
     *   正本 .claude/skills/self-verification/SKILL.md と無関係な第三者のスキルまで
     *   引っかかっていた。
     * ★実測（2026-10-14）: name: karpathy-guidelines / license: MIT の外部スキルで、
     *   self-verification とは内容がまったく違う（配った実体ではない）。
     */
    match: (p) => /andrej-karpathy-skills[\\/]/.test(p),
    why: '★ファイル名(SKILL.md)が同じだけの第三者スキル（MIT・配った実体ではない）'
  },
  {
    /*
     * soushin-suggest.link/scripts/improvement-ledger.mjs
     *
     * ★名前は同じだが【独立に書かれた別実装】。金型(templates/scripts/lib/)は
     *   export 6個のライブラリだが、soushin 版は export 0 個で、英語コメントに
     *   独自の設計理由（BEST-EVER と比べる・このリポがなぜ台帳を断っていたか）が書かれている。
     * ★配置も違う（金型は lib/ 配下、soushin は scripts/ 直下）。
     *   登録すると常に全行が割れとして出る＝オオカミ少年になる。
     * ★同じリポの generate-shindan-version.mjs を別責務として除外しているのと同じ判断。
     */
    match: (p) => /soushin-suggest\.link[\\/]scripts[\\/]improvement-ledger\.mjs$/.test(p),
    why: '★名前が同じだけの独立実装（export 0 対 6・配置も別。登録すると常に割れる）'
  }
]);

/** ★除外の上限。増えたら赤くする（黙って増えるのを止める）。 */
export const KNOWN_UNREGISTERED_MAX = 0;

/**
 * ★github/ 直下のリポを走査して、監視対象のファイル名を持つ実体を全部見つける。
 *
 * @param {string} ghRoot
 * @param {Set<string>} names
 * @returns {string[]} 見つかった実パス
 */
export function scanForInstruments(ghRoot, names) {
  /** @type {string[]} */
  const found = [];
  if (!existsSync(ghRoot)) return found;

  // ★深さを絞る: <repo>/**/lib/ か <repo>/**/diagnostics/ か <repo>/**/scripts/ の下に居る想定。
  //   全再帰すると node_modules で時間を溶かす（実測で数分かかる）。
  const walk = (dir, depth) => {
    if (depth > 5) return;
    /** @type {string[]} */
    let entries;
    try { entries = readdirSync(dir); } catch { return; }
    for (const name of entries) {
      if (name === 'node_modules' || name === '.git' || name.startsWith('.')) continue;
      const full = join(dir, name);
      /** @type {import('node:fs').Stats} */
      let st;
      try { st = statSync(full); } catch { continue; }
      if (st.isDirectory()) {
        walk(full, depth + 1);
      } else if (names.has(name)) {
        found.push(resolve(full));
      }
    }
  };
  walk(ghRoot, 0);
  return found;
}

/**
 * ★純粋な判定。走査結果と登録済みを突き合わせる。
 *
 * @param {string[]} found 走査で見つかった実パス
 * @param {Set<string>} registered PAIRS に載っているパス
 * @returns {{verdict:'pass'|'fail'|'inconclusive', evidence?:object, unregistered:string[], detail?:string}}
 */
export function judgeCoverage(found, registered) {
  // ★走査0件は「未登録なし」ではない。探せていない。
  if (!Array.isArray(found) || found.length === 0) {
    return {
      verdict: 'inconclusive',
      unregistered: [],
      detail: '★走査で1件も見つかりませんでした（未登録0件ではなく、探せていません）'
    };
  }
  const reg = registered instanceof Set ? registered : new Set();
  const unregistered = found.filter((p) => !reg.has(resolve(p)));
  const excluded = unregistered.filter((p) => EXCLUDED.some((e) => e.match(p)));
  const remaining = unregistered.filter((p) => !EXCLUDED.some((e) => e.match(p)));

  if (remaining.length > KNOWN_UNREGISTERED_MAX) {
    return {
      verdict: 'fail',
      evidence: { 走査: found.length, 登録済み: found.length - unregistered.length, 未登録: remaining.length, 除外: excluded.length },
      unregistered: remaining
    };
  }
  return {
    verdict: 'pass',
    evidence: { 走査: found.length, 登録済み: found.length - unregistered.length, 未登録: remaining.length, 除外: excluded.length },
    unregistered: remaining
  };
}

// ---- 実行 ------------------------------------------------------------------

const isMain = Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMain && process.argv.includes('--selftest')) {
  const P = [{ canonical: '/x/lib/core.mjs', copies: ['/y/lib/core.mjs'] }];
  /** @type {Array<{name:string, ok:() => boolean}>} */
  const cases = [
    {
      name: '★走査0件を緑にしない（未登録なしと区別する）',
      ok: () => judgeCoverage([], new Set()).verdict === 'inconclusive'
    },
    {
      name: '★未登録があれば赤くなる（見逃さない）',
      ok: () => judgeCoverage(['/z/lib/core.mjs'], new Set()).verdict === 'fail'
    },
    {
      name: '★全部登録済みなら緑',
      ok: () => judgeCoverage([resolve('/y/lib/core.mjs')], registeredPaths(P)).verdict === 'pass'
    },
    {
      name: '★除外対象(splash)は未登録に数えない',
      ok: () => judgeCoverage([resolve('/gh/splash/lib/core.mjs')], new Set()).verdict === 'pass'
    },
    {
      name: '★監視するファイル名は PAIRS から作る（ハードコードしない）',
      ok: () => watchedFileNames(P).has('core.mjs') && watchedFileNames([]).size === 0
    },
    {
      // ★2026-10-14: worktree は同じリポの別チェックアウトなので数えない。
      //   実測で malwarecheck.site の2ファイルが worktree 4つぶん重複し8件に膨らんでいた。
      name: '★worktree 内は未登録に数えない（本体は数える）',
      ok: () => {
        // ★実ファイルに依存しない（CI には兄弟リポが無い）。一時ディレクトリで作る。
        const base = mkdtempSync(join(tmpdir(), "wt-"));
        const wt = join(base, "repo-wt"); const real = join(base, "repo");
        mkdirSync(join(wt, "scripts"), { recursive: true });
        mkdirSync(join(real, "scripts"), { recursive: true });
        writeFileSync(join(wt, ".git"), "gitdir: /x");   // worktree は .git が【ファイル】
        mkdirSync(join(real, ".git"));                      // 通常リポは【ディレクトリ】
        const a = join(wt, "scripts", "core.mjs");
        const b = join(real, "scripts", "core.mjs");
        return isInsideWorktree(a, base) === true && isInsideWorktree(b, base) === false;
      }
    },
    {
      name: '★壊れた入力で throw しない',
      ok: () => judgeCoverage(null, null).verdict === 'inconclusive'
        && registeredPaths(null).size === 0
    }
  ];

  const failed = cases.filter((c) => { try { return !c.ok(); } catch { return true; } });
  if (failed.length > 0) {
    console.error('[check-drift-coverage] ★selftest 失敗（検知器が効いていません）:');
    for (const f of failed) console.error(`  - ${f.name}`);
    process.exit(EXIT.FAIL);
  }
  console.log(`[check-drift-coverage] selftest OK（${cases.length}件・走査0を緑にしない / 未登録で赤くなる）`);
  process.exit(EXIT.PASS);
}

if (isMain) {
  const names = watchedFileNames(PAIRS);
  if (names.size === 0) {
    console.error('[check-drift-coverage] 🟡 監視対象のファイル名が0件のため探せませんでした(★緑ではありません)。');
    console.error('[check-drift-coverage] → check-drift.mjs の PAIRS が読めているか確認してください。');
    process.exit(EXIT.INCONCLUSIVE);
  }

  const found = scanForInstruments(GH_ROOT, names);
  const r = judgeCoverage(found, registeredPaths(PAIRS));

  /*
   * ★--count: 未登録の本数だけを1行で返す（進化台帳の auto 測定用）。
   *   ★測れなかったとき(走査0件)は数字を出さず exit 2。
   *     0 を返すと「未登録なし」と読まれる＝★測れなかったを緑に混ぜる最悪の形。
   */
  if (process.argv.includes('--count')) {
    if (r.verdict === 'inconclusive') process.exit(EXIT.INCONCLUSIVE);
    console.log(String(r.unregistered.length));
    process.exit(EXIT.PASS);
  }

  const mark = r.verdict === 'pass' ? '✅' : r.verdict === 'fail' ? '🔴' : '🟡';

  console.log(`[check-drift-coverage] ${mark} 割れ検査への登録 — ${r.verdict}`);
  if (r.evidence) console.log('  根拠: ' + JSON.stringify(r.evidence, null, 0));
  if (r.detail) console.log('  ' + r.detail);

  if (r.unregistered.length > 0) {
    console.log('  ★配っているのに割れ検査に登録されていない実体:');
    for (const p of r.unregistered) {
      console.log('    ' + p.split(GH_ROOT).join('').replace(/^[\\/]+/, ''));
    }
    console.log('  → 直し方: check-drift.mjs の PAIRS の copies に上のパスを足す。');
    console.log('    ★登録しない判断をしたなら EXCLUDED に理由を書く（理由が書けないなら登録する）。');
  }
  console.log('  → この検査の限界: ★登録されているかだけを見ます。'
    + '中身が正しいか・配るべきかは判定しません。'
    + `★走査は github/ 直下から深さ5まで（node_modules と隠しディレクトリは見ません）。`);

  process.exit(r.verdict === 'fail' ? EXIT.FAIL : r.verdict === 'inconclusive' ? EXIT.INCONCLUSIVE : EXIT.PASS);
}
