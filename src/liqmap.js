// BTC 清算地圖（估計）：疊在 K 線圖右側，跟價格軸對齊的橫條。哪個價位累積了多少「會被強制平倉」的
// 多單（紅，在現價下面）和空單（綠，在現價上面），以及從現價往外的累計量（細線）。
// 跟 Coinglass 的 Liquidation Map 同一種估計方式，不是交易所的真實掛單。
//
// 模型：在選定的時間窗（24 小時／7 天）內，每 5 分鐘未平倉量（OI）增加多少，就當作在那時的價格
// 新開了同樣多的多單和空單，依槓桿比例（10x／25x／50x／100x）算出清算價：
//   多單清算價 = 開倉價 ×（1 − 1/槓桿 + 維持保證金率），空單 = 開倉價 ×（1 + 1/槓桿 − 維持保證金率）
// OI 減少時所有還沒清算的量按比例扣掉；之後的 K 棒最高／最低價碰到的清算價就移除（已經被清算了）。
//
// 資料來源（依序嘗試）：
// 1. 幣安 BTCUSDT 永續（瀏覽器直接連 fapi.binance.com；在台灣連得到，GitHub 的伺服器在美國連不到）
// 2. OKX BTC-USDT 永續：5 分鐘 OI 由 GitHub Actions 每小時記錄到 data/futures/okx_BTCUSDT_oi5m/，
//    價格用 OKX 的即時 K 線。
//
// 結構：native indicator（my.liqmap）抓資料、計算，用 pushData 交給同名的 renderer layer 畫；
// 圖上方另外有一條小控制列（時間窗、範圍、摘要），見 setupLiqmapBar。

import { UP, DOWN, fresh } from './colors.js';
// 存著舊預設紅綠色的設定換成新色（見 colors.js）
const freshAll = (inp) => Object.fromEntries(Object.entries(inp ?? {}).map(([k, v]) => [k, typeof v === 'string' ? fresh(v, v) : v]));
import * as prefs from './prefs.js';
import { registerNativeIndicator, registerRendererLayer } from '@luxalgo/vela/plugin';
import { registerOverlayHit, showMenu } from './interact.js';
import { SELECT_COLOR } from './selection.js';
import { lineInputs, fillInput, textInputs, lineOf, applyDash } from './styleInputs.js';

// 圖上那一塊的位置（client 座標），讓 interact.js 判斷滑鼠有沒有指到 → 手指游標、點選、雙擊開設定、右鍵選單
let hitRect = null;
let selected = false;
let repaint = () => {};
registerOverlayHit((x, y) => (hitRect && x >= hitRect.l && x <= hitRect.r && y >= hitRect.t && y <= hitRect.b ? LIQMAP_TYPE : null));
window.addEventListener('mc:selection', (e) => {
  const on = e.detail?.kind === 'indicator' && latestHandleId?.() === e.detail.id;
  if (on !== selected) { selected = on; repaint(); }
});
let latestHandleId = null;


export const LIQMAP_TYPE = 'my.liqmap';

const MM = 0.004; // 維持保證金率（約 0.4%）
const TIERS = [
  { L: 10, w: 0.3 },
  { L: 25, w: 0.3 },
  { L: 50, w: 0.25 },
  { L: 100, w: 0.15 },
];
const STEP = 5 * 60_000;
const WINDOWS = { '24H': 24 * 3_600_000, '7D': 7 * 24 * 3_600_000 };
const RANGES = { '±2%': 0.02, '±5%': 0.05, '全部': null };
const REFRESH_MS = 30_000;

// ---------------------------------------------------------------- 抓資料

const getJson = async (url) => {
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};

/** 幣安：[{ t, oi(BTC) }] 與 5 分鐘 K 線 [{ t, h, l, c }]。連不到就丟例外。 */
async function loadBinance(windowMs) {
  const now = Date.now();
  const start = now - windowMs - STEP;
  const oi = [];
  for (let s = start; s < now; s += 500 * STEP) {
    const rows = await getJson(`https://fapi.binance.com/futures/data/openInterestHist?symbol=BTCUSDT&period=5m&limit=500&startTime=${s}&endTime=${Math.min(now, s + 500 * STEP)}`);
    for (const r of rows) oi.push({ t: Number(r.timestamp), oi: Number(r.sumOpenInterest) });
  }
  const candles = [];
  for (let s = start; s < now; s += 1500 * STEP) {
    const rows = await getJson(`https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=5m&limit=1500&startTime=${s}`);
    for (const k of rows) candles.push({ t: Number(k[0]), h: Number(k[2]), l: Number(k[3]), c: Number(k[4]) });
    if (rows.length < 1500) break;
  }
  if (!oi.length || !candles.length) throw new Error('幣安沒有回傳資料');
  return { oi, candles, source: '幣安 BTCUSDT 永續' };
}

// 自己記錄的 OKX OI：優先讀 GitHub 上最新的（每小時更新），讀不到再讀網站上的（每天部署兩次）
const RAW = 'https://raw.githubusercontent.com/Jaake01/my-chart/main/data/futures/okx_BTCUSDT_oi5m/';
const LOCAL = './data/futures/okx_BTCUSDT_oi5m/';
const monthOf = (t) => new Date(t).toISOString().slice(0, 7);

async function loadOkxOi(start) {
  const months = new Set([monthOf(start), monthOf(Date.now())]);
  const out = [];
  for (const m of months) {
    let doc = null;
    for (const base of [RAW, LOCAL]) {
      try { doc = await getJson(`${base}${m}.json`); break; } catch {}
    }
    for (const r of doc?.rows ?? []) if (r.t >= start) out.push({ t: r.t, oi: r.oi });
  }
  return out.sort((a, b) => a.t - b.t);
}

async function loadOkxCandles(start) {
  const out = new Map();
  const add = (rows) => { for (const k of rows) out.set(Number(k[0]), { t: Number(k[0]), h: Number(k[2]), l: Number(k[3]), c: Number(k[4]) }); };
  const latest = await getJson('https://www.okx.com/api/v5/market/candles?instId=BTC-USDT-SWAP&bar=5m&limit=300');
  add(latest.data ?? []);
  let oldest = Math.min(...out.keys());
  for (let i = 0; i < 25 && oldest > start; i++) {
    const page = await getJson(`https://www.okx.com/api/v5/market/history-candles?instId=BTC-USDT-SWAP&bar=5m&limit=100&after=${oldest}`);
    if (!page.data?.length) break;
    add(page.data);
    oldest = Math.min(...out.keys());
  }
  return [...out.values()].filter((k) => k.t >= start).sort((a, b) => a.t - b.t);
}

async function loadOkx(windowMs) {
  const start = Date.now() - windowMs - STEP;
  const [oi, candles] = await Promise.all([loadOkxOi(start), loadOkxCandles(start)]);
  if (!oi.length || !candles.length) throw new Error('OKX 沒有資料');
  return { oi, candles, source: 'OKX BTC-USDT 永續' };
}

let preferOkx = false; // 幣安失敗過一次就不再試（省得每 30 秒等一次逾時）
async function loadData(windowMs) {
  if (!preferOkx) {
    try { return await loadBinance(windowMs); } catch (e) {
      console.info('清算地圖：幣安連不到，改用 OKX', e);
      preferOkx = true;
    }
  }
  return loadOkx(windowMs);
}

// ---------------------------------------------------------------- 模型

/** 回傳 { price, levels: [{ p, long, short }]（美元）, lastOi, lastCandle } */
function compute({ oi, candles }, windowMs, tiers = TIERS) {
  const start = Date.now() - windowMs;
  const candleAt = new Map(candles.map((k) => [k.t, k]));
  const live = []; // 還沒被清算的價位：{ p, side, usd }（usd 是存的值，真實值 = usd × scale）
  let scale = 1; // OI 減少時整體按比例縮小，只改這個數
  let prev = null;
  let ki = 0;
  // K 棒碰到的清算價就移除（多單：最低價跌到；空單：最高價漲到）
  const clearWith = (k) => {
    for (const lv of live) {
      if (lv.usd !== 0 && (lv.side === 'long' ? k.l <= lv.p : k.h >= lv.p)) lv.usd = 0;
    }
  };
  for (const r of oi) {
    // OI 在 t 的值 = t-5m ~ t 這根 K 棒結束時。先用 t 之前的 K 棒清掉「之前就存在」的價位，
    // 再把這 5 分鐘新開的倉位加進去（用這根 K 棒的收盤價當開倉價）
    while (ki < candles.length && candles[ki].t < r.t) {
      if (candles[ki].t >= start - STEP) clearWith(candles[ki]);
      ki++;
    }
    if (r.t < start) { prev = r.oi; continue; }
    const k = candleAt.get(r.t - STEP) ?? candleAt.get(r.t);
    if (prev != null && k) {
      const d = r.oi - prev;
      if (d > 0) {
        const usd = (d * k.c) / scale;
        for (const { L, w } of tiers) {
          live.push({ p: k.c * (1 - 1 / L + MM), side: 'long', usd: usd * w });
          live.push({ p: k.c * (1 + 1 / L - MM), side: 'short', usd: usd * w });
        }
      } else if (d < 0 && prev > 0) {
        scale *= r.oi / prev;
      }
    }
    prev = r.oi;
  }
  // OI 最後一筆之後到現在的 K 棒也要清
  for (; ki < candles.length; ki++) clearWith(candles[ki]);
  const levels = [];
  for (const lv of live) {
    const usd = lv.usd * scale;
    if (usd >= 1) levels.push({ p: lv.p, long: lv.side === 'long' ? usd : 0, short: lv.side === 'short' ? usd : 0 });
  }
  return { price: candles.at(-1)?.c, levels, lastOi: oi.at(-1)?.t, lastCandle: candles.at(-1)?.t };
}

// ---------------------------------------------------------------- 指標：抓資料、計算

const LEVS = TIERS.map((t) => t.L);
/** 設定裡的槓桿佔比 → 正規化成加總 1 */
function tiersOf(inp) {
  const raw = TIERS.map((t) => ({ L: t.L, w: Math.max(0, Number(inp[`w${t.L}`] ?? t.w * 100) || 0) }));
  const sum = raw.reduce((a, t) => a + t.w, 0);
  return sum > 0 ? raw.filter((t) => t.w > 0).map((t) => ({ L: t.L, w: t.w / sum })) : TIERS;
}

/** 顏色 + 不透明度 → rgba()；吃 #rgb、#rrggbb、#rrggbbaa、rgb()/rgba() */
function rgba(c, a) {
  if (typeof c !== 'string') return `rgba(128,128,128,${a})`;
  let m = c.trim().match(/^#([0-9a-f]{3,8})$/i);
  if (m) {
    let h = m[1];
    if (h.length <= 4) h = [...h].map((x) => x + x).join('');
    const n = (i) => parseInt(h.slice(i, i + 2), 16);
    return `rgba(${n(0)},${n(2)},${n(4)},${a})`;
  }
  m = c.match(/rgba?\(([^)]+)\)/i);
  if (m) {
    const [r, g, b] = m[1].split(',').map((x) => parseFloat(x));
    return `rgba(${r},${g},${b},${a})`;
  }
  return c;
}

function styleOf(inp) {
  inp = freshAll(inp);
  const op = (k, d) => Math.max(0, Math.min(100, Number(inp[k] ?? d))) / 100;
  const long = inp.longColor || DOWN;
  const short = inp.shortColor || UP;
  return {
    longBar: rgba(long, op('barOpacity', 80)),
    shortBar: rgba(short, op('barOpacity', 80)),
    // 累計線、累計區域、標籤底色、刻度、文字：各自在「樣式」分頁可以改（見 styleInputs.js）
    cumLong: lineOf(inp, 'cumLong', { color: long, width: 2 }),
    cumShort: lineOf(inp, 'cumShort', { color: short, width: 2 }),
    longFill: inp.cumLongFill || rgba(long, 0.16),
    shortFill: inp.cumShortFill || rgba(short, 0.16),
    longTag: inp.longTagBg || rgba(long, 0.95),
    shortTag: inp.shortTagBg || rgba(short, 0.95),
    tagText: inp.tagTextColor || '#ffffff',
    tagSize: Number(inp.tagTextSize) || 11,
    priceLine: lineOf(inp, 'price', { color: '#2962ff', style: 'dashed' }),
    box: rgba(inp.boxColor || '#131722', op('boxOpacity', 86)),
    boxBorder: lineOf(inp, 'boxBorder', { color: '#363a45' }),
    axisGrid: lineOf(inp, 'axisGrid', { color: 'rgba(120,123,134,.18)' }),
    axisText: inp.axisTextColor || '#d1d4dc',
    axisSize: Number(inp.axisTextSize) || 10,
    tipBg: inp.tipBg || 'rgba(30,34,45,.95)',
    tipText: inp.tipTextColor || '#d1d4dc',
    tipSize: Number(inp.tipTextSize) || 11,
    showBox: inp.showBox !== false,
    showLabels: inp.showLabels !== false,
    showAxis: inp.showAxis !== false,
    showPrice: inp.showPrice !== false,
    longHex: long,
    shortHex: short,
  };
}

/** 最新一次計算結果，給控制列顯示摘要用 */
let latest = null;
const listeners = new Set();
const publish = (v) => { latest = v; for (const f of listeners) f(v); };

const color = (key, title, defval) => ({ key, title, type: 'color', defval, group: '橫條與底框', tab: '樣式' });
const bool = (key, title, defval, group = '顯示') => ({ key, title, type: 'bool', defval, group });
const int = (key, title, defval, min, max, step, group) => ({ key, title, type: 'int', defval, min, max, step, group });
const schema = [
  { key: 'win', title: '時間窗', type: 'string', defval: '24H', options: Object.keys(WINDOWS), group: '清算地圖' },
  { key: 'range', title: '價格範圍', type: 'string', defval: '全部', options: Object.keys(RANGES), group: '清算地圖' },
  color('longColor', '多單顏色', DOWN),
  color('shortColor', '空單顏色', UP),
  color('boxColor', '底框顏色', '#131722'),
  { ...int('barOpacity', '橫條不透明度（%）', 80, 10, 100, 5, '橫條與底框'), tab: '樣式' },
  { ...int('boxOpacity', '底框不透明度（%）', 86, 0, 100, 5, '橫條與底框'), tab: '樣式' },
  ...lineInputs('boxBorder', '底框邊框', { color: '#363a45' }),
  ...lineInputs('cumLong', '多單累計線', { color: DOWN, width: 2 }),
  ...lineInputs('cumShort', '空單累計線', { color: UP, width: 2 }),
  ...lineInputs('price', '現價線', { color: '#2962ff', style: 'dashed' }),
  ...lineInputs('axisGrid', '刻度格線', { color: '#787b862e' }),
  fillInput('cumLongFill', '多單累計區域', DOWN + '29'),
  fillInput('cumShortFill', '空單累計區域', UP + '29'),
  fillInput('longTagBg', '多單累計標籤底色', DOWN + 'f2'),
  fillInput('shortTagBg', '空單累計標籤底色', UP + 'f2'),
  fillInput('tipBg', '滑鼠提示底色', '#1e222df2'),
  ...textInputs('tagText', '累計標籤文字', { color: '#ffffff', size: 11 }),
  ...textInputs('axisText', '刻度文字', { color: '#d1d4dc', size: 10 }),
  ...textInputs('tipText', '滑鼠提示文字', { color: '#d1d4dc', size: 11 }),
  int('width', '寬度（佔畫面 %）', 30, 10, 80, 5, '顯示'),
  bool('showCum', '顯示累計線', true),
  bool('showLabels', '顯示累計總額標籤', true),
  bool('showAxis', '顯示累計金額刻度', true),
  bool('showBox', '顯示底框', true),
  bool('showPrice', '顯示現價線', true),
  int('w10', '10x 槓桿佔比（%）', 30, 0, 100, 5, '模型'),
  int('w25', '25x 槓桿佔比（%）', 30, 0, 100, 5, '模型'),
  int('w50', '50x 槓桿佔比（%）', 25, 0, 100, 5, '模型'),
  int('w100', '100x 槓桿佔比（%）', 15, 0, 100, 5, '模型'),
];

registerNativeIndicator({
  type: LIQMAP_TYPE,
  title: 'BTC 清算地圖（估計）',
  shortTitle: '清算地圖',
  paneHint: 'price',
  overlay: true,
  inputsSchema: () => schema,
  defaultInputs: () => Object.fromEntries(schema.map((x) => [x.key, x.defval])),
  create: () => {
    let ctx = null;
    let inputs = {};
    let timer = null;
    let result = null;
    let seq = 0;
    const push = () => {
      if (!ctx) return;
      const ok = result && /BTC/i.test(ctx.symbol);
      const payload = ok ? { ...result, range: inputs.range, width: Number(inputs.width) || 30, showCum: inputs.showCum !== false, style: styleOf(inputs), selected } : null;
      ctx.pushData(payload);
      ctx.emit({ series: [] });
      publish(ok ? { ...payload, win: inputs.win } : { win: inputs.win, range: inputs.range, error: result?.error, notBtc: !/BTC/i.test(ctx.symbol) });
    };
    const refresh = async () => {
      if (!ctx || !/BTC/i.test(ctx.symbol)) { push(); return; }
      const my = ++seq;
      const win = WINDOWS[inputs.win] ?? WINDOWS['24H'];
      try {
        const d = await loadData(win);
        if (my !== seq) return;
        result = { ...compute(d, win, tiersOf(inputs)), source: d.source };
      } catch (e) {
        if (my !== seq) return;
        result = result ? { ...result, error: e.message } : { error: e.message, levels: [] };
      }
      push();
    };
    return {
      start(c, i) {
        ctx = c;
        inputs = i;
        latestHandleId = () => ctx?.id;
        repaint = push;
        ctx.emit({ series: [] });
        refresh();
        timer = setInterval(refresh, REFRESH_MS);
      },
      onBars() {},
      onViewport() {},
      setInputs(i) {
        const winChanged = i.win !== inputs.win;
        const modelChanged = LEVS.some((L) => i[`w${L}`] !== inputs[`w${L}`]);
        inputs = i;
        if (winChanged) result = null;
        if (winChanged || modelChanged) refresh(); else push();
      },
      suspend() { clearInterval(timer); ctx?.pushData(null); },
      resume() { refresh(); timer = setInterval(refresh, REFRESH_MS); },
      stop() { clearInterval(timer); ctx?.pushData(null); ctx = null; publish(null); },
    };
  },
});

// ---------------------------------------------------------------- 畫在圖上

const fmtUsd = (v) => (v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(0)}K` : `$${v.toFixed(0)}`);
const fmtP = (p) => Math.round(p).toLocaleString('en-US');
const ROW = 4; // 每一條橫條佔 4px 高（3px 條 + 1px 間隔），價格範圍越大，一條代表的價差越大

registerRendererLayer({
  id: LIQMAP_TYPE,
  placement: 'below-data',
  repaintOnCursor: true,
  create: () => {
    let canvas = null;
    return {
      mount(c) { canvas = c; },
      render({ data, coords, scale, bounds, cursor }) {
        if (!canvas) return;
        const g = canvas.getContext('2d');
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.clearRect(0, 0, canvas.width, canvas.height);
        hitRect = null;
        if (!data?.levels?.length || !data.price) return;
        const st = data.style || styleOf({});
        const dpr = coords.dpr || 1;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        const W = coords.width || canvas.width / dpr;
        const top = bounds.top;
        const H = bounds.height;
        const nRows = Math.ceil(H / ROW);
        const longR = new Float64Array(nRows);
        const shortR = new Float64Array(nRows);
        const { price } = data;
        const pct = RANGES[data.range];
        for (const l of data.levels) {
          if (pct && Math.abs(l.p / price - 1) > pct) continue;
          const y = coords.priceToY(l.p, scale, bounds);
          const r = Math.floor((y - top) / ROW);
          if (r < 0 || r >= nRows) continue;
          longR[r] += l.long;
          shortR[r] += l.short;
        }
        const yPrice = coords.priceToY(price, scale, bounds);
        const pr = Math.floor((yPrice - top) / ROW);
        // 累計：多單從現價往下（y 變大）、空單從現價往上（y 變小）
        const cumL = new Float64Array(nRows);
        const cumS = new Float64Array(nRows);
        for (let r = Math.max(0, pr), s = 0; r < nRows; r++) { s += longR[r]; cumL[r] = s; }
        for (let r = Math.min(nRows - 1, pr), s = 0; r >= 0; r--) { s += shortR[r]; cumS[r] = s; }
        let maxBar = 0;
        for (let r = 0; r < nRows; r++) maxBar = Math.max(maxBar, longR[r], shortR[r]);
        if (maxBar <= 0) return;
        const maxCum = Math.max(cumL[nRows - 1] || 0, cumS[0] || 0, 1);
        const zoneW = W * Math.min(0.8, Math.max(0.1, data.width / 100));
        const right = W - 2;

        // 最遠的多單／空單在哪一條（累計線畫到這裡、滑鼠提示也只在這個範圍內）
        let lastL = pr;
        let lastS = pr;
        for (let r = Math.max(0, pr); r < nRows; r++) if (longR[r] > 0) lastL = r;
        for (let r = Math.min(nRows - 1, pr); r >= 0; r--) if (shortR[r] > 0) lastS = r;

        const FONT = '-apple-system, BlinkMacSystemFont, Roboto, "Noto Sans TC", sans-serif';
        const left = right - zoneW;
        const yOfRow = (r) => top + r * ROW + ROW / 2;

        // 底框：把清算地圖這一區框起來，跟後面的 K 線、格線分開
        const pad = 26;
        const boxTop = Math.max(top + 2, top + lastS * ROW - pad);
        const boxBot = Math.min(top + H - 2, top + (lastL + 1) * ROW + 8);
        const boxL = left - 10;
        {
          const cr = canvas.getBoundingClientRect();
          hitRect = { l: cr.left + boxL, r: cr.left + right, t: cr.top + boxTop, b: cr.top + boxBot };
        }
        if (st.showBox) {
          g.fillStyle = st.box;
          g.beginPath();
          g.roundRect?.(boxL, boxTop, right - boxL, boxBot - boxTop, 6) ?? g.rect(boxL, boxTop, right - boxL, boxBot - boxTop);
          g.fill();
          g.strokeStyle = st.boxBorder.color;
          g.lineWidth = st.boxBorder.width;
          applyDash(g, st.boxBorder.lineStyle, st.boxBorder.width);
          g.stroke();
          g.setLineDash([]);
        }

        // 累計量的刻度（框的上緣）：右邊是 0，往左越多
        if (data.showCum && st.showAxis) {
          const ticks = 4;
          g.font = `${st.axisSize}px ${FONT}`;
          g.textBaseline = 'top';
          g.textAlign = 'center';
          for (let i = 1; i <= ticks; i++) {
            const x = right - (zoneW * i) / ticks;
            g.strokeStyle = st.axisGrid.color;
            g.lineWidth = st.axisGrid.width;
            applyDash(g, st.axisGrid.lineStyle, st.axisGrid.width);
            g.beginPath(); g.moveTo(Math.round(x) + 0.5, boxTop + 16); g.lineTo(Math.round(x) + 0.5, boxBot - 2); g.stroke();
            g.setLineDash([]);
            g.fillStyle = st.axisText;
            g.fillText(fmtUsd((maxCum * i) / ticks), x, boxTop + 4);
          }
        }

        // 橫條：從右邊往左長
        for (let r = 0; r < nRows; r++) {
          const y = top + r * ROW;
          if (longR[r] > 0) {
            const w = (longR[r] / maxBar) * zoneW;
            g.fillStyle = st.longBar;
            g.fillRect(right - w, y, w, ROW - 1);
          }
          if (shortR[r] > 0) {
            const w = (shortR[r] / maxBar) * zoneW;
            g.fillStyle = st.shortBar;
            g.fillRect(right - w, y, w, ROW - 1);
          }
        }

        // 累計線＋底下塗色：一眼看出多單、空單的總量差多少
        if (data.showCum) {
          const curve = (cum, from, to, step, line, fill) => {
            const pts = [];
            for (let r = from; step > 0 ? r <= to : r >= to; r += step) pts.push([right - (cum[r] / maxCum) * zoneW, yOfRow(r)]);
            if (!pts.length) return;
            g.beginPath();
            g.moveTo(right, pts[0][1]);
            for (const [x, y] of pts) g.lineTo(x, y);
            g.lineTo(right, pts.at(-1)[1]);
            g.closePath();
            g.fillStyle = fill;
            g.fill();
            g.beginPath();
            g.moveTo(right, pts[0][1]);
            for (const [x, y] of pts) g.lineTo(x, y);
            g.strokeStyle = line.color;
            g.lineWidth = line.width;
            applyDash(g, line.lineStyle, line.width);
            g.stroke();
            g.setLineDash([]);
            return pts.at(-1);
          };
          const endL = lastL > pr ? curve(cumL, Math.max(0, pr), Math.min(nRows - 1, lastL), 1, st.cumLong, st.longFill) : null;
          const endS = lastS < pr ? curve(cumS, Math.min(nRows - 1, pr), Math.max(0, lastS), -1, st.cumShort, st.shortFill) : null;
          // 線尾的總量標籤（有底色，比較好讀）
          const pill = (pt, text, color, above) => {
            if (!pt) return;
            g.font = `bold ${st.tagSize}px ${FONT}`;
            const w = g.measureText(text).width + 12;
            const ph = st.tagSize + 5;
            // 放在線尾的左邊；左邊放不下就放到框外面（框的左邊）
            const x = pt[0] - w - 6;
            const y = Math.max(top + 2, Math.min(top + H - ph - 2, pt[1] - ph / 2 + (above ? -2 : 2)));
            g.fillStyle = color;
            g.beginPath();
            g.roundRect?.(x, y, w, ph, 3) ?? g.rect(x, y, w, ph);
            g.fill();
            g.fillStyle = st.tagText;
            g.textAlign = 'left';
            g.textBaseline = 'middle';
            g.fillText(text, x + 6, y + ph / 2 + 0.5);
          };
          if (st.showLabels) {
            pill(endS, `空單累計 ${fmtUsd(cumS[Math.max(0, lastS)])}`, st.shortTag, true);
            pill(endL, `多單累計 ${fmtUsd(cumL[Math.min(nRows - 1, lastL)])}`, st.longTag, false);
          }
        }

        // 選取時：藍色外框＋四角小方塊（跟選取畫線一樣的感覺）
        if (data.selected) {
          g.strokeStyle = SELECT_COLOR;
          g.lineWidth = 1.5;
          g.beginPath();
          g.roundRect?.(boxL, boxTop, right - boxL, boxBot - boxTop, 6) ?? g.rect(boxL, boxTop, right - boxL, boxBot - boxTop);
          g.stroke();
          for (const [hx, hy] of [[boxL, boxTop], [right, boxTop], [boxL, boxBot], [right, boxBot]]) {
            g.fillStyle = '#131722';
            g.fillRect(hx - 3.5, hy - 3.5, 7, 7);
            g.strokeRect(hx - 3.5, hy - 3.5, 7, 7);
          }
        }

        // 現價那一條
        if (st.showPrice) {
          g.strokeStyle = st.priceLine.color;
          g.lineWidth = st.priceLine.width;
          applyDash(g, st.priceLine.lineStyle, st.priceLine.width);
          g.beginPath(); g.moveTo(boxL, Math.round(yPrice) + 0.5); g.lineTo(right, Math.round(yPrice) + 0.5); g.stroke();
          g.setLineDash([]);
        }

        // 滑鼠在這一區時，顯示那一條的金額和累計
        const hr = cursor ? Math.floor((cursor.y - top) / ROW) : -1;
        if (cursor && cursor.x >= right - zoneW && hr >= lastS && hr <= lastL) {
          const r = hr;
          const isLong = r >= pr;
          const amt = isLong ? longR[r] : shortR[r];
          const cum = isLong ? cumL[r] : cumS[r];
          const p0 = coords.yToPrice(top + (r + 1) * ROW, scale, bounds);
          const p1 = coords.yToPrice(top + r * ROW, scale, bounds);
          const lines = [
            `$${fmtP(Math.min(p0, p1))} ~ $${fmtP(Math.max(p0, p1))}`,
            `${isLong ? '多單' : '空單'}清算 ${fmtUsd(amt)}`,
            `${isLong ? '跌' : '漲'}到這裡累計 ${fmtUsd(cum)}`,
          ];
          g.font = `${st.tipSize}px ${FONT}`;
          const lh = st.tipSize + 3;
          const th = lh * 3 + 6;
          const tw = Math.max(...lines.map((x) => g.measureText(x).width)) + 14;
          const tx = Math.max(4, right - zoneW - tw - 8);
          const ty = Math.min(top + H - th - 2, Math.max(top + 2, cursor.y - 24));
          g.fillStyle = st.tipBg;
          g.fillRect(tx, ty, tw, th);
          g.fillStyle = st.tipText;
          g.textAlign = 'left';
          g.textBaseline = 'top';
          lines.forEach((x, k) => g.fillText(x, tx + 7, ty + 4 + k * lh));
          g.fillStyle = isLong ? st.longTag : st.shortTag;
          g.fillRect(right - zoneW, top + r * ROW, zoneW, 1);
        }
      },
    };
  },
});

// ---------------------------------------------------------------- 圖上方的小控制列

const CSS = `
.mc-liqbar { position: fixed; z-index: 5; display: flex; flex-direction: column; gap: 4px; padding: 6px 8px;
  background: rgba(19,23,34,.88); border: 1px solid #2a2e39; border-radius: 6px; color: #d1d4dc; max-width: 420px;
  font: 11px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, "Noto Sans TC", "Microsoft JhengHei", sans-serif; }
.mc-liqbar-row { display: flex; align-items: center; gap: 6px; }
.mc-liqbar-title { color: #d1d4dc; font-weight: 600; cursor: move; user-select: none; touch-action: none; flex: 1; white-space: nowrap; }
.mc-liqbar-seg { display: flex; background: #1e222d; border-radius: 4px; padding: 1px; }
.mc-liqbar-seg button { white-space: nowrap; border: 0; background: transparent; color: #d1d4dc; padding: 2px 7px; border-radius: 3px; cursor: pointer; font: inherit; }
.mc-liqbar-seg button[aria-pressed="true"] { background: #2962ff; color: #fff; }
.mc-liqbar-x { border: 0; background: transparent; color: #d1d4dc; font-size: 15px; line-height: 1; cursor: pointer; padding: 0 2px; }
.mc-liqbar-x:hover { color: #fff; }
.mc-liqbar-gear { border: 0; background: transparent; color: #d1d4dc; font-size: 13px; line-height: 1; cursor: pointer; padding: 0 2px; }
.mc-liqbar-gear:hover { color: #fff; }
.mc-liqbar-sum b { color: #fff; font-weight: 600; }
.mc-liqbar-sum .up { color: var(--short, ${UP}); } .mc-liqbar-sum .dn { color: var(--long, ${DOWN}); }
.mc-liqbar-tot { display: flex; justify-content: space-between; font-size: 12px; font-weight: 600; margin-top: 2px; }
.mc-liqbar-tot .dn { color: var(--long, ${DOWN}); } .mc-liqbar-tot .up { color: var(--short, ${UP}); }
.mc-liqbar-ratio { display: flex; height: 8px; border-radius: 4px; overflow: hidden; background: #2a2e39; }
.mc-liqbar-ratio i { display: block; height: 100%; }
`;

/** chart：() => 目前的 chart。指標在圖上時才顯示。 */
export function setupLiqmapBar({ chart, anchor }) {
  if (!document.querySelector('#mc-liqbar-css')) {
    const st = document.createElement('style');
    st.id = 'mc-liqbar-css';
    st.textContent = CSS;
    document.head.append(st);
  }
  const bar = document.createElement('div');
  bar.className = 'mc-liqbar';
  bar.innerHTML = `
    <div class="mc-liqbar-row"><span class="mc-liqbar-title">清算地圖（估計）</span></div>
    <div class="mc-liqbar-sum"></div>
    <div class="mc-liqbar-tot"><span class="dn"></span><span class="up"></span></div>
    <div class="mc-liqbar-ratio"><i style="background:var(--long, ${DOWN})"></i><i style="background:var(--short, ${UP})"></i></div>`;
  const row = bar.querySelector('.mc-liqbar-row');
  const title = bar.querySelector('.mc-liqbar-title');
  const sum = bar.querySelector('.mc-liqbar-sum');
  const [totL, totS] = bar.querySelectorAll('.mc-liqbar-tot span');
  const [ratL, ratS] = bar.querySelectorAll('.mc-liqbar-ratio i');
  const tot = bar.querySelector('.mc-liqbar-tot');
  const ratio = bar.querySelector('.mc-liqbar-ratio');
  const handle = () => chart().indicators().find((h) => h.nativeType === LIQMAP_TYPE);
  const seg = (key, opts) => {
    const box = document.createElement('div');
    box.className = 'mc-liqbar-seg';
    for (const k of opts) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = k;
      b.dataset.key = key;
      b.addEventListener('click', () => handle()?.setInputs({ ...handle().inputValues(), [key]: k }));
      box.append(b);
    }
    return box;
  };
  const x = document.createElement('button');
  x.className = 'mc-liqbar-x';
  x.title = '關閉清算地圖（Alt+M）';
  x.textContent = '×';
  x.addEventListener('click', () => handle()?.remove());
  const gear = document.createElement('button');
  gear.className = 'mc-liqbar-gear';
  gear.title = '設定（顏色、顯示項目、槓桿分布）';
  gear.textContent = '⚙';
  gear.addEventListener('click', () => {
    const h = handle();
    if (h) chart().renderer?.openIndicatorSettings?.(h.id);
  });
  row.append(seg('win', Object.keys(WINDOWS)), seg('range', Object.keys(RANGES)), gear, x);
  bar.style.display = 'none';
  document.body.append(bar);
  // 控制列上按右鍵：跟圖上一樣的「設定／隱藏／移除」選單
  bar.addEventListener('contextmenu', (e) => {
    const h = handle();
    if (!h) return;
    e.preventDefault();
    showMenu(e.clientX, e.clientY, { kind: 'indicator', id: h.id, paneId: 'price' });
  });

  // 位置：預設在圖的右上角（避開價格軸）；抓標題可以拖，位置同步到雲端（prefs.js）
  let pos = null;
  pos = prefs.get('liqbar', null);
  const place = () => {
    if (bar.style.display === 'none') return;
    const r = anchor().getBoundingClientRect();
    const w = bar.offsetWidth;
    const h = bar.offsetHeight;
    // 預設：圖的上方偏右（價格軸左邊）
    // 預設：K 線圖的右上角、價格軸左邊（圖的 canvas 含價格軸，約 70px）
    const cv = anchor().querySelector('canvas')?.getBoundingClientRect() ?? r;
    let left = pos ? pos.x * window.innerWidth : cv.right - w - 76;
    let topPx = pos ? pos.y * window.innerHeight : cv.top + 8;
    left = Math.max(4, Math.min(window.innerWidth - w - 4, left));
    topPx = Math.max(4, Math.min(window.innerHeight - h - 4, topPx));
    bar.style.left = `${Math.round(left)}px`;
    bar.style.top = `${Math.round(topPx)}px`;
  };
  window.addEventListener('resize', place);
  prefs.onChange('liqbar', (v) => { pos = v ?? null; place(); }); // 別的裝置移動過
  // 開設定視窗（或任何 Vela 對話框）時先藏起來，免得蓋住視窗標題
  setInterval(() => { const d = [...document.querySelectorAll('.vela-dialog')].some((e) => e.getClientRects().length); bar.style.visibility = d ? 'hidden' : ''; }, 300);
  let drag = null;
  title.addEventListener('pointerdown', (e) => {
    const r = bar.getBoundingClientRect();
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    title.setPointerCapture(e.pointerId);
  });
  title.addEventListener('pointermove', (e) => {
    if (!drag) return;
    pos = { x: (e.clientX - drag.dx) / window.innerWidth, y: (e.clientY - drag.dy) / window.innerHeight };
    place();
  });
  title.addEventListener('pointerup', () => {
    if (!drag) return;
    drag = null;
    prefs.set('liqbar', pos);
  });

  const render = (v) => {
    const on = !!handle();
    const show = on && v !== null && !v?.notBtc; // 不是 BTC 就整條藏起來（沒有資料可以顯示）
    bar.style.display = show ? '' : 'none';
    if (!show) return;
    const inp = handle()?.inputValues() ?? {};
    bar.style.setProperty('--long', fresh(inp.longColor, DOWN));
    bar.style.setProperty('--short', fresh(inp.shortColor, UP));
    for (const b of bar.querySelectorAll('.mc-liqbar-seg button')) b.setAttribute('aria-pressed', String(inp[b.dataset.key] === b.textContent));
    const hasData = !!v?.levels?.length && !v.notBtc;
    tot.style.display = hasData ? '' : 'none';
    ratio.style.display = hasData ? '' : 'none';
    if (!v) sum.textContent = '讀取中…';
    else if (v.notBtc) sum.textContent = '只有 BTC 有清算資料，切到 BTC 就會顯示';
    else if (!v.levels?.length) sum.textContent = v.error ? `讀取資料失敗：${v.error}` : '讀取中…';
    else {
      const up2 = v.levels.reduce((a, l) => a + (l.p > v.price && l.p <= v.price * 1.02 ? l.short : 0), 0);
      const dn2 = v.levels.reduce((a, l) => a + (l.p < v.price && l.p >= v.price * 0.98 ? l.long : 0), 0);
      title.textContent = `清算地圖（估計）· ${v.source}`;
      // 多單／空單總量（依目前選的價格範圍）＋比例條
      const pct = RANGES[v.range];
      let L = 0;
      let S = 0;
      for (const l of v.levels) {
        if (pct && Math.abs(l.p / v.price - 1) > pct) continue;
        L += l.long;
        S += l.short;
      }
      const all = L + S || 1;
      totL.textContent = `多單 ${fmtUsd(L)}（${Math.round((L / all) * 100)}%）`;
      totS.textContent = `空單 ${fmtUsd(S)}（${Math.round((S / all) * 100)}%）`;
      ratL.style.width = `${(L / all) * 100}%`;
      ratS.style.width = `${(S / all) * 100}%`;
      sum.innerHTML = `從 <b>$${fmtP(v.price)}</b> 漲 2% 約清算 <b class="up">${fmtUsd(up2)}</b> 空單，跌 2% 約清算 <b class="dn">${fmtUsd(dn2)}</b> 多單`;
    }
    place();
  };
  listeners.add(render);
  const c = chart();
  c.on('indicator:added', () => render(latest));
  c.on('indicator:removed', () => setTimeout(() => render(latest), 0));
  c.on('indicator:inputs', () => render(latest));
  render(latest);
}
