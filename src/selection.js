// 選取標記：被選取的物件上每隔幾根 K 棒畫一個藍色小圓圈（跟 TradingView 一樣）
//
// - 指標（自訂的和 Vela 內建的 RSI、MACD……全部）：
//   把每個已註冊的指標類型包一層，攔下它輸出的序列，替每條線多加一條「圓圈」序列。
//   沒被選取時圓圈序列全部留空——序列的組合要一開始就固定，Vela 才會畫出來。
// - K 線：用 Vela 的繪圖層（renderer layer）在收盤價上畫圓圈。
//
// 建立 VelaWorkspace 之前呼叫 installSelectionMarks()，建立之後再呼叫 wrapIndicators()。

import {
  getNativeIndicator,
  nativeIndicatorTypes,
  registerNativeIndicator,
  registerRendererLayer,
} from '@luxalgo/vela/plugin';

export const SELECT_COLOR = '#2962ff';
const EVERY = 12; // 每幾根 K 棒一個圓圈
const LAYER = 'mc.select';
const MARKABLE = new Set(['line', 'area', 'step', 'histogram', 'columns']);

/** 每條序列（series id）是線還是柱狀，給滑鼠判斷「有沒有指到」用 */
export const seriesKind = new Map();

let selectedId = null; // 被選取的指標 id，或 'candles'
const running = new Map(); // indicator id → { ctx, last }
let getChart = () => null;

const marked = (i, last) => (last - i) % EVERY === 0;

function decorate(id, out) {
  if (!out?.series) return out;
  const on = id === selectedId;
  const marks = [];
  for (const s of out.series) {
    seriesKind.set(s.id, s.kind);
    if (!MARKABLE.has(s.kind) || !Array.isArray(s.points)) continue;
    if (s.visible === false || s.display?.pane === false) continue;
    const last = s.points.length - 1;
    marks.push({
      id: `${s.id}-sel`,
      title: `${s.title ?? ''}（選取）`,
      paneId: s.paneId ?? '',
      overlay: s.overlay,
      kind: 'circles',
      display: { pane: true, priceScale: false, legend: false, dataWindow: false },
      points: s.points.map((p, i) => ({ time: p.time, value: on && p.value != null && marked(i, last) ? p.value : null })),
      style: { color: SELECT_COLOR, width: 3, lineStyle: 'solid' },
    });
  }
  return marks.length ? { ...out, series: [...out.series, ...marks] } : out;
}

/** 呼叫物件的方法時 this 指回原物件（原物件可能用了 class 私有欄位） */
function passthrough(target, override) {
  return new Proxy(target, {
    get(t, k) {
      if (k in override) return override[k];
      const v = Reflect.get(t, k);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
}

function wrap(type) {
  const resolved = getNativeIndicator(type);
  if (!resolved) return;
  // getNativeIndicator 可能回傳「翻譯過標題的副本」，原本的定義在它的 prototype 上
  const raw = Object.prototype.hasOwnProperty.call(resolved, 'type') ? resolved : Object.getPrototypeOf(resolved);
  if (raw.mcSelectWrapped) return;
  const desc = Object.create(raw);
  Object.defineProperty(desc, 'mcSelectWrapped', { value: true });
  desc.create = (...args) => {
    const inst = raw.create(...args);
    let rec = null;
    return passthrough(inst, {
      start(ctx, inputs) {
        rec = { ctx, last: null };
        running.set(ctx.id, rec);
        const wrapped = passthrough(ctx, {
          emit(out) {
            rec.last = out;
            ctx.emit(decorate(ctx.id, out));
          },
        });
        return inst.start(wrapped, inputs);
      },
      stop() {
        if (rec && running.get(rec.ctx.id) === rec) running.delete(rec.ctx.id);
        return inst.stop();
      },
    });
  };
  registerNativeIndicator(desc);
}

function reemit(id) {
  const rec = running.get(id);
  if (!rec?.last) return;
  try {
    rec.ctx.emit(decorate(id, rec.last));
  } catch (e) {
    console.warn('選取標記重畫失敗', e);
  }
}

/** 設定目前選取的物件：指標 id、'candles'，或 null（取消選取） */
export function setSelectedMark(id) {
  if (id === selectedId) return;
  const old = selectedId;
  selectedId = id;
  reemit(old);
  reemit(id);
  if (old === 'candles' || id === 'candles') {
    try { getChart()?.rendererPort?.setNativeData?.(LAYER, { candles: id === 'candles' }); } catch {}
  }
}

/** K 線的選取圓圈 */
function candleLayer() {
  let canvas = null;
  return {
    mount(c) { canvas = c; },
    render({ bars, coords, scale, bounds }) {
      if (!canvas) return;
      const g = canvas.getContext('2d');
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, canvas.width, canvas.height);
      if (selectedId !== 'candles' || !bars?.length) return;
      const dpr = coords.dpr || 1;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const range = coords.visibleLogicalRange?.();
      const last = bars.length - 1;
      const from = Math.max(0, Math.floor(range?.from ?? 0));
      const to = Math.min(last, Math.ceil(range?.to ?? last));
      g.fillStyle = SELECT_COLOR;
      g.strokeStyle = '#ffffff';
      g.lineWidth = 1;
      for (let i = from; i <= to; i++) {
        if (!marked(i, last)) continue;
        const x = coords.logicalToX(i);
        const y = coords.priceToY(bars[i].close, scale, bounds);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        g.beginPath();
        g.arc(x, y, 3.5, 0, Math.PI * 2);
        g.fill();
        g.stroke();
      }
    },
  };
}

/** 建立 VelaWorkspace 之前呼叫：註冊 K 線的繪圖層（之後才建立的圖表才會用到它） */
export function installSelectionMarks(chartGetter) {
  getChart = chartGetter;
  registerRendererLayer({ id: LAYER, placement: 'top', create: candleLayer });
  wrapIndicators();
}

/**
 * 把目前註冊的所有指標類型包一層。Vela 的內建指標是在「建立圖表」時才（重新）註冊，
 * 所以建立 VelaWorkspace 之後、加入任何指標之前要再呼叫一次。
 */
export function wrapIndicators() {
  for (const type of nativeIndicatorTypes()) wrap(type);
}
