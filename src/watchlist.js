// 右側自選清單（Vela 的 side panel 外掛介面）
// 顯示代號、中文名、最新收盤、漲跌%；點一下切換；可新增、刪除。清單存在使用者設定裡。

import { registerSidePanel, registerIcon } from '@luxalgo/vela/plugin';
import { UP, DOWN } from './indicators.js';

registerIcon(
  'mc-list',
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/></svg>',
);

export const WATCHLIST_PANEL = 'mc.watchlist';

const refreshers = new Set();
/** 清單從外部（例如雲端同步）改變時呼叫，重畫面板 */
export function refreshWatchlist() { for (const f of refreshers) f(); }

const CSS = `
.mc-wl{font:13px/1.35 system-ui,"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif;color:var(--vela-text,#d1d4dc)}
.mc-wl-row{display:grid;grid-template-columns:minmax(0,1fr) auto auto 20px;gap:8px;align-items:center;padding:7px 10px;cursor:pointer;border-bottom:1px solid rgba(128,128,128,.12)}
.mc-wl-row:hover{background:rgba(128,128,128,.12)}
.mc-wl-row.on{background:rgba(41,98,255,.18)}
.mc-wl-sym{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mc-wl-name{color:#a3a6af;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mc-wl-num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.mc-wl-del{opacity:0;background:none;border:0;color:inherit;cursor:pointer;font-size:14px;padding:0}
.mc-wl-row:hover .mc-wl-del{opacity:.6}
.mc-wl-del:hover{opacity:1!important}
@media (hover:none){.mc-wl-del{opacity:.5}}
.mc-wl-add{display:flex;gap:6px;padding:10px}
.mc-wl-add select{color-scheme:dark;flex:1;min-width:0;background:rgba(128,128,128,.12);color:inherit;border:1px solid rgba(128,128,128,.3);border-radius:4px;padding:5px;font:inherit}
.mc-wl-add button{background:#2962ff;color:#fff;border:0;border-radius:4px;padding:5px 10px;font:inherit;cursor:pointer}
.mc-wl-add select:disabled{opacity:1;color:#a3a6af}
.mc-wl-add button:disabled{background:#2a2e39;color:#a3a6af;cursor:default}
.mc-wl-empty{padding:16px 10px;color:#a3a6af}
`;

const fmtPrice = (v) =>
  v == null ? '—' : v.toLocaleString('en-US', { maximumFractionDigits: v >= 1000 ? 2 : v >= 1 ? 2 : 6 });

/**
 * @param {object} opts
 * @param {{symbol:string,name:string,ticker:string}[]} opts.symbols 所有可用代號（symbols.json）
 * @param {() => string[]} opts.getList  目前的自選清單（symbol 字串陣列）
 * @param {(list:string[]) => void} opts.setList
 * @param {() => Promise<Record<string,{c:number,prev:number|null}>>} opts.loadSummary
 */
export function registerWatchlist({ symbols, getList, setList, loadSummary, onLive }) {
  const bySymbol = new Map(symbols.map((s) => [s.symbol, s]));
  const byTicker = new Map(symbols.map((s) => [s.ticker, s]));

  registerSidePanel({
    id: WATCHLIST_PANEL,
    title: '自選清單',
    icon: 'mc-list',
    order: 5,
    width: 280,
    resizable: true,
    minWidth: 220,
    maxWidth: 480,
    mount(ctx, body) {
      const style = document.createElement('style');
      style.textContent = CSS;
      const root = document.createElement('div');
      root.className = 'mc-wl';
      body.append(style, root);
      let summary = {};
      const cells = new Map(); // 代號 → { price, pct }，即時報價只更新這兩格
      let chart = null;
      let offMarket = null;

      const current = () => {
        const t = String(ctx.symbol ?? '').split(':').pop();
        return byTicker.get(t)?.symbol;
      };

      function paint(sym) {
        const el = cells.get(sym);
        if (!el) return;
        const sm = summary[sym];
        const chg = sm?.prev ? (sm.c / sm.prev - 1) * 100 : null;
        el.price.textContent = fmtPrice(sm?.c);
        el.pct.textContent = chg == null ? '—' : `${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%`;
        const color = chg == null ? '' : chg >= 0 ? UP : DOWN;
        el.price.style.color = color;
        el.pct.style.color = color;
      }

      function render() {
        const list = getList().filter((s) => bySymbol.has(s));
        const cur = current();
        root.textContent = '';
        cells.clear();
        if (list.length === 0) {
          const e = document.createElement('div');
          e.className = 'mc-wl-empty';
          e.textContent = '清單是空的，從下面新增。';
          root.append(e);
        }
        for (const sym of list) {
          const info = bySymbol.get(sym);
          const row = document.createElement('div');
          row.className = 'mc-wl-row' + (sym === cur ? ' on' : '');
          row.title = `${sym} ${info.name}`;
          const left = document.createElement('div');
          left.style.minWidth = '0';
          const a = document.createElement('div');
          a.className = 'mc-wl-sym';
          a.textContent = info.ticker;
          const b = document.createElement('div');
          b.className = 'mc-wl-name';
          b.textContent = info.name;
          left.append(a, b);
          const price = document.createElement('div');
          price.className = 'mc-wl-num';
          const pct = document.createElement('div');
          pct.className = 'mc-wl-num';
          cells.set(sym, { price, pct });
          paint(sym);
          const del = document.createElement('button');
          del.className = 'mc-wl-del';
          del.textContent = '✕';
          del.title = '從清單移除';
          del.onclick = (e) => {
            e.stopPropagation();
            setList(getList().filter((x) => x !== sym));
            render();
          };
          row.append(left, price, pct, del);
          row.onclick = () => ctx.setSymbol(info.ticker);
          root.append(row);
        }
        // 新增
        const rest = symbols.filter((s) => !list.includes(s.symbol));
        const add = document.createElement('div');
        add.className = 'mc-wl-add';
        const sel = document.createElement('select');
        sel.setAttribute('aria-label', '要新增的代號');
        for (const s of rest) {
          const o = document.createElement('option');
          o.value = s.symbol;
          o.textContent = `${s.ticker}　${s.name}`;
          sel.append(o);
        }
        if (rest.length === 0) {
          const o = document.createElement('option');
          o.textContent = '（symbols.json 的代號都已加入）';
          sel.append(o);
          sel.disabled = true;
        }
        const btn = document.createElement('button');
        btn.textContent = '新增';
        btn.disabled = rest.length === 0;
        btn.onclick = () => {
          if (!sel.value) return;
          setList([...getList(), sel.value]);
          render();
        };
        add.append(sel, btn);
        root.append(add);
      }

      refreshers.add(render);
      loadSummary().then((s) => { summary = { ...(s || {}), ...summary }; render(); }).catch(() => render());
      const offLive = onLive?.((sym, v) => { summary[sym] = v; paint(sym); });
      render();
      return {
        onChart(c) {
          offMarket?.();
          chart = c;
          const h = () => render();
          const r = chart.on('market:changed', h);
          offMarket = typeof r === 'function' ? r : () => chart.off?.('market:changed', h);
          render();
        },
        onOpen: render,
        destroy() { offMarket?.(); offLive?.(); refreshers.delete(render); },
        refresh: render,
      };
    },
  });
}
