// 右側自選清單（Vela 的 side panel 外掛介面），樣子參考 TradingView：
//
// - 可以有多個清單：上方清單名稱 ▾ 切換、新增、重新命名、複製、刪除
// - 清單裡可以插入「區段」當分類標題（例如「加密貨幣」「AI 概念」），點標題收合
// - 每列：圖示、代號、最新價、漲跌%（中文名在滑鼠提示裡）；列高比較矮，一次看得到比較多檔
// - 按住左鍵拖曳排序：代號可以在組內、跨組移動；拖區段標題整組一起搬；滑過去按 ✕ 移除；右鍵有更多功能
// - 右上「＋」搜尋 symbols.json 裡的代號加入
//
// 資料格式（存在使用者設定 watchlists 欄位，跟畫線一樣會同步到雲端）：
//   { active: 清單 id, lists: [{ id, name, items: [代號字串 | { section: 標題, id, collapsed? }] }] }

import { registerSidePanel, registerIcon } from '@luxalgo/vela/plugin';
import { UP, DOWN } from './indicators.js';
import { SES_ICON } from './extCandle.js';
import { iconUrl } from './symbolIcon.js';
import { groupByCategory } from './categories.js';

registerIcon(
  'mc-list',
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/></svg>',
);

export const WATCHLIST_PANEL = 'mc.watchlist';

const SES_NAME = { pre: '盤前', post: '盤後', overnight: '夜盤' };
const refreshers = new Set();
/** 清單從外部（例如雲端同步）改變時呼叫，重畫面板 */
export function refreshWatchlist() { for (const f of refreshers) f(); }

const uid = () => Math.random().toString(36).slice(2, 10);
export const isSection = (it) => typeof it === 'object' && it !== null && 'section' in it;

/**
 * 拖曳：把 items[from] 移到「原本的第 to 個位置之前」。
 * 拖的是區段標題時，整組（標題＋底下的代號，收合中的也算）一起搬，
 * 而且只能放在兩組之間：放到別組中間會自動對齊到那組的後面（放在標題上半部就是那組前面）。
 * 沒有變化就回傳 null。
 */
/** 整組只能放在兩組之間：落在某組中間就對齊到那組的結尾（下一個區段標題之前） */
export function snapGroupTarget(items, to) {
  while (to < items.length && !isSection(items[to])) to++;
  return to;
}

export function moveItem(items, from, to) {
  let end = from + 1;
  if (isSection(items[from])) {
    while (end < items.length && !isSection(items[end])) end++;
    if (to > from && to <= end) return null; // 放回自己這組裡
    to = snapGroupTarget(items, to);
    if (to === from) return null;
  }
  if (to >= from && to <= end) return null;
  const block = items.slice(from, end);
  const rest = [...items.slice(0, from), ...items.slice(end)];
  const at = to > from ? to - block.length : to;
  rest.splice(at, 0, ...block);
  return rest;
}

/** 舊格式（單一清單的代號陣列）→ 新格式 */
export function migrateWatchlists(state, legacyList) {
  if (state?.lists?.length) {
    const active = state.lists.some((l) => l.id === state.active) ? state.active : state.lists[0].id;
    return { ...state, active };
  }
  return { active: 'main', lists: [{ id: 'main', name: '自選清單', items: [...(legacyList ?? [])] }] };
}

/** 所有清單裡出現過的代號（不重複） */
export const allSymbolsIn = (state) => [...new Set(state.lists.flatMap((l) => l.items.filter((x) => !isSection(x))))];

const CSS = `
.mc-wl{display:flex;flex-direction:column;height:100%;min-height:0;font:13px/1.3 -apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,"Noto Sans TC","Microsoft JhengHei",sans-serif;color:#d1d4dc;position:relative}
.mc-wl button{font:inherit;color:inherit}
.mc-wl-slot{flex:1;min-width:0;display:flex;align-items:center;font:13px/1.3 -apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,"Noto Sans TC","Microsoft JhengHei",sans-serif;color:#d1d4dc}
.mc-wl-slot button{font:inherit;color:inherit}
.mc-wl-slot .mc-wl-head{flex:1;min-width:0;padding:0 0 0 6px;border-bottom:0}
.mc-wl-head{display:flex;align-items:center;gap:2px;padding:6px 6px 6px 10px;border-bottom:1px solid #2a2e39}
.mc-wl-title{flex:1;min-width:0;display:flex;align-items:center;gap:4px;background:none;border:0;padding:4px 6px;margin-left:-6px;border-radius:4px;cursor:pointer;font-weight:600;font-size:14px;text-align:left}
.mc-wl-title span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mc-wl-title:hover,.mc-wl-btn:hover{background:rgba(255,255,255,.08)}
.mc-wl-btn{width:28px;height:28px;display:grid;place-items:center;background:none;border:0;border-radius:4px;cursor:pointer;font-size:18px;line-height:1}
.mc-wl-cols,.mc-wl-row{display:grid;grid-template-columns:20px minmax(0,1fr) auto 62px;gap:0 8px;align-items:center;padding:0 10px}
.mc-wl-cols{height:26px;color:#d1d4dc;font-size:12px;border-bottom:1px solid #2a2e39}
.mc-wl-cols>:nth-child(1){grid-column:1/3}
.mc-wl-cols>:nth-child(n+2){text-align:right}
.mc-wl-body{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain}
.mc-wl-row{height:30px;cursor:pointer;position:relative;user-select:none}
.mc-wl-row:hover{background:rgba(255,255,255,.05)}
.mc-wl-row.on{background:rgba(41,98,255,.16)}
.mc-wl-row.on::before{content:"";position:absolute;left:0;top:0;bottom:0;width:2px;background:#2962ff}
.mc-wl-icon{width:20px;height:20px;border-radius:50%;object-fit:cover;background:#2a2e39;display:block}
.mc-wl-sym{display:flex;align-items:baseline;gap:6px;min-width:0;white-space:nowrap}
.mc-wl-sym b{font-weight:600}
.mc-wl-sym small{color:#d1d4dc;font-size:11px;overflow:hidden;text-overflow:ellipsis}
.mc-wl-num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.mc-wl-ses{display:inline-flex;vertical-align:-2px;margin-right:4px}.mc-wl-ses svg{width:12px;height:12px}
.mc-wl-ses[data-s=pre]{color:#ffb74d}.mc-wl-ses[data-s=post]{color:#64b5f6}.mc-wl-ses[data-s=overnight]{color:#b39ddb}
.mc-wl-del{position:absolute;right:4px;top:50%;transform:translateY(-50%);width:22px;height:22px;display:none;place-items:center;border:0;border-radius:4px;background:#2a2e39;cursor:pointer;font-size:12px;color:#d1d4dc}
.mc-wl-row:hover .mc-wl-del{display:grid}
.mc-wl-del:hover{background:#434651;color:#fff}
@media (hover:none){.mc-wl-del{display:none!important}}
.mc-wl-sec{display:flex;align-items:center;gap:6px;height:28px;padding:0 10px;margin-top:4px;color:#d1d4dc;font-size:11px;font-weight:600;letter-spacing:.04em;cursor:pointer;user-select:none;border-top:1px solid #2a2e39}
.mc-wl-sec:first-child{margin-top:0;border-top:0}
.mc-wl-sec:hover{color:#d1d4dc}
.mc-wl-sec i{font-style:normal;display:inline-block;width:10px;transition:transform .15s}
.mc-wl-sec.closed i{transform:rotate(-90deg)}
.mc-wl-sec em{font-style:normal;color:#d1d4dc;font-weight:400;margin-left:auto}
.mc-wl-drag{opacity:.4}
.mc-wl-over-top{box-shadow:inset 0 2px 0 #2962ff}
.mc-wl-over-bottom{box-shadow:inset 0 -2px 0 #2962ff}
.mc-wl-empty{padding:20px 12px;color:#d1d4dc;text-align:center;line-height:1.7}
.mc-wl-empty button{background:#2962ff;color:#fff;border:0;border-radius:4px;padding:5px 12px;cursor:pointer;margin-top:6px}
.mc-wl-menu{position:fixed;z-index:10000;min-width:180px;max-width:280px;background:#1e222d;border:1px solid #2a2e39;border-radius:6px;box-shadow:0 8px 24px rgba(0,0,0,.45);padding:4px 0;font:13px/1.3 -apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,"Noto Sans TC","Microsoft JhengHei",sans-serif;color:#d1d4dc}
.mc-wl-menu div[role=menuitem]{display:flex;align-items:center;gap:8px;padding:7px 14px;cursor:pointer;white-space:nowrap}
.mc-wl-menu div[role=menuitem]:hover{background:rgba(255,255,255,.08)}
.mc-wl-menu div[role=menuitem].danger{color:#f23645}
.mc-wl-menu div[role=menuitem] .chk{width:14px;color:#2962ff}
.mc-wl-menu div[role=menuitem] .cnt{margin-left:auto;color:#d1d4dc;font-size:12px}
.mc-wl-menu hr{border:0;border-top:1px solid #2a2e39;margin:4px 0}
.mc-wl-menu .lbl{padding:6px 14px 2px;color:#d1d4dc;font-size:11px}
.mc-wl-find{position:absolute;inset:0;z-index:5;background:#131722;display:flex;flex-direction:column}
.mc-wl-find-head{display:flex;gap:6px;padding:8px;border-bottom:1px solid #2a2e39}
.mc-wl-find input{flex:1;min-width:0;background:#1e222d;color:#d1d4dc;border:1px solid #2a2e39;border-radius:4px;padding:6px 8px;font:inherit;outline:none}
.mc-wl-find input:focus{border-color:#2962ff}
.mc-wl-find-list{flex:1;overflow-y:auto}
.mc-wl-find-row{display:grid;grid-template-columns:20px minmax(0,1fr) auto 22px;gap:8px;align-items:center;height:34px;padding:0 10px;cursor:pointer}
.mc-wl-find-row:hover,.mc-wl-find-row.hl{background:rgba(255,255,255,.06)}
.mc-wl-find-row .mk{color:#d1d4dc;font-size:11px}
.mc-wl-find-row .ok{color:#2962ff;text-align:center;font-weight:700}
`;

const MARKET_NAME = { crypto: '加密貨幣', us: '美股', tw: '台股', index: '指數', twindex: '指數', fx: '匯率', macro: '總經' };

/**
 * 新分頁開 Google 新聞（繁體中文、台灣版）搜尋這個標的。
 * 有中文名就用中文名搜（比特幣、台積電、輝達），中文新聞比較多；
 * 沒有中文名的：加密貨幣用英文名（Solana），股票加上「股價」，免得搜到不相干的同名新聞（Meta 股價）。
 */
function newsUrl(info, sym) {
  const name = info?.name ?? '';
  const ticker = info?.ticker ?? String(sym ?? '').split(':').pop();
  const q = /[\u4e00-\u9fff]/.test(name) ? name : info?.market === 'crypto' ? name || ticker : `${name || ticker} 股價`;
  return `https://news.google.com/search?q=${encodeURIComponent(q)}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`;
}

const fmtPrice = (v) =>
  v == null ? '—' : v.toLocaleString('en-US', { maximumFractionDigits: v >= 1 ? 2 : 6 });

/** 簡單的浮動選單；items: { label, run, checked?, danger?, count? } | 'sep' | { header } */
function openMenu(x, y, items) {
  closeMenu();
  const m = document.createElement('div');
  m.className = 'mc-wl-menu';
  m.setAttribute('role', 'menu');
  for (const it of items) {
    if (!it) continue;
    if (it === 'sep') { m.append(document.createElement('hr')); continue; }
    if (it.header) {
      const h = document.createElement('div');
      h.className = 'lbl';
      h.textContent = it.header;
      m.append(h);
      continue;
    }
    const row = document.createElement('div');
    row.setAttribute('role', 'menuitem');
    if (it.danger) row.className = 'danger';
    if ('checked' in it) {
      const c = document.createElement('span');
      c.className = 'chk';
      c.textContent = it.checked ? '✓' : '';
      row.append(c);
    }
    const label = document.createElement('span');
    label.textContent = it.label;
    row.append(label);
    if (it.count != null) {
      const n = document.createElement('span');
      n.className = 'cnt';
      n.textContent = it.count;
      row.append(n);
    }
    row.onclick = (e) => { e.stopPropagation(); closeMenu(); it.run(); };
    m.append(row);
  }
  document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
  m.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;
  setTimeout(() => {
    document.addEventListener('pointerdown', onAway, true);
    document.addEventListener('keydown', onKey, true);
  }, 0);
  openMenu.el = m;
}
function onAway(e) { if (!openMenu.el?.contains(e.target)) closeMenu(); }
function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); } }
function closeMenu() {
  openMenu.el?.remove();
  openMenu.el = null;
  document.removeEventListener('pointerdown', onAway, true);
  document.removeEventListener('keydown', onKey, true);
}

function iconImg(info) {
  const img = document.createElement('img');
  img.className = 'mc-wl-icon';
  img.alt = '';
  img.loading = 'lazy';
  img.src = iconUrl(info);
  return img;
}

/**
 * @param {object} opts
 * @param {{symbol:string,name:string,ticker:string,market:string}[]} opts.symbols 所有可用代號（symbols.json）
 * @param {() => {active:string, lists:{id:string,name:string,items:any[]}[]}} opts.getState
 * @param {(state:object) => void} opts.setState
 * @param {() => Promise<Record<string,{c:number,prev:number|null}>>} opts.loadSummary
 * @param {(f:(sym:string,v:object)=>void) => () => void} [opts.onLive]
 */
export function registerWatchlist({ symbols, getState, setState, loadSummary, onLive }) {
  const bySymbol = new Map(symbols.map((s) => [s.symbol, s]));
  const byTicker = new Map(symbols.map((s) => [s.ticker, s]));

  // ---- 狀態操作（全部經過 commit，存檔＋重畫）
  const clone = () => structuredClone(getState());
  const activeOf = (st) => st.lists.find((l) => l.id === st.active) ?? st.lists[0];

  registerSidePanel({
    id: WATCHLIST_PANEL,
    title: '自選清單',
    icon: 'mc-list',
    order: 5,
    width: 300,
    resizable: true,
    minWidth: 240,
    maxWidth: 520,
    mount(ctx, body, header) {
      const style = document.createElement('style');
      style.textContent = CSS;
      const root = document.createElement('div');
      root.className = 'mc-wl';
      body.append(style, root);
      // 清單名稱 ▾ ／＋／⋯ 放進 Vela 的標題列，取代固定的「自選清單」標題（不然會出現兩次）
      const slot = header?.slot ?? null;
      if (slot) {
        header.setTitle('');
        slot.classList.add('mc-wl-slot');
      }
      let summary = {};
      const cells = new Map(); // 代號 → { price, pct }，即時報價只更新這兩格
      let chart = null;
      let offMarket = null;
      let finder = null;

      const commit = (st) => { setState(st); render(); };

      const current = () => byTicker.get(String(ctx.symbol ?? '').split(':').pop())?.symbol;

      function paint(sym) {
        const el = cells.get(sym);
        if (!el) return;
        const sm = summary[sym];
        const chg = sm?.prev ? (sm.c / sm.prev - 1) * 100 : null;
        el.price.textContent = fmtPrice(sm?.c);
        // 美股盤前／盤後／夜盤的價格：後面加小字標出時段
        if (sm?.ses) {
          const tag = document.createElement('span');
          tag.className = 'mc-wl-ses';
          tag.dataset.s = sm.ses;
          tag.title = SES_NAME[sm.ses] ?? '';
          tag.innerHTML = SES_ICON[sm.ses] ?? '';
          el.price.prepend(tag);
        }
        el.pct.textContent = chg == null ? '—' : `${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%`;
        el.pct.style.color = chg == null ? '' : chg >= 0 ? UP : DOWN;
      }

      // ---------------------------------------------------- 清單操作
      function newList(copyFrom) {
        const name = prompt('新清單的名稱', copyFrom ? `${copyFrom.name} 複本` : '新清單');
        if (!name?.trim()) return;
        const st = clone();
        const id = uid();
        st.lists.push({ id, name: name.trim(), items: copyFrom ? structuredClone(copyFrom.items) : [] });
        st.active = id;
        commit(st);
      }
      function renameList() {
        const st = clone();
        const l = activeOf(st);
        const name = prompt('清單名稱', l.name);
        if (!name?.trim()) return;
        l.name = name.trim();
        commit(st);
      }
      function deleteList() {
        const st = clone();
        if (st.lists.length <= 1) { alert('至少要保留一個清單'); return; }
        const l = activeOf(st);
        if (!confirm(`刪除清單「${l.name}」？（裡面的代號不會受影響，只是不在這個清單）`)) return;
        st.lists = st.lists.filter((x) => x.id !== l.id);
        st.active = st.lists[0].id;
        commit(st);
      }
      function addSection(beforeIndex) {
        const name = prompt('區段標題（例如：加密貨幣、AI 概念股）', '新區段');
        if (!name?.trim()) return;
        const st = clone();
        const l = activeOf(st);
        const sec = { section: name.trim(), id: uid() };
        if (beforeIndex == null) l.items.push(sec);
        else l.items.splice(beforeIndex, 0, sec);
        commit(st);
      }
      function autoGroup() {
        const st = clone();
        const l = activeOf(st);
        if (!confirm(`把「${l.name}」裡還沒分區段的代號，依類別（加密貨幣、半導體、電力與工業…）分進區段？\n你自己取過名字的區段不會動；標題還是「新區段」的會拆掉重分。`)) return;
        l.items = groupByCategory(l.items, uid);
        commit(st);
      }
      function toggleSymbol(listId, sym) {
        const st = clone();
        const l = st.lists.find((x) => x.id === listId);
        if (!l) return;
        if (l.items.includes(sym)) l.items = l.items.filter((x) => x !== sym);
        else l.items.push(sym);
        commit(st);
      }

      function listMenu(e) {
        const st = getState();
        const r = e.currentTarget.getBoundingClientRect();
        openMenu(r.left, r.bottom + 2, [
          { header: '切換清單' },
          ...st.lists.map((l) => ({
            label: l.name,
            checked: l.id === st.active,
            count: l.items.filter((x) => !isSection(x)).length,
            run: () => { const s2 = clone(); s2.active = l.id; commit(s2); },
          })),
          'sep',
          { label: '＋ 新增清單…', run: () => newList() },
          { label: '複製這個清單…', run: () => newList(activeOf(getState())) },
          { label: '重新命名…', run: renameList },
          { label: '新增區段（分類標題）…', run: () => addSection() },
          { label: '依類別自動分類…', run: autoGroup },
          'sep',
          { label: '刪除這個清單', danger: true, run: deleteList },
        ]);
      }

      function rowMenu(e, sym, index) {
        e.preventDefault();
        const st = getState();
        const info = bySymbol.get(sym);
        openMenu(e.clientX, e.clientY, [
          { header: `${info?.ticker ?? sym}　${info?.name ?? ''}` },
          { label: '在圖表上開啟', run: () => ctx.setSymbol(info.ticker) },
          { label: '看新聞（新分頁）', run: () => window.open(newsUrl(info, sym), '_blank', 'noopener') },
          'sep',
          { header: '加入／移出清單' },
          ...st.lists.map((l) => ({ label: l.name, checked: l.items.includes(sym), run: () => toggleSymbol(l.id, sym) })),
          'sep',
          { label: '在這上面插入區段…', run: () => addSection(index) },
          { label: '從這個清單移除', danger: true, run: () => toggleSymbol(st.active, sym) },
        ]);
      }

      function sectionMenu(e, index) {
        e.preventDefault();
        openMenu(e.clientX, e.clientY, [
          {
            label: '重新命名…',
            run: () => {
              const st = clone();
              const it = activeOf(st).items[index];
              const name = prompt('區段標題', it.section);
              if (!name?.trim()) return;
              it.section = name.trim();
              commit(st);
            },
          },
          { label: '在這上面插入區段…', run: () => addSection(index) },
          {
            label: '刪除區段（代號保留）',
            danger: true,
            run: () => {
              const st = clone();
              activeOf(st).items.splice(index, 1);
              commit(st);
            },
          },
        ]);
      }

      // ---------------------------------------------------- 拖曳排序
      let dragFrom = null;
      function makeDraggable(el, index) {
        el.draggable = true;
        el.dataset.index = index;
        el.addEventListener('dragstart', (e) => {
          dragFrom = index;
          el.classList.add('mc-wl-drag');
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', String(index));
        });
        el.addEventListener('dragend', () => {
          dragFrom = null;
          el.classList.remove('mc-wl-drag');
          clearOver();
        });
        el.addEventListener('dragover', (e) => {
          if (dragFrom == null) return;
          e.preventDefault();
          clearOver();
          const r = el.getBoundingClientRect();
          const top = e.clientY < r.top + r.height / 2;
          const items = activeOf(getState()).items;
          if (!isSection(items[dragFrom])) { el.classList.add(top ? 'mc-wl-over-top' : 'mc-wl-over-bottom'); return; }
          // 拖整組：提示線畫在真正會放下的位置（兩組之間）
          const to = snapGroupTarget(items, top ? index : index + 1);
          const els = [...root.querySelectorAll('[data-index]')];
          const at = els.find((x) => Number(x.dataset.index) >= to);
          if (at) at.classList.add('mc-wl-over-top');
          else els.at(-1)?.classList.add('mc-wl-over-bottom');
        });
        el.addEventListener('drop', (e) => {
          if (dragFrom == null) return;
          e.preventDefault();
          const r = el.getBoundingClientRect();
          let to = e.clientY < r.top + r.height / 2 ? index : index + 1;
          const from = dragFrom;
          clearOver();
          const st = clone();
          const l = activeOf(st);
          const next = moveItem(l.items, from, to);
          if (!next) return;
          l.items = next;
          commit(st);
        });
      }
      const clearOver = () => {
        for (const x of root.querySelectorAll('.mc-wl-over-top,.mc-wl-over-bottom')) x.classList.remove('mc-wl-over-top', 'mc-wl-over-bottom');
      };

      // ---------------------------------------------------- 搜尋新增
      function openFinder() {
        finder?.remove();
        const box = document.createElement('div');
        box.className = 'mc-wl-find';
        const head = document.createElement('div');
        head.className = 'mc-wl-find-head';
        const input = document.createElement('input');
        input.placeholder = '搜尋代號或名稱，例如 TSLA、台積電';
        input.setAttribute('aria-label', '搜尋代號');
        const close = document.createElement('button');
        close.className = 'mc-wl-btn';
        close.textContent = '✕';
        close.title = '完成';
        head.append(input, close);
        const list = document.createElement('div');
        list.className = 'mc-wl-find-list';
        box.append(head, list);
        root.append(box);
        finder = box;
        let hl = 0;
        let shown = [];

        const draw = () => {
          const q = input.value.trim().toLowerCase();
          const items = activeOf(getState()).items;
          shown = symbols.filter((s) => !q || s.ticker.toLowerCase().includes(q) || s.symbol.toLowerCase().includes(q) || s.name.toLowerCase().includes(q));
          hl = Math.min(hl, Math.max(0, shown.length - 1));
          list.textContent = '';
          shown.forEach((s, i) => {
            const row = document.createElement('div');
            row.className = 'mc-wl-find-row' + (i === hl ? ' hl' : '');
            const name = document.createElement('div');
            name.className = 'mc-wl-sym';
            const b = document.createElement('b');
            b.textContent = s.ticker;
            const sm = document.createElement('small');
            sm.textContent = s.name === s.ticker ? s.symbol : s.name; // 用中文名當代號的，小字改放原代號
            name.append(b, sm);
            const mk = document.createElement('span');
            mk.className = 'mk';
            mk.textContent = MARKET_NAME[s.market] ?? '';
            const ok = document.createElement('span');
            ok.className = 'ok';
            ok.textContent = items.includes(s.symbol) ? '✓' : '＋';
            ok.title = items.includes(s.symbol) ? '已在清單裡，點一下移除' : '加入清單';
            row.append(iconImg(s), name, mk, ok);
            row.onclick = () => { toggleSymbol(getState().active, s.symbol); draw(); };
            list.append(row);
          });
          if (!shown.length) {
            const e = document.createElement('div');
            e.className = 'mc-wl-empty';
            e.textContent = '找不到。要新增其他代號，請加到 symbols.json（見 README）。';
            list.append(e);
          }
          if (document.activeElement !== input) input.focus();
        };
        const done = () => { box.remove(); finder = null; };
        input.oninput = () => { hl = 0; draw(); };
        input.onkeydown = (e) => {
          if (e.key === 'Escape') { e.stopPropagation(); done(); }
          else if (e.key === 'ArrowDown') { e.preventDefault(); hl = Math.min(shown.length - 1, hl + 1); draw(); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); hl = Math.max(0, hl - 1); draw(); }
          else if (e.key === 'Enter' && shown[hl]) { toggleSymbol(getState().active, shown[hl].symbol); draw(); }
        };
        close.onclick = done;
        draw();
        setTimeout(() => input.focus(), 0);
      }

      // ---------------------------------------------------- 畫面
      let lastListId = null;
      function render() {
        const st = getState();
        const lst = activeOf(st);
        const cur = current();
        // 整個清單會重畫，先記住捲動位置，畫完再捲回去（否則點一檔股票就跳回最上面）。
        // 切到另一個清單時才從最上面開始。
        const oldBody = root.querySelector('.mc-wl-body');
        const keepScroll = oldBody && lastListId === lst.id ? oldBody.scrollTop : 0;
        lastListId = lst.id;
        root.textContent = '';
        cells.clear();

        const head = document.createElement('div');
        head.className = 'mc-wl-head';
        const title = document.createElement('button');
        title.className = 'mc-wl-title';
        title.title = '切換清單、新增、重新命名…';
        const tn = document.createElement('span');
        tn.textContent = lst.name;
        const caret = document.createElement('small');
        caret.textContent = '▾';
        title.append(tn, caret);
        title.onclick = listMenu;
        const addBtn = document.createElement('button');
        addBtn.className = 'mc-wl-btn';
        addBtn.textContent = '＋';
        addBtn.title = '新增代號';
        addBtn.onclick = openFinder;
        const more = document.createElement('button');
        more.className = 'mc-wl-btn';
        more.textContent = '⋯';
        more.title = '清單選單';
        more.onclick = listMenu;
        head.append(title, addBtn, more);

        const cols = document.createElement('div');
        cols.className = 'mc-wl-cols';
        for (const t of ['商品', '最新價', '漲跌%']) {
          const c = document.createElement('div');
          c.textContent = t;
          cols.append(c);
        }

        const bodyEl = document.createElement('div');
        bodyEl.className = 'mc-wl-body';
        if (slot) {
          slot.textContent = '';
          slot.append(head);
          root.append(cols, bodyEl);
        } else {
          root.append(head, cols, bodyEl);
        }

        const items = lst.items;
        if (!items.some((x) => !isSection(x) && bySymbol.has(x)) && !items.some(isSection)) {
          const e = document.createElement('div');
          e.className = 'mc-wl-empty';
          e.append('這個清單是空的');
          const b = document.createElement('button');
          b.textContent = '＋ 新增代號';
          b.onclick = openFinder;
          e.append(document.createElement('br'), b);
          bodyEl.append(e);
        }

        let collapsed = false;
        items.forEach((it, index) => {
          if (isSection(it)) {
            collapsed = !!it.collapsed;
            const sec = document.createElement('div');
            sec.className = 'mc-wl-sec' + (collapsed ? ' closed' : '');
            const i = document.createElement('i');
            i.textContent = '▾';
            const t = document.createElement('span');
            t.textContent = it.section;
            const cnt = document.createElement('em');
            let n = 0;
            for (let k = index + 1; k < items.length && !isSection(items[k]); k++) n++;
            cnt.textContent = n;
            sec.append(i, t, cnt);
            sec.title = '點一下收合／展開，右鍵重新命名或刪除，可拖曳';
            sec.onclick = () => {
              const s2 = clone();
              const x = activeOf(s2).items[index];
              x.collapsed = !x.collapsed;
              commit(s2);
            };
            sec.oncontextmenu = (e) => sectionMenu(e, index);
            makeDraggable(sec, index);
            bodyEl.append(sec);
            return;
          }
          const info = bySymbol.get(it);
          if (!info || collapsed) return;
          const row = document.createElement('div');
          row.className = 'mc-wl-row' + (it === cur ? ' on' : '');
          row.title = `${info.symbol}　${info.name}`;
          const name = document.createElement('div');
          name.className = 'mc-wl-sym';
          const b = document.createElement('b');
          b.textContent = info.ticker;
          name.append(b); // 中文名只放在滑鼠提示（title），列上只顯示代號
          const price = document.createElement('div');
          price.className = 'mc-wl-num';
          const pct = document.createElement('div');
          pct.className = 'mc-wl-num';
          cells.set(it, { price, pct });
          paint(it);
          const del = document.createElement('button');
          del.className = 'mc-wl-del';
          del.textContent = '✕';
          del.title = '從這個清單移除';
          del.onclick = (e) => { e.stopPropagation(); toggleSymbol(st.active, it); };
          row.append(iconImg(info), name, price, pct, del);
          row.onclick = () => ctx.setSymbol(info.ticker);
          row.oncontextmenu = (e) => rowMenu(e, it, index);
          makeDraggable(row, index);
          bodyEl.append(row);
        });
        if (finder) root.append(finder);
        if (keepScroll) bodyEl.scrollTop = keepScroll;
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
        destroy() { offMarket?.(); offLive?.(); refreshers.delete(render); closeMenu(); },
        refresh: render,
      };
    },
  });
}
