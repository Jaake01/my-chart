// 美股延長時段（盤前／盤後／夜盤，2026/12/6 起 23 小時交易）的「暫時 K 棒」。
//
// - 報價來自 Cloudflare Worker 回傳的 ext：{ price, time, session }（worker/stock-live.js）
// - 日 K 圖上，在最後一根正式 K 棒後面一格畫一根半透明、虛框的 K 棒：
//   開＝最近一次正規收盤，高／低＝收盤後到現在看到的最高／最低，收＝最新報價。
//   K 棒旁邊不加文字；時段和報價時間寫在左上角圖例那一行的漲跌後面。
// - 只是顯示用：不寫進日 K 快取、不存檔；正規時段一開盤，Worker 不再給 ext，這根就消失、換成正式 K 棒。
// - 高低要跨重新整理保留，記在 localStorage（同一根正式 K 棒之後才算，換了就重來）。

import { UP, DOWN } from './colors.js';
import { registerRendererLayer } from '@luxalgo/vela/plugin';

const LAYER = 'my.extcandle';
export const SESSION_LABEL = { pre: '盤前', post: '盤後', overnight: '夜盤' };
const KEY = (sym) => `my-chart.ext.${sym}`;

const quotes = new Map(); // 資料代號 → { baseT, o, h, l, c, time, session }
let repaint = () => {};
let refreshLegend = () => {};

/** Worker 每次回傳時呼叫。ext 沒有（正規時段、台股…）就清掉。lastBar：最後一根正式日 K（{ t, c }） */
export function setExtQuote(symbol, ext, lastBar) {
  if (!ext || !Number.isFinite(ext.price) || !lastBar) {
    if (quotes.delete(symbol)) repaint();
    return;
  }
  const o = lastBar.c;
  let range = null;
  try { range = JSON.parse(localStorage.getItem(KEY(symbol)) || 'null'); } catch {}
  if (range?.baseT !== lastBar.t) range = { baseT: lastBar.t, h: o, l: o };
  range.h = Math.max(range.h, o, ext.price);
  range.l = Math.min(range.l, o, ext.price);
  try { localStorage.setItem(KEY(symbol), JSON.stringify(range)); } catch {}
  quotes.set(symbol, { baseT: lastBar.t, o, h: range.h, l: range.l, c: ext.price, time: ext.time, session: ext.session });
  repaint();
}

export const extQuoteOf = (symbol) => quotes.get(symbol) ?? null;

const pad = (n) => String(n).padStart(2, '0');
const fmtTime = (ms) => {
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** getChart：main.js 的 chart()；symbolOf：Vela 代號 → 資料代號 */
export function registerExtCandle(getChart, symbolOf) {
  repaint = () => {
    try { getChart()?.renderer?.setNativeData?.(LAYER, { at: Date.now() }); } catch {}
    refreshLegend();
  };
  setupLegendTime(getChart, symbolOf);
  // 價格軸的最新價標籤＋虛線改用延長時段價（Vela 在建置時被改成會先問這個函式，見 vite.config.js extLastPrice）。
  // 回傳一根只給標籤用的「最後一根」：開＝正規收盤、收＝延長時段價（顏色依漲跌）；不符合條件回傳 undefined，照原本畫。
  globalThis.__mcLastPrice = (scene) => {
    try {
      const last = scene?.bars?.at(-1);
      const c = getChart();
      const q = quotes.get(symbolOf(c?.market?.symbol));
      if (!last || !q || last.time !== q.baseT || !/^1?D$/.test(String(c?.market?.timeframe ?? '1D'))) return undefined;
      return { ...last, open: q.o, close: q.c };
    } catch {
      return undefined;
    }
  };
  // 現價標籤第二行：延長時段價對正規收盤的漲跌%（清單只顯示收盤，2026-12-11）
  globalThis.__mcLastSub = (scene) => {
    if (localStorage.getItem('mc.subVariant')) return null;
    const last = globalThis.__mcLastPrice(scene);
    if (!last || !last.open) return null;
    const chg = (last.close / last.open - 1) * 100;
    return `${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%`;
  };
  registerRendererLayer({
    id: LAYER,
    placement: 'above-data',
    create: () => {
      let canvas = null;
      return {
        mount(c) { canvas = c; },
        render({ bars, coords, scale, bounds, theme }) {
          if (!canvas) return;
          const g = canvas.getContext('2d');
          g.setTransform(1, 0, 0, 1, 0, 0);
          g.clearRect(0, 0, canvas.width, canvas.height);
          let c;
          try { c = getChart(); } catch { return; }
          const q = quotes.get(symbolOf(c?.market?.symbol));
          const tf = String(c?.market?.timeframe ?? '1D');
          if (!q || !bars?.length || !/^1?D$/.test(tf)) return;
          if (bars.at(-1).time !== q.baseT) return; // 圖上最後一根不是它接的那根（例如已經開盤、有新的正式 K 棒）

          const dpr = coords.dpr || 1;
          const x = coords.logicalToX(bars.length);
          const y = (p) => coords.priceToY(p, scale, bounds);
          if (![x, y(q.h), y(q.l)].every(Number.isFinite)) return;
          const sp = coords.bodySpacing?.() ?? 8;
          const bw = Math.max(3, Math.min(sp * 0.7, 24));
          const isUp = q.c >= q.o;
          const color = isUp ? theme?.upColor || UP : theme?.downColor || DOWN;

          g.setTransform(dpr, 0, 0, dpr, 0, 0);
          g.save();
          g.beginPath();
          g.rect(0, bounds.top, coords.width, bounds.height);
          g.clip();
          g.globalAlpha = 0.85;
          g.strokeStyle = color;
          g.lineWidth = 1;
          // 影線
          g.beginPath();
          g.moveTo(Math.round(x) + 0.5, y(q.h));
          g.lineTo(Math.round(x) + 0.5, y(q.l));
          g.stroke();
          // 實體：半透明＋虛框
          const top = Math.min(y(q.o), y(q.c));
          const h = Math.max(1, Math.abs(y(q.o) - y(q.c)));
          g.globalAlpha = 0.3;
          g.fillStyle = color;
          g.fillRect(x - bw / 2, top, bw, h);
          g.globalAlpha = 0.9;
          g.setLineDash([3, 2]);
          g.strokeRect(Math.round(x - bw / 2) + 0.5, Math.round(top) + 0.5, Math.round(bw) - 1, Math.max(1, Math.round(h) - 1));
          g.setLineDash([]);
          // 旁邊不標「夜盤 369.83」：使用者不要（2026-12-10），時段和報價時間只寫在左上角圖例
          g.restore();
          // 預覽：K 棒右邊寫漲跌（對正規收盤）；右邊空間不夠就往左縮、移到 K 棒上方，不被價格軸切掉
          const v = localStorage.getItem('mc.subVariant');
          if (v) {
            const d = q.c - q.o;
            const pct = (q.c / q.o - 1) * 100;
            const sg = d >= 0 ? '+' : '';
            g.save();
            g.globalAlpha = 1;
            g.font = '12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
            g.textBaseline = 'middle';
            const t1 = v === 'B' ? `${sg}${pct.toFixed(2)}%` : `${sg}${d.toFixed(2)} (${sg}${pct.toFixed(2)}%)`;
            const t2 = `${sg}${pct.toFixed(2)}%`;
            const tc1 = v === 'C' ? `${sg}${d.toFixed(2)}` : t1;
            const w = v === 'A' ? g.measureText(t1).width : v === 'B' ? g.measureText(t1).width + 10 : Math.max(g.measureText(tc1).width, g.measureText(t2).width) + 12;
            const hh = v === 'C' ? 34 : 18;
            let lx = x + bw / 2 + 6;
            let yc = y(q.c);
            if (lx + w > coords.width - 4) {
              lx = coords.width - 4 - w;
              yc = y(q.h) - hh / 2 - 4;
            }
            if (v === 'A') {
              g.fillStyle = color;
              g.fillText(t1, lx, yc);
            } else if (v === 'B') {
              g.fillStyle = color;
              g.beginPath(); g.roundRect(lx, yc - 9, w, 18, 3); g.fill();
              g.fillStyle = '#fff';
              g.fillText(t1, lx + 5, yc + 0.5);
            } else if (v === 'C') {
              g.fillStyle = 'rgba(19,23,34,.85)';
              g.strokeStyle = color;
              g.beginPath(); g.roundRect(lx + 0.5, yc - 16.5, w, 33, 4); g.fill(); g.stroke();
              g.fillStyle = color;
              g.fillText(tc1, lx + 6, yc - 7);
              g.fillText(t2, lx + 6, yc + 8);
            }
            g.restore();
          }
        },
      };
    },
  });
}

// 左上角圖例（開 高 低 收 漲跌）那一行後面加「☾ 夜盤  報價 12/9 14:23」。圖例是 Vela 的 DOM，會重畫，所以用 MutationObserver 補回去。
const LEGEND_CLS = 'mc-ext-time';
const SVG = (d) => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
export const SES_ICON = {
  overnight: SVG('<path d="M13 9.5A5.5 5.5 0 1 1 6.5 3a4.5 4.5 0 0 0 6.5 6.5z"/>'),
  post: SVG('<path d="M13 9.5A5.5 5.5 0 1 1 6.5 3a4.5 4.5 0 0 0 6.5 6.5z"/>'),
  pre: SVG('<circle cx="8" cy="8" r="3"/><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1"/>'),
};
function setupLegendTime(getChart, symbolOf) {
  const style = document.createElement('style');
  style.textContent = `
.${LEGEND_CLS}{margin-left:8px;display:inline-flex;align-items:center;gap:6px;color:#d1d4dc;white-space:nowrap;font-variant-numeric:tabular-nums}
.${LEGEND_CLS} .pill{display:inline-flex;align-items:center;gap:3px;justify-content:center;width:20px;height:18px;border-radius:4px;font-size:12px;line-height:18px}
.${LEGEND_CLS} .pill[data-s=overnight]{background:rgba(126,87,194,.28);color:#d1c4e9}
.${LEGEND_CLS} .pill[data-s=pre]{background:rgba(255,152,0,.22);color:#ffe0b2}
.${LEGEND_CLS} .pill[data-s=post]{background:rgba(41,98,255,.25);color:#bbdefb}
.${LEGEND_CLS} .pill svg{width:13px;height:13px}`;
  document.head.appendChild(style);
  let raf = 0;
  const apply = () => {
    raf = 0;
    const root = document.querySelector('#chart');
    if (!root) return;
    let text = '';
    let html = '';
    try {
      const c = getChart();
      const q = quotes.get(symbolOf(c?.market?.symbol));
      if (q?.time && /^1?D$/.test(String(c?.market?.timeframe ?? '1D'))) {
        const name = SESSION_LABEL[q.session] ?? '延長';
        const t = fmtTime(q.time);
        text = `${q.session}|${t}`;
        // 仿 TradingView：時段只用小色塊符號（☀ 盤前、☾ 盤後藍／夜盤紫），滑鼠移上去顯示文字；後面白字寫報價時間
        html = `<span class="pill" data-s="${q.session}" title="${name}">${SES_ICON[q.session] ?? ''}</span><span>報價 ${t}</span>`;
      }
    } catch {}
    // 只放在主圖（K 線）那一行；副圖指標的圖例沒有 .vela-sl-change
    for (const row of root.querySelectorAll('.vela-statusline .vela-sl-values')) {
      const change = row.querySelector('.vela-sl-change');
      let el = row.querySelector(`.${LEGEND_CLS}`);
      if (!text || !change) { el?.remove(); continue; }
      if (!el) {
        el = document.createElement('span');
        el.className = LEGEND_CLS;
      }
      if (el.previousElementSibling !== change) change.after(el);
      if (el.dataset.k !== text) { el.dataset.k = text; el.innerHTML = html; }
    }
  };
  refreshLegend = () => { if (!raf) raf = requestAnimationFrame(apply); };
  const start = () => {
    const root = document.querySelector('#chart');
    if (!root) { setTimeout(start, 200); return; }
    new MutationObserver((list) => {
      // 自己改的不算，免得一直觸發
      if (list.every((m) => [...m.addedNodes, ...m.removedNodes].every((n) => n.classList?.contains?.(LEGEND_CLS)) && m.type === 'childList')) return;
      refreshLegend();
    }).observe(root, { childList: true, subtree: true, characterData: true });
    refreshLegend();
  };
  start();
}
