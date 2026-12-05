// 役割: EU の改正製造物責任指令(Directive (EU) 2024/2853、以下 PLD)に備えて、アプリ・サービスがそろえておくものを点検する純関数。
//   使うのは check-eu-pld.mjs(全サービスの巡回)と lint-pre-submission の CHECK 40(アプリのリポ)。
// なぜ要るか: 2026-12-09 以降に EU で出す(更新を含む)ソフトウェアは、過失がなくても欠陥で生じた損害に責任を負う(無過失責任)。
//   - ソフトウェアは「製品」。配り方(端末に入れる・クラウド・SaaS)を問わない(第4条(1)、前文13)
//   - 仕事に使っていないデータの消失・破損も損害(第6条(1)(c))。ただし無料で取り戻せる(バックアップ・再ダウンロード)なら実損になりにくい(前文20)
//   - 自分で更新を出せる間は「管理下」で、安全を保つための更新を出さなかった欠陥は免責されない(第4条(5)・第11条(2)(c))
//   - 利用規約の免責では、被害者に対して責任を狭められない(第15条)
//   ルール本文: docs/ai-rules/19_EU_PRODUCT_LIABILITY.md。りんくの指示(2026-12-05、X の投稿を受けて)。
// fs・ネットに触らない。読み込みと出力は呼び出し側がする。

export const PLD_CELEX_URL = 'https://eur-lex.europa.eu/eli/dir/2024/2853/oj';
/** この日より後に EU で市場に出した製品に新しい指令が当たる(第2条1項)。 */
export const PLD_APPLIES_AFTER = '2026-12-09';
/** サイバーレジリエンス法(Regulation (EU) 2024/2847)。第14条(悪用中の脆弱性などの報告)は 2026-09-11、全体は 2027-12-11 から(第71条2項)。 */
export const CRA_REPORTING_FROM = '2026-09-11';
export const CRA_FULL_FROM = '2027-12-11';
export const EU_PLD_RECORD = 'templates/scripts/lib/eu-pld.json';

const USER_DATA = Object.freeze(['none', 'device', 'server', 'both']);
const INJURY = Object.freeze(['none', 'possible']);
const isBlank = (v) => v == null || String(v).trim() === '' || /^<.*>$/.test(String(v).trim());

// 「一切」「いかなる」などで責任を丸ごと外す文。日本語と英語。
const FULL_EXCLUSION = [
  /(一切|いかなる|全ての|すべての|何ら|何らの|一切の)[^。\n]{0,60}?(責任|賠償)[^。\n]{0,30}?(負いません|負わない|負いかねます|負わないもの|いたしません|しません)/,
  /\b(in no event|under no circumstances)\b[^.\n]{0,120}\bliab/i,
  /\bshall not be (held )?liable for any\b/i,
];
// 法律で外せない責任を残す言い方(故意・重過失、法令・強行法規・消費者契約法、applicable law など)。
const CARVE_OUT = /故意|重過失|重大な過失|法令|強行法規|強行規定|消費者契約法|適用される法|適用法|to the extent (permitted|allowed) by|applicable law|mandatory (law|statutory)|gross negligence|wil(l)?ful/i;
// 免責の条があるか(全体に「法令で外せない責任は残る」が無いときの warn 用)。
const ANY_EXCLUSION = /責任を負いません|責任を負わない|免責|not be liable|disclaim/i;

/**
 * 利用規約の本文(画面に出る文字)から、PLD 第15条・消費者契約法8条で効かない「丸ごと免責」を探す。
 * 同じ文の中に法律で外せない責任を残す言い方があれば問題にしない。
 * @param {string} text
 * @returns {{ problems: string[], warnings: string[] }}
 */
export function termsLiabilityProblems(text) {
  const body = String(text ?? '');
  const sentences = body.split(/(?<=[。.!?！？])\s*|\n+/).map((s) => s.trim()).filter(Boolean);
  const problems = [];
  for (const s of sentences) {
    if (FULL_EXCLUSION.some((re) => re.test(s)) && !CARVE_OUT.test(s)) {
      problems.push(`丸ごと免責の文: 「${s.length > 80 ? `${s.slice(0, 80)}…` : s}」→「法令上排除できない責任(故意・重過失を含む)を除き」を足す`);
    }
  }
  const warnings = [];
  if (!problems.length && ANY_EXCLUSION.test(body) && !CARVE_OUT.test(body)) {
    warnings.push('免責の条はあるが「法令で外せない責任は残る」旨がどこにも無い(EU 第15条・消費者契約法8条で効かない形になりやすい)');
  }
  return { problems, warnings };
}

/**
 * 本番で読む利用規約の一覧を作る。app-links.json の services と play-trader.json の otherPlayApps から、
 * termsUrl ごとに1行(同じ URL を複数のアプリが使うときは名前をまとめる)。アプリごとの合否を出すため、名前と直す場所(repo)も持たせる。
 * @param {{ appLinks?: object|null, playTrader?: object|null }} p
 * @returns {{ url: string, names: string[], repo: string|null }[]}
 */
export function termsTargets({ appLinks, playTrader }) {
  const rows = [
    ...(appLinks?.services ?? []).map((s) => ({ url: s.termsUrl, name: s.name ?? s.id, repo: s.repo ?? null })),
    ...(playTrader?.otherPlayApps ?? []).map((s) => ({ url: s.termsUrl, name: s.name ?? s.playPackageName, repo: s.repo ?? null })),
  ];
  const byUrl = new Map();
  for (const r of rows) {
    if (!r.url) continue;
    const t = byUrl.get(r.url) ?? { url: r.url, names: [], repo: null };
    if (r.name && !t.names.includes(r.name)) t.names.push(r.name);
    t.repo ??= r.repo;
    byUrl.set(r.url, t);
  }
  return [...byUrl.values()];
}

/**
 * アプリのリポ向け(lint CHECK 40)。
 * @param {{ config: object|null, hasDependencyUpdates: boolean }} p
 *   hasDependencyUpdates: .github/dependabot.yml か renovate の設定がリポにあるか(呼び出し側が fs で見る)
 * @returns {{ status: 'ok'|'warn'|'fail'|'skip', name: string, guideline: string, detail: string }}
 */
export function checkEuPldApp({ config, hasDependencyUpdates }) {
  const base = { name: 'eu-product-liability', guideline: 'EU Directive 2024/2853 (PLD)' };
  if (!config) return { ...base, status: 'skip', detail: 'app.config.json が無い' };
  const pl = config.productLiability;
  if (pl?.distributesInEu === false) return { ...base, status: 'skip', detail: 'EU に配信しないと記録済み(productLiability.distributesInEu: false)' };

  const fails = [];
  const warns = [];
  if (!hasDependencyUpdates) {
    fails.push('依存の自動更新(.github/dependabot.yml か renovate)が無い。安全のための更新を出さなかった欠陥は免責されない(第11条(2)(c))');
  }
  if (!pl) {
    warns.push('productLiability(利用者データの置き場所・取り戻し方・けがの恐れ)が未記入。docs/ai-rules/19_EU_PRODUCT_LIABILITY.md §3 を見て埋める');
  } else {
    if (!USER_DATA.includes(pl.userData)) fails.push(`productLiability.userData は ${USER_DATA.join(' / ')} のどれか(いま: ${pl.userData ?? 'なし'})`);
    else if (pl.userData !== 'none' && isBlank(pl.recovery)) {
      fails.push('利用者のデータを持つのに productLiability.recovery(無料で取り戻す方法: サーバーのバックアップ・書き出し・端末のバックアップ対象など)が空。データ消失も損害(第6条(1)(c)・前文20)');
    }
    if (!INJURY.includes(pl.injuryRisk)) fails.push(`productLiability.injuryRisk は ${INJURY.join(' / ')} のどちらか(いま: ${pl.injuryRisk ?? 'なし'})`);
    else if (pl.injuryRisk === 'possible' && isBlank(pl.safetyNotice)) {
      fails.push('けがの恐れがある(登山・移動・健康など)のに productLiability.safetyNotice(アプリ内の注意表示の場所)が空。表示・使い方の説明も欠陥の判断材料(第7条(2)(a))');
    }
  }
  const id = config.identity?.appNameJa ?? config.identity?.name ?? config.stores?.playPackageName ?? 'このアプリ';
  if (fails.length) return { ...base, status: 'fail', detail: `${id}: ${fails.join(' ／ ')}` };
  if (warns.length) return { ...base, status: 'warn', detail: `${id}: ${warns.join(' ／ ')}` };
  return { ...base, status: 'ok', detail: `${id}: 依存の自動更新あり・データ ${pl.userData}・けがの恐れ ${pl.injuryRisk}` };
}

/**
 * このキット向け。決定の記録(eu-pld.json)がそろっているか。
 * @param {{ record: object|null }} p
 * @returns {{ status: 'ok'|'warn'|'fail', detail: string }}
 */
export function checkEuPldRecord({ record }) {
  if (!record) return { status: 'fail', detail: `${EU_PLD_RECORD} が無い` };
  const fails = [];
  const warns = [];
  if (!['keep', 'exclude'].includes(record.euDistribution)) fails.push('euDistribution は keep / exclude のどちらか');
  if (isBlank(record.decidedAt)) fails.push('decidedAt が無い');
  if (!['covered', 'not-covered', 'undecided'].includes(record.insurance?.status)) fails.push('insurance.status は covered / not-covered / undecided のどれか');
  else if (record.insurance.status === 'undecided') warns.push('賠償保険の扱いが未決(お金がかかるのでりんくの判断待ち)');
  if (fails.length) return { status: 'fail', detail: fails.join(' ／ ') };
  if (warns.length) return { status: 'warn', detail: `EU 配信 ${record.euDistribution}: ${warns.join(' ／ ')}` };
  return { status: 'ok', detail: `EU 配信 ${record.euDistribution}・保険 ${record.insurance.status}` };
}
