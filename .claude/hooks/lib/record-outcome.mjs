// @ts-check
/**
 * record-outcome.mjs — hook の結末(deny・注意の warn 等)を結末台帳へ1行追記する I/O 薄皮。
 *   判定は outcome-ledger-core.mjs(純関数)。ここはファイルの読み書きだけ。
 *
 * ★最重要の約束: この関数は絶対に例外を投げない・hook の判定を変えない(観測であって強制ではない)。
 *   記録に失敗しても hook は自分の permissionDecision をそのまま出す(fail-open)。安全足場(hook 本体)の
 *   邪魔を記録機能が決してしないため、全体を try/catch で握りつぶす。設計: council §7 / surechigai「退行して続行」。
 *
 * 台帳の場所: <repoRoot>/.loop/hook-outcomes.jsonl(`.loop/` は .gitignore 済み＝実データは commit しない)。
 *   ★`_loop/` にしない(2026-10-27 実害): Chrome は拡張フォルダ直下に「_」始まりの名前があると
 *   拡張を読み込まない("Filenames starting with _ are reserved")。この hook は拡張のリポでも動くので、
 *   deny 1回で利用者の Chrome から拡張が消えた。「.」始まりは Chrome が受け付ける(実測)。
 * 止めたいとき: 環境変数 HOOK_OUTCOME_LEDGER_OFF=1。
 */

import { appendFileSync, existsSync, mkdirSync, openSync, readSync, fstatSync, closeSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { appendIfNew, makeRecord, parseLedger } from './outcome-ledger-core.mjs';
import { normalizeWindowsPath } from './transcript-reads.mjs';

// ★100年設計(hot path を無限肥大させない): 台帳は追記専用で永続に伸びるが、冪等判定は
//   「同じ session_id の同じ tool_use_id を二度数えない」だけで、重複は常に時間的に隣接する
//   (同じ呼び出しが遠く離れた過去に再出現することはない)。よって全文を読まず、末尾の一定バイト
//   だけを走査すれば十分かつ正しい。全文読み(readFileSync)のままだと、deny が増えるほど毎回の
//   ブロッキング判定が重くなる＝安全足場に静かな遅延 decay が溜まる。追記(書き込み)は壊れにくい
//   追記専用のまま保ち、読み側だけを定数コストに固定する。履歴の刈り取りが要るなら別途の明示操作で行う
//   (hot path では file を書き換えない=部分書き込みで台帳を壊さない)。
export const DEDUP_TAIL_BYTES = 64 * 1024;

/** ファイルの末尾 maxBytes だけを読み、完全な行だけを返す(先頭の欠けた行は捨てる)。巨大でも定数コスト。 */
export function readLedgerTailText(path, maxBytes = DEDUP_TAIL_BYTES) {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const start = size > maxBytes ? size - maxBytes : 0;
    const len = size - start;
    if (len <= 0) return '';
    const buf = Buffer.allocUnsafe(len);
    readSync(fd, buf, 0, len, start);
    let text = buf.toString('utf8');
    if (start > 0) {
      // 途中から読んだので先頭行は欠けている可能性がある。最初の改行までを捨てる。
      const nl = text.indexOf('\n');
      text = nl >= 0 ? text.slice(nl + 1) : '';
    }
    return text;
  } finally {
    closeSync(fd);
  }
}

/** cwd から祖先の .git を探してリポジトリ直下を返す(無ければ null)。transcript-reads と同じ考え方だが依存を増やさない。
 * ★本物の git だけを数える（.git がファイル＝worktree、または .git/HEAD がある）。2026-12-05: github 直下に
 *   Claude Code が info/exclude だけの偽の .git を置いていて、github 直下で開いたセッションの台帳 .loop/ が
 *   github 直下に書かれ、直下を散らかしていた（guard-github-root.mjs と同じ判定・lib/github-root-layout.mjs の isRealRepo）。 */
function findRepoRoot(/** @type {string} */ startDir) {
  try {
    let dir = resolve(startDir);
    for (;;) {
      const g = join(dir, '.git');
      if (existsSync(g) && (statSync(g).isFile() || existsSync(join(g, 'HEAD')))) return dir;
      const parent = resolve(dir, '..');
      if (parent === dir) return null;
      dir = parent;
    }
  } catch {
    return null;
  }
}

/**
 * `.loop/` の中に「*」だけの .gitignore を置き、フォルダごと git から見えなくする。
 * ★2026-12-02 実害: この hook は全リポで動くが `.loop/` を .gitignore しているのは web-ios-android だけだった。
 *   ほかのリポの作業用コピーは deny が1回出ると「書きかけあり」になり、ディスクの自動掃除が消せずに
 *   溜まり続けた(会社PCで約100件・33GB)。各リポの .gitignore に頼らず、台帳のフォルダ自身が自分を隠す。
 */
export function ensureSelfIgnored(/** @type {string} */ dir) {
  try {
    const p = join(dir, '.gitignore');
    if (!existsSync(p)) writeFileSync(p, '*\n', 'utf8');
  } catch {
    // 観測の付属品。失敗しても記録と hook の判定は止めない。
  }
}

/**
 * hook の結末を台帳へ(冪等・fail-open)。戻り値は観測用で、呼び出し側は無視してよい。
 * @param {Record<string, any>} input hook の stdin JSON(session_id / tool_use_id / cwd を使う)
 * @param {{ hook: string, reasonCategory: string, decision?: string }} meta
 * @returns {{ recorded: boolean, reason: string }}
 */
/** 共有フォルダ（既定 /mnt/project-files。HOOK_OUTCOME_SHARED_DIR で変える・空で止める）があれば .agent/hook-outcomes.jsonl に追記。 */
export function appendShared(record, { dedupe = false } = {}) {
  try {
    const dir = process.env.HOOK_OUTCOME_SHARED_DIR ?? '/mnt/project-files';
    if (!dir || process.env.VITEST || !existsSync(dir)) return false; // テストの記録で本物の台帳を汚さない
    const p = join(dir, '.agent', 'hook-outcomes.jsonl');
    // リポの台帳が無いとき（リポの外のセッション）は、共有の台帳の末尾で重複を見る（2026-12-30 別AIレビュー）
    if (dedupe && existsSync(p) && !appendIfNew(parseLedger(readLedgerTailText(p)), record).added) return false;
    mkdirSync(dirname(p), { recursive: true });
    appendFileSync(p, JSON.stringify(record) + '\n', 'utf8'); // 台帳の形（KEYS）を変えない＝report-hook-outcomes でそのまま数えられる
    return true;
  } catch {
    return false;
  }
}

export function recordOutcome(input, meta) {
  try {
    if (process.env.HOOK_OUTCOME_LEDGER_OFF === '1') return { recorded: false, reason: 'disabled' };
    if (!input || typeof input !== 'object') return { recorded: false, reason: 'no-input' };
    const sessionId = typeof input.session_id === 'string' ? input.session_id : '';
    const toolUseId = typeof input.tool_use_id === 'string' ? input.tool_use_id : '';
    const cwd = typeof input.cwd === 'string' ? normalizeWindowsPath(input.cwd) : process.cwd(); // Git Bash の /c/... も（2026-12-30 別AIレビュー）
    if (!sessionId || !toolUseId) return { recorded: false, reason: 'missing-ids' };

    const repoRoot = findRepoRoot(cwd);

    const made = makeRecord({
      hook: meta.hook,
      decision: meta.decision || 'deny',
      sessionId,
      toolUseId,
      reasonCategory: meta.reasonCategory,
    });
    if (!made.ok || !made.record) return { recorded: false, reason: 'invalid-record' };
    // クラウドのスレッドは作業のリポが使い捨てなので、プロジェクトの共有フォルダにも残す（2026-12-29: クラウドで hook が効いたか測れなかった）。
    // リポの台帳で重複と分かったものは共有にも書かない（下の appendIfNew の後で書く）。リポが無いときだけここで書く。
    if (!repoRoot) {
      appendShared(made.record, { dedupe: true });
      return { recorded: false, reason: 'no-repo' };
    }

    const ledgerPath = join(repoRoot, '.loop', 'hook-outcomes.jsonl');
    let existing = [];
    try {
      // 冪等判定は末尾の一定バイトだけで足りる(重複は時間的に隣接・上のコメント参照)。全文は読まない。
      if (existsSync(ledgerPath)) existing = parseLedger(readLedgerTailText(ledgerPath));
    } catch {
      existing = [];
    }
    const decision = appendIfNew(existing, made.record);
    if (!decision.added) return { recorded: false, reason: decision.reason };

    mkdirSync(dirname(ledgerPath), { recursive: true });
    ensureSelfIgnored(dirname(ledgerPath));
    appendFileSync(ledgerPath, JSON.stringify(made.record) + '\n', 'utf8');
    appendShared(made.record);
    return { recorded: true, reason: 'ok' };
  } catch {
    // 記録は観測。失敗しても hook の判定は止めない。
    return { recorded: false, reason: 'error' };
  }
}
