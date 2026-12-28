// 恐慌貪婪指數（副圖）：0–100 的折線，背景分五段色帶（極度恐懼／恐懼／中性／貪婪／極度貪婪），
// 左側寫區段名稱，線尾標出最新值和分級。資料由 scripts/update_sentiment.py 存在 data/sentiment/fear_greed.json。
//
// - 加密貨幣（BTC 等）：alternative.me 的 Crypto Fear & Greed Index
// - 標普 500：CNN Fear & Greed Index；CNN 沒有值的日子用自算的（設定裡可以改成只用 CNN、只用自算，或兩條都畫）
// - 台股（0050、加權指數）：自算（加權指數動能／52 週位置／RSI／波動率／融資）
// - 其他代號沒有資料：main.js 會暫時把這個指標拿掉（連同副圖），切回有資料的代號再加回來。
//
// 週 K、月 K 取每根 K 棒最後一天的值。

import { registerNativeIndicator, registerRendererLayer } from '@luxalgo/vela/plugin';
import symbolList from '../symbols.json';
import { lastValues } from './indicators.js';
import { lineInputs, lineOf, fillInput, textInputs } from './styleInputs.js';

export const FNG_TYPE = 'my.feargreed';

// Vela 圖上的代號（label 或 symbol）→ 市場
const MARKET_OF = new Map();
for (const s of symbolList) {
  const m = s.market === 'crypto' ? 'crypto' : s.symbol === '^GSPC' ? 'us' : s.symbol === '0050.TW' || s.symbol === '^TWII' ? 'tw' : null;
  if (!m) continue;
  MARKET_OF.set(s.label ?? s.symbol.split(':').pop(), m);
  MARKET_OF.set(s.symbol, m);
}
const marketOf = (vsym) => MARKET_OF.get(String(vsym ?? '').split(':').pop()) ?? MARKET_OF.get(String(vsym ?? '')) ?? null;
/** 這個代號有沒有恐慌貪婪資料（main.js 用來決定要不要暫時拿掉指標） */
export const fngApplies = (vsym) => marketOf(vsym) != null;

const MARKET_NAME = { crypto: '加密貨幣', us: '標普500', tw: '台股' };

let data = null;
function load() {
  data ??= fetch('./data/sentiment/fear_greed.json', { cache: 'no-cache' })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  return data;
}

// 五個區段：門檻 t1～t4 可以在設定裡改
const ZONES = [
  { key: 'z1', name: '極度恐懼', color: '#d32f2f' },
  { key: 'z2', name: '恐懼', color: '#f57c00' },
  { key: 'z3', name: '中性', color: '#9e9e9e' },
  { key: 'z4', name: '貪婪', color: '#7cb342' },
  { key: 'z5', name: '極度貪婪', color: '#2e7d32' },
];
const LEVELS = [
  { key: 't1', title: '極度恐懼／恐懼 分界', defval: 25 },
  { key: 't2', title: '恐懼／中性 分界', defval: 45 },
  { key: 't3', title: '中性／貪婪 分界', defval: 55 },
  { key: 't4', title: '貪婪／極度貪婪 分界', defval: 75 },
];

const G = '設定';
const bool = (key, title, defval, group = G) => ({ key, title, type: 'bool', defval, group });
const int = (key, title, defval, min = 1, max = 500, group = G) => ({ key, title, type: 'int', defval, min, max, step: 1, group });
const schema = [
  {
    key: 'usSource', title: '標普500 資料來源', type: 'string', defval: 'auto', group: G,
    options: ['auto', 'cnn', 'calc'],
    display: { options: { auto: 'CNN（沒有值的日子用自算）', cnn: '只用 CNN', calc: '只用自算' } },
  },
  bool('showCalc', '標普500 另外畫自算線（跟 CNN 比較）', false),
  bool('showMa', '顯示均線', false),
  int('maLength', '均線週期', 7),
  ...LEVELS.map((l) => int(l.key, l.title, l.defval, 1, 99, '分級門檻')),
  { ...bool('zoneLabels', '顯示區段名稱', true, '文字'), tab: '樣式' },
  {
    key: 'zoneLabelSide', title: '區段名稱位置', type: 'string', defval: 'right', group: '文字', tab: '樣式',
    options: ['right', 'left'], display: { options: { right: '右側', left: '左側' } },
  },
  { ...bool('lastTag', '線尾顯示最新值和分級', true, '文字'), tab: '樣式' },
  ...lineInputs('fng', '恐慌貪婪指數', { color: '#f0b90b', width: 2 }),
  ...lineInputs('calc', '自算線（標普500）', { color: '#42a5f5', width: 1, style: 'dashed' }),
  ...lineInputs('ma', '均線', { color: '#7e57c2', width: 1, style: 'dashed' }),
  ...lineInputs('level', '分級門檻線', { color: '#4a4f5c', width: 1, style: 'dashed' }),
  ...ZONES.map((z) => fillInput(`${z.key}Fill`, `${z.name}區背景`, `${z.color}26`)),
  ...ZONES.map((z) => textInputs(`${z.key}Text`, `${z.name}文字`, { color: z.color, size: 11 })).flat(),
  ...textInputs('tagText', '線尾標籤文字', { color: '#ffffff', size: 11 }),
];

const levelsOf = (inp) => {
  const t = LEVELS.map((l) => Math.min(99, Math.max(1, Number(inp[l.key]) || l.defval)));
  for (let k = 1; k < t.length; k++) t[k] = Math.max(t[k], t[k - 1]);
  return [0, ...t, 100];
};
const zoneIndex = (v, lv) => {
  for (let k = 1; k < lv.length - 1; k++) if (v < lv[k]) return k - 1;
  return lv.length - 2;
};

/** 每根 K 棒取「這根最後一天」的值；資料比 K 棒舊太多就不畫（避免拉出假的水平線） */
function align(bars, rows, pick) {
  const out = new Array(bars.length).fill(null);
  let j = -1;
  for (let i = 0; i < bars.length; i++) {
    const end = i + 1 < bars.length ? bars[i + 1].time - 1 : Infinity;
    while (j + 1 < rows.length && rows[j + 1].t <= end) j++;
    // 往回找這根 K 棒期間內最後一個有值的日子
    for (let k = j; k >= 0 && bars[i].time - rows[k].t <= 10 * 86_400_000; k--) {
      const v = pick(rows[k]);
      if (v != null) { out[i] = v; break; }
    }
  }
  return out;
}

/** 給策略回測用：跟 bars 對齊的恐慌貪婪指數（沒有資料回傳 null） */
export async function fngSeries(bars, vsym) {
  const market = marketOf(vsym);
  if (!market) return null;
  const doc = await load();
  if (!doc) return null;
  if (market === 'crypto') return align(bars, doc.crypto?.rows ?? [], (r) => r.v);
  if (market === 'us') return align(bars, doc.us?.rows ?? [], (r) => r.cnn ?? r.calc);
  return align(bars, doc.tw?.rows ?? [], (r) => r.calc);
}

registerNativeIndicator({
  type: FNG_TYPE,
  title: '恐慌貪婪指數（BTC／標普500／台股）',
  shortTitle: '恐慌貪婪指數',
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
      const market = marketOf(ctx.symbol);
      const src = inputs.usSource || 'auto';
      let main = new Array(bars.length).fill(null);
      let calc = new Array(bars.length).fill(null);
      let srcName = '';
      if (market === 'crypto') {
        main = align(bars, doc.crypto?.rows ?? [], (r) => r.v);
        srcName = 'alternative.me';
      } else if (market === 'us') {
        const rows = doc.us?.rows ?? [];
        main = align(bars, rows, src === 'calc' ? (r) => r.calc : src === 'cnn' ? (r) => r.cnn : (r) => r.cnn ?? r.calc);
        if (inputs.showCalc && src !== 'calc') calc = align(bars, rows, (r) => r.calc);
        srcName = src === 'calc' ? '自算' : 'CNN';
      } else if (market === 'tw') {
        main = align(bars, doc.tw?.rows ?? [], (r) => r.calc);
        srcName = '自算';
      }
      const lv = levelsOf(inputs);
      const pts = (vs) => bars.map((b, i) => ({ time: b.time, value: vs[i] }));
      // 色帶延伸到最新 K 棒右邊的空白處：隱形線在最後一根之後多給 EXTRA 個點
      const step = bars.length > 1 ? bars[bars.length - 1].time - bars[bars.length - 2].time : 86_400_000;
      const tail = bars.length ? Array.from({ length: EXTRA }, (_, k) => bars[bars.length - 1].time + (k + 1) * step) : [];
      const flat = (v) => [...bars.map((b) => ({ time: b.time, value: v })), ...tail.map((time) => ({ time, value: v }))];
      const hidden = { pane: false, legend: false, dataWindow: false, priceScale: true };
      const showCalc = calc.some((v) => v != null);

      let ma = new Array(bars.length).fill(null);
      const len = Math.max(1, Number(inputs.maLength) || 7);
      if (inputs.showMa) {
        let sum = 0;
        let n = 0;
        for (let i = 0; i < main.length; i++) {
          if (main[i] != null) { sum += main[i]; n++; }
          const o = i - len;
          if (o >= 0 && main[o] != null) { sum -= main[o]; n--; }
          if (i >= len - 1 && n === len) ma[i] = Math.round((sum / len) * 10) / 10;
        }
      }

      // 序列的組合要一開始就固定（見 selection.js），所以關掉的線也照樣送，只是沒有值、不顯示在圖例
      const series = [
        // 0、門檻、100 的隱形線：撐住 0–100 的範圍，背景色帶塗在相鄰兩條之間
        ...lv.map((v, k) => ({ id: `${ctx.id}-anchor${k}`, title: `anchor${k}`, paneId: '', kind: 'line', visible: true, display: hidden, points: flat(v), style: { color: 'rgba(0,0,0,0)', width: 1, lineStyle: 'solid' } })),
        { id: `${ctx.id}-fng`, title: `恐慌貪婪（${srcName || '—'}）`, paneId: '', kind: 'line', points: pts(main), style: lineOf(inputs, 'fng', { color: '#f0b90b', width: 2 }) },
        { id: `${ctx.id}-calc`, title: '自算', paneId: '', kind: 'line', display: showCalc ? undefined : { pane: true, legend: false, dataWindow: false, priceScale: false }, points: pts(calc), style: lineOf(inputs, 'calc', { color: '#42a5f5', style: 'dashed' }) },
        { id: `${ctx.id}-ma`, title: `均線 ${len}`, paneId: '', kind: 'line', display: inputs.showMa ? undefined : { pane: true, legend: false, dataWindow: false, priceScale: false }, points: pts(ma), style: lineOf(inputs, 'ma', { color: '#7e57c2', style: 'dashed' }) },
      ];
      const fills = ZONES.map((z, k) => ({
        id: `${ctx.id}-zone${k}`,
        paneId: '',
        fromSeriesId: `${ctx.id}-anchor${k}`,
        toSeriesId: `${ctx.id}-anchor${k + 1}`,
        color: inputs[`${z.key}Fill`] || `${z.color}26`,
      }));
      const lvStyle = lineOf(inputs, 'level', { color: '#4a4f5c', style: 'dashed' });
      const priceLines = lv.slice(1, -1).map((v, k) => ({ id: `${ctx.id}-lv${k}`, paneId: '', price: v, color: lvStyle.color, width: lvStyle.width, lineStyle: lvStyle.lineStyle }));

      // 點線選取、雙擊開設定用（見 interact.js）
      const lines = [{ values: main, kind: 'line' }];
      if (showCalc) lines.push({ values: calc, kind: 'line' });
      if (inputs.showMa) lines.push({ values: ma, kind: 'line' });
      lastValues.set(ctx.id, { times: new Map(bars.map((b, i) => [b.time, i])), lines });

      ctx.emit({
        shortTitle: market ? `恐慌貪婪指數（${MARKET_NAME[market]}・${srcName}）` : '恐慌貪婪指數',
        series,
        fills,
        priceLines,
      });

      // 左側區段名稱、線尾最新值標籤（自己畫的圖層）
      let last = main.length - 1;
      while (last >= 0 && main[last] == null) last--;
      const zi = last >= 0 ? zoneIndex(main[last], lv) : -1;
      ctx.pushData?.({
        levels: lv,
        side: inputs.zoneLabelSide === 'left' ? 'left' : 'right',
        zones: inputs.zoneLabels === false ? [] : ZONES.map((z) => ({
          name: z.name,
          color: inputs[`${z.key}TextColor`] || z.color,
          size: Number(inputs[`${z.key}TextSize`]) || 11,
        })),
        tag: inputs.lastTag === false || zi < 0 ? null : {
          i: last,
          v: main[last],
          text: `${Math.round(main[last])} ${ZONES[zi].name}`,
          bg: inputs[`${ZONES[zi].key}TextColor`] || ZONES[zi].color,
          color: inputs.tagTextColor || '#ffffff',
          size: Number(inputs.tagTextSize) || 11,
        },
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

const EXTRA = 300;
const FONT = '-apple-system, BlinkMacSystemFont, Roboto, "Noto Sans TC", sans-serif';
registerRendererLayer({
  id: FNG_TYPE,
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
        const yOf = (v) => coords.priceToY(v, scale, bounds);
        const top = bounds.top;
        const bottom = bounds.top + bounds.height;
        g.save();
        g.beginPath();
        g.rect(0, top, W, bounds.height);
        g.clip();
        g.textBaseline = 'middle';
        g.textAlign = 'left';
        // 線尾標籤：「7 極度恐懼」，底色跟所在區段一樣
        const t = data.tag;
        let box = null; // 線尾標籤佔的位置，區段名稱碰到就不寫
        if (t) {
          g.font = `bold ${t.size}px ${FONT}`;
          const H = t.size + 6;
          const w = g.measureText(t.text).width + 10;
          const x = Math.min(W - w - 4, coords.logicalToX(t.i) + 8);
          const y = Math.min(bottom - H - 1, Math.max(top + 1, yOf(t.v) - H / 2));
          if (x > -w) {
            box = { x0: x - 4, x1: x + w + 4, y0: y - 2, y1: y + H + 2 };
            g.fillStyle = t.bg;
            g.beginPath();
            g.roundRect?.(x, y, w, H, 3) ?? g.rect(x, y, w, H);
            g.fill();
            g.fillStyle = t.color;
            g.fillText(t.text, x + 5, y + H / 2 + 0.5);
          }
        }
        // 區段名稱：寫在每段的正中間（右側靠價格軸，左側避開左上角的圖例），段太窄放不下字就不寫
        const lv = data.levels;
        const left = data.side === 'left';
        g.textAlign = left ? 'left' : 'right';
        data.zones.forEach((z, k) => {
          const y0 = yOf(lv[k]);
          const y1 = yOf(lv[k + 1]);
          const hi = Math.min(y0, y1);
          const lo = Math.max(y0, y1);
          if (lo - hi < z.size + 2) return;
          let y = (y0 + y1) / 2;
          if (left) y = Math.max(y, top + 30 + z.size / 2); // 圖例那一列
          if (y - z.size / 2 < Math.max(hi, top) || y + z.size / 2 > Math.min(lo, bottom)) return;
          g.font = `${z.size}px ${FONT}`;
          const tw = g.measureText(z.name).width;
          const x0 = left ? 6 : W - 6 - tw;
          if (box && x0 < box.x1 && x0 + tw > box.x0 && y - z.size / 2 < box.y1 && y + z.size / 2 > box.y0) return;
          g.fillStyle = z.color;
          g.fillText(z.name, left ? 6 : W - 6, y);
        });
        g.textAlign = 'left';
        g.restore();
      },
    };
  },
});
