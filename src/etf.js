// ETF 流量（副圖）：美國現貨加密貨幣 ETF 每日淨流入（綠柱，向上）／淨流出（紅柱，向下），單位百萬美元。
// 資料由 scripts/update_etf.py 存在 data/etf/etf_flows.json（CoinMarketCap，BTC／ETH／SOL 三種）。
//
// - BTC、ETH、SOL：各自的現貨 ETF 合計流量
// - 其他代號沒有資料：main.js 會暫時把這個指標拿掉（連同副圖），切回有資料的代號再加回來。
//
// 週 K、月 K 把這根 K 棒期間每天的流量加總；另外可以開累積淨流量線、均線。

import { registerNativeIndicator, registerRendererLayer } from '@luxalgo/vela/plugin';
import symbolList from '../symbols.json';
import { lastValues } from './indicators.js';
import { UP, DOWN, fresh } from './colors.js';
import { lineInputs, lineOf, fillInput, textInputs } from './styleInputs.js';

export const ETF_TYPE = 'my.etfflow';

// Vela 圖上的代號（label 或 symbol）→ 資料用的幣種
const COIN_OF = new Map();
for (const s of symbolList) {
  if (s.market !== 'crypto') continue;
  const m = /(BTC|ETH|SOL)USD/i.exec(s.symbol);
  if (!m) continue;
  const coin = m[1].toLowerCase();
  COIN_OF.set(s.label ?? s.symbol.split(':').pop(), coin);
  COIN_OF.set(s.symbol, coin);
}
const coinOf = (vsym) => COIN_OF.get(String(vsym ?? '').split(':').pop()) ?? COIN_OF.get(String(vsym ?? '')) ?? null;
/** 這個代號有沒有 ETF 流量資料（main.js 用來決定要不要暫時拿掉指標） */
export const etfApplies = (vsym) => coinOf(vsym) != null;

let data = null;
function load() {
  data ??= fetch('./data/etf/etf_flows.json', { cache: 'no-cache' })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  return data;
}

const G = '設定';
const bool = (key, title, defval) => ({ key, title, type: 'bool', defval, group: G });
const int = (key, title, defval) => ({ key, title, type: 'int', defval, min: 1, max: 500, step: 1, group: G });
const schema = [
  bool('showCum', '顯示累積淨流量線', true),
  bool('showMa', '顯示均線', true),
  int('maLength', '均線週期', 5),
  fillInput('inColor', '淨流入柱', UP),
  fillInput('outColor', '淨流出柱', DOWN),
  { key: 'barOpacity', title: '柱子不透明度（%）', type: 'int', defval: 80, min: 10, max: 100, step: 5, group: '塗色', tab: '樣式' },
  ...lineInputs('cum', '累積淨流量線', { color: '#f0b90b', width: 2 }),
  ...lineInputs('ma', '均線', { color: '#2962ff', width: 1 }),
  ...lineInputs('zero', '零軸線', { color: '#4a4f5c', width: 1 }),
  { key: 'lastTag', title: '線尾顯示最新數字', type: 'bool', defval: true, group: '文字', tab: '樣式' },
  ...textInputs('tagText', '線尾標籤文字', { color: '#ffffff', size: 11 }),
];

const r1 = (v) => Math.round(v * 10) / 10; // 百萬美元取一位小數

registerNativeIndicator({
  type: ETF_TYPE,
  title: 'ETF 流量（BTC／ETH／SOL 現貨 ETF 淨流入流出）',
  shortTitle: 'ETF 流量',
  paneHint: 'new',
  overlay: false,
  inputsSchema: () => schema,
  defaultInputs: () => Object.fromEntries(schema.map((x) => [x.key, x.defval])),
  create: () => {
    let ctx = null;
    let inputs = {};
    let doc = null;
    let paused = false;
    const run = () => {
      if (!ctx || paused || !doc) return;
      const bars = ctx.bars();
      const coin = coinOf(ctx.symbol);
      const rows = (coin && doc[coin]?.rows) || [];
      // 每根 K 棒：期間內每個交易日加總（日 K 就是當天）；這根期間完全沒有資料就留空
      const flows = new Array(bars.length).fill(null);
      let j = 0;
      for (let i = 0; i < bars.length && rows.length; i++) {
        const end = i + 1 < bars.length ? bars[i + 1].time : Infinity;
        while (j < rows.length && rows[j].t < bars[i].time) j++;
        let sum = null;
        while (j < rows.length && rows[j].t < end) { sum = (sum ?? 0) + rows[j].v; j++; }
        if (sum != null) flows[i] = r1(sum / 1e6);
      }

      const pts = (vs, colors) => bars.map((b, i) => ({ time: b.time, value: vs[i], ...(colors && vs[i] != null ? { color: colors[i] } : {}) }));
      const alpha = Math.round(Math.max(10, Math.min(100, Number(inputs.barOpacity) || 80)) * 2.55).toString(16).padStart(2, '0');
      const withAlpha = (c) => (/^#[0-9a-f]{6}$/i.test(c) ? c + alpha : c);
      const up = withAlpha(fresh(inputs.inColor, UP));
      const down = withAlpha(fresh(inputs.outColor, DOWN));
      const colors = flows.map((v) => (v != null && v < 0 ? down : up));

      // 累積淨流量：從有資料的第一天開始加
      const cum = new Array(bars.length).fill(null);
      let acc = null;
      for (let i = 0; i < flows.length; i++) {
        if (flows[i] != null) acc = (acc ?? 0) + flows[i];
        if (acc != null) cum[i] = r1(acc);
      }
      const len = Math.max(1, Number(inputs.maLength) || 5);
      const ma = new Array(bars.length).fill(null);
      if (inputs.showMa) {
        const idx = flows.map((v, i) => (v == null ? -1 : i)).filter((i) => i >= 0);
        let sum = 0;
        idx.forEach((i, k) => {
          sum += flows[i];
          if (k >= len) sum -= flows[idx[k - len]];
          if (k >= len - 1) ma[i] = r1(sum / len);
        });
      }

      const off = { pane: true, legend: false, dataWindow: false, priceScale: false };
      // 序列的組合要一開始就固定（見 selection.js），所以關掉的線也照樣送，只是沒有值、不顯示在圖例
      const series = [
        { id: `${ctx.id}-flow`, title: '淨流量（百萬美元）', paneId: '', kind: 'columns', points: pts(flows, colors), style: { color: up, width: 1, lineStyle: 'solid', base: 0 } },
        { id: `${ctx.id}-ma`, title: `均線 ${len}`, paneId: '', kind: 'line', display: inputs.showMa ? undefined : off, points: pts(inputs.showMa ? ma : []), style: lineOf(inputs, 'ma', { color: '#2962ff' }) },
        { id: `${ctx.id}-cum`, title: '累積', paneId: '', kind: 'line', display: inputs.showCum ? undefined : off, points: pts(inputs.showCum ? cum : []), style: lineOf(inputs, 'cum', { color: '#f0b90b', width: 2 }) },
      ];
      // 點線選取、雙擊開設定用（見 interact.js）
      const lines = [{ values: flows, kind: 'columns' }];
      if (inputs.showMa) lines.push({ values: ma, kind: 'line' });
      if (inputs.showCum) lines.push({ values: cum, kind: 'line' });
      lastValues.set(ctx.id, { times: new Map(bars.map((b, i) => [b.time, i])), lines });

      const zero = lineOf(inputs, 'zero', { color: '#4a4f5c' });
      ctx.emit({
        shortTitle: coin ? `${coin.toUpperCase()} 現貨 ETF 淨流量` : 'ETF 流量',
        series,
        priceLines: [{ id: `${ctx.id}-zero`, paneId: '', price: 0, color: zero.color, width: zero.width, lineStyle: zero.lineStyle }],
      });

      // 線尾標籤：每條線最後一個有值的地方寫最新數字，底色跟線（柱子）同色（自己畫的圖層）
      const lastOf = (vs) => { let i = vs.length - 1; while (i >= 0 && vs[i] == null) i--; return i; };
      const tags = [];
      if (inputs.lastTag !== false) {
        const add = (vs, bg) => { const i = lastOf(vs); if (i >= 0) tags.push({ i, v: vs[i], bg }); };
        add(flows, fresh(flows[lastOf(flows)] < 0 ? inputs.outColor : inputs.inColor, flows[lastOf(flows)] < 0 ? DOWN : UP));
        if (inputs.showMa) add(ma, lineOf(inputs, 'ma', { color: '#2962ff' }).color);
        if (inputs.showCum) add(cum, lineOf(inputs, 'cum', { color: '#f0b90b' }).color);
      }
      ctx.pushData?.(tags.length ? {
        tags,
        color: inputs.tagTextColor || '#ffffff',
        size: Number(inputs.tagTextSize) || 11,
      } : null);
    };
    return {
      start(c, i) {
        ctx = c;
        inputs = i;
        paused = false;
        load().then((d) => { doc = d ?? {}; run(); });
      },
      onBars: run,
      onViewport() {},
      setInputs(i) { inputs = i; run(); },
      suspend() { paused = true; ctx?.pushData?.(null); },
      resume() { paused = false; run(); },
      stop() { if (ctx) { lastValues.delete(ctx.id); ctx.pushData?.(null); } ctx = null; },
    };
  },
});

const FONT = '-apple-system, BlinkMacSystemFont, Roboto, "Noto Sans TC", sans-serif';
const fmt = (v) => `${v > 0 ? '+' : ''}${v.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}M`;
registerRendererLayer({
  id: ETF_TYPE,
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
        if (!data) return;
        const dpr = coords.dpr || 1;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        const W = coords.width || canvas.width / dpr;
        const top = bounds.top;
        const bottom = bounds.top + bounds.height;
        const H = data.size + 6;
        g.save();
        g.beginPath();
        g.rect(0, top, W, bounds.height);
        g.clip();
        g.font = `bold ${data.size}px ${FONT}`;
        g.textBaseline = 'middle';
        g.textAlign = 'left';
        // 先依數值位置排好，再往下推開避免標籤疊在一起
        const items = data.tags.map((t) => {
          const text = fmt(t.v);
          return { ...t, text, w: g.measureText(text).width + 10, y: coords.priceToY(t.v, scale, bounds) - H / 2 };
        }).sort((a, b) => a.y - b.y);
        let prev = -Infinity;
        for (const t of items) {
          t.y = Math.min(bottom - H - 1, Math.max(top + 1, t.y, prev + H + 2));
          prev = t.y;
        }
        for (const t of items) {
          const x = Math.min(W - t.w - 4, coords.logicalToX(t.i) + 8);
          if (x < -t.w) continue;
          g.fillStyle = t.bg;
          g.beginPath();
          g.roundRect?.(x, t.y, t.w, H, 3) ?? g.rect(x, t.y, t.w, H);
          g.fill();
          g.fillStyle = data.color;
          g.fillText(t.text, x + 5, t.y + H / 2 + 0.5);
        }
        g.restore();
      },
    };
  },
});
