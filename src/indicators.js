// 自訂指標（Vela 的 native indicator 外掛介面）
//
// - my.ma：主圖均線，四條（預設 20 / 60 / 120 / 240），每條可個別開關、改週期與顏色
// - my.volume：獨立副圖的成交量柱＋成交量均線（預設 20）
//
// Vela 內建的成交量是疊在主圖底部、沒有均量線，所以自己做一個放在副圖。
// RSI、MACD 直接用 Vela 內建的 'rsi'、'macd'。

import { registerNativeIndicator } from '@luxalgo/vela/plugin';

export const UP = '#089981';

/**
 * 自訂指標最近一次算出的數值，給「點線開設定」判斷點到哪條線用。
 * id → { times: Map<time, index>, lines: [{ values, kind }] }
 */
export const lastValues = new Map();
function remember(id, bars, lines) {
  lastValues.set(id, { times: new Map(bars.map((b, i) => [b.time, i])), lines });
}

/** 每條序列（series id）是線還是柱狀，給滑鼠判斷「有沒有指到」用 */
export const seriesKind = new Map();

// ---------------------------------------------------------------- 選取
// 被選取的自訂指標，在線上每隔幾根 K 棒畫一個藍色小圓圈（跟 TradingView 一樣）
export const SELECT_COLOR = '#2962ff';
const SELECT_EVERY = 12;
let selectedId = null;
const rerun = new Map(); // indicator id → 重算函式

/** 設定目前選取的指標（null = 取消選取），會讓新舊兩個指標重畫 */
export function setSelectedIndicator(id) {
  if (id === selectedId) return;
  const old = selectedId;
  selectedId = id;
  rerun.get(old)?.();
  rerun.get(id)?.();
}

/** 替每條線加一串圓圈；沒被選取時圓圈全部留空（序列的組合要固定，Vela 才會畫新加的序列） */
function withSelection(id, bars, out) {
  const on = id === selectedId;
  const last = bars.length - 1;
  const marks = out.series.filter((s) => s.kind !== 'circles').map((s) => ({
    id: `${s.id}-sel`,
    title: `${s.title}（選取）`,
    paneId: '',
    kind: 'circles',
    display: { pane: true, priceScale: false, legend: false, dataWindow: false },
    points: s.points.map((p, i) => ({ time: p.time, value: on && (last - i) % SELECT_EVERY === 0 ? p.value : null })),
    style: { color: SELECT_COLOR, width: 3, lineStyle: 'solid' },
  }));
  return { ...out, series: [...out.series, ...marks] };
}
export const DOWN = '#f23645';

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
const color = (key, title, defval) => ({ key, title, type: 'color', defval, group: '樣式' });

/** 共用的生命週期：start / onBars / setInputs 都重算一次 */
function makeIndicator(compute) {
  return () => {
    let ctx = null;
    let inputs = {};
    let paused = false;
    const run = () => {
      if (!ctx || paused) return;
      const bars = ctx.bars();
      const out = compute(bars, inputs, ctx.id);
      for (const sr of out.series) seriesKind.set(sr.id, sr.kind);
      ctx.emit(withSelection(ctx.id, bars, out));
    };
    return {
      start(c, i) { ctx = c; inputs = i; paused = false; rerun.set(c.id, run); run(); },
      onBars: run,
      onViewport() {},
      setInputs(i) { inputs = i; run(); },
      suspend() { paused = true; },
      resume() { paused = false; run(); },
      stop() {
        if (ctx) { lastValues.delete(ctx.id); rerun.delete(ctx.id); }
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
  color(`color${i + 1}`, `MA${i + 1} 顏色`, d.color),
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
        style: { color: inp[`color${n}`] || d.color, width: 1, lineStyle: 'solid' },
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
  color('upColor', '上漲', UP),
  color('downColor', '下跌', DOWN),
  color('maColor', '均量線', '#2962ff'),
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
    const up = inp.upColor || UP;
    const down = inp.downColor || DOWN;
    // 跟 TradingView 一樣：收盤 >= 開盤為上漲色
    const colors = bars.map((b) => (b.close >= b.open ? up : down) + 'b3');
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
        style: { color: inp.maColor || '#2962ff', width: 1, lineStyle: 'solid' },
      });
    }
    remember(id, bars, lines);
    return { series };
  }),
});
