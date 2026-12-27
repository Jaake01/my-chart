// 常用工具列：在左側畫線工具選單裡按 ☆ 的工具，會出現在這條浮動工具列上（跟 TradingView 的「我的最愛工具列」一樣）。
//
// - 抓左邊的 ⋮⋮ 可以拖到畫面任何地方，位置同步到雲端（prefs.js）。
// - 點一下圖示選用那個工具，再點一下取消；按住左右拖曳改順序；右鍵從常用工具移除。
// - 常用工具的清單存在使用者設定裡（會同步到雲端），見 main.js。
//
// Vela 只有記住「哪些工具加了星號」，畫面上沒有任何地方顯示，所以這條工具列是自己做的。

import * as prefs from './prefs.js';
import { drawingTypes } from '@luxalgo/vela/plugin';


const CSS = `
.mc-favbar { position: fixed; z-index: 35; /* 在 Vela 的面板（25）之上、對話框和手機選單（40）之下 */ display: flex; align-items: center; gap: 2px; padding: 3px;
  background: #1e222d; border: 1px solid #363a45; border-radius: 6px; box-shadow: 0 2px 10px rgba(0,0,0,.45);
  color: #d1d4dc; font: 12px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, "Noto Sans TC", "Microsoft JhengHei", sans-serif;
  user-select: none; -webkit-user-select: none; }
.mc-favbar-grip { width: 14px; height: 30px; cursor: grab; touch-action: none; display: flex; align-items: center; justify-content: center;
  color: #d1d4dc; letter-spacing: -2px; font-size: 13px; }
.mc-favbar-grip:active { cursor: grabbing; }
.mc-favbar button { width: 32px; height: 32px; padding: 0; border: 0; border-radius: 4px; background: transparent; color: inherit;
  display: flex; align-items: center; justify-content: center; cursor: pointer; }
.mc-favbar button:hover { background: #2a2e39; }
.mc-favbar button[aria-pressed="true"] { background: rgba(41,98,255,.22); color: #2962ff; }
.mc-favbar button svg { width: 22px; height: 22px; pointer-events: none; }
.mc-favbar button { touch-action: none; }
.mc-favbar button.mc-favbar-dragging { background: #2a2e39; outline: 1px dashed #5d606b; cursor: grabbing; }
.mc-favbar-empty { padding: 0 8px 0 2px; color: #d1d4dc; white-space: nowrap; }
`;

/**
 * chart：() => 目前的 chart
 * onChange(favs)：常用工具清單變了（要存檔）
 */
export function setupFavbar({ chart, onChange }) {
  if (!document.querySelector('#mc-favbar-css')) {
    const st = document.createElement('style');
    st.id = 'mc-favbar-css';
    st.textContent = CSS;
    document.head.append(st);
  }
  const bar = document.createElement('div');
  bar.className = 'mc-favbar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', '常用工具');
  document.body.append(bar);

  const grip = document.createElement('div');
  grip.className = 'mc-favbar-grip';
  grip.textContent = '⋮⋮';
  grip.title = '拖曳移動常用工具列';

  // ---- 位置：存的是左上角佔視窗寬高的比例，視窗大小改變時跟著縮放
  let pos = null;
  pos = prefs.get('favbar', null);
  const place = () => {
    const w = bar.offsetWidth;
    const h = bar.offsetHeight;
    const W = window.innerWidth;
    const H = window.innerHeight;
    // 預設：畫面下方中間，時間軸上面一點
    let x = pos ? pos.x * W : (W - w) / 2;
    let y = pos ? pos.y * H : H - h - 70;
    x = Math.max(4, Math.min(W - w - 4, x));
    y = Math.max(4, Math.min(H - h - 4, y));
    bar.style.left = `${Math.round(x)}px`;
    bar.style.top = `${Math.round(y)}px`;
  };
  window.addEventListener('resize', place);
  prefs.onChange('favbar', (v) => { pos = v ?? null; place(); }); // 別的裝置移動過

  let drag = null;
  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const r = bar.getBoundingClientRect();
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    grip.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  grip.addEventListener('pointermove', (e) => {
    if (!drag) return;
    pos = { x: (e.clientX - drag.dx) / window.innerWidth, y: (e.clientY - drag.dy) / window.innerHeight };
    place();
  });
  const endDrag = () => {
    if (!drag) return;
    drag = null;
    prefs.set('favbar', pos);
  };
  grip.addEventListener('pointerup', endDrag);
  grip.addEventListener('pointercancel', endDrag);

  // ---- 內容
  const metaOf = () => {
    const m = new Map();
    try { for (const t of drawingTypes(chart().i18n)) m.set(t.type, t); } catch {}
    return m;
  };
  const render = () => {
    const d = chart().drawings;
    const favs = d.favorites();
    const meta = metaOf();
    const active = d.getTool();
    bar.replaceChildren(grip);
    if (!favs.length) {
      const empty = document.createElement('span');
      empty.className = 'mc-favbar-empty';
      empty.textContent = '常用工具：在左側工具選單按 ☆ 加入';
      bar.append(empty);
    }
    for (const type of favs) {
      const m = meta.get(type);
      if (!m) continue;
      const label = typeof m.label === 'string' ? m.label : type;
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.type = type;
      b.title = `${label}（右鍵從常用工具移除）`;
      b.setAttribute('aria-label', label);
      b.setAttribute('aria-pressed', String(active === type));
      b.innerHTML = m.icon;
      b.addEventListener('click', () => {
        if (justDragged) return; // 拖曳排序放開時不要順便選工具
        const c = chart().drawings;
        c.setTool(c.getTool() === type ? null : type);
      });
      b.addEventListener('pointerdown', (e) => startReorder(e, b));
      b.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        chart().drawings.setFavorite(type, false);
      });
      bar.append(b);
    }
    place();
  };
  // ---- 按住圖示左右拖曳，改變順序（移動超過 5px 才算拖曳，不然就是一般的點一下）
  let justDragged = false;
  const startReorder = (e, btn) => {
    if (e.button !== 0) return;
    const x0 = e.clientX;
    let dragging = false;
    // 拖曳中會搬動按鈕在 DOM 裡的位置，這會讓按鈕失去 pointer capture，所以改在 window 上聽
    const move = (ev) => {
      const dx = ev.clientX - x0;
      if (!dragging) {
        if (Math.abs(dx) < 5) return;
        dragging = true;
        btn.classList.add('mc-favbar-dragging');
      }
      // 游標經過哪個按鈕的中線，就把拖著的按鈕插到它前面或後面
      const others = [...bar.querySelectorAll('button')].filter((o) => o !== btn);
      let before = null;
      for (const o of others) {
        const r = o.getBoundingClientRect();
        if (ev.clientX < r.left + r.width / 2) { before = o; break; }
      }
      if (before) { if (btn.nextElementSibling !== before) bar.insertBefore(btn, before); }
      else if (bar.lastElementChild !== btn) bar.append(btn);
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (!dragging) return;
      btn.classList.remove('mc-favbar-dragging');
      justDragged = true;
      setTimeout(() => { justDragged = false; }, 0);
      const order = [...bar.querySelectorAll('button')].map((o) => o.dataset.type);
      // Vela 的 setFavorites 只比對「有哪些」不管順序，順序變了會被當成沒變，所以先清空再設回去
      const d = chart().drawings;
      d.setFavorites([]);
      d.setFavorites(order); // 觸發 drawing:favorites → 重畫＋存檔
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };

  const syncActive = ({ type } = {}) => {
    for (const b of bar.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.type === type));
  };

  const c = chart();
  c.on('drawing:favorites', ({ favorites }) => { render(); onChange?.(favorites); });
  c.on('drawing:tool', syncActive);
  c.on('drawing:types', render);
  render();
  return { render };
}
