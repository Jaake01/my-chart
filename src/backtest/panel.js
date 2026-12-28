// 策略回測面板（右側面板「策略回測」）＋ 圖上買賣點（原生指標 my.backtest）。
//
// - 條件一行一句，每一段都是選單：選了左邊的值，比較方式、右邊的值、數字會自動帶入合適的預設，數字可以再改。
// - 買進、賣出各自可以選「全部符合」或「任一符合」；賣出另外有停利、停損、移動停利、持有天數。
// - 手續費、交易稅依商品自動帶入（見 engine.js 的 costDefaults），也可以自己改。
// - 改任何設定都會馬上重算；切換代號會用同一組策略重算。
// - 設定存在 prefs（跟著帳號同步），也可以存成「我的策略」。
//
// 計算放在原生指標裡：它拿得到目前圖上的 K 棒、K 棒更新時會自動重算，算完把買賣點交給 Vela 畫，
// 結果再交給面板顯示。

import { registerNativeIndicator, registerSidePanel, registerIcon } from '@luxalgo/vela/plugin';
import { SOURCES, OPS, isCross, paramsOf, labelOf, defaultCondition, defaultRight, runBacktest, costDefaults, TEMPLATES } from './engine.js';
import { fngSeries, fngApplies } from '../fng.js';
import { costSeries, costApplies } from '../indicators.js';
import * as prefs from '../prefs.js';

export const BACKTEST_TYPE = 'my.backtest';
export const BACKTEST_PANEL = 'mc.backtest';

const clone = (v) => structuredClone(v);
const DAY = 86_400_000;

// ---------------------------------------------------------------- 設定
const TEMPLATE0 = TEMPLATES[0];
function fresh(tpl = TEMPLATE0) {
  return {
    template: tpl.id,
    buy: clone(tpl.buy),
    sell: clone(tpl.sell),
    sizePct: tpl.sizePct ?? 100,
    maxEntries: tpl.maxEntries ?? 1,
    fillAt: 'nextOpen',
    from: '',
    to: '',
    costAuto: true,
    capital: null,
    fee: null, minFee: null, tax: null,
  };
}
let cfg = (() => {
  const saved = prefs.get('backtest', null);
  return saved?.buy && saved?.sell ? { ...fresh(), ...saved } : fresh();
})();
let saveTimer = 0;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => prefs.set('backtest', cfg), 600);
}

// ---------------------------------------------------------------- 計算（在原生指標裡）
const instances = new Set(); // 目前活著的 my.backtest：{ rerun }
let latest = null; // { symbol, timeframe, bars, result, cost, fng }
const listeners = new Set();
let symInfo = () => null;

function effectiveCost(vsym) {
  const d = costDefaults(symInfo(vsym));
  if (cfg.costAuto) return { ...d, capital: cfg.capital ?? d.capital };
  return {
    ...d,
    capital: cfg.capital ?? d.capital,
    fee: cfg.fee ?? d.fee,
    minFee: cfg.minFee ?? d.minFee,
    tax: cfg.tax ?? d.tax,
  };
}
const uses = (src) => [...cfg.buy.conds, ...cfg.sell.conds].some((c) => c.enabled !== false && (c.left.src === src || c.right.src === src));
const needsFng = () => uses('fng');
const needsSth = () => uses('sth');
const dateMs = (s, end) => {
  if (!s) return null;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(t) ? t + (end ? DAY - 1 : 0) : null;
};

registerNativeIndicator({
  type: BACKTEST_TYPE,
  title: '策略回測（買賣點）',
  shortTitle: '策略回測',
  paneHint: 'price',
  overlay: true,
  waitsForHistory: true,
  inputsSchema: () => [],
  defaultInputs: () => ({}),
  create: () => {
    let ctx = null;
    let paused = false;
    let fng = null;
    let fngFor = null;
    let sth = null;
    let sthFor = null;
    const self = {
      rerun: () => run(),
    };
    const run = () => {
      if (!ctx || paused) return;
      const bars = ctx.bars();
      if (!bars.length) return;
      // 恐慌貪婪指數要另外載入：第一次用到時抓，抓到再算一次
      if (needsFng() && fngFor !== ctx.symbol + bars.length) {
        fngFor = ctx.symbol + bars.length;
        fng = null;
        fngSeries(bars, ctx.symbol).then((v) => { fng = v; if (ctx) run(); }).catch(() => {});
      }
      // 短期持有者成本（鏈上資料，只有 BTC）也是第一次用到才抓
      if (needsSth() && sthFor !== ctx.symbol + bars.length) {
        sthFor = ctx.symbol + bars.length;
        sth = null;
        costSeries(bars, ctx.symbol, 'sth').then((v) => { sth = v; if (ctx) run(); }).catch(() => {});
      }
      const cost = effectiveCost(ctx.symbol);
      const result = runBacktest(bars, {
        ...cfg,
        ...cost,
        from: dateMs(cfg.from, false),
        to: dateMs(cfg.to, true),
      }, { fng: fng ?? undefined, sth: sth ?? undefined });
      const trades = result.fills.map((f) => ({
        time: f.time,
        price: f.price,
        side: f.side,
        kind: f.side === 'buy' ? 'entry' : 'exit',
        label: f.side === 'buy' ? (f.n > 1 ? `加碼${f.n - 1}` : '買進') : '賣出',
        qty: f.qty,
        tradeId: f.tradeId,
      }));
      ctx.emit({ series: [], trades });
      latest = { symbol: ctx.symbol, timeframe: ctx.timeframe, bars, result, cost, fngMissing: needsFng() && !fngApplies(ctx.symbol), fngLoading: needsFng() && fngApplies(ctx.symbol) && !fng, sthMissing: needsSth() && !costApplies(ctx.symbol), sthLoading: needsSth() && costApplies(ctx.symbol) && !sth };
      for (const f of listeners) f(latest);
    };
    return {
      start(c) { ctx = c; paused = false; instances.add(self); run(); },
      onBars: run,
      onViewport() {},
      setInputs() { run(); },
      suspend() { paused = true; },
      resume() { paused = false; run(); },
      stop() { instances.delete(self); ctx = null; },
    };
  },
});

if (import.meta.env?.DEV) window.__bt = () => latest; // 只在 npm run dev 時給測試用

function rerun() { for (const i of instances) i.rerun(); }

// ---------------------------------------------------------------- 樣式
const CSS = `
.mc-bt { color: #d1d4dc; font: 13px/1.45 -apple-system, BlinkMacSystemFont, Roboto, "Noto Sans TC", "Microsoft JhengHei", sans-serif; padding: 0 0 24px; }
.mc-bt * { box-sizing: border-box; }
.mc-bt-sec { padding: 10px 12px; border-bottom: 1px solid #2a2e39; }
.mc-bt-h { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; font-weight: 600; }
.mc-bt-h .buy { color: #26a69a; } .mc-bt-h .sell { color: #ef5350; }
.mc-bt select, .mc-bt input { max-width: 100%; height: 26px; border: 1px solid #434651; border-radius: 4px; background: #131722; color: #d1d4dc; font: inherit; font-size: 12.5px; padding: 0 4px; }
.mc-bt select:focus, .mc-bt input:focus { outline: none; border-color: #2962ff; }
.mc-bt input.num { width: 58px; text-align: right; color: #5b8cff; font-weight: 600; font-variant-numeric: tabular-nums; }
.mc-bt input.wide { width: 96px; }
.mc-bt input.mid { width: 68px; }
.mc-bt input[type=date] { width: 128px; color-scheme: dark; }
.mc-bt button { height: 26px; padding: 0 10px; border: 1px solid #434651; border-radius: 4px; background: transparent; color: #d1d4dc; font: inherit; font-size: 12.5px; cursor: pointer; white-space: nowrap; }
.mc-bt button:hover { background: #2a2e39; }
.mc-bt button.primary { background: #2962ff; border-color: #2962ff; color: #fff; }
.mc-bt button.primary:hover { background: #1e53e5; }
.mc-bt button.icon { width: 26px; padding: 0; border-color: transparent; color: #787b86; font-size: 15px; }
.mc-bt button.icon:hover { color: #ef5350; background: #2a2e39; }
.mc-bt-row { position: relative; display: flex; flex-wrap: wrap; align-items: center; gap: 5px 5px; padding: 7px 28px 7px 0; border-top: 1px dashed #2a2e39; }
.mc-bt-row .g { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.mc-bt-row .del { position: absolute; right: 0; top: 7px; }
.mc-bt-row:first-of-type { border-top: 0; }
.mc-bt-row .t { color: #9598a1; font-size: 12px; }
.mc-bt-row .grow { flex: 1; }
.mc-bt-row.off > :not(.keep) { opacity: .4; }
.mc-bt-adds { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; }
.mc-bt-adds button { height: 24px; padding: 0 8px; font-size: 12px; color: #9598a1; border-style: dashed; }
.mc-bt-adds button:hover { color: #d1d4dc; }
.mc-bt-line { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; padding: 4px 0; }
.mc-bt-note { color: #787b86; font-size: 11.5px; margin-top: 4px; }
.mc-bt-warn { color: #f0b90b; font-size: 12px; margin-top: 6px; }
.mc-bt-tpl { display: flex; gap: 6px; align-items: center; }
.mc-bt-tpl select { flex: 1; min-width: 0; }
.mc-bt-desc { color: #9598a1; font-size: 12px; margin-top: 6px; }
.mc-bt-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.mc-bt-card { background: #1e222d; border-radius: 6px; padding: 7px 9px; }
.mc-bt-card .k { color: #9598a1; font-size: 11.5px; }
.mc-bt-card .v { font-size: 17px; font-weight: 700; font-variant-numeric: tabular-nums; }
.mc-bt-card .s { color: #787b86; font-size: 11.5px; font-variant-numeric: tabular-nums; }
.mc-bt-card.wide { grid-column: span 2; }
.mc-bt-card.big { grid-column: span 2; display: flex; justify-content: space-between; align-items: flex-end; }
.mc-bt-card.big .v { font-size: 24px; }
.up { color: #26a69a !important; } .dn { color: #ef5350 !important; }
.mc-bt-eq { width: 100%; height: 130px; display: block; margin-top: 8px; background: #1e222d; border-radius: 6px; }
.mc-bt-legend { display: flex; gap: 12px; font-size: 11.5px; color: #9598a1; margin-top: 4px; }
.mc-bt-legend i { display: inline-block; width: 10px; height: 3px; border-radius: 2px; vertical-align: middle; margin-right: 4px; }
.mc-bt-tbl { width: 100%; border-collapse: collapse; font-size: 12px; font-variant-numeric: tabular-nums; margin-top: 6px; }
.mc-bt-tbl th { color: #787b86; font-weight: 400; text-align: right; padding: 4px 4px; border-bottom: 1px solid #2a2e39; position: sticky; top: 0; background: #131722; }
.mc-bt-tbl td { text-align: right; padding: 5px 4px; border-bottom: 1px solid #1e222d; white-space: nowrap; }
.mc-bt-tbl th:first-child, .mc-bt-tbl td:first-child { text-align: left; }
.mc-bt-tbl tbody tr { cursor: pointer; } .mc-bt-tbl tbody tr:hover { background: #1e222d; }
.mc-bt-tbl .d2 { color: #787b86; font-size: 11px; }
.mc-bt-empty { color: #787b86; padding: 14px 0; text-align: center; }
.mc-bt-foot { color: #5d606b; font-size: 11px; padding: 10px 12px; }
`;

// ---------------------------------------------------------------- 工具
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'value') e.value = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k)));
  return e;
};
const unitWord = (tf) => (tf === 'W' ? '週' : tf === '1M' ? '個月' : '天');
const fmtPct = (v, d = 1) => (v == null || !Number.isFinite(v) ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(d)}%`);
const fmtNum = (v, d = 0) => (v == null || !Number.isFinite(v) ? '—' : v.toLocaleString('zh-TW', { maximumFractionDigits: d, minimumFractionDigits: d }));
const fmtPrice = (v) => (v == null ? '—' : v >= 1000 ? fmtNum(v, 0) : v >= 10 ? fmtNum(v, 2) : fmtNum(v, 4));
const fmtDate = (t) => { const d = new Date(t + 8 * 3600_000); return `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}`; };
/** 下拉選單的寬度跟著「目前選的字」走（瀏覽器預設是最長選項的寬度，一行放不下） */
let measureCtx = null;
function fitSelect(sel) {
  const fit = () => {
    measureCtx ??= document.createElement('canvas').getContext('2d');
    // 手機版字會放大（避免點輸入框時畫面被放大），所以用實際套用的字型量
    const cs = sel.isConnected ? getComputedStyle(sel) : null;
    measureCtx.font = cs ? `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}` : '12.5px -apple-system, BlinkMacSystemFont, Roboto, "Noto Sans TC", "Microsoft JhengHei", sans-serif';
    const text = sel.options[sel.selectedIndex]?.text ?? '';
    sel.style.width = `${Math.ceil(measureCtx.measureText(text).width) + 30}px`;
  };
  fit();
  requestAnimationFrame(fit);
  sel.addEventListener('change', fit);
  return sel;
}
const cls = (v) => (v > 0 ? 'up' : v < 0 ? 'dn' : '');

/** 值的下拉選單（依分組），kind：buy／sell；right：右邊（多一個「數值」，持倉類只在賣出） */
function sourceSelect(value, kind, right, onChange) {
  const sel = el('select', { onchange: () => onChange(sel.value) });
  const groups = new Map();
  for (const [id, s] of Object.entries(SOURCES)) {
    if (s.rightOnly && !right) continue;
    if (s.side === 'sell' && kind !== 'sell') continue;
    if (!groups.has(s.group)) groups.set(s.group, []);
    groups.get(s.group).push([id, s]);
  }
  // 右邊：「數值」放最前面
  const order = right ? ['數值', ...[...groups.keys()].filter((g) => g !== '數值')] : [...groups.keys()];
  for (const g of order) {
    const items = groups.get(g);
    if (!items) continue;
    const og = el('optgroup', { label: g });
    for (const [id, s] of items) og.append(el('option', { value: id }, right && id === 'value' ? '數字' : s.name));
    sel.append(og);
  }
  sel.value = value;
  return fitSelect(sel);
}

// ---------------------------------------------------------------- 面板
let panelApi = null; // { render(), refreshResult() }

export function setupBacktest({ symbolInfo, chart }) {
  symInfo = symbolInfo;
  registerIcon('mc-backtest', `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h16"/><path d="M4 16l4-5 4 3 7-8"/><path d="M8 5v3M8 14v3" stroke-width="2.4"/><path d="M16 9v3" stroke-width="2.4"/></svg>`);

  const ensureMarkers = () => {
    const c = chart();
    if (!c) return;
    try {
      // 買賣點旁邊只寫「買進／加碼／賣出」，不寫股數（數字太長會蓋住 K 棒）
      if (c.renderer.get('tradeMarkers')?.qty !== false) c.renderer.set('tradeMarkers', { qty: false });
      if (!c.indicators().some((h) => h.nativeType === BACKTEST_TYPE)) c.addNativeIndicator(BACKTEST_TYPE);
      else rerun();
    } catch {}
  };
  const clearMarkers = () => {
    try { for (const h of chart().indicators().filter((x) => x.nativeType === BACKTEST_TYPE)) h.remove(); } catch {}
    latest = null;
    panelApi?.refreshResult();
  };
  // 設定改了：存檔、重算（有畫在圖上才算；沒有就加上去）
  const changed = (structural = false) => {
    persist();
    if (structural) panelApi?.render();
    ensureMarkers();
  };

  registerSidePanel({
    id: BACKTEST_PANEL,
    title: '策略回測',
    icon: 'mc-backtest',
    order: 7,
    width: 440,
    resizable: true,
    minWidth: 360,
    maxWidth: 720,
    overlay: true,
    mount(ctx, body) {
      const style = el('style');
      style.textContent = CSS;
      const root = el('div', { class: 'mc-bt' });
      const setup = el('div');
      const resultBox = el('div');
      root.append(setup, resultBox);
      body.append(style, root);

      const tfUnit = () => unitWord(latest?.timeframe ?? ctx.timeframe);

      // ---- 一句條件
      function condRow(group, kind, cond, idx) {
        const row = el('div', { class: `mc-bt-row${cond.enabled === false ? ' off' : ''}` });
        const set = (fn, structural = true) => { fn(); changed(structural); };
        const paramInputs = (side) => (SOURCES[side.src]?.params ?? []).map(([key, def, word]) => {
          const inp = el('input', {
            class: 'num', type: 'number', min: 1, step: key === 'k' ? 0.1 : 1, value: paramsOf(side.src, side.p)[key],
            title: word,
            onchange: () => set(() => { side.p = { ...paramsOf(side.src, side.p), [key]: +inp.value || def }; }, false),
          });
          return el('span', { class: 'g' }, inp, el('span', { class: 't' }, word === '日' ? (tfUnit() === '天' ? '日' : tfUnit()) : word));
        });
        const unitOf = (src) => SOURCES[src]?.unit;
        const onOff = el('input', { type: 'checkbox', class: 'keep', title: '暫時停用這個條件', onchange: (e) => set(() => { cond.enabled = e.target.checked; }) });
        onOff.checked = cond.enabled !== false;
        row.append(onOff);
        row.append(sourceSelect(cond.left.src, kind, false, (v) => set(() => {
          const fresh = defaultCondition(v, kind);
          Object.assign(cond, fresh, { enabled: cond.enabled });
        })));
        row.append(...paramInputs(cond.left));
        const opSel = el('select', { onchange: () => set(() => { cond.op = opSel.value; }) });
        const positional = SOURCES[cond.left.src]?.side === 'sell';
        for (const [k, name] of Object.entries(OPS)) {
          if (positional && isCross(k)) continue;
          opSel.append(el('option', { value: k }, name));
        }
        opSel.value = cond.op;
        row.append(fitSelect(opSel));
        row.append(sourceSelect(cond.right.src, kind, true, (v) => set(() => {
          cond.right = defaultRight(cond.left.src, v, kind);
          cond.pct = 0;
        })));
        if (cond.right.src === 'value') {
          const inp = el('input', { class: 'num', type: 'number', step: 'any', value: cond.right.v, onchange: () => set(() => { cond.right.v = +inp.value || 0; }, false) });
          const u = unitOf(cond.left.src);
          row.append(el('span', { class: 'g' }, inp, u === '%' ? el('span', { class: 't' }, '%') : u === 'bars' ? el('span', { class: 't' }, tfUnit()) : null));
        } else {
          row.append(...paramInputs(cond.right));
          // 差距 %：例如「收盤價 低於 20 日均線 5% 以上」
          if (!isCross(cond.op)) {
            const pct = el('input', { class: 'num', type: 'number', step: 'any', value: cond.pct || 0, title: '右邊的值再乘上 (1 + 差距%)，例如 -5 表示比均線再低 5%', onchange: () => set(() => { cond.pct = +pct.value || 0; }, false) });
            row.append(el('span', { class: 'g' }, el('span', { class: 't' }, '差距'), pct, el('span', { class: 't' }, '%')));
          }
        }
        if (!isCross(cond.op) && !positional && SOURCES[cond.right.src]?.side !== 'sell') {
          const days = el('input', { class: 'num', type: 'number', min: 1, step: 1, value: cond.days || 1, onchange: () => set(() => { cond.days = Math.max(1, Math.floor(+days.value || 1)); }, false) });
          days.style.width = '46px';
          row.append(el('span', { class: 'g' }, el('span', { class: 't' }, '連續'), days, el('span', { class: 't' }, tfUnit())));
        }
        row.append(el('button', { class: 'icon keep del', title: '刪除這個條件', onclick: () => set(() => { group.conds.splice(idx, 1); }) }, '✕'));
        return row;
      }

      function condSection(kind) {
        const group = cfg[kind];
        const sec = el('div', { class: 'mc-bt-sec' });
        const mode = el('select', { onchange: () => { group.mode = mode.value; changed(); } },
          el('option', { value: 'all' }, kind === 'buy' ? '全部符合才買' : '全部符合才賣'),
          el('option', { value: 'any' }, kind === 'buy' ? '任一符合就買' : '任一符合就賣'));
        mode.value = group.mode;
        sec.append(el('div', { class: 'mc-bt-h' }, el('span', { class: kind }, kind === 'buy' ? '買進條件' : '賣出條件'), mode));
        group.conds.forEach((c, i) => sec.append(condRow(group, kind, c, i)));
        if (!group.conds.length) sec.append(el('div', { class: 'mc-bt-note' }, kind === 'buy' ? '還沒有買進條件，按下面加一個。' : '沒有賣出條件：買了就一直抱著。'));
        const add = (cond) => { group.conds.push(cond); changed(true); };
        const quick = kind === 'buy'
          ? [['＋ 條件', () => defaultCondition('close', 'buy')], ['＋ 當日漲跌', () => defaultCondition('chg', 'buy')], ['＋ RSI', () => defaultCondition('rsi', 'buy')], ['＋ 恐慌貪婪', () => defaultCondition('fng', 'buy')]]
          : [
            ['＋ 停利', () => defaultCondition('pnl', 'sell')],
            ['＋ 停損', () => ({ ...defaultCondition('pnl', 'sell'), op: 'lt', right: { src: 'value', v: -8 } })],
            ['＋ 移動停利', () => defaultCondition('dd', 'sell')],
            ['＋ 持有天數', () => defaultCondition('held', 'sell')],
            ['＋ 條件', () => defaultCondition('close', 'sell')],
          ];
        sec.append(el('div', { class: 'mc-bt-adds' }, quick.map(([t, mk]) => el('button', { onclick: () => add(mk()) }, t))));
        return sec;
      }

      function costSection() {
        const vsym = latest?.symbol ?? ctx.symbol;
        const d = costDefaults(symInfo(vsym));
        const cost = effectiveCost(vsym);
        const sec = el('div', { class: 'mc-bt-sec' });
        sec.append(el('div', { class: 'mc-bt-h' }, el('span', {}, '資金與成本'),
          cfg.costAuto ? null : el('button', { onclick: () => { cfg.costAuto = true; cfg.fee = cfg.minFee = cfg.tax = null; changed(true); } }, '依商品自動帶入')));
        const num = (val, onset, extra = {}) => {
          const inp = el('input', { class: `num ${extra.wide ? 'wide' : extra.mid ? 'mid' : ''}`, type: 'number', step: 'any', min: 0, value: val, onchange: () => { onset(inp.value === '' ? null : +inp.value); changed(extra.structural); } });
          return inp;
        };
        const costSet = (key) => (v) => {
          if (cfg.costAuto) { cfg.costAuto = false; cfg.fee = cost.fee; cfg.minFee = cost.minFee; cfg.tax = cost.tax; }
          cfg[key] = v;
        };
        sec.append(
          el('div', { class: 'mc-bt-line' }, '初始資金', el('span', { class: 't' }, d.currency), num(cost.capital, (v) => { cfg.capital = v; }, { wide: true })),
          el('div', { class: 'mc-bt-line' }, '每次買進用總資產的', num(cfg.sizePct, (v) => { cfg.sizePct = Math.min(100, Math.max(1, v || 100)); }), '%，最多分', num(cfg.maxEntries, (v) => { cfg.maxEntries = Math.max(1, Math.floor(v || 1)); }), '次買進'),
          el('div', { class: 'mc-bt-line' }, '手續費', num(cost.fee, costSet('fee'), { structural: true, mid: true }), '%，最低', num(cost.minFee, costSet('minFee'), { structural: true }), '元'),
          el('div', { class: 'mc-bt-line' }, '賣出交易稅', num(cost.tax, costSet('tax'), { structural: true, mid: true }), '%'),
          el('div', { class: 'mc-bt-note' }, cfg.costAuto ? `已依商品帶入：${d.note}` : '手續費已自己設定（換代號不會自動改）'),
        );
        const fill = el('select', { onchange: () => { cfg.fillAt = fill.value; changed(); } },
          el('option', { value: 'nextOpen' }, '下一根開盤價'), el('option', { value: 'close' }, '當根收盤價'));
        fill.value = cfg.fillAt;
        const from = el('input', { type: 'date', value: cfg.from || '', onchange: () => { cfg.from = from.value; changed(); } });
        const to = el('input', { type: 'date', value: cfg.to || '', onchange: () => { cfg.to = to.value; changed(); } });
        sec.append(
          el('div', { class: 'mc-bt-line' }, '訊號出現後用', fill, '成交'),
          el('div', { class: 'mc-bt-line' }, '回測期間', from, '到', to),
          el('div', { class: 'mc-bt-note' }, '期間空白 = 用圖上全部的 K 棒。'),
        );
        return sec;
      }

      function templateSection() {
        const sec = el('div', { class: 'mc-bt-sec' });
        const mine = prefs.get('btStrategies', []);
        const sel = el('select', { onchange: () => {
          const v = sel.value;
          if (v.startsWith('t:')) {
            const tpl = TEMPLATES.find((t) => t.id === v.slice(2));
            if (tpl) { const keep = { costAuto: cfg.costAuto, capital: cfg.capital, fee: cfg.fee, minFee: cfg.minFee, tax: cfg.tax, fillAt: cfg.fillAt, from: cfg.from, to: cfg.to }; cfg = { ...fresh(tpl), ...keep }; }
          } else if (v.startsWith('m:')) {
            const m = mine[+v.slice(2)];
            if (m) cfg = { ...fresh(), ...clone(m.cfg), template: `m:${m.name}` };
          }
          changed(true);
        } });
        const og1 = el('optgroup', { label: '常用策略範本' }, TEMPLATES.map((t) => el('option', { value: `t:${t.id}` }, t.name)));
        sel.append(og1);
        if (mine.length) sel.append(el('optgroup', { label: '我的策略' }, mine.map((m, i) => el('option', { value: `m:${i}` }, m.name))));
        const cur = String(cfg.template ?? '');
        sel.value = cur.startsWith('m:') ? `m:${mine.findIndex((m) => m.name === cur.slice(2))}` : `t:${cur}`;
        if (sel.selectedIndex < 0) { sel.append(el('option', { value: '' }, '（自訂）')); sel.value = ''; }
        const save = el('button', { title: '把目前的設定存成「我的策略」', onclick: () => {
          const name = prompt('策略名稱', cur.startsWith('m:') ? cur.slice(2) : '');
          if (!name) return;
          const list = prefs.get('btStrategies', []).filter((m) => m.name !== name);
          const { template, ...rest } = cfg;
          void template;
          list.push({ name, cfg: clone(rest) });
          prefs.set('btStrategies', list);
          cfg.template = `m:${name}`;
          changed(true);
        } }, '儲存');
        const del = cur.startsWith('m:') ? el('button', { title: '刪除這個我的策略', onclick: () => {
          prefs.set('btStrategies', prefs.get('btStrategies', []).filter((m) => m.name !== cur.slice(2)));
          cfg.template = '';
          changed(true);
        } }, '刪除') : null;
        sec.append(el('div', { class: 'mc-bt-h' }, el('span', {}, '策略')), el('div', { class: 'mc-bt-tpl' }, sel, save, del));
        const tpl = TEMPLATES.find((t) => t.id === cur);
        if (tpl) sec.append(el('div', { class: 'mc-bt-desc' }, tpl.desc));
        return sec;
      }

      function render() {
        // 保留捲動位置
        const scroller = body;
        const top = scroller.scrollTop;
        setup.replaceChildren(templateSection(), condSection('buy'), condSection('sell'), costSection());
        refreshResult();
        scroller.scrollTop = top;
      }

      // ---- 結果
      function equitySvg(r) {
        const eq = r.result.equity;
        const { i0 } = r.result.range;
        const bars = r.bars;
        const cap = r.result.stats.capital;
        const p0 = bars[i0].close;
        const bh = eq.map((e, k) => cap * (bars[i0 + k].close / p0));
        const W = 400;
        const H = 130;
        const all = [...eq.map((e) => e.value), ...bh];
        const lo = Math.min(...all);
        const hi = Math.max(...all);
        const x = (k) => (k / Math.max(1, eq.length - 1)) * (W - 8) + 4;
        const y = (v) => H - 8 - ((v - lo) / Math.max(1e-9, hi - lo)) * (H - 22);
        const path = (vals) => vals.map((v, k) => `${k ? 'L' : 'M'}${x(k).toFixed(1)},${y(v).toFixed(1)}`).join('');
        const base = y(cap);
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
        svg.setAttribute('preserveAspectRatio', 'none');
        svg.classList.add('mc-bt-eq');
        svg.innerHTML = `
          <line x1="0" x2="${W}" y1="${base}" y2="${base}" stroke="#434651" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>
          <path d="${path(bh)}" fill="none" stroke="#787b86" stroke-width="1.2" vector-effect="non-scaling-stroke"/>
          <path d="${path(eq.map((e) => e.value))}" fill="none" stroke="#2962ff" stroke-width="1.8" vector-effect="non-scaling-stroke"/>`;
        return svg;
      }

      function refreshResult() {
        const r = latest;
        resultBox.replaceChildren();
        const sec = el('div', { class: 'mc-bt-sec' });
        resultBox.append(sec);
        const has = (() => { try { return chart().indicators().some((h) => h.nativeType === BACKTEST_TYPE); } catch { return false; } })();
        sec.append(el('div', { class: 'mc-bt-h' }, el('span', {}, '回測結果'),
          has ? el('button', { title: '拿掉圖上的買賣點（改設定會再畫上）', onclick: clearMarkers }, '清除圖上買賣點') : el('button', { class: 'primary', onclick: ensureMarkers }, '開始回測')));
        if (!r || !has) { sec.append(el('div', { class: 'mc-bt-empty' }, '按「開始回測」，或改任何設定就會開始算。')); return; }
        if (r.fngMissing) sec.append(el('div', { class: 'mc-bt-warn' }, '這個代號沒有恐慌貪婪指數資料（只有加密貨幣、標普500、0050／加權指數有），用到它的條件不會成立。'));
        if (r.fngLoading) sec.append(el('div', { class: 'mc-bt-note' }, '恐慌貪婪指數載入中…'));
        if (r.sthMissing) sec.append(el('div', { class: 'mc-bt-warn' }, '短期持有者成本是 BTC 的鏈上資料，其他代號沒有，用到它的條件不會成立。'));
        if (r.sthLoading) sec.append(el('div', { class: 'mc-bt-note' }, '短期持有者成本載入中…'));
        const s = r.result.stats;
        if (!s) { sec.append(el('div', { class: 'mc-bt-empty' }, '回測期間內的 K 棒太少。')); return; }
        const cur = r.cost.currency;
        const card = (k, v, sub, c = '', big = false) => el('div', { class: `mc-bt-card${big === true ? ' big' : big ? ` ${big}` : ''}` }, el('div', {}, el('div', { class: 'k' }, k), el('div', { class: `v ${c}` }, v)), sub ? el('div', { class: 's' }, sub) : null);
        sec.append(el('div', { class: 'mc-bt-note' }, `${fmtDate(s.from)} ～ ${fmtDate(s.to)}（約 ${s.years.toFixed(1)} 年）`));
        const grid = el('div', { class: 'mc-bt-grid' });
        grid.style.marginTop = '6px';
        grid.append(
          card('策略總報酬', fmtPct(s.totalRet), `一直抱著 ${fmtPct(s.buyHold)}　期末 ${cur}${fmtNum(s.endValue)}`, cls(s.totalRet), true),
          card('年化報酬', fmtPct(s.cagr), null, cls(s.cagr)),
          card('最大回撤', s.mdd ? `-${s.mdd.toFixed(1)}%` : '0%', `一直抱著 -${s.bhMdd.toFixed(1)}%`, s.mdd ? 'dn' : ''),
          card('勝率', s.winRate == null ? '—' : `${s.winRate.toFixed(0)}%`, `${s.trades} 筆已賣出${s.openTrade ? '＋1 筆持有中' : ''}`),
          card('獲利因子', s.profitFactor == null ? '—' : s.profitFactor === Infinity ? '∞' : s.profitFactor.toFixed(2), '總獲利 ÷ 總虧損'),
          card('平均每筆報酬', fmtPct(s.avgRet), s.bestRet == null ? null : `最好 ${fmtPct(s.bestRet)}　最差 ${fmtPct(s.worstRet)}`, cls(s.avgRet)),
          card('平均持有', s.avgBars == null ? '—' : `${s.avgBars.toFixed(0)} ${tfUnit()}`, `持股時間占 ${s.exposure.toFixed(0)}%`),
          card('手續費＋稅', `${cur}${fmtNum(s.fees + s.tax)}`, `手續費 ${fmtNum(s.fees)}　稅 ${fmtNum(s.tax)}`, '', 'wide'),
        );
        sec.append(grid);
        sec.append(equitySvg(r));
        sec.append(el('div', { class: 'mc-bt-legend' }, el('span', {}, el('i', { style: 'background:#2962ff' }), '策略資產'), el('span', {}, el('i', { style: 'background:#787b86' }), '一直抱著')));

        // 交易明細
        const tsec = el('div', { class: 'mc-bt-sec' });
        resultBox.append(tsec);
        const trades = r.result.trades;
        tsec.append(el('div', { class: 'mc-bt-h' }, el('span', {}, `交易明細（${trades.length}）`), trades.length ? el('button', { onclick: () => exportCsv(r) }, '匯出 CSV') : null));
        if (!trades.length) { tsec.append(el('div', { class: 'mc-bt-empty' }, '這段期間沒有符合買進條件的日子，試著放寬條件。')); }
        else {
          const tb = el('tbody');
          [...trades].reverse().forEach((t) => {
            const n = trades.indexOf(t) + 1;
            tb.append(el('tr', { title: '點一下跳到這筆交易', onclick: () => gotoTrade(chart, t) },
              el('td', {}, String(n), t.entries > 1 ? el('div', { class: 'd2' }, `分 ${t.entries} 次買`) : null),
              el('td', {}, fmtDate(t.entryTime), el('div', { class: 'd2' }, fmtPrice(t.entryPrice))),
              el('td', {}, t.open ? '持有中' : fmtDate(t.exitTime), el('div', { class: 'd2' }, fmtPrice(t.exitPrice))),
              el('td', { class: cls(t.ret) }, fmtPct(t.ret), el('div', { class: 'd2' }, `${t.pnl > 0 ? '+' : ''}${fmtNum(t.pnl)}`)),
              el('td', {}, `${t.bars}`),
            ));
          });
          tsec.append(el('table', { class: 'mc-bt-tbl' },
            el('thead', {}, el('tr', {}, el('th', {}, '#'), el('th', {}, '買進'), el('th', {}, '賣出'), el('th', {}, '報酬／損益'), el('th', {}, tfUnit()))),
            tb));
        }
        resultBox.append(el('div', { class: 'mc-bt-foot' }, '回測用過去的收盤資料模擬，沒有算滑價、除權息與股利，結果不代表未來績效。'));
      }

      panelApi = { render, refreshResult };
      const onResult = () => refreshResult();
      listeners.add(onResult);
      render();
      return {
        onOpen() { render(); ensureMarkers(); },
        onChart() { render(); },
        destroy() { listeners.delete(onResult); panelApi = null; },
      };
    },
  });
}

/** 把圖移到這筆交易（前後多留一點空間） */
function gotoTrade(chart, t) {
  const span = Math.max(t.exitTime - t.entryTime, 40 * DAY);
  // 右邊多留一些：面板蓋在圖的右側
  try { chart().setVisibleRange({ from: t.entryTime - span * 0.6, to: t.exitTime + span * 1.6 }); } catch {}
}

function exportCsv(r) {
  const rows = [['#', '買進日', '平均買價', '買進次數', '賣出日', '賣價', '數量', '成本', '損益', '報酬%', '持有K棒', '狀態']];
  r.result.trades.forEach((t, i) => rows.push([
    i + 1, fmtDate(t.entryTime), t.entryPrice, t.entries, fmtDate(t.exitTime), t.exitPrice, t.qty,
    t.cost.toFixed(2), t.pnl.toFixed(2), t.ret.toFixed(2), t.bars, t.open ? '持有中' : '已賣出',
  ]));
  const csv = '\uFEFF' + rows.map((r) => r.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = `回測-${String(r.symbol).split(':').pop()}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
