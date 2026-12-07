// 畫面偏好（K 棒縮放、價格範圍、主副圖高度、浮動工具列位置）：跟著使用者設定一起同步到雲端。
//
// 以前這幾項只存在各個瀏覽器（localStorage 的 my-chart:zoom2 等），現在放進設定文件的 prefs 欄位，
// 登入同一個 Google 帳號的電腦、手機、不同瀏覽器都會一樣。
// 舊的 localStorage key 只在第一次讀進來（搬家），之後不再使用。
//
// main.js 負責實際存檔（bindSave）和收到雲端更新時呼叫 applyRemote。

const LEGACY = { zoom: 'my-chart:zoom2', price: 'my-chart:price', panes: 'my-chart:panes', favbar: 'my-chart:favbar', liqbar: 'my-chart:liqbar' };

let data = {};
let save = () => {};
const listeners = new Map(); // key → Set<fn(value)>

const clone = (v) => (v == null ? v : structuredClone(v));

/** 初始化：用設定裡的 prefs；沒有的項目從舊的 localStorage key 搬過來。回傳是否有從舊 key 讀到東西。 */
export function init(fromSettings) {
  data = clone(fromSettings) ?? {};
  let migrated = false;
  for (const [k, lsKey] of Object.entries(LEGACY)) {
    if (data[k] != null) continue;
    try {
      const v = JSON.parse(localStorage.getItem(lsKey) || 'null');
      if (v != null) { data[k] = v; migrated = true; }
    } catch {}
  }
  return migrated;
}

export function bindSave(fn) { save = fn; }

/** 目前全部的偏好（存檔用） */
export const all = () => data;

export function get(key, fallback) { return clone(data[key]) ?? fallback; }

export function set(key, value) {
  if (JSON.stringify(data[key]) === JSON.stringify(value)) return;
  data[key] = clone(value);
  save();
}

/** 別的裝置改了：換成雲端的那份，通知有變的項目 */
export function applyRemote(remote) {
  if (!remote) return;
  const old = data;
  data = clone(remote);
  for (const [k, fns] of listeners) {
    if (JSON.stringify(old[k]) !== JSON.stringify(data[k])) for (const f of fns) f(clone(data[k]));
  }
}

/** 某一項被雲端更新時呼叫 fn(新值)。回傳取消函式。 */
export function onChange(key, fn) {
  if (!listeners.has(key)) listeners.set(key, new Set());
  listeners.get(key).add(fn);
  return () => listeners.get(key).delete(fn);
}
