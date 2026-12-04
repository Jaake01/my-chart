// 商品圖示：有下載好的 logo（public/logos/，由 scripts/fetch_logos.py 產生）就用它，
// 沒有的（指數、ETF）畫一個圓形文字徽章，字和顏色可以在 symbols.json 用 badge / color 指定。

import logos from './logos.json';

const BASE = import.meta.env.BASE_URL ?? './';
const PALETTE = ['#2962ff', '#e53935', '#43a047', '#fb8c00', '#8e24aa', '#00897b', '#6d4c41', '#3949ab'];

function hashColor(s) {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** 圓形文字徽章（data: URL，Vela 的狀態列和自選清單都能直接用） */
export function badgeUrl(text, color) {
  const t = String(text);
  const size = t.length >= 3 ? 13 : t.length === 2 ? 15 : 18;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><circle cx="18" cy="18" r="18" fill="${esc(color)}"/>` +
    `<text x="18" y="18" dy=".35em" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-weight="700" font-size="${size}" fill="#fff">${esc(t)}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * @param {{symbol:string, ticker:string, badge?:string, color?:string}} s symbols.json 的一筆（加上 ticker）
 * @returns {string} 圖示網址
 */
export function iconUrl(s) {
  if (!s) return undefined;
  const file = logos[s.symbol];
  if (file) return BASE + file;
  const text = s.badge ?? s.ticker.replace(/[^A-Za-z0-9]/g, '').slice(0, 2);
  return badgeUrl(text, s.color ?? hashColor(s.symbol));
}
