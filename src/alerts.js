// 價格警示：價格漲破／跌破設定的價位時，跳出通知（網頁上的提示＋系統通知＋提示音）。
//
// - 新增：右上角鈴鐺 → 輸入價格；或在圖上按右鍵「在 xx 新增價格警示」（取滑鼠所在的價位）；快捷鍵 Alt+A（用目前價格）。
// - 方向自動判斷：設定的價格比現價高＝漲破、比現價低＝跌破。
// - 圖上會畫一條橘色虛線＋鈴鐺標籤（只畫目前代號的）。
// - 觸發後從清單移除，記在「最近觸發」（最多 20 筆）。
// - 清單存在使用者設定的 prefs（alerts、alertLog），登入後電腦、手機同步。
// - 只有網頁開著（分頁可以在背景）的時候才會檢查；價格來自即時報價（加密貨幣 Binance、股票 Worker）。

import { registerRendererLayer } from '@luxalgo/vela/plugin';
import * as prefs from './prefs.js';
import { openPopover, isOpen, closePopover } from './popover.js';

const COLOR = '#ff9800';
const LOG_MAX = 20;

let alerts = prefs.get('alerts', []);
let log = prefs.get('alertLog', []);
prefs.onChange('alerts', (v) => { alerts = Array.isArray(v) ? v : []; changed(false); });
prefs.onChange('alertLog', (v) => { log = Array.isArray(v) ? v : []; });

let deps = null; // setupAlerts 傳進來的東西
const lastPrice = new Map(); // symbol → 最新價

/** 目前畫面上這個代號的警示（給圖層畫線用） */
let visible = [];

function changed(save = true) {
  if (save) prefs.set('alerts', alerts);
  const cur = deps?.currentSymbol();
  visible = alerts.filter((a) => a.symbol === cur);
  deps?.repaint();
  deps?.refresh();
  if (isOpen('alerts')) { closePopover(); openMenu(); }
}

export const count = () => alerts.length;
export const countFor = (sym) => alerts.filter((a) => a.symbol === sym).length;

// ---------------------------------------------------------------- 圖上的虛線
registerRendererLayer({
  id: 'my.alertlines',
  placement: 'top',
  create: () => {
    let canvas = null;
    return {
      mount(c) { canvas = c; },
      render({ coords, scale, bounds }) {
        if (!canvas) return;
        const g = canvas.getContext('2d');
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.clearRect(0, 0, canvas.width, canvas.height);
        if (!visible.length) return;
        const dpr = coords.dpr || 1;
        g.save();
        g.scale(dpr, dpr);
        const W = coords.width || canvas.width / dpr;
        g.beginPath();
        g.rect(0, bounds.top, W, bounds.height);
        g.clip();
        g.font = '600 11px -apple-system, BlinkMacSystemFont, Roboto, "Noto Sans TC", sans-serif';
        for (const a of visible) {
          const y = Math.round(coords.priceToY(a.price, scale, bounds)) + 0.5;
          if (y < bounds.top || y > bounds.top + bounds.height) continue;
          g.strokeStyle = COLOR;
          g.globalAlpha = 0.9;
          g.lineWidth = 1;
          g.setLineDash([5, 4]);
          g.beginPath();
          g.moveTo(0, y);
          g.lineTo(W, y);
          g.stroke();
          g.setLineDash([]);
          const text = `🔔 ${a.dir === 'up' ? '漲破' : '跌破'} ${deps.fmt(a.price, a.symbol)}`;
          const tw = g.measureText(text).width + 12;
          const x = W - tw - 8;
          g.globalAlpha = 1;
          g.fillStyle = COLOR;
          roundRect(g, x, y - 9, tw, 18, 3);
          g.fill();
          g.fillStyle = '#131722';
          g.fillText(text, x + 6, y + 4);
        }
        g.restore();
      },
    };
  },
});

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

// ---------------------------------------------------------------- 新增／刪除／觸發
export function addAlert(symbol, price) {
  if (!symbol || !Number.isFinite(price) || price <= 0) return false;
  const now = lastPrice.get(symbol) ?? deps.lastClose(symbol);
  const dir = Number.isFinite(now) && price < now ? 'down' : 'up';
  alerts = [...alerts, { id: `al-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, symbol, price, dir, created: Date.now() }];
  changed();
  askPermission();
  deps.toast(`已新增警示：${deps.label(symbol)} ${dir === 'up' ? '漲破' : '跌破'} ${deps.fmt(price, symbol)}`);
  return true;
}

export function removeAlert(id) {
  alerts = alerts.filter((a) => a.id !== id);
  changed();
}

function askPermission() {
  try {
    if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
  } catch {}
}

let audio = null;
function beep() {
  try {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    const t = audio.currentTime;
    for (const [i, f] of [[0, 880], [1, 1320]]) {
      const o = audio.createOscillator();
      const v = audio.createGain();
      o.frequency.value = f;
      v.gain.setValueAtTime(0.0001, t + i * 0.16);
      v.gain.exponentialRampToValueAtTime(0.18, t + i * 0.16 + 0.02);
      v.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.16 + 0.15);
      o.connect(v).connect(audio.destination);
      o.start(t + i * 0.16);
      o.stop(t + i * 0.16 + 0.16);
    }
  } catch {}
}

function fire(a, price) {
  const msg = `${deps.label(a.symbol)} ${a.dir === 'up' ? '漲破' : '跌破'} ${deps.fmt(a.price, a.symbol)}（現價 ${deps.fmt(price, a.symbol)}）`;
  deps.toast(`🔔 ${msg}`, 'success');
  beep();
  try {
    if ('Notification' in window && Notification.permission === 'granted') {
      const n = new Notification('價格警示', { body: msg, tag: a.id, icon: './apple-touch-icon.png' });
      n.onclick = () => { window.focus(); deps.goto(a.symbol); n.close(); };
    }
  } catch {}
  log = [{ ...a, firedAt: Date.now(), firedPrice: price }, ...log].slice(0, LOG_MAX);
  prefs.set('alertLog', log);
}

/** 收到即時價格（main.js 的 publishLive） */
export function onPrice(symbol, price) {
  if (!Number.isFinite(price)) return;
  lastPrice.set(symbol, price);
  if (!alerts.length) return;
  const hit = alerts.filter((a) => a.symbol === symbol && (a.dir === 'up' ? price >= a.price : price <= a.price));
  if (!hit.length) return;
  const ids = new Set(hit.map((a) => a.id));
  alerts = alerts.filter((a) => !ids.has(a.id));
  for (const a of hit) fire(a, price);
  changed();
}

// ---------------------------------------------------------------- 鈴鐺選單
const svg = (d) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const X_ICON = svg('<path d="M6 6l12 12M18 6 6 18"/>');

export function openMenu() {
  const anchor = document.querySelector('[data-action-id="mc.alerts"]');
  openPopover('alerts', anchor, (el) => {
    const sym = deps.currentSymbol();
    const now = lastPrice.get(sym) ?? deps.lastClose(sym);
    const head = document.createElement('div');
    head.className = 'mc-pop-head';
    head.style.flexDirection = 'column';
    head.style.alignItems = 'stretch';
    const title = document.createElement('div');
    title.className = 'mc-pop-title';
    title.textContent = `新增價格警示：${deps.label(sym)}`;
    const form = document.createElement('form');
    form.style.cssText = 'display:flex;gap:8px;margin-top:8px';
    const input = document.createElement('input');
    input.type = 'number';
    input.step = 'any';
    input.inputMode = 'decimal';
    input.placeholder = '價格';
    input.style.flex = '1';
    if (Number.isFinite(now)) input.value = String(+now.toPrecision(6));
    const btn = Object.assign(document.createElement('button'), { type: 'submit', className: 'mc-pop-btn', textContent: '新增' });
    form.append(input, btn);
    const hint = document.createElement('div');
    hint.className = 'mc-pop-sub';
    hint.style.marginTop = '6px';
    const upd = () => {
      const p = parseFloat(input.value);
      hint.textContent = !Number.isFinite(p) || !Number.isFinite(now) ? `現價 ${Number.isFinite(now) ? deps.fmt(now, sym) : '—'}`
        : `現價 ${deps.fmt(now, sym)}，${p >= now ? '漲破' : '跌破'}時通知（${(((p - now) / now) * 100).toFixed(2)}%）`;
    };
    input.oninput = upd;
    upd();
    form.onsubmit = (e) => {
      e.preventDefault();
      const p = parseFloat(input.value);
      if (addAlert(sym, p)) input.value = '';
    };
    head.append(title, form, hint);
    el.append(head);

    const body = document.createElement('div');
    body.className = 'mc-pop-body';
    if (!alerts.length) {
      const empty = document.createElement('div');
      empty.className = 'mc-pop-note';
      empty.textContent = '還沒有警示。也可以在圖上按右鍵，在滑鼠所在的價位新增。網頁開著時才會檢查。';
      body.append(empty);
    }
    const sorted = [...alerts].sort((a, b) => (a.symbol === sym ? -1 : 0) - (b.symbol === sym ? -1 : 0) || a.created - b.created);
    for (const a of sorted) {
      const r = document.createElement('div');
      r.className = 'mc-pop-row';
      r.style.cursor = 'pointer';
      const cur = lastPrice.get(a.symbol) ?? deps.lastClose(a.symbol);
      const dist = Number.isFinite(cur) ? ` · 差 ${(((a.price - cur) / cur) * 100).toFixed(2)}%` : '';
      const dot = document.createElement('span');
      dot.className = 'mc-pop-dot';
      dot.style.background = COLOR;
      const txt = document.createElement('span');
      txt.style.cssText = 'flex:1;min-width:0';
      txt.innerHTML = '';
      const l1 = document.createElement('div');
      l1.textContent = `${deps.label(a.symbol)}  ${a.dir === 'up' ? '▲ 漲破' : '▼ 跌破'} ${deps.fmt(a.price, a.symbol)}`;
      const l2 = document.createElement('div');
      l2.className = 'mc-pop-sub';
      l2.textContent = `${new Date(a.created).toLocaleDateString('zh-TW')} 建立${dist}`;
      txt.append(l1, l2);
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'mc-pop-btn mc-pop-ghost';
      del.style.padding = '4px';
      del.title = '刪除這個警示';
      del.innerHTML = X_ICON;
      del.onclick = (e) => { e.stopPropagation(); removeAlert(a.id); };
      r.onclick = () => { closePopover(); deps.goto(a.symbol); };
      r.append(dot, txt, del);
      body.append(r);
    }
    if (log.length) {
      const h = document.createElement('div');
      h.className = 'mc-pop-note';
      h.style.cssText = 'padding-top:10px;font-weight:600';
      h.textContent = '最近觸發';
      body.append(h);
      for (const a of log.slice(0, 5)) {
        const r = document.createElement('div');
        r.className = 'mc-pop-note';
        r.style.padding = '2px 14px';
        r.textContent = `${new Date(a.firedAt).toLocaleString('zh-TW', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}　${deps.label(a.symbol)} ${a.dir === 'up' ? '漲破' : '跌破'} ${deps.fmt(a.price, a.symbol)}`;
        body.append(r);
      }
    }
    el.append(body);
    setTimeout(() => { input.focus(); input.select(); }, 0);
  });
}

/**
 * currentSymbol()：目前圖上代號（symbols.json 的 symbol）
 * label(sym)、fmt(price, sym)：顯示用
 * lastClose(sym)：沒有即時價時用的最後收盤
 * goto(sym)：切到這個代號
 * repaint()：重畫圖表；refresh()：重畫工具列按鈕；toast(msg, kind)
 */
export function setupAlerts(d) {
  deps = d;
  changed(false);
}

/** 換代號時呼叫：圖上只畫目前代號的線 */
export const onSymbolChange = () => changed(false);
