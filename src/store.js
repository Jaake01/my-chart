// 畫線與設定的儲存：先寫 localStorage，再（登入且有網路時）debounce 寫到 Firestore。
//
// 每份資料都是 { ..., updated_at: 毫秒 }。本機和雲端衝突時，updated_at 比較新的贏。
// 還沒上傳成功的 key 記在 dirty 清單，恢復網路或登入後補傳。
//
// Firestore 結構：
//   users/{uid}/drawings/{代號檔名} → { json, updated_at }，json 解開是 { symbol, doc: <drawings.toJSON()>, updated_at }
//   users/{uid}/settings/main       → { json, updated_at }，json 解開是 { watchlist, workspace, updated_at }
// 內容存成 JSON 字串，因為 Firestore 不接受「陣列裡的陣列」，畫線資料可能有這種結構。

import * as cloud from './cloud.js';
import { symbolToFile } from './localProvider.js';

const PREFIX = 'my-chart.';
const DIRTY_KEY = PREFIX + 'dirty';
const DEBOUNCE_MS = 1000;

let uid = null;
const timers = new Map();
const listeners = new Set(); // 狀態變化（登入、同步中、錯誤）通知 UI

function lsGet(key) {
  try { return JSON.parse(localStorage.getItem(PREFIX + key) || 'null'); } catch { return null; }
}
function lsSet(key, val) {
  try { localStorage.setItem(PREFIX + key, JSON.stringify(val)); return true; } catch { return false; }
}
function dirty() {
  try { return new Set(JSON.parse(localStorage.getItem(DIRTY_KEY) || '[]')); } catch { return new Set(); }
}
function setDirty(set) {
  try { localStorage.setItem(DIRTY_KEY, JSON.stringify([...set])); } catch {}
}

// key ↔ Firestore 路徑
const drawKey = (symbol) => `drawings.${symbolToFile(symbol)}`;
const SETTINGS_KEY = 'settings';
function remotePath(key) {
  if (key === SETTINGS_KEY) return ['users', uid, 'settings', 'main'];
  return ['users', uid, 'drawings', key.slice('drawings.'.length)];
}

export const status = { user: null, syncing: 0, error: null, lastSync: null, enabled: cloud.cloudEnabled() };
export const pendingCount = () => dirty().size;
function notify() { for (const f of listeners) f(status); }
export function onStatus(f) { listeners.add(f); f(status); return () => listeners.delete(f); }

const unpack = (d) => {
  if (!d?.json) return null;
  try { return JSON.parse(d.json); } catch { return null; }
};

async function upload(key) {
  if (!uid || !navigator.onLine) return;
  const val = lsGet(key);
  if (!val) return;
  status.syncing++; notify();
  try {
    await cloud.setDocData(remotePath(key), { json: JSON.stringify(val), updated_at: val.updated_at ?? 0 });
    const d = dirty(); d.delete(key); setDirty(d);
    status.error = null;
    status.lastSync = new Date();
  } catch (e) {
    status.error = `同步失敗：${e.message}`;
  } finally {
    status.syncing--; notify();
  }
}

function schedule(key) {
  clearTimeout(timers.get(key));
  timers.set(key, setTimeout(() => { timers.delete(key); upload(key); }, DEBOUNCE_MS));
}

function writeLocal(key, val) {
  lsSet(key, val);
  const d = dirty(); d.add(key); setDirty(d);
  schedule(key);
}

/** 本機與雲端比 updated_at，新的那份勝出並寫回另一邊。回傳勝出的資料。 */
async function reconcile(key) {
  const local = lsGet(key);
  if (!uid || !navigator.onLine) return local;
  let remote = null;
  try { remote = unpack(await cloud.getDocData(remotePath(key))); } catch (e) { status.error = `讀取雲端失敗：${e.message}`; notify(); return local; }
  const lt = local?.updated_at ?? 0;
  const rt = remote?.updated_at ?? 0;
  if (rt > lt) {
    lsSet(key, remote);
    const d = dirty(); d.delete(key); setDirty(d);
    return remote;
  }
  if (lt > rt) await upload(key);
  return local;
}

export async function flushDirty() {
  for (const key of dirty()) await upload(key);
}

// ---------------------------------------------------------------- 畫線
export function loadDrawingsLocal(symbol) { return lsGet(drawKey(symbol)); }
export function loadDrawings(symbol) { return reconcile(drawKey(symbol)); }
export function saveDrawings(symbol, doc) {
  writeLocal(drawKey(symbol), { symbol, doc, updated_at: Date.now() });
}

// ---------------------------------------------------------------- 設定
export function loadSettingsLocal() { return lsGet(SETTINGS_KEY); }
export function loadSettings() { return reconcile(SETTINGS_KEY); }
export function saveSettings(settings) {
  writeLocal(SETTINGS_KEY, { ...settings, updated_at: Date.now() });
}

// ---------------------------------------------------------------- 登入
export async function initAuth(onChange) {
  window.addEventListener('online', () => flushDirty());
  await cloud.onUser(async (user) => {
    uid = user?.uid ?? null;
    status.user = user ? { name: user.displayName, email: user.email, photo: user.photoURL } : null;
    notify();
    await onChange(user);
    if (uid) await flushDirty();
  });
}
export const signIn = () => cloud.signIn();
export const signOut = () => cloud.signOut();

// ---------------------------------------------------------------- 匯出 / 匯入（手動備份）
export async function exportAll() {
  const out = { app: 'my-chart', version: 1, exported_at: new Date().toISOString(), settings: null, drawings: {} };
  const keys = [];
  try { for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i)); } catch {}
  for (const k of keys) {
    if (!k?.startsWith(PREFIX + 'drawings.')) continue;
    const v = lsGet(k.slice(PREFIX.length));
    if (v?.symbol) out.drawings[v.symbol] = v;
  }
  if (uid && navigator.onLine) {
    try {
      for (const { data: raw } of await cloud.listDocs(['users', uid, 'drawings'])) {
        const data = unpack(raw);
        if (data?.symbol && (data.updated_at ?? 0) > (out.drawings[data.symbol]?.updated_at ?? 0)) out.drawings[data.symbol] = data;
      }
    } catch {}
  }
  out.settings = (await reconcile(SETTINGS_KEY)) ?? lsGet(SETTINGS_KEY);
  return out;
}

/** 匯入：全部當成「現在修改的」寫入（覆蓋本機與雲端） */
export function importAll(data) {
  if (!data || data.app !== 'my-chart') throw new Error('不是 my-chart 匯出的檔案');
  let n = 0;
  for (const [symbol, v] of Object.entries(data.drawings ?? {})) {
    if (v?.doc) { saveDrawings(symbol, v.doc); n++; }
  }
  if (data.settings) {
    const { updated_at, ...rest } = data.settings;
    saveSettings(rest);
  }
  return n;
}

// ---------------------------------------------------------------- 即時同步
/**
 * 監聽雲端某份資料：別的裝置存檔後（updated_at 比本機新），寫回本機並呼叫 onNewer(資料)。
 * 回傳取消函式。沒登入時什麼都不做。
 */
async function watchKey(key, onNewer) {
  if (!uid) return () => {};
  const myUid = uid;
  return cloud.watchDoc(remotePath(key), (raw, err) => {
    if (err) { status.error = `即時同步中斷：${err.message}`; notify(); return; }
    if (uid !== myUid) return;
    const remote = unpack(raw);
    if (!remote) return;
    const local = lsGet(key);
    if ((remote.updated_at ?? 0) > (local?.updated_at ?? 0)) {
      lsSet(key, remote);
      const d = dirty(); d.delete(key); setDirty(d);
      status.lastSync = new Date(); notify();
      onNewer(remote);
    }
  });
}
export const watchDrawings = (symbol, onNewer) => watchKey(drawKey(symbol), onNewer);
export const watchSettings = (onNewer) => watchKey(SETTINGS_KEY, onNewer);
