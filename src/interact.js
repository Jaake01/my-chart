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

    // K 線：滑鼠在那根 K 棒的最高價～最低價之間
    const o = ev.ohlc;
    if (ev.paneKind === 'price' && o && o.time === ev.time) {
      const yh = geom.priceToY(o.high);
      const yl = geom.priceToY(o.low);
      if (y >= Math.min(yh, yl) - 3 && y <= Math.max(yh, yl) + 3) return { kind: 'candles', paneId: ev.paneId };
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
  return { select, hitTest };
}

function injectStyle() {
  const css = `.mc-legend-selected{background:${SELECT_COLOR}33;border-radius:4px;outline:1px solid ${SELECT_COLOR}99}`;
  const el = document.createElement('style');
  el.textContent = css;
  document.head.append(el);
}
