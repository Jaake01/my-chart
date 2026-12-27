// 價格警示：價格漲破／跌破設定的價位時，跳出通知（網頁上的提示＋系統通知＋提示音）。
//
// - 新增：右上角鈴鐺 → 輸入價格；或在圖上按右鍵「在 xx 新增價格警示」（取滑鼠所在的價位）；快捷鍵 Alt+A（用目前價格）。
// - 方向自動判斷：設定的價格比現價高＝漲破、比現價低＝跌破。
// - 圖上會畫一條橘色虛線＋鈴鐺標籤（只畫目前代號的）。
// - 觸發後從清單移除，記在「最近觸發」（最多 20 筆）。
// - 清單存在使用者設定的 prefs（alerts、alertLog），登入後電腦、手機同步。
// - 網頁開著（分頁可以在背景）時由網頁檢查；價格來自即時報價（加密貨幣 Binance、股票 Worker）。
// - 網頁關掉後：清單也上傳到自己的 Cloudflare Worker（worker/stock-live.js 後半段），由它每分鐘檢查、送瀏覽器推播
//   （public/sw.js 顯示通知）。每台裝置要各自在鈴鐺選單按「開啟這台的推播通知」。
//   Worker 沒設定 KV 時（回 501）這部分自動停用，只剩網頁內的檢查。

import { registerRendererLayer } from '@luxalgo/vela/plugin';
import * as prefs from './prefs.js';
import { openPopover, isOpen, closePopover } from './popover.js';
import { STOCK_LIVE_URL } from './live-config.js';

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
  if (save) { prefs.set('alerts', alerts); pushSoon(); }
  const cur = deps?.currentSymbol();
  visible = alerts.filter((a) => a.symbol === cur);
  deps?.repaint();
  deps?.refresh();
  if (isOpen('alerts')) { closePopover(); openMenu(false); }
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

// ---------------------------------------------------------------- 雲端（Worker）：網頁關掉也通知
// remote.state：'unknown'（還沒問過）| 'on'（Worker 有開警示功能）| 'off'（沒設定或連不上）
const remote = { state: STOCK_LIVE_URL ? 'unknown' : 'off', vapid: null, devices: 0, sub: null };

/** 這個使用者的警示金鑰（存在 prefs，登入後各裝置共用同一把，Worker 才認得是同一個人） */
function alertKey() {
  let k = prefs.get('alertKey', null);
  if (!k) {
    const b = crypto.getRandomValues(new Uint8Array(24));
    k = btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    prefs.set('alertKey', k);
  }
  return k;
}

async function api(method, path, body) {
  const r = await fetch(`${STOCK_LIVE_URL}${path}`, {
    method,
    headers: { 'X-Alert-Key': alertKey(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  if (r.status === 501 || r.status === 404) { remote.state = 'off'; throw new Error('Worker 還沒設定警示推播'); }
  if (!r.ok) throw new Error(`Worker HTTP ${r.status}`);
  const res = await r.json();
  // 舊版 Worker（還沒貼上警示那段）對任何路徑都回使用說明：當作沒有推播
  if (method === 'GET' && !Array.isArray(res?.alerts)) { remote.state = 'off'; throw new Error('Worker 還沒更新成有警示推播的版本'); }
  remote.state = 'on';
  return res;
}

/** Worker 那邊已經觸發的警示：從這裡的清單拿掉、記進最近觸發 */
function applyFired(res) {
  const fired = new Set(res?.fired ?? []);
  if (Array.isArray(res?.log)) {
    const have = new Set(log.map((a) => `${a.id}`));
    const add = res.log.filter((a) => !have.has(`${a.id}`));
    if (add.length) { log = [...add, ...log].sort((a, b) => b.firedAt - a.firedAt).slice(0, LOG_MAX); prefs.set('alertLog', log); }
  }
  if (alerts.some((a) => fired.has(a.id))) {
    alerts = alerts.filter((a) => !fired.has(a.id));
    prefs.set('alerts', alerts);
    changed(false);
  }
}

let pushTimer = null;
function pushSoon() {
  if (remote.state === 'off') return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(async () => {
    try {
      const res = await api('PUT', '/alerts', { alerts: alerts.map((a) => ({ ...a, label: deps?.label(a.symbol) ?? a.symbol })) });
      applyFired(res);
    } catch {}
  }, 1500);
}

async function pull() {
  if (remote.state === 'off' && remote.checked) return;
  remote.checked = true;
  try {
    const res = await api('GET', '/alerts');
    remote.vapid = res.vapid ?? null;
    remote.devices = res.devices ?? 0;
    remote.sub = await currentSub();
    applyFired(res);
    // 這台的清單跟 Worker 不一樣（例如之前離線新增的）：上傳一次
    if (JSON.stringify(res.alerts?.map((a) => a.id).sort()) !== JSON.stringify(alerts.map((a) => a.id).sort())) pushSoon();
  } catch {
    if (remote.state === 'unknown') remote.state = 'off'; // 連不上 Worker：這次先當作沒有推播
  }
  if (isOpen('alerts')) { closePopover(); openMenu(false); }
}

// ---- 推播（Service Worker＋Push API）
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
// iPhone／iPad：只有「加入主畫面」後、從主畫面打開的網站才能用推播（iOS 16.4 起）
const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

let swReg = null;
async function registration() {
  if (!pushSupported()) return null;
  swReg ??= await navigator.serviceWorker.register('./sw.js').catch(() => null);
  return swReg;
}
async function currentSub() {
  const reg = await registration();
  return reg ? reg.pushManager.getSubscription().catch(() => null) : null;
}

async function enablePush() {
  try {
    if (!remote.vapid) throw new Error('Worker 沒有回傳推播金鑰');
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error(perm === 'denied' ? '通知被封鎖了，要到瀏覽器的網站設定裡改成允許' : '沒有允許通知');
    const reg = await registration();
    if (!reg) throw new Error('這個瀏覽器不支援推播');
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    // 金鑰換過（例如 Worker 的 KV 重建）：舊訂閱要先取消
    if (sub && b64u(sub.options?.applicationServerKey) !== remote.vapid) { await sub.unsubscribe(); sub = null; }
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(remote.vapid) });
    const res = await api('POST', '/alerts/subscribe', { subscription: sub.toJSON() });
    remote.sub = sub;
    remote.devices = res.devices ?? remote.devices;
    pushSoon();
    deps.toast('已開啟這台的推播通知，網頁關掉也會通知');
  } catch (e) {
    deps.toast(`開啟推播失敗：${e.message}`, 'error');
  }
  if (isOpen('alerts')) { closePopover(); openMenu(false); }
}

async function disablePush() {
  try {
    const sub = await currentSub();
    if (sub) {
      const res = await api('POST', '/alerts/unsubscribe', { endpoint: sub.endpoint });
      remote.devices = res.devices ?? remote.devices;
      await sub.unsubscribe();
    }
    remote.sub = null;
    deps.toast('已關閉這台的推播通知');
  } catch (e) {
    deps.toast(`關閉推播失敗：${e.message}`, 'error');
  }
  if (isOpen('alerts')) { closePopover(); openMenu(false); }
}

const b64u = (buf) => (buf ? btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));

// ---------------------------------------------------------------- 鈴鐺選單
const svg = (d) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const X_ICON = svg('<path d="M6 6l12 12M18 6 6 18"/>');

/** refresh：打開時順便問一次 Worker（重畫選單時不要，不然會一直重問） */
export function openMenu(refresh = true) {
  if (refresh && remote.state !== 'off') setTimeout(pull, 0);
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
      empty.textContent = '還沒有警示。也可以在圖上按右鍵，在滑鼠所在的價位新增。';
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
    body.append(pushSection());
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

function pushSection() {
  const box = document.createElement('div');
  box.className = 'mc-pop-note';
  box.style.cssText = 'border-top:1px solid #2a2e39;margin-top:6px;padding-top:10px;display:flex;flex-direction:column;gap:8px';
  const line = document.createElement('div');
  const btns = document.createElement('div');
  btns.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap';
  const b = (text, fn, ghost = true) => Object.assign(document.createElement('button'), { type: 'button', className: `mc-pop-btn${ghost ? ' mc-pop-ghost' : ''}`, textContent: text, onclick: fn });
  box.append(line);
  if (remote.state !== 'on') {
    line.textContent = remote.state === 'unknown' ? '檢查推播設定中…' : '網頁開著時才會檢查。要在網頁關掉後也收到通知，要先設定 Worker 的推播（見 README「價格警示推播」）。';
    return box;
  }
  if (!pushSupported() || (isIos() && !standalone())) {
    line.textContent = isIos()
      ? 'iPhone 要先把網站加到主畫面（Safari 下方「分享」→「加入主畫面」），從主畫面打開後才能開推播。'
      : '這個瀏覽器不支援推播通知，網頁開著時才會檢查。';
    return box;
  }
  const others = Math.max(0, remote.devices - (remote.sub ? 1 : 0));
  if (remote.sub) {
    line.textContent = `✓ 這台已開推播：網頁關掉後，雲端每分鐘檢查一次，碰到就通知。${others ? `（另外還有 ${others} 台裝置）` : ''}`;
    btns.append(
      b('傳測試通知', async () => { try { await api('POST', '/alerts/test', { endpoint: remote.sub.endpoint }); deps.toast('已送出測試通知'); } catch (e) { deps.toast(`測試失敗：${e.message}`, 'error'); } }),
      b('關閉這台的推播', disablePush),
    );
  } else {
    line.textContent = `網頁關掉後也想收到通知？開啟推播，由雲端每分鐘幫你檢查。${others ? `（已有 ${others} 台裝置開啟）` : ''}`;
    btns.append(b('開啟這台的推播通知', enablePush, false));
  }
  box.append(btns);
  return box;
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
  pull();
  // 點推播通知打開網頁：切到那個代號（public/sw.js 傳來的，或網址上的 #symbol=）
  navigator.serviceWorker?.addEventListener('message', (e) => { if (e.data?.type === 'mc-goto' && e.data.symbol) deps.goto(e.data.symbol); });
  const m = /#symbol=([^&]+)/.exec(location.hash);
  if (m) { deps.goto(decodeURIComponent(m[1])); history.replaceState(null, '', location.pathname + location.search); }
  // 回到這個分頁：再問一次 Worker（別台裝置觸發過的警示要拿掉）
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') pull(); });
}

/** 換代號時呼叫：圖上只畫目前代號的線 */
export const onSymbolChange = () => changed(false);
