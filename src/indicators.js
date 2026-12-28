// 自訂指標（Vela 的 native indicator 外掛介面）
//
// - my.ma：主圖均線，四條（預設 20 / 60 / 120 / 240），每條可個別開關、改週期與顏色
// - my.volume：獨立副圖的成交量柱＋成交量均線（預設 20）
// - my.costbasis：BTC 持有者成本（鏈上資料）
// - my.vwapcost：成交量加權成本（短／中／長期），所有代號都能用
//
// Vela 內建的成交量是疊在主圖底部、沒有均量線，所以自己做一個放在副圖。
// RSI、MACD 直接用 Vela 內建的 'rsi'、'macd'。

import { registerNativeIndicator, registerRendererLayer } from '@luxalgo/vela/plugin';
import { lineInputs, fillInput, textInputs, lineOf } from './styleInputs.js';

export { UP, DOWN } from './colors.js';
import { UP, DOWN, fresh } from './colors.js';

/**
 * 自訂指標最近一次算出的數值，給「點線開設定」判斷點到哪條線用。
 * id → { times: Map<time, index>, lines: [{ values, kind }] }
 */
export const lastValues = new Map();
function remember(id, bars, lines) {
  lastValues.set(id, { times: new Map(bars.map((b, i) => [b.time, i])), lines });
}


function sma(values, len) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  let n = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    sum += Number.isFinite(v) ? v : 0;
    n++;
    if (i >= len) {
      const old = values[i - len];
      sum -= Number.isFinite(old) ? old : 0;
      n--;
    }
    if (n === len) out[i] = sum / len;
  }
  return out;
}

const points = (bars, values, colors) =>
  bars.map((b, i) => {
    const v = values[i];
    const p = { time: b.time, value: v != null && Number.isFinite(v) ? v : null };
    if (colors) p.color = colors[i];
    return p;
  });

const int = (key, title, defval, group = '設定') => ({ key, title, type: 'int', defval, min: 1, max: 5000, step: 1, group });
const bool = (key, title, defval, group = '設定') => ({ key, title, type: 'bool', defval, group });

/** 共用的生命週期：start / onBars / setInputs 都重算一次 */
function makeIndicator(compute) {
  return () => {
    let ctx = null;
    let inputs = {};
    let paused = false;
    const run = () => {
      if (!ctx || paused) return;
      ctx.emit(compute(ctx.bars(), inputs, ctx.id));
    };
    return {
      start(c, i) { ctx = c; inputs = i; paused = false; run(); },
      onBars: run,
      onViewport() {},
      setInputs(i) { inputs = i; run(); },
      suspend() { paused = true; },
      resume() { paused = false; run(); },
      stop() {
        if (ctx) lastValues.delete(ctx.id);
        ctx = null;
      },
    };
  };
}

// ---------------------------------------------------------------- 均線
export const MA_DEFAULTS = [
  { len: 20, color: '#f5c518', name: '月線' },
  { len: 60, color: '#2ec4b6', name: '季線' },
  { len: 120, color: '#c77dff', name: '半年線' },
  { len: 240, color: '#ff6b6b', name: '年線' },
];

const maSchema = MA_DEFAULTS.flatMap((d, i) => [
  bool(`show${i + 1}`, `顯示 MA${i + 1}（${d.name}）`, true),
  int(`len${i + 1}`, `MA${i + 1} 週期`, d.len),
  ...lineInputs(`ma${i + 1}`, `MA${i + 1}（${d.name}）`, { color: d.color, colorKey: `color${i + 1}` }),
]);

registerNativeIndicator({
  type: 'my.ma',
  title: '均線 MA（20 / 60 / 120 / 240）',
  shortTitle: 'MA',
  paneHint: 'price',
  overlay: true,
  waitsForHistory: true,
  inputsSchema: () => maSchema,
  defaultInputs: () => Object.fromEntries(maSchema.map((s) => [s.key, s.defval])),
  create: makeIndicator((bars, inp, id) => {
    const closes = bars.map((b) => b.close);
    const series = [];
    const lines = [];
    MA_DEFAULTS.forEach((d, i) => {
      const n = i + 1;
      if (inp[`show${n}`] === false) return;
      const len = Number(inp[`len${n}`]) || d.len;
      const vals = sma(closes, len);
      lines.push({ values: vals, kind: 'line' });
      series.push({
        id: `${id}-ma${n}`,
        title: `MA${len}`,
        paneId: '',
        kind: 'line',
        points: points(bars, vals),
        style: lineOf(inp, `ma${n}`, { color: d.color }, `color${n}`),
      });
    });
    remember(id, bars, lines);
    return { series };
  }),
});

// ---------------------------------------------------------------- 成交量＋均量
const volSchema = [
  int('maLength', '均量週期', 20),
  bool('showMa', '顯示均量線', true),
  fillInput('upColor', '上漲量柱', UP),
  fillInput('downColor', '下跌量柱', DOWN),
  { key: 'barOpacity', title: '量柱不透明度（%）', type: 'int', defval: 70, min: 10, max: 100, step: 5, group: '塗色', tab: '樣式' },
  ...lineInputs('ma', '均量線', { color: '#2962ff', colorKey: 'maColor' }),
];

registerNativeIndicator({
  type: 'my.volume',
  title: '成交量＋均量',
  shortTitle: '成交量',
  paneHint: 'new',
  overlay: false,
  inputsSchema: () => volSchema,
  defaultInputs: () => Object.fromEntries(volSchema.map((s) => [s.key, s.defval])),
  create: makeIndicator((bars, inp, id) => {
    // 取整數：圖例和數值不會出現一長串小數（BTC 成交量 30,508.98 → 30,509）
    const vols = bars.map((b) => (Number.isFinite(b.volume) ? Math.round(b.volume) : null));
    const up = fresh(inp.upColor, UP);
    const down = fresh(inp.downColor, DOWN);
    // 跟 TradingView 一樣：收盤 >= 開盤為上漲色
    const alpha = Math.round(Math.max(10, Math.min(100, Number(inp.barOpacity) || 70)) * 2.55).toString(16).padStart(2, '0');
    const withAlpha = (c) => (/^#[0-9a-f]{6}$/i.test(c) ? c + alpha : c); // 已經自帶透明度的顏色就照用
    const colors = bars.map((b) => withAlpha(b.close >= b.open ? up : down));
    const series = [
      {
        id: `${id}-vol`,
        title: '成交量',
        paneId: '',
        kind: 'columns',
        points: points(bars, vols, colors),
        style: { color: up, width: 1, lineStyle: 'solid', base: 0 },
      },
    ];
    const lines = [{ values: vols, kind: 'columns' }];
    if (inp.showMa !== false) {
      const len = Number(inp.maLength) || 20;
      const ma = sma(vols, len).map((v) => (v == null ? null : Math.round(v)));
      lines.push({ values: ma, kind: 'line' });
      series.push({
        id: `${id}-volma`,
        title: `均量 ${len}`,
        paneId: '',
        kind: 'line',
        points: points(bars, ma),
        style: lineOf(inp, 'ma', { color: '#2962ff' }, 'maColor'),
      });
    }
    remember(id, bars, lines);
    return { series };
  }),
});

// ---------------------------------------------------------------- BTC 持有者成本（整體／短期／長期）
// 資料由 scripts/update_onchain.py 每天抓 Bitview，存在 data/onchain/BTC_cost_basis.json。
// 只在 BTC 的圖上畫；其他代號加了也不會出現線。
export const COST_TYPE = 'my.costbasis';
const COST_LINES = [
  { key: 'realized', name: '整體持有成本', tag: '整體成本', color: '#ffb300' },
  { key: 'sth', name: '短期持有者成本', tag: '短期持有者', color: '#ef5350' },
  { key: 'lth', name: '長期持有者成本', tag: '長期持有者', color: '#42a5f5' },
];
const costSchema = [
  ...COST_LINES.flatMap((d) => [
    bool(`show_${d.key}`, `顯示${d.name}`, true),
    ...lineInputs(`line_${d.key}`, d.name, { color: d.color, width: 2, colorKey: `color_${d.key}` }),
  ]),
  { ...bool('tags', '線尾標示名稱', true, '文字'), tab: '樣式' },
  ...textInputs('tagText', '線尾標籤文字', { color: '#131722', size: 11 }),
];

let costData = null;
function loadCost() {
  costData ??= fetch('./data/onchain/BTC_cost_basis.json', { cache: 'no-cache' })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => (d?.rows?.length ? d.rows : null))
    .catch(() => null);
  return costData;
}

/** 每根 K 棒取「這根 K 棒最後一天」的值（週 K、月 K 取期末；日內 K 取當天） */
function costValues(bars, rows, key) {
  const out = new Array(bars.length).fill(null);
  let j = -1;
  for (let i = 0; i < bars.length; i++) {
    const end = i + 1 < bars.length ? bars[i + 1].time - 1 : Infinity;
    while (j + 1 < rows.length && rows[j + 1].t <= end) j++;
    // 資料跟 K 棒差太多天（例如資料還沒更新到）就不畫，避免拉出一條假的水平線
    if (j >= 0 && rows[j][key] != null && bars[i].time - rows[j].t < 40 * 86_400_000) out[i] = rows[j][key];
  }
  return out;
}

/** 給策略回測用：跟 bars 對齊的 BTC 持有者成本（key：realized／sth／lth；不是 BTC 回傳 null） */
export const costApplies = (vsym) => /BTC/i.test(String(vsym ?? ''));
export async function costSeries(bars, vsym, key) {
  if (!costApplies(vsym)) return null;
  const rows = await loadCost();
  return rows ? costValues(bars, rows, key) : null;
}

registerNativeIndicator({
  type: COST_TYPE,
  title: 'BTC 持有者成本（整體／短期／長期）',
  shortTitle: '持有者成本（整體／短期／長期）',
  paneHint: 'price',
  overlay: true,
  inputsSchema: () => costSchema,
  defaultInputs: () => Object.fromEntries(costSchema.map((s) => [s.key, s.defval])),
  create: () => {
    let ctx = null;
    let inputs = {};
    let rows = null;
    let paused = false;
    // 資料載入前不 emit：Vela 第一次 emit 時決定有哪些線，之後的 emit 只更新那些線
    const run = () => {
      if (!ctx || paused || !rows) return;
      const bars = ctx.bars();
      const series = [];
      const tags = [];
      if (/BTC/i.test(ctx.symbol)) {
        for (const d of COST_LINES) {
          if (inputs[`show_${d.key}`] === false) continue;
          const vals = costValues(bars, rows, d.key);
          let last = vals.length - 1;
          while (last >= 0 && vals[last] == null) last--;
          if (last >= 0) tags.push({ text: d.tag, color: inputs[`color_${d.key}`] || d.color, i: last, v: vals[last] });
          series.push({
            id: `${ctx.id}-${d.key}`,
            title: d.name,
            paneId: '',
            kind: 'line',
            points: points(bars, vals),
            style: lineOf(inputs, `line_${d.key}`, { color: d.color, width: 2 }, `color_${d.key}`),
          });
        }
      }
      ctx.emit({ series });
      ctx.pushData?.(inputs.tags === false ? null : { tags, textColor: inputs.tagTextColor || '#131722', textSize: Number(inputs.tagTextSize) || 11 });
    };
    return {
      start(c, i) {
        ctx = c;
        inputs = i;
        paused = false;
        loadCost().then((r) => { rows = r ?? []; run(); });
      },
      onBars: run,
      onViewport() {},
      setInputs(i) { inputs = i; run(); },
      suspend() { paused = true; },
      resume() { paused = false; run(); },
      stop() { ctx?.pushData?.(null); ctx = null; },
    };
  },
});

// 線尾的名稱標籤：「整體成本 51,892」，顏色跟線一樣；三個標籤太近時上下錯開。
// 持有者成本、成交量加權成本共用（layer id 要跟指標 type 一樣，pushData 才送得到）
const registerTagLayer = (id) => registerRendererLayer({
  id,
  placement: 'top',
  create: () => {
    let canvas = null;
    return {
      mount(c) { canvas = c; },
      render({ data, coords, scale, bounds }) {
        if (!canvas) return;
        const g = canvas.getContext('2d');
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.clearRect(0, 0, canvas.width, canvas.height);
        if (!data?.tags?.length) return;
        const dpr = coords.dpr || 1;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        const W = coords.width || canvas.width / dpr;
        const size = data.textSize || 11;
        g.font = `bold ${size}px -apple-system, BlinkMacSystemFont, Roboto, "Noto Sans TC", sans-serif`;
        const H = size + 5;
        const items = data.tags
          .map((t) => {
            // 低價（0050 約 90）要留小數，高價（BTC、指數）取整數
            const text = `${t.text} ${t.v.toLocaleString('en-US', { maximumFractionDigits: t.v >= 1000 ? 0 : t.v >= 10 ? 2 : 4 })}`;
            const w = g.measureText(text).width + 10;
            const x = Math.min(W - w - 4, coords.logicalToX(t.i) + 8);
            return { ...t, text, w, x, y: coords.priceToY(t.v, scale, bounds) - H / 2 };
          })
          .filter((t) => t.y > bounds.top - H && t.y < bounds.top + bounds.height && t.x > -t.w)
          .sort((a, b) => a.y - b.y);
        for (let k = 1; k < items.length; k++) items[k].y = Math.max(items[k].y, items[k - 1].y + H + 2);
        for (const t of items) {
          g.fillStyle = t.color;
          g.beginPath();
          g.roundRect?.(t.x, t.y, t.w, H, 3) ?? g.rect(t.x, t.y, t.w, H);
          g.fill();
          g.fillStyle = data.textColor || '#131722';
          g.textAlign = 'left';
          g.textBaseline = 'middle';
          g.fillText(t.text, t.x + 5, t.y + H / 2 + 0.5);
        }
      },
    };
  },
});
registerTagLayer(COST_TYPE);

// ---------------------------------------------------------------- 成交量加權成本（短／中／長期）
// 股票、指數沒有鏈上資料，算不出真正的持有者成本；這裡用「過去 N 根 K 棒的成交量加權平均價」估算
// 這段期間買進的人平均成本（典型價 (高+低+收)/3 × 成交量）。預設短期 20、中期 60、長期 240 根。
// 沒有成交量的商品（部分指數、匯率）改用典型價的簡單平均。所有代號都能用。
export const VWAP_COST_TYPE = 'my.vwapcost';
const VWAP_LINES = [
  { key: 'short', name: '短期成本', len: 20, color: '#ef5350' },
  { key: 'mid', name: '中期成本', len: 60, color: '#ffb300' },
  { key: 'long', name: '長期成本', len: 240, color: '#42a5f5' },
];
const vwapSchema = [
  ...VWAP_LINES.flatMap((d) => [
    bool(`show_${d.key}`, `顯示${d.name}`, true),
    int(`len_${d.key}`, `${d.name}週期（K 棒數）`, d.len),
    ...lineInputs(`line_${d.key}`, d.name, { color: d.color, width: 2 }),
  ]),
  { ...bool('tags', '線尾標示名稱', true, '文字'), tab: '樣式' },
  ...textInputs('tagText', '線尾標籤文字', { color: '#131722', size: 11 }),
];

/** 滾動 N 根的成交量加權平均價；這段期間成交量全是 0 就用典型價的平均 */
function rollingVwap(bars, len) {
  const out = new Array(bars.length).fill(null);
  let pv = 0;
  let v = 0;
  let p = 0;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const tp = (b.high + b.low + b.close) / 3;
    const vol = Number.isFinite(b.volume) && b.volume > 0 ? b.volume : 0;
    pv += tp * vol; v += vol; p += tp;
    if (i >= len) {
      const o = bars[i - len];
      const otp = (o.high + o.low + o.close) / 3;
      const ovol = Number.isFinite(o.volume) && o.volume > 0 ? o.volume : 0;
      pv -= otp * ovol; v -= ovol; p -= otp;
    }
    if (i >= len - 1) out[i] = v > 0 ? pv / v : p / len;
  }
  return out;
}

registerNativeIndicator({
  type: VWAP_COST_TYPE,
  title: '成交量加權成本（短期／中期／長期）',
  shortTitle: '加權成本（短／中／長）',
  paneHint: 'price',
  overlay: true,
  waitsForHistory: true,
  inputsSchema: () => vwapSchema,
  defaultInputs: () => Object.fromEntries(vwapSchema.map((x) => [x.key, x.defval])),
  create: () => {
    let ctx = null;
    let inputs = {};
    let paused = false;
    const run = () => {
      if (!ctx || paused) return;
      const bars = ctx.bars();
      const series = [];
      const tags = [];
      const lines = [];
      for (const d of VWAP_LINES) {
        if (inputs[`show_${d.key}`] === false) continue;
        const len = Math.max(1, Number(inputs[`len_${d.key}`]) || d.len);
        const vals = rollingVwap(bars, len);
        lines.push({ values: vals, kind: 'line' });
        const st = lineOf(inputs, `line_${d.key}`, { color: d.color, width: 2 });
        const last = vals.length - 1;
        if (last >= 0 && vals[last] != null) tags.push({ text: d.name, color: st.color, i: last, v: vals[last] });
        series.push({ id: `${ctx.id}-${d.key}`, title: `${d.name} ${len}`, paneId: '', kind: 'line', points: points(bars, vals), style: st });
      }
      remember(ctx.id, bars, lines);
      ctx.emit({ series });
      ctx.pushData?.(inputs.tags === false ? null : { tags, textColor: inputs.tagTextColor || '#131722', textSize: Number(inputs.tagTextSize) || 11 });
    };
    return {
      start(c, i) { ctx = c; inputs = i; paused = false; run(); },
      onBars: run,
      onViewport() {},
      setInputs(i) { inputs = i; run(); },
      suspend() { paused = true; },
      resume() { paused = false; run(); },
      stop() { if (ctx) { lastValues.delete(ctx.id); ctx.pushData?.(null); } ctx = null; },
    };
  },
});
registerTagLayer(VWAP_COST_TYPE);
