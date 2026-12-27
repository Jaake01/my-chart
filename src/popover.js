// 共用的小彈出視窗（帳號選單、價格警示）：深色卡片、貼在工具列按鈕下面；手機版改成畫面底部的面板。
// 點外面、按 Esc、或再按一次同一顆按鈕就關掉。取代瀏覽器原生的 confirm()／alert()（那個很醜，手機上還會擋住畫面）。

const CSS = `
.mc-pop *, .mc-dialog * { box-sizing: border-box; }
.mc-pop { position: fixed; z-index: 60; min-width: 260px; max-width: min(360px, calc(100vw - 16px)); max-height: calc(100vh - 80px);
  overflow: auto; background: #1e222d; border: 1px solid #363a45; border-radius: 8px; box-shadow: 0 8px 28px rgba(0,0,0,.55);
  color: #d1d4dc; font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, "Noto Sans TC", "Microsoft JhengHei", sans-serif;
  animation: mc-pop-in .12s ease-out; }
@keyframes mc-pop-in { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: none; } }
.mc-pop.mc-pop-sheet { left: 0 !important; right: 0; bottom: 0; top: auto !important; max-width: none; border-radius: 12px 12px 0 0;
  padding-bottom: env(safe-area-inset-bottom); animation-name: mc-sheet-in; }
@keyframes mc-sheet-in { from { transform: translateY(24px); opacity: 0; } to { transform: none; opacity: 1; } }
.mc-pop-head { display: flex; align-items: center; gap: 10px; padding: 14px 14px 10px; border-bottom: 1px solid #2a2e39; }
.mc-pop-title { font-weight: 600; font-size: 14px; color: #fff; }
.mc-pop-sub { font-size: 12px; color: #d1d4dc; opacity: .85; word-break: break-all; }
.mc-pop-body { padding: 8px 0; }
.mc-pop-row { display: flex; align-items: center; gap: 10px; width: 100%; padding: 8px 14px; border: 0; background: transparent;
  color: inherit; font: inherit; text-align: left; cursor: pointer; }
.mc-pop-row:hover:not(:disabled) { background: #2a2e39; }
.mc-pop-row:disabled { opacity: .45; cursor: default; }
.mc-pop-row svg { width: 18px; height: 18px; flex: none; }
.mc-pop-row .mc-pop-kbd { margin-left: auto; font-size: 11px; padding: 1px 5px; border: 1px solid #434651; border-radius: 3px; opacity: .8; }
.mc-pop-sep { height: 1px; margin: 6px 0; background: #2a2e39; }
.mc-pop-note { padding: 6px 14px 10px; font-size: 12px; opacity: .85; }
.mc-pop-btn { padding: 6px 12px; border: 0; border-radius: 4px; background: #2962ff; color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
.mc-pop-btn:hover { background: #1e53e5; }
.mc-pop-btn.mc-pop-ghost { background: #2a2e39; color: #d1d4dc; font-weight: 400; }
.mc-pop-btn.mc-pop-ghost:hover { background: #363a45; }
.mc-pop input { min-width: 0; padding: 6px 8px; border: 1px solid #434651; border-radius: 4px; background: #131722; color: #fff; font: inherit; }
.mc-pop input:focus { outline: none; border-color: #2962ff; }
.mc-pop-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
.mc-pop-avatar { width: 34px; height: 34px; border-radius: 50%; flex: none; display: flex; align-items: center; justify-content: center;
  background: #2962ff; color: #fff; font-weight: 700; font-size: 15px; overflow: hidden; }
.mc-pop-avatar img { width: 100%; height: 100%; object-fit: cover; }
.mc-dialog-back { position: fixed; inset: 0; z-index: 70; background: rgba(0,0,0,.5); display: flex; align-items: center; justify-content: center; }
.mc-dialog { width: min(380px, calc(100vw - 32px)); background: #1e222d; border: 1px solid #363a45; border-radius: 8px; box-shadow: 0 8px 28px rgba(0,0,0,.55);
  color: #d1d4dc; font: 13px/1.5 -apple-system, BlinkMacSystemFont, Roboto, "Noto Sans TC", "Microsoft JhengHei", sans-serif; padding: 18px; }
.mc-dialog h3 { margin: 0 0 8px; font-size: 15px; color: #fff; }
.mc-dialog p { margin: 0 0 16px; white-space: pre-line; }
.mc-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; }
`;

function ensureCss() {
  if (document.querySelector('#mc-pop-css')) return;
  const st = document.createElement('style');
  st.id = 'mc-pop-css';
  st.textContent = CSS;
  document.head.append(st);
}

export const isPhone = () => window.innerWidth < 640;

let open = null; // { el, key, close }

/** 目前開著的是不是 key 這個彈出視窗 */
export const isOpen = (key) => open?.key === key;

export function closePopover() {
  open?.close();
}

/**
 * 打開一個彈出視窗。anchor：要貼著的按鈕（找不到就靠右上角）。
 * build(el, close)：把內容放進 el。再按一次同一個 key 會關掉。回傳 el（關掉時回傳 null）。
 */
export function openPopover(key, anchor, build) {
  ensureCss();
  if (open?.key === key) { closePopover(); return null; }
  closePopover();
  const el = document.createElement('div');
  el.className = 'mc-pop';
  el.setAttribute('role', 'dialog');
  const close = () => {
    if (open?.el !== el) return;
    open = null;
    el.remove();
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', esc, true);
    window.removeEventListener('resize', close);
  };
  const outside = (e) => {
    if (el.contains(e.target) || (anchor && anchor.contains(e.target))) return;
    close();
  };
  const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  open = { el, key, close };
  build(el, close);
  document.body.append(el);
  place(el, anchor);
  // 等這次點擊結束再開始聽「點外面」，不然打開的那一下就被關掉
  setTimeout(() => {
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', esc, true);
    window.addEventListener('resize', close);
  }, 0);
  return el;
}

function place(el, anchor) {
  if (isPhone()) { el.classList.add('mc-pop-sheet'); return; }
  const r = anchor?.getBoundingClientRect?.();
  const w = el.offsetWidth;
  const x = r ? Math.min(window.innerWidth - w - 8, Math.max(8, r.right - w)) : window.innerWidth - w - 8;
  const y = r ? r.bottom + 6 : 48;
  el.style.left = `${Math.round(x)}px`;
  el.style.top = `${Math.round(y)}px`;
}

/** 選單的一列：圖示（svg 字串）＋文字＋右邊的快捷鍵 */
export function row({ icon = '', text, kbd, disabled, onClick }) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'mc-pop-row';
  b.innerHTML = icon;
  const t = document.createElement('span');
  t.textContent = text;
  b.append(t);
  if (kbd) {
    const k = document.createElement('span');
    k.className = 'mc-pop-kbd';
    k.textContent = kbd;
    b.append(k);
  }
  b.disabled = !!disabled;
  b.onclick = onClick;
  return b;
}

export const sep = () => Object.assign(document.createElement('div'), { className: 'mc-pop-sep' });

/** 取代 confirm()：回傳 Promise<boolean> */
export function confirmDialog({ title, message, ok = '確定', cancel = '取消', danger = false }) {
  ensureCss();
  closePopover();
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'mc-dialog-back';
    const box = document.createElement('div');
    box.className = 'mc-dialog';
    box.setAttribute('role', 'alertdialog');
    const h = document.createElement('h3');
    h.textContent = title;
    const p = document.createElement('p');
    p.textContent = message;
    const acts = document.createElement('div');
    acts.className = 'mc-dialog-actions';
    const no = Object.assign(document.createElement('button'), { type: 'button', className: 'mc-pop-btn mc-pop-ghost', textContent: cancel });
    const yes = Object.assign(document.createElement('button'), { type: 'button', className: 'mc-pop-btn', textContent: ok });
    if (danger) yes.style.background = '#f6465d';
    const done = (v) => { back.remove(); document.removeEventListener('keydown', key, true); resolve(v); };
    const key = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); done(false); }
      else if (e.key === 'Enter') { e.stopPropagation(); e.preventDefault(); done(true); }
    };
    no.onclick = () => done(false);
    yes.onclick = () => done(true);
    back.onclick = (e) => { if (e.target === back) done(false); };
    document.addEventListener('keydown', key, true);
    acts.append(no, yes);
    box.append(h, p, acts);
    back.append(box);
    document.body.append(back);
    yes.focus();
  });
}
