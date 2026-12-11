// ETF 流量（副圖）：美國現貨加密貨幣 ETF 每日淨流入（綠柱，向上）／淨流出（紅柱，向下），單位百萬美元。
// 資料由 scripts/update_etf.py 存在 data/etf/etf_flows.json（CoinMarketCap，BTC／ETH／SOL 三種）。
//
// - BTC、ETH、SOL：各自的現貨 ETF 合計流量
// - 其他代號沒有資料：main.js 會暫時把這個指標拿掉（連同副圖），切回有資料的代號再加回來。
//
// 週 K、月 K 把這根 K 棒期間每天的流量加總。
//
// 呈現方式跟 SoSoValue、CoinGlass、Farside 的 ETF 流量圖一樣用「雙軸」：
// - 每日淨流量柱、均線：用副圖右邊的價格軸，自動縮放到目前看得到的柱子，柱子才不會被累積線壓扁
// - 累積淨流量線：自己畫（registerRendererLayer），用自己的座標（看得到的範圍內最低～最高撐滿副圖），
//   刻度寫在副圖左側、跟線同色；圖例、資料視窗照樣顯示累積值

import { registerNativeIndicator, registerRendererLayer } from '@luxalgo/vela/plugin';
import symbolList from '../symbols.json';
import { lastValues } from './indicators.js';
import { registerOverlayHit } from './interact.js';
import { UP, DOWN, fresh } from './colors.js';
import { lineInputs, lineOf, fillInput, textInputs, applyDash } from './styleInputs.js';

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
  bool('showCum', '顯示累積淨流量線（獨立座標）', true),
  bool('cumAxis', '左側顯示累積線刻度', true),
  bool('showMa', '顯示均線', true),
  int('maLength', '均線週期', 5),
  fillInput('inColor', '淨流入柱', UP),
  fillInput('outColor', '淨流出柱', DOWN),
  { key: 'barOpacity', title: '柱子不透明度（%）', type: 'int', defval: 80, min: 10, max: 100, step: 5, group: '塗色', tab: '樣式' },
  ...lineInputs('cum', '累積淨流量線', { color: '#f0b90b', width: 2 }),
  fillInput('cumFill', '累積線下方塗色', '#f0b90b00'),
  ...lineInputs('ma', '均線', { color: '#26c6da', width: 1 }),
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
        { id: `${ctx.id}-ma`, title: `均線 ${len}`, paneId: '', kind: 'line', display: inputs.showMa ? undefined : off, points: pts(inputs.showMa ? ma : []), style: lineOf(inputs, 'ma', { color: '#26c6da' }) },
        // 累積線不在這個副圖的價格軸上（自己的座標、自己畫），這條序列只給圖例和資料視窗顯示數值；
        // id 帶 anchor，interact.js 的點選判斷才會跳過它
        { id: `${ctx.id}-cum-anchor`, title: '累積', paneId: '', kind: 'line', display: { pane: false, priceScale: false, legend: !!inputs.showCum, dataWindow: !!inputs.showCum }, points: pts(inputs.showCum ? cum : []), style: lineOf(inputs, 'cum', { color: '#f0b90b', width: 2 }) },
      ];
      // 點線選取、雙擊開設定用（見 interact.js）
      const lines = [{ values: flows, kind: 'columns' }];
      if (inputs.showMa) lines.push({ values: ma, kind: 'line' });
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
        if (inputs.showMa) add(ma, lineOf(inputs, 'ma', { color: '#26c6da' }).color);
      }
      const cumStyle = lineOf(inputs, 'cum', { color: '#f0b90b', width: 2 });
      ctx.pushData?.({
        id: ctx.id,
        tags,
        cum: inputs.showCum ? cum : null,
        cumStyle,
        cumFill: inputs.cumFill ?? '#f0b90b00',
        cumAxis: inputs.cumAxis !== false,
        cumTag: inputs.lastTag !== false,
        color: inputs.tagTextColor || '#ffffff',
        size: Number(inputs.tagTextSize) || 11,
      });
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
const fmtM = (v, sign = true) => `${sign && v > 0 ? '+' : ''}${v.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}M`;
/** 累積值：上千（百萬）改用 B */
const fmtCum = (v) => (Math.abs(v) < 0.05 ? '0' : Math.abs(v) >= 1000 ? `${(v / 1000).toLocaleString('en-US', { maximumFractionDigits: 2 })}B` : `${Math.round(v)}M`);
/** 好看的刻度間距（1、2、5 × 10^n） */
function niceStep(range, n) {
  const raw = range / Math.max(1, n);
  const p = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}

// 累積線在螢幕上的位置（client 座標），給 interact.js 判斷滑鼠有沒有指到 → 手指游標、點選、雙擊開設定、右鍵選單
let cumPath = null;
const HIT = 6;
registerOverlayHit((x, y) => {
  const pts = cumPath;
  if (!pts) return null;
  for (let k = 1; k < pts.length; k++) {
    const [ax, ay] = pts[k - 1];
    const [bx, by] = pts[k];
    if (x < Math.min(ax, bx) - HIT || x > Math.max(ax, bx) + HIT) continue;
    const dx = bx - ax;
    const dy = by - ay;
    const t = dx || dy ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy))) : 0;
    if (Math.hypot(x - (ax + t * dx), y - (ay + t * dy)) <= HIT) return ETF_TYPE;
  }
  return null;
});
// 選取時累積線上也畫藍色小圓圈（跟其他線一樣，見 selection.js）
let selectedId = null;
let repaint = () => {};
window.addEventListener('mc:selection', (e) => {
  const id = e.detail?.kind === 'indicator' ? e.detail.id : null;
  if (id !== selectedId) { selectedId = id; repaint(); }
});

registerRendererLayer({
  id: ETF_TYPE,
  placement: 'top',
  create: () => {
    let canvas = null;
    let last = null;
    const draw = (args) => {
      if (!canvas) return;
      const { data, coords, scale, bounds } = args;
      const g = canvas.getContext('2d');
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, canvas.width, canvas.height);
      cumPath = null;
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
      const items = data.tags.map((t) => ({ ...t, text: fmtM(t.v), y: coords.priceToY(t.v, scale, bounds) }));

      // ---- 累積淨流量線（自己的座標）
      const cum = data.cum;
      if (cum) {
        const vis = [];
        for (let i = 0; i < cum.length; i++) {
          if (cum[i] == null) continue;
          const x = coords.logicalToX(i);
          if (x >= -40 && x <= W + 40) vis.push(i);
        }
        if (vis.length) {
          let lo = Infinity;
          let hi = -Infinity;
          for (const i of vis) { lo = Math.min(lo, cum[i]); hi = Math.max(hi, cum[i]); }
          if (hi - lo < 1) { hi += 50; lo -= 50; }
          // 上面留給圖例那一列，下面留一點空
          const y0 = top + Math.min(34, bounds.height * 0.2);
          const y1 = bottom - Math.min(14, bounds.height * 0.08);
          const yOf = (v) => y1 - ((v - lo) / (hi - lo)) * (y1 - y0);
          // 線往前後多畫一個點，捲動時線才會接到畫面邊緣
          const from = Math.max(0, vis[0] - 1);
          const to = Math.min(cum.length - 1, vis[vis.length - 1] + 1);
          const pts = [];
          for (let i = from; i <= to; i++) if (cum[i] != null) pts.push([coords.logicalToX(i), yOf(cum[i]), i]);
          const st = data.cumStyle;
          if (pts.length > 1 && data.cumFill) {
            g.beginPath();
            g.moveTo(pts[0][0], y1);
            for (const [x, y] of pts) g.lineTo(x, y);
            g.lineTo(pts[pts.length - 1][0], y1);
            g.closePath();
            g.fillStyle = data.cumFill;
            g.fill();
          }
          g.beginPath();
          pts.forEach(([x, y], k) => (k ? g.lineTo(x, y) : g.moveTo(x, y)));
          g.strokeStyle = st.color;
          g.lineWidth = st.width;
          g.lineJoin = 'round';
          applyDash(g, st.lineStyle, st.width);
          g.stroke();
          g.setLineDash([]);
          if (selectedId && selectedId === data.id) {
            const lastI = pts[pts.length - 1][2];
            g.fillStyle = '#2962ff';
            for (const [x, y, i] of pts) {
              if ((lastI - i) % 12 !== 0) continue;
              g.beginPath();
              g.arc(x, y, 3.5, 0, Math.PI * 2);
              g.fill();
            }
          }
          const cr = canvas.getBoundingClientRect();
          cumPath = pts.map(([x, y]) => [cr.left + x, cr.top + y]);

          // 左側刻度：跟線同色
          if (data.cumAxis) {
            const step = niceStep(hi - lo, Math.max(2, Math.floor((y1 - y0) / 24)));
            g.font = `${data.size}px ${FONT}`;
            g.textBaseline = 'middle';
            g.textAlign = 'left';
            for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) {
              const y = yOf(v);
              if (y < y0 - 2 || y > y1 + 2) continue;
              if (y > bottom - 48) continue; // 左下角有 Vela 的標誌
              const text = fmtCum(v);
              const w = g.measureText(text).width;
              g.fillStyle = 'rgba(19,23,34,0.75)';
              g.fillRect(4, y - data.size / 2 - 2, w + 8, data.size + 4);
              g.fillStyle = st.color;
              g.fillText(text, 8, y + 0.5);
            }
          }
          if (data.cumTag) {
            const li = vis[vis.length - 1];
            items.push({ i: li, v: cum[li], bg: st.color, text: `累積 ${fmtCum(cum[li])}`, y: yOf(cum[li]) });
          }
        }
      }

      // ---- 線尾標籤：依位置排好，再往下推開避免疊在一起
      g.font = `bold ${data.size}px ${FONT}`;
      g.textBaseline = 'middle';
      g.textAlign = 'left';
      items.forEach((t) => { t.w = g.measureText(t.text).width + 10; t.y -= H / 2; });
      items.sort((a, b) => a.y - b.y);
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
    };
    return {
      mount(c) { canvas = c; repaint = () => last && draw(last); },
      render(args) { last = args; draw(args); },
    };
  },
});
