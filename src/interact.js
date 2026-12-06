// 圖上的物件（K 線、指標的線和柱子）跟 TradingView 一樣可以操作：
//
// - 滑鼠移到物件上 → 游標變手指
// - 點一下 → 選取（線上、K 線上出現藍色小圓圈，指標的圖例那一列也會標亮；見 selection.js）
// - 點兩下 → 打開它的設定（K 線 → 商品樣式設定；指標 → 指標設定）
// - 右鍵 → 選單最上面多出「設定／隱藏／移除」
// - 選取指標後按 Delete 移除、按 Esc 取消選取
//
// Vela 只有畫線有這套功能，K 線和指標沒有，所以自己做：
// 十字線事件會給滑鼠所在的時間、數值，以及每條序列在那根 K 棒的數值，
// 換算成像素後跟滑鼠的 y 比，距離 HIT_PX 以內就算指到。

import { registerWidgetAction } from '@luxalgo/vela/plugin';
import { seriesKind, setSelectedMark, SELECT_COLOR } from './selection.js';

const HIT_PX = 6;
const COLUMN_KINDS = new Set(['columns', 'histogram']);

let menuHit = null; // 右鍵時指到的物件
let api = null; // setupInteraction 之後才有

// 自己畫的圖層（例如清算地圖）沒有序列可以比，由圖層自己回報「滑鼠在不在我上面」
// fn(clientX, clientY) → 指標的 nativeType，或 null
const overlayHits = new Set();
export function registerOverlayHit(fn) { overlayHits.add(fn); }
let mouse = null; // 最後的滑鼠位置（client 座標）

// ---------------------------------------------------------------- 右鍵選單
// 跟上方工具列按鈕一樣，在建立 workspace 之前就註冊
const onIndicator = () => menuHit?.kind === 'indicator';
registerWidgetAction({
  id: 'mc.ctx.settings',
  target: 'context:body',
  label: '指標設定…',
  icon: 'mc-gear',
  order: -100,
  when: onIndicator,
  run: () => api?.openSettings(menuHit),
});
registerWidgetAction({
  id: 'mc.ctx.hide',
  target: 'context:body',
  label: '隱藏此指標',
  icon: 'mc-eye',
  order: -99,
  when: onIndicator,
  run: () => {
    const h = api?.handleOf(menuHit?.id);
    api?.select(null);
    h?.setVisible(false);
  },
});
registerWidgetAction({
  id: 'mc.ctx.remove',
  target: 'context:body',
  label: '移除此指標',
  icon: 'mc-trash',
  order: -98,
  when: onIndicator,
  run: () => {
    const h = api?.handleOf(menuHit?.id);
    api?.select(null);
    h?.remove();
  },
});
registerWidgetAction({
  id: 'mc.ctx.candles',
  target: 'context:body',
  label: 'K 線樣式設定…',
  icon: 'mc-gear',
  order: -100,
  when: () => menuHit?.kind === 'candles',
  run: () => api?.openSettings(menuHit),
});

/**
 * @param {object} o
 * @param {() => any} o.chart 目前的 chart
 * @param {Map<string, {priceToY: (v: number) => number}>} o.paneGeom 各窗格的「數值 → y 座標」
 * @param {HTMLElement} o.root 圖表的外層元素
 */
export function setupInteraction({ chart, paneGeom, root }) {
  let hover = null; // 最近一次十字線事件
  let selected = null; // { kind: 'indicator', id, paneId } | { kind: 'candles' }

  injectStyle();

  // ------------------------------------------------------------ 判斷滑鼠指到什麼
  const handleOf = (id) => chart().indicators().find((h) => h.id === id);
  const belongs = (sid, h) => sid.startsWith(`${h.id}-`) || (!!h.nativeType && sid.startsWith(`${h.nativeType}:`));

  function hitTest(ev) {
    if (!ev || ev.time == null || ev.price == null || !ev.paneId) return null;
    const geom = paneGeom.get(ev.paneId);
    if (!geom) return null;
    const y = geom.priceToY(ev.price);
    const pane = chart().panes.list().find((p) => p.id === ev.paneId);
    const handles = chart().indicators();

    let best = null;
    for (const info of pane?.indicators ?? []) {
      const h = handles.find((x) => x.id === info.id);
      if (!h || h.visible === false) continue;
      for (const [sid, v] of ev.values ?? []) {
        if (!Number.isFinite(v) || !belongs(sid, h)) continue;
        if (sid.endsWith('-sel') || sid.includes('anchor')) continue; // 選取圓圈、RSI 的 0／100 等隱形線
        const kind = seriesKind.get(sid) ?? sid.split(':')[1];
        const vy = geom.priceToY(v);
        let d = Math.abs(vy - y);
        if (COLUMN_KINDS.has(kind)) {
          // 柱子：從 0 到數值整根都算
          const y0 = geom.priceToY(0);
          if (y >= Math.min(y0, vy) - 1 && y <= Math.max(y0, vy) + 1) d = 0;
        }
        if (d <= HIT_PX && (!best || d < best.d)) best = { kind: 'indicator', id: h.id, paneId: ev.paneId, d };
      }
    }
    if (best) return best;

    // 自己畫的圖層（清算地圖等）：K 線疊在它上面，但在它的框裡點，當作點它
    const ov = overlayHit();
    if (ov) return ov;

    // K 線：滑鼠在那根 K 棒的最高價～最低價之間
    const o = ev.ohlc;
    if (ev.paneKind === 'price' && o && o.time === ev.time) {
      const yh = geom.priceToY(o.high);
      const yl = geom.priceToY(o.low);
      if (y >= Math.min(yh, yl) - 3 && y <= Math.max(yh, yl) + 3) return { kind: 'candles', paneId: ev.paneId };
    }
    return null;
  }

  function overlayHit() {
    if (!mouse) return null;
    for (const fn of overlayHits) {
      const type = fn(mouse.x, mouse.y);
      const h = type && chart().indicators().find((x) => x.nativeType === type && x.visible !== false);
      if (h) {
        const pane = chart().panes.list().find((p) => p.indicators.some((i) => i.id === h.id));
        return { kind: 'indicator', id: h.id, paneId: pane?.id ?? 'price' };
      }
    }
    return null;
  }

  /** 正在畫線、測量，或滑鼠在畫線上 → 交給 Vela 自己處理 */
  function drawingsBusy() {
    const d = chart().drawings;
    try {
      return !!(d.getTool() || d.getMode() || d.hovered());
    } catch {
      return false;
    }
  }

  // ------------------------------------------------------------ 游標
  const dataCanvas = () => root.querySelector('canvas[style*="touch-action"]');

  function onHover(ev) {
    hover = ev;
    const canvas = dataCanvas();
    if (!canvas) return;
    const cur = canvas.style.cursor;
    if (cur !== '' && cur !== 'pointer') return; // 拖曳中、在座標軸或畫線上：保留 Vela 的游標
    // 畫線、圖示（旗子等）：Vela 選得到，但滑鼠移上去游標不會變，這裡補成手指
    let onDrawing = false;
    try {
      const d = chart().drawings;
      onDrawing = !d.getTool() && !d.getMode() && !!d.hovered();
    } catch {}
    const hit = onDrawing || (!drawingsBusy() && hitTest(ev));
    canvas.style.cursor = hit ? 'pointer' : '';
    markLegend(); // Vela 重畫圖例時會把標記洗掉，順手補上
  }

  // ------------------------------------------------------------ 選取
  const same = (a, b) => a?.kind === b?.kind && a?.id === b?.id;

  function select(hit) {
    const next = hit ? { kind: hit.kind, id: hit.id, paneId: hit.paneId } : null;
    if (same(next, selected)) return;
    selected = next;
    setSelectedMark(selected?.kind === 'indicator' ? selected.id : selected?.kind ?? null);
    window.dispatchEvent(new CustomEvent('mc:selection', { detail: selected }));
    if (selected) {
      try { chart().drawings.select(null); } catch {} // 跟畫線的選取互斥
    }
    markLegend();
  }

  /** 選取的指標，它在圖例上那一列加底色 */
  function markLegend() {
    let target = null;
    if (selected?.kind === 'indicator') {
      const pane = chart().panes.list().find((p) => p.indicators.some((i) => i.id === selected.id));
      const idx = pane?.indicators.findIndex((i) => i.id === selected.id) ?? -1;
      const box = pane && root.querySelector(`[data-vela-pane="${CSS.escape(pane.id)}"]`);
      target = box ? [...box.children].filter((c) => c.tagName === 'DIV')[idx] ?? null : null;
    }
    for (const el of root.querySelectorAll('.mc-legend-selected')) if (el !== target) el.classList.remove('mc-legend-selected');
    target?.classList.add('mc-legend-selected');
  }

  // ------------------------------------------------------------ 打開設定
  function openSettings(hit) {
    if (!hit) return;
    const r = chart().renderer;
    if (hit.kind === 'indicator') r.openIndicatorSettings(hit.id);
    else r.openSettings('symbol');
  }

  // ------------------------------------------------------------ 事件
  chart().renderer.onCrosshairMove(onHover);
  root.addEventListener('pointermove', (e) => { mouse = { x: e.clientX, y: e.clientY }; }, true);
  root.addEventListener('pointerleave', () => { mouse = null; });

  chart().renderer.onClick(() => {
    if (drawingsBusy()) return;
    select(hitTest(hover));
  });

  // 點兩下：Vela 預設是「放大這個窗格」，指到物件時改成開設定（capture 階段先攔下來）
  root.addEventListener(
    'dblclick',
    (e) => {
      if (e.target?.tagName !== 'CANVAS' || drawingsBusy()) return;
      const hit = hitTest(hover);
      if (!hit) return;
      e.stopPropagation();
      e.preventDefault();
      select(hit);
      openSettings(hit);
    },
    true,
  );

  // 右鍵：先記下指到什麼並選取，選單的項目再依此顯示
  root.addEventListener(
    'contextmenu',
    (e) => {
      if (e.target?.tagName !== 'CANVAS') return;
      menuHit = drawingsBusy() ? null : hitTest(hover);
      if (menuHit) select(menuHit);
    },
    true,
  );

  // 左上角圖例的指標名稱：點一下選取、右鍵出現「設定／隱藏／移除」選單
  const legendHit = (el) => {
    const row = el?.closest?.('[data-vela-pane] > div');
    if (!row) return null;
    const box = row.parentElement;
    const pane = chart().panes.list().find((p) => p.id === box.getAttribute('data-vela-pane'));
    const idx = [...box.children].filter((c) => c.tagName === 'DIV').indexOf(row);
    const info = pane?.indicators[idx];
    return info ? { kind: 'indicator', id: info.id, paneId: pane.id } : null;
  };
  root.addEventListener(
    'contextmenu',
    (e) => {
      const hit = legendHit(e.target);
      if (!hit) return;
      e.preventDefault();
      e.stopPropagation();
      select(hit);
      showMenu(e.clientX, e.clientY, hit);
    },
    true,
  );
  root.addEventListener('click', (e) => {
    if (e.target?.closest?.('button')) return; // 圖例上的眼睛、齒輪、× 照 Vela 原本的
    const hit = legendHit(e.target);
    if (hit) select(hit);
  });

  chart().on('drawing:selected', ({ id }) => {
    if (id) select(null);
  });

  window.addEventListener('keydown', (e) => {
    if (!selected) return;
    const t = e.target;
    if (t?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName ?? '')) return;
    if (e.key === 'Escape') select(null);
    else if ((e.key === 'Delete' || e.key === 'Backspace') && selected.kind === 'indicator') {
      e.preventDefault();
      const h = handleOf(selected.id);
      select(null);
      h?.remove();
    }
  });

  // 指標被移除（例如從圖例的 ×）→ 取消選取
  chart().on?.('indicator:removed', ({ id } = {}) => {
    if (selected?.id === id) select(null);
  });

  api = { openSettings, select, handleOf };
  return { select, hitTest, showMenu };
}

// ---------------------------------------------------------------- 自己的小選單（圖例、清算地圖控制列的右鍵）
let menuEl = null;
function closeMenu() { menuEl?.remove(); menuEl = null; }
/** 在 (x, y) 顯示指標選單：設定／隱藏／移除 */
export function showMenu(x, y, hit) {
  closeMenu();
  if (!api || hit?.kind !== 'indicator') return;
  const h = api.handleOf(hit.id);
  if (!h) return;
  menuEl = document.createElement('div');
  menuEl.className = 'mc-menu';
  const items = [
    ['⚙', '指標設定…', () => api.openSettings(hit)],
    ['👁', '隱藏此指標', () => { api.select(null); h.setVisible(false); }],
    ['🗑', '移除此指標', () => { api.select(null); h.remove(); }],
  ];
  for (const [icon, label, run] of items) {
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = `<span>${icon}</span>${label}`;
    b.addEventListener('click', () => { closeMenu(); run(); });
    menuEl.append(b);
  }
  document.body.append(menuEl);
  const r = menuEl.getBoundingClientRect();
  menuEl.style.left = `${Math.min(x, window.innerWidth - r.width - 4)}px`;
  menuEl.style.top = `${Math.min(y, window.innerHeight - r.height - 4)}px`;
  setTimeout(() => {
    const off = (e) => {
      if (menuEl?.contains(e.target)) return;
      closeMenu();
      window.removeEventListener('pointerdown', off, true);
      window.removeEventListener('keydown', esc, true);
    };
    const esc = (e) => { if (e.key === 'Escape') off(e); };
    window.addEventListener('pointerdown', off, true);
    window.addEventListener('keydown', esc, true);
  }, 0);
}

function injectStyle() {
  const css = `.mc-legend-selected{background:${SELECT_COLOR}33;border-radius:4px;outline:1px solid ${SELECT_COLOR}99}
.mc-menu{position:fixed;z-index:1000;min-width:150px;padding:4px;background:#1e222d;border:1px solid #2a2e39;border-radius:6px;box-shadow:0 4px 16px rgba(0,0,0,.5);display:flex;flex-direction:column;
  font:13px -apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,"Noto Sans TC","Microsoft JhengHei",sans-serif}
.mc-menu button{display:flex;align-items:center;gap:8px;border:0;background:transparent;color:#d1d4dc;padding:6px 10px;border-radius:4px;cursor:pointer;text-align:left;font:inherit}
.mc-menu button:hover{background:#2a2e39}
.mc-menu button span{width:16px;text-align:center;font-size:12px}`;
  const el = document.createElement('style');
  el.textContent = css;
  document.head.append(el);
}
