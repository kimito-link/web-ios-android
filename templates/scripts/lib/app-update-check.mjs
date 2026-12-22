// app-update-check.mjs — アプリ・拡張に「新しい版が出たら更新を案内する」仕組みが入っているかの判定（lint CHECK 41 の中身）。
// 決まりの正本: docs/ai-rules/22_APP_UPDATE_PROMPT.md（2026-12-22 りんく指定）。ファイルを読まない純粋な関数だけ置く（試験しやすく）。

/** 仕組みが入っている印。kit = templates/app-update/ の写し、lib = 公式・定番の部品、custom = 自前（app-release.json を読む）。 */
export const MOBILE_MARKERS = [
  { kind: 'kit', re: /\bdecideUpdatePrompt\b/ },
  { kind: 'lib', re: /@capawesome\/capacitor-app-update/ },
  { kind: 'lib', re: /\bexpo-in-app-updates\b/ },
  { kind: 'lib', re: /\breact-expo-in-app-updater\b/ },
  { kind: 'lib', re: /\bsp-react-native-in-app-updates\b/ },
  { kind: 'lib', re: /com\.google\.android\.play:app-update/ },
  { kind: 'lib', re: /\bAppUpdateManagerFactory\b/ },
  { kind: 'custom', re: /app-release\.json/ },
];
export const EXTENSION_MARKERS = [
  { kind: 'kit', re: /\bwatchExtensionUpdate\b/ },
  { kind: 'lib', re: /runtime\.onUpdateAvailable/ },
];
export const TEST_MARKER = /\bdecideUpdatePrompt\b|update-core|onUpdateAvailable|app-update/;

const placeholder = (v) => typeof v !== 'string' || !v.trim() || /^<.*>$/.test(v.trim());

/** app.config.json と manifest の有無から、案内が要る面を出す。 */
export function targetsOf({ config, extensionManifests = [] }) {
  const s = config?.stores ?? {};
  const t = [];
  if (!placeholder(s.ascAppId)) t.push('ios');
  if (!placeholder(s.playPackageName)) t.push('android');
  if (extensionManifests.length) t.push('extension');
  return t;
}

/** ソース（{path,text} の列）から、一番強い印を返す。kit > lib > custom。 */
export function findMarker(files, markers) {
  let best = null;
  const rank = { kit: 3, lib: 2, custom: 1 };
  for (const f of files) {
    for (const m of markers) {
      if (m.re.test(f.text) && (!best || rank[m.kind] > rank[best.kind])) best = { kind: m.kind, path: f.path };
    }
  }
  return best;
}

/**
 * 判定する。
 * @param {object} p
 * @param {object|null} p.config            app.config.json
 * @param {Array<{path,text}>} p.sources     アプリのソース（テストを除く）
 * @param {Array<{path,text}>} p.tests       テストのファイル
 * @param {string[]} p.extensionManifests    拡張の manifest.json の場所
 * @param {object|null} p.release            app-release.json の中身（無ければ null）
 * @param {string|null} p.releasePath
 * @param {string|null} [p.extensionVersion] 拡張の manifest の version
 */
export function checkAppUpdate({ config, sources, tests, extensionManifests = [], release, releasePath, extensionVersion = null }) {
  const name = '新しい版の更新案内';
  const guideline = '22_APP_UPDATE_PROMPT';
  const targets = targetsOf({ config, extensionManifests });
  if (!targets.length) return { status: 'skip', name, guideline, detail: 'ストアに出すアプリ・拡張が無い' };

  const fails = [];
  const warns = [];
  const found = [];
  const mobile = targets.filter((t) => t !== 'extension');
  if (mobile.length) {
    const m = findMarker(sources, MOBILE_MARKERS);
    if (!m) fails.push(`${mobile.join('・')} に更新の案内が無い（templates/app-update/ を入れる。決まり7: 次に出す版に入れる）`);
    else if (m.kind === 'custom') warns.push(`自前の案内（${m.path}）。決まり2〜6（審査中は出さない・一言・あとで・失敗しても使える）を満たすか、templates/app-update/ に寄せる`);
    if (m) found.push(`${mobile.join('・')}: ${m.kind}（${m.path}）`);
  }
  if (targets.includes('extension')) {
    const m = findMarker(sources, EXTENSION_MARKERS);
    if (!m) fails.push(`拡張（${extensionManifests.join('・')}）に「新しい版の準備ができた」の知らせが無い（templates/app-update/extension-update.mjs）`);
    else found.push(`拡張: ${m.kind}（${m.path}）`);
  }

  // 決まり3: 出す版の「何が良くなったか」の一言。
  const usesNotes = findMarker(sources, [MOBILE_MARKERS[0], EXTENSION_MARKERS[0]]);
  if (usesNotes) {
    if (!release) {
      fails.push('app-release.json が無い（出す版の「何が良くなったか」の一言を notes に書く。ひな型 templates/app-update/app-release.json.example）');
    } else {
      const notes = release.notes && typeof release.notes === 'object' ? release.notes : {};
      const want = [];
      if (mobile.length && !placeholder(config?.stores?.marketingVersion)) want.push([config.stores.marketingVersion, config.stores.playVersionCode]);
      if (targets.includes('extension') && extensionVersion) want.push([extensionVersion]);
      for (const keys of want) {
        const ok = keys.filter((k) => k !== undefined && k !== null).some((k) => typeof notes[String(k)] === 'string' && notes[String(k)].trim());
        if (!ok) fails.push(`${releasePath} の notes に ${keys[0]} の一言が無い（出す前に書く）`);
      }
      const min = release.minSupported && typeof release.minSupported === 'object' ? Object.values(release.minSupported).filter(Boolean) : [];
      if (min.length && !(typeof release.requiredReason === 'string' && release.requiredReason.trim())) {
        warns.push(`${releasePath} に minSupported があるのに requiredReason が空（決まり5: 必須は動かない・安全でないときだけ。理由が無ければ必須にしない）`);
      }
    }
  }

  // 決まり8: 古い版で出る・最新版で出ない、の試験。
  if ((usesNotes || found.length) && !tests.some((f) => TEST_MARKER.test(f.text))) {
    warns.push('「古い版で出る・最新版で出ない」の試験が無い（templates/app-update/update-core.test.mjs を写す）');
  }

  const detail = [...fails, ...warns, ...(fails.length || warns.length ? [] : found)].join(' / ');
  if (fails.length) return { status: 'fail', name, guideline, detail };
  if (warns.length) return { status: 'warn', name, guideline, detail };
  return { status: 'ok', name, guideline, detail };
}
