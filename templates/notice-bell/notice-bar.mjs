// notice-bar.mjs — 上のバーの右側に「やること」と「お知らせ（ベル）」を置く。Web で描くアプリ（Capacitor・TWA・WebView・Web・拡張の画面）用。
//
// 決まりの正本: docs/ai-rules/23_NOTICE_ENTRY.md。判定は notice-core.mjs（同じフォルダに一緒に写す）。
// 色・線の太さはアプリの今のデザインに合わせる（決まり「ココナラは配置の参考だけ」）: 線は currentColor、
// 赤い印は CSS 変数 --notice-dot、数字の地は --notice-count-bg で各アプリが決める。
//
// 使い方:
//   import { mountNoticeBar } from './notice-bar.mjs';
//   const bar = mountNoticeBar(document.querySelector('[data-header-right]'), {
//     noticeHref: '/notifications',                   // ベル → 1回でお知らせの一覧（決まり3）
//     todo: { applicable: true, href: '/inbox' },     // 対応が要るものが無いアプリは todo を渡さない（決まり4）
//   });
//   bar.update({ unread: 3, todo: 2 });               // 件数が変わったら呼ぶ（読み込み・既読にした後・画面に戻ったとき）

import { MIN_TAP_SIZE, NOTICE_LABEL, TODO_LABEL, bellState, todoState } from './notice-core.mjs';

const SVG_NS = 'http://www.w3.org/2000/svg';
const ICONS = {
  // 線の絵。どのアプリの線の太さにもなじむよう、太さは CSS 変数で変えられる
  bell: ['M6 9a6 6 0 0 1 12 0c0 5 2 6.5 2 6.5H4S6 14 6 9', 'M10 19a2 2 0 0 0 4 0'],
  todo: ['M9 6h11', 'M9 12h11', 'M9 18h11', 'M4 6l1 1 2-2', 'M4 12l1 1 2-2', 'M4 18l1 1 2-2'],
};

function icon(doc, name) {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '24');
  svg.setAttribute('height', '24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.style.strokeWidth = 'var(--notice-stroke, 1.8)';
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  for (const d of ICONS[name]) {
    const p = doc.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

function button(doc, { kind, href, onOpen, title }) {
  const el = doc.createElement(href ? 'a' : 'button');
  if (href) el.setAttribute('href', href);
  else el.setAttribute('type', 'button');
  el.dataset.noticeEntry = kind; // 検査（check-notice-entry）と自動の確かめが探す印
  el.setAttribute('title', title);
  el.style.cssText = [
    'position:relative', 'display:inline-flex', 'align-items:center', 'justify-content:center',
    `min-width:${MIN_TAP_SIZE}px`, `min-height:${MIN_TAP_SIZE}px`, 'padding:0', 'border:0', 'background:none',
    'color:inherit', 'text-decoration:none', 'cursor:pointer', 'border-radius:50%',
  ].join(';');
  if (onOpen) el.addEventListener('click', (e) => { if (!href) e.preventDefault(); onOpen(e); });
  el.appendChild(icon(doc, kind === 'bell' ? 'bell' : 'todo'));
  return el;
}

/**
 * 右側に2つ（やること・ベル）を置き、件数を描き直す関数を返す。
 * @param {Element} host  上のバーの右側の入れ物。ほかのボタン（アカウント・メニュー）より前に入れる
 * @param {object} opts
 * @param {string} [opts.noticeHref]          お知らせの一覧の URL
 * @param {(e: Event) => void} [opts.onOpenNotices] SPA で画面を切り替えるとき
 * @param {{applicable: boolean, href?: string, onOpen?: Function}} [opts.todo]
 */
export function mountNoticeBar(host, { noticeHref, onOpenNotices, todo } = {}) {
  const doc = host.ownerDocument;
  const wrap = doc.createElement('div');
  wrap.dataset.noticeBar = '';
  wrap.style.cssText = 'display:inline-flex;align-items:center;gap:4px';

  let todoEl = null;
  let todoCount = null;
  if (todo?.applicable) {
    todoEl = button(doc, { kind: 'todo', href: todo.href, onOpen: todo.onOpen, title: TODO_LABEL });
    todoCount = doc.createElement('span');
    todoCount.setAttribute('aria-hidden', 'true');
    todoCount.style.cssText = 'position:absolute;top:4px;right:2px;min-width:18px;height:18px;padding:0 5px;box-sizing:border-box;border-radius:9px;background:var(--notice-count-bg,#d93025);color:var(--notice-count-fg,#fff);font:600 11px/18px system-ui,sans-serif;text-align:center';
    todoEl.appendChild(todoCount);
    wrap.appendChild(todoEl);
  }

  const bell = button(doc, { kind: 'bell', href: noticeHref, onOpen: onOpenNotices, title: NOTICE_LABEL });
  const dot = doc.createElement('span');
  dot.setAttribute('aria-hidden', 'true');
  dot.dataset.noticeDot = '';
  dot.style.cssText = 'position:absolute;top:11px;right:12px;width:9px;height:9px;border-radius:50%;background:var(--notice-dot,#d93025);box-shadow:0 0 0 2px var(--notice-dot-ring,#fff)';
  bell.appendChild(dot);
  wrap.appendChild(bell);

  host.insertBefore(wrap, host.firstChild);

  const update = ({ unread = 0, todo: remaining = 0 } = {}) => {
    const b = bellState({ unread });
    bell.setAttribute('aria-label', b.label);
    dot.hidden = !b.showDot;
    if (todoEl) {
      const t = todoState({ applicable: true, remaining });
      todoEl.setAttribute('aria-label', t.label);
      todoCount.textContent = t.text;
      todoCount.hidden = !t.showCount;
    }
  };
  update({});
  return { element: wrap, update };
}
