/**
 * script-registry-core.mjs — 定型作業を「既存スクリプト」に照合する純関数。
 *
 * 既定の判定は表の照合だけ。LLM は呼ばない。
 * 使い方の正本: _docs/SCRIPT-REGISTRY-LOOP.md
 */
const NAME_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const REL_PATH_RE = /^(?!\.)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;

export const LOOKUP = Object.freeze({
  MATCH: 'match',
  AMBIGUOUS: 'ambiguous',
  NO_MATCH: 'no_match'
});

export function normalize(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, ' ')
    .replace(/[“”"「」『』（）()［］\[\]【】.,，。、!！?？:：;；]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 英数字の語と、ハイフン付き name をばらした語。日本語は単語分割しない（別名の部分一致で見る）。 */
export function tokens(text) {
  const n = normalize(text).replace(/[_/]/g, ' ').replace(/-/g, ' ');
  return n.split(' ').map((t) => t.trim()).filter((t) => t.length >= 2 && /[a-z0-9]/.test(t));
}

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

/**
 * @param {unknown} raw
 * @returns {{ ok: true, registry: { version: number, scripts: object[] } } | { ok: false, errors: string[] }}
 */
export function parseRegistry(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['registry は { version, scripts } のオブジェクトである必要があります'] };
  }
  if (!Number.isInteger(raw.version) || raw.version < 1) {
    errors.push('version は 1 以上の整数である必要があります');
  }
  if (!Array.isArray(raw.scripts)) {
    errors.push('scripts は配列である必要があります');
    return { ok: false, errors };
  }
  const names = new Map();
  raw.scripts.forEach((entry, i) => {
    const at = `scripts[${i}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`${at} はオブジェクトである必要があります`);
      return;
    }
    if (typeof entry.name !== 'string' || !NAME_RE.test(entry.name)) {
      errors.push(`${at}.name は kebab-case（例: verify-internal-links）である必要があります`);
    } else if (names.has(entry.name)) {
      errors.push(`${at}.name "${entry.name}" が ${names.get(entry.name)} と重複しています`);
    } else {
      names.set(entry.name, at);
    }
    if (typeof entry.path !== 'string' || !REL_PATH_RE.test(entry.path)) {
      errors.push(`${at}.path はリポ根からの相対パス（.. や絶対パスは不可）である必要があります`);
    }
    if (typeof entry.command !== 'string' || !entry.command.trim()) {
      errors.push(`${at}.command は空でない文字列である必要があります`);
    }
    if (typeof entry.description !== 'string' || !entry.description.trim()) {
      errors.push(`${at}.description は空でない文字列である必要があります`);
    }
    if (typeof entry.tests !== 'string' || !entry.tests.trim()) {
      errors.push(`${at}.tests がありません。レジストリに足すときはテスト（または --selftest）を一緒に書いてください`);
    }
    if (entry.inputs != null && !Array.isArray(entry.inputs)) {
      errors.push(`${at}.inputs は文字列の配列にするか、省略してください`);
    } else if (Array.isArray(entry.inputs) && entry.inputs.some((x) => typeof x !== 'string')) {
      errors.push(`${at}.inputs の要素は文字列である必要があります`);
    }
    if (entry.aliases != null && !Array.isArray(entry.aliases)) {
      errors.push(`${at}.aliases は文字列の配列にするか、省略してください`);
    } else if (Array.isArray(entry.aliases) && entry.aliases.some((x) => typeof x !== 'string' || !x.trim())) {
      errors.push(`${at}.aliases の要素は空でない文字列である必要があります`);
    }
    if (entry.requiresApproval != null && typeof entry.requiresApproval !== 'boolean') {
      errors.push(`${at}.requiresApproval は boolean にするか、省略してください`);
    }
  });
  if (errors.length) return { ok: false, errors };
  return { ok: true, registry: { version: raw.version, scripts: raw.scripts } };
}

/**
 * 登録行が指すファイルが実在するか。exists はテスト用に差し替え可能。
 * @param {{ scripts: Array<{ name: string, path: string }> }} registry
 * @param {(path: string) => boolean} exists
 */
export function validatePaths(registry, exists) {
  const missing = [];
  for (const entry of registry.scripts || []) {
    if (typeof exists !== 'function') {
      return { ok: false, missing: ['exists 関数がありません'] };
    }
    if (!exists(entry.path)) missing.push(`${entry.name}: ${entry.path}`);
  }
  return { ok: missing.length === 0, missing };
}

function aliasHit(alias, taskNorm) {
  const a = normalize(alias);
  if (a.length < 2) return false;
  return taskNorm === a || taskNorm.includes(a) || (a.length >= 8 && a.includes(taskNorm) && taskNorm.length >= 8);
}

/**
 * 1件の点数。70以上を「強い一致」、50以上を「弱い一致」とする。
 * @param {object} entry
 * @param {string} task
 */
export function scoreEntry(entry, task) {
  const t = normalize(task);
  if (!t) return 0;
  const name = normalize(entry.name);
  const nameSpaced = name.replace(/-/g, ' ');
  const aliases = asArray(entry.aliases);

  if (t === name || t === nameSpaced || aliases.some((a) => normalize(a) === t)) return 100;
  if (aliases.some((a) => aliasHit(a, t))) return 80;
  if (name.length >= 4 && (t.includes(name) || t.includes(nameSpaced))) return 80;

  const nameTokens = tokens(entry.name);
  const taskTok = new Set(tokens(task));
  const hit = nameTokens.filter((x) => taskTok.has(x) || t.includes(x));
  if (nameTokens.length >= 2 && hit.length === nameTokens.length) return 70;
  // 3語以上で1語だけ欠け（例: generate-hub-dashboard に対する "generate the dashboard"）
  if (nameTokens.length >= 3 && hit.length >= nameTokens.length - 1) return 50;
  return 0;
}

/**
 * @param {{ scripts: object[] }} registry
 * @param {string} task
 * @returns {{ status: string, matches: object[], scores: number[], reason: string }}
 */
export function lookup(registry, task) {
  const t = normalize(task);
  if (!t) {
    return { status: LOOKUP.NO_MATCH, matches: [], scores: [], reason: '作業の一文が空です' };
  }
  const scored = (registry.scripts || [])
    .map((entry) => ({ entry, score: scoreEntry(entry, task) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name));

  const strong = scored.filter((x) => x.score >= 70);
  const weak = scored.filter((x) => x.score >= 50);

  if (strong.length === 1) {
    return {
      status: LOOKUP.MATCH,
      matches: [strong[0].entry],
      scores: [strong[0].score],
      reason: `「${strong[0].entry.name}」が既存のスクリプトです`
    };
  }
  if (strong.length > 1) {
    return {
      status: LOOKUP.AMBIGUOUS,
      matches: strong.map((x) => x.entry),
      scores: strong.map((x) => x.score),
      reason: '複数のスクリプトが候補です。名前か別名を指定するか、一覧から選んでください'
    };
  }
  if (weak.length === 1) {
    return {
      status: LOOKUP.MATCH,
      matches: [weak[0].entry],
      scores: [weak[0].score],
      reason: `「${weak[0].entry.name}」が近い既存のスクリプトです（弱い一致）`
    };
  }
  if (weak.length > 1) {
    return {
      status: LOOKUP.AMBIGUOUS,
      matches: weak.map((x) => x.entry),
      scores: weak.map((x) => x.score),
      reason: '近いスクリプトが複数あります。名前か別名を指定してください'
    };
  }
  return {
    status: LOOKUP.NO_MATCH,
    matches: [],
    scores: [],
    reason: 'レジストリに該当するスクリプトはありません。高価なモデルはまだ呼ばず、新しいスクリプトとテストを書いて registry.json に足してください'
  };
}

export function lookupByName(registry, name) {
  const n = normalize(name).replace(/\s+/g, '-');
  const hits = (registry.scripts || []).filter((e) => normalize(e.name) === n);
  if (hits.length === 1) {
    return { status: LOOKUP.MATCH, matches: hits, scores: [100], reason: `name=${hits[0].name}` };
  }
  if (hits.length > 1) {
    return { status: LOOKUP.AMBIGUOUS, matches: hits, scores: hits.map(() => 100), reason: 'name が重複しています' };
  }
  return { status: LOOKUP.NO_MATCH, matches: [], scores: [], reason: `name "${name}" はレジストリにありません` };
}

export function parseRegistryText(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, errors: [`JSON を読めません: ${e.message}`] };
  }
  return parseRegistry(raw);
}
