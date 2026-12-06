// growth-funnel.mjs — 成長の段の台帳(growth-funnel.json)を読む・確かめる・Stripe の商品をサービスへ振り分ける・一番弱い段を選ぶ。
// なぜ要るか: 2026-12-06 りんく「100年後安心できる設計でCVR LTV CPA最大化」。調べたら、売上の成績表(scripts/revenue)は
//   作られたまま一度も動いておらず(収集の鍵が無い・Stripe の商品に約束の metadata.product_id が1件も無い)、
//   検索から来た人・使い始めた人・紹介で来た人はどのサービスでも数えていなかった。
//   ⟹ 「どの段をどこで数えるか」を1か所の台帳に置き、抜けを検査で赤にし、成績表はこの台帳だけを見て振り分ける。
// 決まり: docs/ai-rules/07_GROWTH_METRICS.md §7。ここの関数はすべて I/O なし（入力は引数）。

export const STAGES = ['acquire', 'activate', 'convert', 'retain', 'refer'];
export const STAGE_LABEL = {
  acquire: '来てもらう',
  activate: '使い始める',
  convert: '払う',
  retain: '続ける',
  refer: '勧める',
};
const STATUSES = new Set(['measured', 'unmeasured', 'notApplicable']);

/**
 * 台帳を確かめる。
 * @param {object} registry growth-funnel.json の中身
 * @param {{ appLinkIds?: string[] }} [opts] app-links.json の全サービス id（台帳の漏れを見るため）
 * @returns {{ errors: string[], coverage: Array<{ id: string, measured: number, unmeasured: number, notApplicable: number, unmeasuredStages: string[] }> }}
 */
export function validateGrowthRegistry(registry, opts = {}) {
  const errors = [];
  const services = Array.isArray(registry?.services) ? registry.services : null;
  if (!services) return { errors: ['services が配列ではない'], coverage: [] };
  const sources = new Set(registry.sources ?? []);
  const seenIds = new Set();
  const stripeOwner = new Map(); // 'app:<v>' | 'prod:<id>' -> service id
  const coverage = [];

  for (const s of services) {
    if (!s?.id) { errors.push('id の無いサービスがある'); continue; }
    if (seenIds.has(s.id)) errors.push(`${s.id}: id が重複している`);
    seenIds.add(s.id);

    for (const v of s.stripe?.apps ?? []) claimStripe(stripeOwner, `app:${v}`, s.id, errors);
    for (const v of s.stripe?.productIds ?? []) {
      if (!/^prod_[A-Za-z0-9]+$/.test(v)) errors.push(`${s.id}: Stripe の商品 id の形が違う (${v})`);
      claimStripe(stripeOwner, `prod:${v}`, s.id, errors);
    }

    if (s.outOfFunnel) continue; // 受託など。段は持たない
    const row = { id: s.id, measured: 0, unmeasured: 0, notApplicable: 0, unmeasuredStages: [] };
    for (const stage of STAGES) {
      const st = s.funnel?.[stage];
      if (!st) { errors.push(`${s.id}: 段「${STAGE_LABEL[stage]}(${stage})」が書かれていない（測れないなら status: unmeasured と書く）`); continue; }
      if (!STATUSES.has(st.status)) { errors.push(`${s.id}.${stage}: status が measured / unmeasured / notApplicable のどれでもない (${st.status})`); continue; }
      if (!sources.has(st.source)) errors.push(`${s.id}.${stage}: source が一覧(sources)に無い (${st.source})`);
      if (st.status === 'measured' && (st.source === 'none' || !st.source)) errors.push(`${s.id}.${stage}: measured なのに数える場所(source)が none`);
      if (st.status === 'measured' && st.source === 'stripe' && !(s.stripe?.apps?.length || s.stripe?.productIds?.length)) {
        errors.push(`${s.id}.${stage}: Stripe で数えると書いたのに、どの商品か(stripe.apps / stripe.productIds)が無い`);
      }
      if (st.status === 'measured' && st.source === 'gsc' && !s.gscProperty) errors.push(`${s.id}.${stage}: 検索で数えると書いたのに gscProperty が無い`);
      if (st.status === 'notApplicable' && !st.note && stage !== 'retain') errors.push(`${s.id}.${stage}: notApplicable には理由(note)を書く`);
      row[st.status] += 1;
      if (st.status === 'unmeasured') row.unmeasuredStages.push(stage);
    }
    coverage.push(row);
  }

  for (const id of opts.appLinkIds ?? []) {
    const hit = services.some((s) => s.id === id || s.appLinkId === id);
    if (!hit) errors.push(`app-links.json のサービス ${id} が成長の台帳に無い（新しいアプリを出したら growth-funnel.json にも1件足す）`);
  }
  return { errors, coverage };
}

function claimStripe(owner, key, id, errors) {
  const prev = owner.get(key);
  if (prev && prev !== id) errors.push(`Stripe の ${key} が ${prev} と ${id} の両方に割り当たっている`);
  owner.set(key, id);
}

/**
 * Stripe の商品 1件を、成長の台帳のサービス id へ振り分ける。
 * 順番: ①商品の metadata.product_id（設計 B-1 の約束。あれば最優先）②台帳の productIds ③metadata.app（各サービスが実際に入れている鍵）。
 * @returns {{ id: string|null, by: 'metadata.product_id'|'productIds'|'metadata.app'|null, outOfFunnel: boolean }}
 */
export function resolveStripeProduct(registry, product) {
  const meta = product?.metadata ?? {};
  if (meta.product_id) return { id: meta.product_id, by: 'metadata.product_id', outOfFunnel: false };
  for (const s of registry?.services ?? []) {
    if ((s.stripe?.productIds ?? []).includes(product?.id)) return { id: s.id, by: 'productIds', outOfFunnel: !!s.outOfFunnel };
  }
  if (meta.app) {
    for (const s of registry?.services ?? []) {
      if ((s.stripe?.apps ?? []).includes(meta.app)) return { id: s.id, by: 'metadata.app', outOfFunnel: !!s.outOfFunnel };
    }
  }
  return { id: null, by: null, outOfFunnel: false };
}

/**
 * 1サービスの段ごとの数から、一番弱い段を1つ選ぶ（07 §4 の「回収が早い・すぐ測れる」順に、上の段から見る）。
 * counts: { acquire?: number, activate?: number, convert?: number, retain?: number, refer?: number }（無い段は測れていない）
 * @returns {{ stage: string, reason: string }}
 */
export function weakestStage(service, counts) {
  for (const stage of STAGES) {
    const st = service.funnel?.[stage];
    if (!st || st.status === 'notApplicable') continue;
    if (st.status === 'unmeasured' || counts?.[stage] == null) {
      return { stage, reason: `${STAGE_LABEL[stage]}がまだ測れていない（まず数える口を作る）` };
    }
    if (counts[stage] === 0) return { stage, reason: `${STAGE_LABEL[stage]}が0（ここより先は動きようがない）` };
  }
  return { stage: 'none', reason: '全部の段に数がある（段どうしの割合で次を決める）' };
}
