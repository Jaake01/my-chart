// BTC 清算地圖（估計）：以最新價格為中心，畫出哪些價位累積了多少「會被強制平倉」的多單（紅）和空單（綠），
// 以及從現價往外累計的總量。跟 Coinglass 的 Liquidation Map 同一種估計方式，不是交易所的真實掛單。
//
// 模型：在選定的時間窗（24 小時／7 天）內，每 5 分鐘未平倉量（OI）增加多少，就當作在那時的價格
// 新開了同樣多的多單和空單，依槓桿比例（10x／25x／50x／100x）算出清算價：
//   多單清算價 = 開倉價 ×（1 − 1/槓桿 + 維持保證金率），空單 = 開倉價 ×（1 + 1/槓桿 − 維持保證金率）
// OI 減少時所有還沒清算的量按比例扣掉；之後的 K 棒最高／最低價碰到的清算價就移除（已經被清算了）。
// 所以剩下的多單清算價一定在現價下面、空單在上面。
//
// 資料來源（依序嘗試）：
// 1. 幣安 BTCUSDT 永續（瀏覽器直接連 fapi.binance.com；在台灣連得到，GitHub 的伺服器在美國連不到）
// 2. OKX BTC-USDT 永續：5 分鐘 OI 由 GitHub Actions 每小時記錄到 data/futures/okx_BTCUSDT_oi5m/，
//    價格用 OKX 的即時 K 線。
//
// 開關：上方工具列的按鈕或 Alt+M，跳出一個可以拖曳的視窗。

import { registerNativeIndicator } from '@luxalgo/vela/plugin';

export const LIQMAP_TYPE = 'my.liqmap';

// 以前的版本是畫在 K 線後面的熱力圖（native indicator）。存檔裡可能還有它，留一個空殼讓舊存檔載入時不出錯，
// main.js 啟動時會把它移除。
registerNativeIndicator({
  type: LIQMAP_TYPE,
  title: 'BTC 清算熱力圖（已停用）',
  paneHint: 'price',
  overlay: true,
  inputsSchema: () => [],
  defaultInputs: () => ({}),
  create: () => ({
    start(ctx) { ctx.emit({ series: [] }); },
    onBars() {}, onViewport() {}, setInputs() {}, suspend() {}, resume() {}, stop() {},
  }),
});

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
function compute({ oi, candles }, windowMs) {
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
        for (const { L, w } of TIERS) {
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

// ---------------------------------------------------------------- 視窗

const CSS = `
.mc-liq { position: fixed; z-index: 45; width: min(960px, calc(100vw - 16px)); background: #131722; border: 1px solid #2a2e39;
  border-radius: 8px; box-shadow: 0 6px 24px rgba(0,0,0,.55); color: #d1d4dc; display: flex; flex-direction: column;
  font: 12px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, "Noto Sans TC", "Microsoft JhengHei", sans-serif; }
.mc-liq-head { display: flex; align-items: flex-start; gap: 12px; padding: 10px 12px 6px; cursor: move; user-select: none; touch-action: none; }
.mc-liq-title { font-size: 15px; font-weight: 700; color: #fff; }
.mc-liq-sub { color: #9598a1; margin-top: 3px; line-height: 1.5; }
.mc-liq-sub b { color: #fff; font-weight: 600; }
.mc-liq-sp { flex: 1; }
.mc-liq-seg { display: flex; background: #1e222d; border: 1px solid #2a2e39; border-radius: 6px; padding: 2px; cursor: default; }
.mc-liq-seg button { border: 0; background: transparent; color: #9598a1; padding: 3px 9px; border-radius: 4px; cursor: pointer; font: inherit; }
.mc-liq-seg button[aria-pressed="true"] { background: #2962ff; color: #fff; }
.mc-liq-x { border: 0; background: transparent; color: #9598a1; font-size: 18px; line-height: 1; cursor: pointer; padding: 2px 4px; }
.mc-liq-x:hover { color: #fff; }
.mc-liq-legend { display: flex; gap: 14px; padding: 0 14px; color: #b2b5be; }
.mc-liq-legend i { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: 5px; vertical-align: -1px; }
.mc-liq-legend i.ln { height: 2px; width: 14px; border-radius: 0; vertical-align: 3px; background: linear-gradient(90deg,#f23645 50%,#22ab94 50%); }
.mc-liq canvas { display: block; width: 100%; height: 330px; }
.mc-liq-foot { color: #6a6d78; padding: 2px 14px 8px; font-size: 11px; }
`;

const fmtUsd = (v) => (v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(0)}K` : `$${v.toFixed(0)}`);
const fmtP = (p) => Math.round(p).toLocaleString('en-US');
const timeStr = (t) => new Date(t).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const NICE = [1, 2, 2.5, 5, 10];
const niceStep = (raw) => {
  const e = 10 ** Math.floor(Math.log10(raw));
  return (NICE.find((n) => n * e >= raw) ?? 10) * e;
};

export function createLiqMap() {
  let el = null;
  let canvas = null;
  let timer = null;
  let state = { win: '24H', range: '全部' };
  let result = null;
  let source = '';
  let err = '';
  let hover = null;
  let loading = false;

  const segs = (key, opts) => {
    const box = document.createElement('div');
    box.className = 'mc-liq-seg';
    for (const k of Object.keys(opts)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = k;
      b.setAttribute('aria-pressed', String(state[key] === k));
      b.addEventListener('click', () => {
        state[key] = k;
        for (const o of box.children) o.setAttribute('aria-pressed', String(o.textContent === k));
        if (key === 'win') refresh(); else draw();
      });
      box.append(b);
    }
    return box;
  };

  const build = () => {
    if (!document.querySelector('#mc-liq-css')) {
      const st = document.createElement('style');
      st.id = 'mc-liq-css';
      st.textContent = CSS;
      document.head.append(st);
    }
    el = document.createElement('div');
    el.className = 'mc-liq';
    el.innerHTML = `
      <div class="mc-liq-head">
        <div><div class="mc-liq-title">比特幣清算地圖（估計）</div><div class="mc-liq-sub"></div></div>
        <div class="mc-liq-sp"></div>
      </div>
      <div class="mc-liq-legend"><span><i style="background:#f23645"></i>多單清算</span><span><i style="background:#22ab94"></i>空單清算</span><span><i class="ln"></i>從現價往外累計</span></div>
      <canvas></canvas>
      <div class="mc-liq-foot"></div>`;
    const head = el.querySelector('.mc-liq-head');
    const close = document.createElement('button');
    close.className = 'mc-liq-x';
    close.title = '關閉（Alt+M）';
    close.textContent = '×';
    close.addEventListener('click', () => api.close());
    head.append(segs('win', WINDOWS), segs('range', RANGES), close);
    canvas = el.querySelector('canvas');
    document.body.append(el);
    // 位置：預設在畫面上方中間；抓標題列可以拖曳
    const W = window.innerWidth;
    el.style.left = `${Math.max(8, (W - el.offsetWidth) / 2)}px`;
    el.style.top = '60px';
    let drag = null;
    head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      const r = el.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      head.setPointerCapture(e.pointerId);
    });
    head.addEventListener('pointermove', (e) => {
      if (!drag) return;
      el.style.left = `${Math.max(0, Math.min(window.innerWidth - 60, e.clientX - drag.dx))}px`;
      el.style.top = `${Math.max(0, Math.min(window.innerHeight - 40, e.clientY - drag.dy))}px`;
    });
    head.addEventListener('pointerup', () => { drag = null; });
    canvas.addEventListener('pointermove', (e) => { const r = canvas.getBoundingClientRect(); hover = e.clientX - r.left; draw(); });
    canvas.addEventListener('pointerleave', () => { hover = null; draw(); });
    window.addEventListener('resize', draw);
  };

  async function refresh() {
    if (!el || loading) return;
    loading = true;
    try {
      const d = await loadData(WINDOWS[state.win]);
      source = d.source;
      result = compute(d, WINDOWS[state.win]);
      err = '';
    } catch (e) {
      err = `讀取資料失敗：${e.message}`;
    } finally {
      loading = false;
    }
    draw();
  }

  function draw() {
    if (!el) return;
    const sub = el.querySelector('.mc-liq-sub');
    const foot = el.querySelector('.mc-liq-foot');
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    g.font = '11px -apple-system, BlinkMacSystemFont, Roboto, "Noto Sans TC", sans-serif';
    if (!result) {
      sub.textContent = err || '讀取中…';
      return;
    }
    const { price, levels } = result;
    const up2 = levels.reduce((s, l) => s + (l.p > price && l.p <= price * 1.02 ? l.short : 0), 0);
    const dn2 = levels.reduce((s, l) => s + (l.p < price && l.p >= price * 0.98 ? l.long : 0), 0);
    sub.innerHTML = `依價格估算的強制平倉量，以及從現價往外的累計。${state.win} · ${source}<br>`
      + `從 <b>$${fmtP(price)}</b> 上漲 2% 約會清算 <b>${fmtUsd(up2)}</b> 的空單，下跌 2% 約會清算 <b>${fmtUsd(dn2)}</b> 的多單。`
      + (err ? `<br><span style="color:#f23645">${err}</span>` : '');
    foot.textContent = `估計模型（槓桿 10x/25x/50x/100x 各佔 30/30/25/15%），不是交易所的真實掛單。未平倉量到 ${timeStr(result.lastOi)}，價格到 ${timeStr(result.lastCandle)}，每 30 秒更新。`;

    // 價格範圍
    const pct = RANGES[state.range];
    let lo;
    let hi;
    if (pct) { lo = price * (1 - pct); hi = price * (1 + pct); }
    else {
      lo = Math.min(price * 0.995, ...levels.map((l) => l.p));
      hi = Math.max(price * 1.005, ...levels.map((l) => l.p));
      // 太遠的零星價位不要把圖撐太寬
      lo = Math.max(lo, price * 0.75);
      hi = Math.min(hi, price * 1.25);
    }
    const bin = niceStep((hi - lo) / 110);
    lo = Math.floor(lo / bin) * bin;
    hi = Math.ceil(hi / bin) * bin;
    const n = Math.max(1, Math.round((hi - lo) / bin));
    const longB = new Float64Array(n);
    const shortB = new Float64Array(n);
    for (const l of levels) {
      const i = Math.floor((l.p - lo) / bin);
      if (i < 0 || i >= n) continue;
      longB[i] += l.long;
      shortB[i] += l.short;
    }
    // 累計：多單從現價往下、空單從現價往上
    const pi = Math.min(n - 1, Math.max(0, Math.floor((price - lo) / bin)));
    const cumL = new Float64Array(n);
    const cumS = new Float64Array(n);
    for (let i = pi, s = 0; i >= 0; i--) { s += longB[i]; cumL[i] = s; }
    for (let i = pi, s = 0; i < n; i++) { s += shortB[i]; cumS[i] = s; }

    const padL = 52;
    const padR = 58;
    const padT = 18;
    const padB = 24;
    const pw = W - padL - padR;
    const ph = H - padT - padB;
    const maxBar = Math.max(1, ...longB, ...shortB);
    const maxCum = Math.max(1, cumL[0], cumS[n - 1]);
    const xOf = (p) => padL + ((p - lo) / (hi - lo)) * pw;
    const yBar = (v) => padT + ph - (v / maxBar) * ph;
    const yCum = (v) => padT + ph - (v / maxCum) * ph;

    // 格線與左右刻度
    g.strokeStyle = '#1f2330';
    g.lineWidth = 1;
    g.fillStyle = '#787b86';
    g.textBaseline = 'middle';
    const ticks = 4;
    for (let i = 0; i <= ticks; i++) {
      const y = padT + (ph * i) / ticks;
      g.beginPath(); g.moveTo(padL, Math.round(y) + 0.5); g.lineTo(padL + pw, Math.round(y) + 0.5); g.stroke();
      g.textAlign = 'right';
      g.fillText(fmtUsd((maxBar * (ticks - i)) / ticks), padL - 6, y);
      g.textAlign = 'left';
      g.fillText(fmtUsd((maxCum * (ticks - i)) / ticks), padL + pw + 6, y);
    }
    // 下方價格刻度
    g.textAlign = 'center';
    g.textBaseline = 'top';
    const pStep = niceStep((hi - lo) / 10);
    for (let p = Math.ceil(lo / pStep) * pStep; p <= hi; p += pStep) g.fillText(fmtP(p), xOf(p), padT + ph + 6);

    // 累計區域
    const area = (cum, from, to, dir, color, fill) => {
      g.beginPath();
      g.moveTo(xOf(price), yCum(0));
      for (let i = from; dir > 0 ? i <= to : i >= to; i += dir) {
        const edge = dir > 0 ? lo + (i + 1) * bin : lo + i * bin;
        g.lineTo(xOf(i === pi ? price : dir > 0 ? lo + i * bin : lo + (i + 1) * bin), yCum(cum[i]));
        g.lineTo(xOf(edge), yCum(cum[i]));
      }
      const end = dir > 0 ? lo + (to + 1) * bin : lo + to * bin;
      g.strokeStyle = color;
      g.lineWidth = 1.5;
      g.stroke();
      g.lineTo(xOf(end), yCum(0));
      g.closePath();
      g.fillStyle = fill;
      g.fill();
    };
    area(cumL, pi, 0, -1, '#f23645', 'rgba(242,54,69,.08)');
    area(cumS, pi, n - 1, 1, '#22ab94', 'rgba(34,171,148,.08)');

    // 柱子
    const bw = Math.max(1, (pw / n) * 0.7);
    for (let i = 0; i < n; i++) {
      const x = xOf(lo + (i + 0.5) * bin) - bw / 2;
      if (longB[i] > 0) { g.fillStyle = '#f23645'; g.fillRect(x, yBar(longB[i]), bw, padT + ph - yBar(longB[i])); }
      if (shortB[i] > 0) { g.fillStyle = '#22ab94'; g.fillRect(x, yBar(shortB[i]), bw, padT + ph - yBar(shortB[i])); }
    }

    // 現價
    const px = Math.round(xOf(price)) + 0.5;
    g.strokeStyle = '#2962ff';
    g.setLineDash([3, 3]);
    g.beginPath(); g.moveTo(px, padT); g.lineTo(px, padT + ph); g.stroke();
    g.setLineDash([]);
    const label = fmtP(price);
    const lw = g.measureText(label).width + 10;
    g.fillStyle = '#2962ff';
    g.fillRect(px - lw / 2, 1, lw, 15);
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(label, px, 9);

    // 滑鼠所在價格的數值
    if (hover != null && hover >= padL && hover <= padL + pw) {
      const i = Math.min(n - 1, Math.max(0, Math.floor(((hover - padL) / pw) * n)));
      const p0 = lo + i * bin;
      const hx = xOf(p0 + bin / 2);
      g.strokeStyle = 'rgba(255,255,255,.25)';
      g.beginPath(); g.moveTo(hx, padT); g.lineTo(hx, padT + ph); g.stroke();
      const lines = [
        `$${fmtP(p0)} ~ $${fmtP(p0 + bin)}`,
        i < pi || (i === pi && longB[i] > 0) ? `多單清算 ${fmtUsd(longB[i])}` : `空單清算 ${fmtUsd(shortB[i])}`,
        i <= pi ? `跌到這裡累計 ${fmtUsd(cumL[i])}` : `漲到這裡累計 ${fmtUsd(cumS[i])}`,
      ];
      const tw = Math.max(...lines.map((s) => g.measureText(s).width)) + 16;
      const tx = Math.min(W - tw - 4, Math.max(4, hx + 10));
      g.fillStyle = 'rgba(30,34,45,.95)';
      g.fillRect(tx, padT + 4, tw, 52);
      g.fillStyle = '#d1d4dc';
      g.textAlign = 'left';
      g.textBaseline = 'top';
      lines.forEach((s, k) => g.fillText(s, tx + 8, padT + 10 + k * 15));
    }
  }

  const api = {
    isOpen: () => !!el,
    open() {
      if (el) return;
      build();
      draw();
      refresh();
      timer = setInterval(refresh, REFRESH_MS);
    },
    close() {
      clearInterval(timer);
      window.removeEventListener('resize', draw);
      el?.remove();
      el = null;
      api.onChange?.();
    },
    toggle() { if (el) api.close(); else { api.open(); api.onChange?.(); } },
    onChange: null,
  };
  return api;
}
