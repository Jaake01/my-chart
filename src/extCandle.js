// 美股延長時段（盤前／盤後／夜盤，2026/12/6 起 23 小時交易）的「暫時 K 棒」。
//
// - 報價來自 Cloudflare Worker 回傳的 ext：{ price, time, session }（worker/stock-live.js）
// - 日 K 圖上，在最後一根正式 K 棒後面一格畫一根半透明、虛框的 K 棒：
//   開＝最近一次正規收盤，高／低＝收盤後到現在看到的最高／最低，收＝最新報價。
//   旁邊標「夜盤 369.83」和報價時間。
// - 只是顯示用：不寫進日 K 快取、不存檔；正規時段一開盤，Worker 不再給 ext，這根就消失、換成正式 K 棒。
// - 高低要跨重新整理保留，記在 localStorage（同一根正式 K 棒之後才算，換了就重來）。

import { registerRendererLayer } from '@luxalgo/vela/plugin';

const LAYER = 'my.extcandle';
export const SESSION_LABEL = { pre: '盤前', post: '盤後', overnight: '夜盤' };
const KEY = (sym) => `my-chart.ext.${sym}`;

const quotes = new Map(); // 資料代號 → { baseT, o, h, l, c, time, session }
let repaint = () => {};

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
  repaint = () => { try { getChart()?.renderer?.setNativeData?.(LAYER, { at: Date.now() }); } catch {} };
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
          const color = isUp ? theme?.upColor || '#089981' : theme?.downColor || '#f23645';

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
          // 標籤：「夜盤 369.83」＋報價時間
          g.globalAlpha = 1;
          g.font = '11px -apple-system, "Segoe UI", "Noto Sans TC", sans-serif';
          g.textBaseline = 'bottom';
          const line1 = `${SESSION_LABEL[q.session] ?? '延長'} ${q.c}`;
          const line2 = q.time ? `報價 ${fmtTime(q.time)}` : '';
          const tw = Math.max(g.measureText(line1).width, g.measureText(line2).width);
          // 右邊放得下就放 K 棒右邊，不然（K 棒貼著價格軸）放左邊
          const right = x + bw / 2 + 4 + tw <= coords.width - 2;
          g.textAlign = right ? 'left' : 'right';
          const lx = right ? x + bw / 2 + 4 : x - bw / 2 - 4;
          const ly = Math.min(bounds.top + bounds.height - 2, Math.max(bounds.top + 26, y(q.h) - 4));
          g.globalAlpha = 0.8; // 文字底色，免得跟後面的 K 棒混在一起
          g.fillStyle = theme?.background || '#131722';
          g.fillRect(right ? lx - 2 : lx - tw - 2, ly - 27, tw + 4, 27);
          g.globalAlpha = 1;
          g.fillStyle = color;
          g.fillText(line1, lx, ly - 13);
          g.fillStyle = theme?.textColor || '#9598a1';
          g.fillText(line2, lx, ly);
          g.restore();
        },
      };
    },
  });
}
