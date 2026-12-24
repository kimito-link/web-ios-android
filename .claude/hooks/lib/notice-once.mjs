// notice-once.mjs — UserPromptSubmit の知らせを「同じセッションで同じ中身は1回だけ」にする共通部品。
//
// なぜ要るか(2026-12-15 会社PC実測): UserPromptSubmit で足した文は会話に残り、以後の毎ターン読み直される。
//   12/01〜15 の 2,410 ターンで、github 直下の片づけの知らせ(約500字)が 1,014 回・dot の指摘(約3,000字)が 416 回出ていた。
//   1回目で Claude は読んでいるので、同じ文を何度も足すのは週の枠を食うだけ。中身が変わったときだけ出す。
// 使い方: if (firstTime('github-root', input.session_id, text)) 出す。読めない・書けないときは出す（fail-open）。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MAX_KEEP = 200; // 1セッションで覚えておく中身の数（長いセッションでもファイルを膨らませない）

export function sigOf(text) {
  return createHash('sha1').update(String(text)).digest('hex').slice(0, 16);
}

/** このセッションでまだ出していない中身なら true（そして出したと記録する）。 */
export function firstTime(hook, sessionId, content, dir = process.env.NOTICE_ONCE_DIR || join(tmpdir(), 'notice-once')) {
  const sid = String(sessionId || 'unknown').replace(/[^\w.-]/g, '_');
  const f = join(dir, `${hook}-${sid}.txt`);
  const sig = sigOf(content);
  try {
    const seen = existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean) : [];
    if (seen.includes(sig)) return false;
    mkdirSync(dir, { recursive: true });
    writeFileSync(f, [...seen, sig].slice(-MAX_KEEP).join('\n'));
  } catch {}
  return true;
}

/** このセッションで出した記録を忘れる（会話が要約されたあと、同じ知らせをもう一度出せるようにする。2026-12-24）。 */
export function forgetSession(hook, sessionId, dir = process.env.NOTICE_ONCE_DIR || join(tmpdir(), 'notice-once')) {
  const sid = String(sessionId || 'unknown').replace(/[^\w.-]/g, '_');
  try {
    writeFileSync(join(dir, `${hook}-${sid}.txt`), '');
  } catch {}
}
