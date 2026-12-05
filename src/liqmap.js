// BTC 清算熱力圖（估計模型，不是交易所的真實資料）
//
// 資料：data/futures/binance_BTCUSDT_oi_compact.json，幣安 BTCUSDT 永續合約每小時的未平倉量（OI）和價格，
// 由 scripts/update_futures.py 每天更新。
//
// 模型（跟 Coinglass 這類「清算地圖」的想法一樣）：
// 1. 每小時 OI 增加多少，就當作在那個小時的價格新開了這麼多多單、也新開了同樣多的空單
//    （一張合約一定是一邊多一邊空）。
// 2. 這些新倉位依設定的比例分成 10x / 25x / 50x / 100x 槓桿，算出各自的清算價：
//    多單 = 開倉價 ×（1 − 1/槓桿 + 維持保證金率），空單 = 開倉價 ×（1 + 1/槓桿 − 維持保證金率）。
// 3. OI 減少時，代表有人平倉：所有還沒清算的量按比例減少。另外整體隨時間衰減（半衰期可設定），
//    反映老倉位慢慢被平掉。
// 4. 價格碰到清算價（用每小時價格，以及每根 K 棒的最高／最低價），那一格就清空。
// 5. 每根 K 棒收盤時記下當下「還沒被清算」的量，畫成這根 K 棒那一欄的熱力圖：越亮代表那個價位堆了越多潛在清算。
//
// 畫法：native indicator（my.liqmap）算好後用 pushData 交給同名的 renderer layer，畫在 K 線下面。

import { registerNativeIndicator, registerRendererLayer } from '@luxalgo/vela/plugin';

export const LIQMAP_TYPE = 'my.liqmap';
const DATA_URL = './data/futures/binance_BTCUSDT_oi_compact.json';

// 價格格子：等比（每格 0.5%），涵蓋 1,000 ~ 1,000,000
const P_MIN = 1000;
const RATIO = 1.005;
const LN_R = Math.log(RATIO);
const NBINS = Math.ceil(Math.log(1_000_000 / P_MIN) / LN_R);
const binOf = (p) => Math.max(0, Math.min(NBINS - 1, Math.floor(Math.log(p / P_MIN) / LN_R)));
const binLow = (b) => P_MIN * RATIO ** b;
// 每根 K 棒只存收盤價上下這個倍數範圍內的格子（更遠的幾乎不會出現在畫面上）
const KEEP = 1.7;

const MM = 0.004; // 維持保證金率（約 0.4%）
const LEVERAGES = [10, 25, 50, 100];
const HOUR = 3_600_000;

let dataPromise = null;
function loadData() {
  dataPromise ??= fetch(DATA_URL, { cache: 'no-cache' })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  return dataPromise;
}

/** 跑一遍模型，回傳每根 K 棒一欄：{ time, row0, values: Float32Array } */
function compute(bars, data, inp) {
  const weightsRaw = LEVERAGES.map((L) => Math.max(0, Number(inp[`w${L}`]) || 0));
  const wsum = weightsRaw.reduce((a, b) => a + b, 0) || 1;
  const tiers = LEVERAGES.map((L, i) => ({
    w: weightsRaw[i] / wsum,
    longK: 1 - 1 / L + MM,
    shortK: 1 + 1 / L - MM,
  })).filter((t) => t.w > 0);
  const halfLifeDays = Number(inp.halfLife) || 0;
  const hourDecay = halfLifeDays > 0 ? 0.5 ** (1 / (halfLifeDays * 24)) : 1;

  // 存的值 = 真實值 / S；整體縮放（平倉、衰減）只改 S，不用每格去乘
  const longs = new Float64Array(NBINS);
  const shorts = new Float64Array(NBINS);
  let S = 1;
  let maxL = -1; // 多單清算價都在現價下面：這個 index 以上一定是 0
  let minS = NBINS; // 空單清算價都在現價上面：這個 index 以下一定是 0
  const rescale = (f) => {
    S *= f;
    if (S < 1e-200) {
      for (let i = 0; i < NBINS; i++) { longs[i] *= S; shorts[i] *= S; }
      S = 1;
    }
  };
  const clearDown = (price) => { // 價格跌到 price：清掉 price 以上的多單
    const b = binOf(price);
    for (let i = b; i <= maxL; i++) longs[i] = 0;
    if (b <= maxL) maxL = b - 1;
  };
  const clearUp = (price) => { // 價格漲到 price：清掉 price 以下的空單
    const b = binOf(price);
    for (let i = minS; i <= b; i++) shorts[i] = 0;
    if (b >= minS) minS = b + 1;
  };

  const { t0, step, price, oi } = data;
  const n = price.length;
  let h = 0;
  let prevOi = null;
  const cols = [];
  const stepHour = (i) => {
    const p = price[i];
    const o = oi[i];
    rescale(hourDecay);
    if (p == null || o == null) return;
    if (prevOi != null) {
      const d = o - prevOi;
      if (d > 0) {
        for (const t of tiers) {
          const v = (d * t.w) / S;
          const bl = binOf(p * t.longK);
          const bs = binOf(p * t.shortK);
          longs[bl] += v;
          shorts[bs] += v;
          if (bl > maxL) maxL = bl;
          if (bs < minS) minS = bs;
        }
      } else if (d < 0 && prevOi > 0) {
        rescale(Math.max(0, o / prevOi));
      }
    }
    prevOi = o;
    clearDown(p);
    clearUp(p);
  };

  const firstT = t0;
  for (let i = 0; i < bars.length; i++) {
    const end = i + 1 < bars.length ? bars[i + 1].time : bars[i].time + 86_400_000;
    // 這根 K 棒期間的每個小時
    while (h < n && t0 + h * step < end) { stepHour(h); h++; }
    if (end <= firstT) continue; // 還沒有 OI 資料
    const b = bars[i];
    clearDown(b.low);
    clearUp(b.high);
    const lo = binOf(b.close / KEEP);
    const hi = binOf(b.close * KEEP);
    const values = new Float32Array(hi - lo + 1);
    let any = false;
    for (let k = lo; k <= hi; k++) {
      const v = (longs[k] + shorts[k]) * S;
      if (v > 0) { values[k - lo] = v; any = true; }
    }
    cols.push({ time: b.time, row0: lo, values: any ? values : null });
  }
  return cols;
}

// ---------------------------------------------------------------- 指標（設定、開關、計算）

const num = (key, title, defval, min, max, step = 1) => ({ key, title, type: 'int', defval, min, max, step, group: '模型' });
const schema = [
  num('w10', '10x 槓桿佔比（%）', 30, 0, 100),
  num('w25', '25x 槓桿佔比（%）', 30, 0, 100),
  num('w50', '50x 槓桿佔比（%）', 25, 0, 100),
  num('w100', '100x 槓桿佔比（%）', 15, 0, 100),
  num('halfLife', '倉位半衰期（天，0 = 不衰減）', 60, 0, 3650),
  { key: 'intensity', title: '亮度', type: 'int', defval: 60, min: 1, max: 100, step: 1, group: '樣式' },
];

registerNativeIndicator({
  type: LIQMAP_TYPE,
  title: 'BTC 清算熱力圖（估計）',
  shortTitle: '清算熱力圖',
  paneHint: 'price',
  overlay: true,
  inputsSchema: () => schema,
  defaultInputs: () => Object.fromEntries(schema.map((s) => [s.key, s.defval])),
  create: () => {
    let ctx = null;
    let inputs = {};
    let data;
    let paused = false;
    const run = () => {
      if (!ctx || paused || data === undefined) return;
      let payload = null;
      if (data && /BTC/i.test(ctx.symbol)) {
        const t = performance.now();
        const cols = compute(ctx.bars(), data, inputs);
        payload = { cols, intensity: Number(inputs.intensity) || 60, ms: performance.now() - t };
      }
      ctx.pushData(payload);
      ctx.emit({ series: [] });
    };
    return {
      start(c, i) {
        ctx = c;
        inputs = i;
        paused = false;
        ctx.setStatus?.('loading');
        loadData().then((d) => { data = d; ctx?.setStatus?.('idle'); run(); });
      },
      onBars: run,
      onViewport() {},
      setInputs(i) { inputs = i; run(); },
      suspend() { paused = true; ctx?.pushData(null); },
      resume() { paused = false; run(); },
      stop() { ctx?.pushData(null); ctx = null; },
    };
  },
});

// ---------------------------------------------------------------- 畫圖

// 顏色：透明 → 深紫 → 藍 → 青綠 → 綠 → 黃（越亮越多）
const STOPS = [
  [0.0, [68, 1, 84, 0]],
  [0.15, [72, 35, 116, 0.35]],
  [0.35, [49, 104, 142, 0.55]],
  [0.55, [33, 145, 140, 0.7]],
  [0.75, [94, 201, 98, 0.8]],
  [1.0, [253, 231, 37, 0.9]],
];
const LUT = Array.from({ length: 64 }, (_, i) => {
  const x = i / 63;
  let k = 1;
  while (k < STOPS.length - 1 && STOPS[k][0] < x) k++;
  const [x0, c0] = STOPS[k - 1];
  const [x1, c1] = STOPS[k];
  const f = (x - x0) / (x1 - x0 || 1);
  const c = c0.map((v, j) => v + (c1[j] - v) * f);
  return `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${c[3].toFixed(3)})`;
});

registerRendererLayer({
  id: LIQMAP_TYPE,
  placement: 'below-data',
  create: () => {
    let canvas = null;
    return {
      mount(c) { canvas = c; },
      render({ data, coords, scale, bounds }) {
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const cols = data?.cols;
        if (!cols?.length) return;
        const dpr = coords.dpr || 1;
        const W = canvas.width / dpr;
        const H = canvas.height / dpr;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        // 找出畫面上看得到的欄和它們的 x 範圍
        const vis = [];
        for (let i = 0; i < cols.length; i++) {
          const c = cols[i];
          if (!c.values) continue;
          const x0 = coords.timeToX(c.time);
          const x1 = i + 1 < cols.length ? coords.timeToX(cols[i + 1].time) : x0 + (i > 0 ? x0 - coords.timeToX(cols[i - 1].time) : 6);
          if (!Number.isFinite(x0) || !Number.isFinite(x1)) continue;
          const sp = Math.max(1, Math.abs(x1 - x0)); // K 棒間距：這一欄以 K 棒為中心，左右各半格
          const left = x0 - sp / 2;
          const right = x0 + sp / 2;
          if (right < 0 || left > W) continue;
          vis.push({ c, left, right });
        }
        if (!vis.length) return;

        // 每一格的 y 座標（同一個價格格子在每欄都一樣，先算好）
        const yCache = new Map();
        const yOf = (b) => {
          let y = yCache.get(b);
          if (y === undefined) { y = coords.priceToY(binLow(b), scale, bounds); yCache.set(b, y); }
          return y;
        };

        // 色階上限：畫面內數值的高分位數，亮度越高上限越低
        const sample = [];
        for (const { c } of vis) {
          for (let k = 0; k < c.values.length; k++) {
            const v = c.values[k];
            if (v <= 0) continue;
            const y = yOf(c.row0 + k);
            if (y >= -2 && y <= H + 2) sample.push(v);
          }
        }
        if (!sample.length) return;
        sample.sort((a, b) => a - b);
        const intensity = Math.max(1, Math.min(100, data.intensity || 60));
        const q = 0.9995 - (intensity / 100) * 0.05; // 亮度 60 → 第 97 百分位以上才是最亮的黃色
        const vmax = sample[Math.min(sample.length - 1, Math.floor(sample.length * q))] || sample.at(-1);

        for (const { c, left, right } of vis) {
          const w = right - left + 0.5; // 多 0.5px 避免欄之間出現縫
          for (let k = 0; k < c.values.length; k++) {
            const v = c.values[k];
            if (v <= 0) continue;
            const x = Math.min(1, v / vmax) ** 1.3; // 中低量偏暗，只有真正堆很多的地方才亮
            const li = Math.round(x * 63);
            if (li < 2) continue; // 太少的不畫，背景保持乾淨
            const b = c.row0 + k;
            const yTop = yOf(b + 1);
            const yBot = yOf(b);
            if (yBot < 0 || yTop > H) continue;
            ctx.fillStyle = LUT[li];
            ctx.fillRect(left, yTop, w, Math.max(1, yBot - yTop + 0.5));
          }
        }
      },
    };
  },
});
