// github 直下（リポが並ぶ親フォルダ）の決まった形を1か所で持つ部品。
//
// なぜ要るか（2026-12-05・会社PC）: github 直下が 93 項目に散らかった。リポ43 のほかは、AI が作業ごとに
//   直下へ置いた出力（_council-outputs・_affiliate-out・_audio-affiliate・_row-contract-…・*.log・*.zip）、
//   直下に作った worktree（surechigai-wt-funnel-daily・_wt-*）、hook の台帳（.loop）だった。
//   出力先を決めた道具は無く、各セッションが思いついた名前で直下に書いていた（りんく「まとめる」「今後ばらばらにならないように」）。
// 決まり: 直下に置けるのは、リポ（本物の git）と下の ALLOWED だけ。AI の出力は種類ごとに
//   _outputs/<種類>/（残す成果物・記録）・_scratch/（一時）・_archive/（退避）・_worktrees/<リポ>/<作業名>（worktree）へ。
//   git の無い新しいプロジェクトのフォルダを置くときは、ALLOWED に1行足す（足したことが PR に残る）。
// 使う所: .claude/hooks/guard-github-root.mjs（新しく作るのを拒否・残っているものを知らせる）、
//   templates/diagnostics/check-github-root.mjs（いまの直下を数えて赤にする）。

import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, relative, isAbsolute } from 'node:path';

// git でないのに直下にあってよいもの。★増やすときは理由の分類の行に足す。
export const ALLOWED = new Set([
  // AI の出力の置き場（ここ以外に作らない）
  '_outputs', '_scratch', '_archive', '_worktrees',
  // 横断の入口と設計書
  'CLAUDE.md', 'AGENTS.md', 'docs',
  // ツールの設定・キャッシュ（ツールが自分で作る。.git は Claude Code が info/exclude だけ置く偽物）
  '.claude', '.codex', '.agents', '.auth', '.git', '.pnpm-store', '.wrangler',
  // OS・同期ソフトが作るもの
  'desktop.ini', 'Thumbs.db', '.sync',
  // 人が置いたもの
  'start-claude-remote-control.cmd',
  // git の無いプロジェクトのフォルダ（github/CLAUDE.md の対応表にあるもの）
  'Exosome', 'Openclaw', 'Orca', 'gmail-secretary-extension', 'hackllm', 'manus', 'ouenmovie',
  'parterprogram', 'patents', 'patents-knowledge', 'tegiwai-video', 'trip-kit',
]);

/** 本物の git の作業場所か（.git がファイル＝worktree、または .git/HEAD がある）。
 * ★.git/info/exclude だけの偽の .git を repo と数えない（2026-12-05: Claude Code が github 直下に作っていて、
 *   hook の台帳 .loop/ が github 直下に書かれていた）。 */
export function isRealRepo(dir) {
  try {
    const g = join(dir, '.git');
    if (!existsSync(g)) return false;
    return statSync(g).isFile() || existsSync(join(g, 'HEAD'));
  } catch {
    return false;
  }
}

/** cwd から上へたどり、github 直下（CLAUDE.md と web-ios-android/CLAUDE.md の両方がある所）を返す。無ければ null。 */
export function findGithubRoot(startDir) {
  try {
    let dir = resolve(startDir);
    for (;;) {
      if (existsSync(join(dir, 'CLAUDE.md')) && existsSync(join(dir, 'web-ios-android', 'CLAUDE.md'))) return dir;
      const parent = resolve(dir, '..');
      if (parent === dir) return null;
      dir = parent;
    }
  } catch {
    return null;
  }
}

/** 直下の名前 name が置いてよいものか。 */
export function isAllowedTop(root, name) {
  return ALLOWED.has(name) || isRealRepo(join(root, name));
}

/** 直下にある、決まりに合わないもの（名前の一覧）。 */
export function strayEntries(root) {
  let names = [];
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  return names.filter((n) => !isAllowedTop(root, n)).sort();
}

/** 絶対パス p が github 直下のどの名前に入るか。直下の外・直下そのものなら null。 */
export function topNameOf(root, p) {
  const rel = relative(root, p);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
  return rel.split(/[\\/]/)[0] || null;
}

/** Git Bash の /c/Users/... を C:/Users/... に。 */
export function normalizePath(p) {
  const m = /^\/([a-zA-Z])\/(.*)$/.exec(p);
  return m ? `${m[1].toUpperCase()}:/${m[2]}` : p;
}

export const HOW_TO_PLACE =
  'github 直下に置けるのは、リポと決まった置き場だけです（2026-12-05 りんく「まとめる」「今後ばらばらにならないように」）:\n' +
  '  残す成果物・会議の記録・動画や音声の書き出し → github\\_outputs\\<種類>\\<日付-題>\\（例: _outputs\\council\\2026-12-05-xxx）\n' +
  '  一時ファイル・ログ・zip・調査用 → github\\_scratch\\<作業名>\\\n' +
  '  退避コピー → github\\_archive\\   worktree → github\\_worktrees\\<リポ名>\\<作業名>\n' +
  '  git の無い新しいプロジェクトのフォルダなら、web-ios-android/.claude/hooks/lib/github-root-layout.mjs の ALLOWED に1行足す PR を出す。\n' +
  '決まりの正本: web-ios-android/CLAUDE.md「置き場所」';
