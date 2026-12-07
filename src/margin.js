// 融資餘額（副圖）：證交所每日的融資餘額，由 scripts/update_margin.py 存在 data/margin/TW_margin.json。
//
// - 上市股票／ETF（0050、2330…，symbols.json 裡的 .TW）：那一檔的融資餘額（張）
// - 台灣加權指數：全市場融資金額（億元）
// - 其他代號（美股、加密貨幣…）沒有資料：main.js 會暫時把這個指標拿掉（連同副圖），切回有資料的代號再加回來。
//
// 週 K、月 K 取每根 K 棒最後一個交易日的值。

import { registerNativeIndicator } from '@luxalgo/vela/plugin';
import symbolList from '../symbols.json';
import { lastValues } from './indicators.js';
import { lineInputs, lineOf } from './styleInputs.js';

export const MARGIN_TYPE = 'my.margin';

// Vela 圖上的代號（label 或 symbol）→ 資料用的 key：股票是代號數字，加權指數是 'mkt'
const KEY_OF = new Map();
for (const s of symbolList) {
  const tick = s.label ?? s.symbol.split(':').pop();
  const key = s.symbol === '^TWII' ? 'mkt' : s.symbol.endsWith('.TW') ? s.symbol.slice(0, -3) : null;
  if (!key) continue;
  KEY_OF.set(tick, key);
  KEY_OF.set(s.symbol, key);
}
const keyOf = (vsym) => KEY_OF.get(String(vsym ?? '').split(':').pop()) ?? null;
/** 這個代號有沒有融資資料（main.js 用來決定要不要暫時拿掉指標） */
export const marginApplies = (vsym) => keyOf(vsym) != null;

let data = null;
function load() {
  data ??= fetch('./data/margin/TW_margin.json', { cache: 'no-cache' })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => (d?.rows?.length ? d.rows : []))
    .catch(() => []);
  return data;
}

const int = (key, title, defval) => ({ key, title, type: 'int', defval, min: 1, max: 500, step: 1, group: '設定' });
const bool = (key, title, defval) => ({ key, title, type: 'bool', defval, group: '設定' });
const schema = [
  bool('showMa', '顯示均線', true),
  int('maLength', '均線週期', 20),
  ...lineInputs('bal', '融資餘額', { color: '#f5a623', width: 2 }),
  ...lineInputs('ma', '均線', { color: '#7e57c2', width: 1, style: 'dashed' }),
];

registerNativeIndicator({
  type: MARGIN_TYPE,
  title: '融資餘額（台股）',
  shortTitle: '融資餘額',
  paneHint: 'new',
  overlay: false,
  inputsSchema: () => schema,
  defaultInputs: () => Object.fromEntries(schema.map((x) => [x.key, x.defval])),
  create: () => {
    let ctx = null;
    let inputs = {};
    let rows = null;
    let paused = false;
    const run = () => {
      if (!ctx || paused || !rows) return;
      const bars = ctx.bars();
      const key = keyOf(ctx.symbol);
      const vals = new Array(bars.length).fill(null);
      if (key) {
        // 每根 K 棒取「這根最後一個交易日」的值；資料比 K 棒舊太多就不畫（避免拉出假的水平線）
        let j = -1;
        for (let i = 0; i < bars.length; i++) {
          const end = i + 1 < bars.length ? bars[i + 1].time - 1 : Infinity;
          while (j + 1 < rows.length && rows[j + 1].t <= end) j++;
          if (j < 0 || bars[i].time - rows[j].t > 40 * 86_400_000) continue;
          const v = key === 'mkt' ? rows[j].mkt : rows[j].s?.[key];
          if (Number.isFinite(v)) vals[i] = key === 'mkt' ? Math.round(v / 1e6) / 100 : v; // 指數：億元（兩位小數）
        }
      }
      const unit = key === 'mkt' ? '融資金額（億）' : '融資餘額（張）';
      const pts = (vs) => bars.map((b, i) => ({ time: b.time, value: vs[i] }));
      const series = [{ id: `${ctx.id}-bal`, title: unit, paneId: '', kind: 'line', points: pts(vals), style: lineOf(inputs, 'bal', { color: '#f5a623', width: 2 }) }];
      const lines = [{ values: vals, kind: 'line' }];
      if (inputs.showMa !== false) {
        const len = Math.max(1, Number(inputs.maLength) || 20);
        const ma = new Array(vals.length).fill(null);
        let sum = 0;
        let n = 0;
        for (let i = 0; i < vals.length; i++) {
          if (vals[i] != null) { sum += vals[i]; n++; }
          const o = i - len;
          if (o >= 0 && vals[o] != null) { sum -= vals[o]; n--; }
          if (i >= len - 1 && n === len) ma[i] = Math.round((sum / len) * 100) / 100;
        }
        lines.push({ values: ma, kind: 'line' });
        series.push({ id: `${ctx.id}-ma`, title: `均線 ${len}`, paneId: '', kind: 'line', points: pts(ma), style: lineOf(inputs, 'ma', { color: '#7e57c2', style: 'dashed' }) });
      }
      // 點線選取、雙擊開設定用（見 interact.js）
      lastValues.set(ctx.id, { times: new Map(bars.map((b, i) => [b.time, i])), lines });
      ctx.emit({ series });
    };
    return {
      start(c, i) {
        ctx = c;
        inputs = i;
        paused = false;
        load().then((r) => { rows = r; run(); });
      },
      onBars: run,
      onViewport() {},
      setInputs(i) { inputs = i; run(); },
      suspend() { paused = true; },
      resume() { paused = false; run(); },
      stop() { if (ctx) lastValues.delete(ctx.id); ctx = null; },
    };
  },
});
