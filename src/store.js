// 畫線與設定的儲存：先寫 localStorage，再（登入且有網路時）debounce 寫到 Firestore。
//
// ── 為什麼要「逐項」比對（2026-12 改）──
// 以前整份設定只有一個 updated_at，新的那份整份勝出。結果：電腦 B 很久沒開，一打開還沒跟雲端比對前，
// 程式自己存了一次縮放／窗格高度（updated_at 變成「現在」），就用 B 舊的自選清單順序蓋掉了電腦 A 剛排好的。
//
// 現在每份資料拆成好幾個「欄位」（自選清單、版面、常用工具、每一項畫面偏好…），每個欄位各自記：
//   v    ：這個值的版本（毫秒時間戳記，但保證比它所根據的版本大，所以不怕兩台電腦時鐘不準）
//   base ：這台電腦最後一次跟雲端對齊時，雲端這個欄位的版本
//   dirty：這台電腦改過、還沒上傳的欄位
// 跟雲端合併時（上傳用 Firestore 交易，兩台同時存也不會互蓋）：
//   - 沒改過的欄位：雲端版本較新就用雲端的
//   - 改過的欄位：雲端從 base 之後沒人動過 → 用這台的；雲端在這期間被別台改過 → 用雲端的（另一台比較新）
// 所以在 B 上只動了縮放，不會連帶把清單順序蓋回舊的。
//
// Firestore 結構（格式跟以前相容，舊版網頁也讀得懂）：
//   users/{uid}/drawings/{代號檔名} → { json, updated_at }，json 解開是 { symbol, doc, updated_at, _v }
//   users/{uid}/settings/main       → { json, updated_at }，json 解開是 { watchlists, watchlist, workspace, known, favTools, prefs, updated_at, _v }
// 內容存成 JSON 字串，因為 Firestore 不接受「陣列裡的陣列」，畫線資料可能有這種結構。

import * as cloud from './cloud.js';
import { symbolToFile } from './localProvider.js';

const PREFIX = 'my-chart.';
const DIRTY_KEY = PREFIX + 'dirty';
const DEBOUNCE_MS = 1000; // 改東西後 1 秒上傳（連續改只傳最後一次）
const RETRY_MS = 30_000; // 上傳失敗或離線時，每 30 秒再試

let uid = null;
const timers = new Map();
const listeners = new Set(); // 狀態變化（登入、同步中、錯誤）通知 UI
const newerFns = new Map(); // key → Set<fn(plain)>：雲端有較新的欄位時通知 main.js 套用

function lsRaw(key) {
  try { return JSON.parse(localStorage.getItem(PREFIX + key) || 'null'); } catch { return null; }
}
function lsSet(key, val) {
  try { localStorage.setItem(PREFIX + key, JSON.stringify(val)); return true; } catch { return false; }
}
function dirtyKeys() {
  try { return new Set(JSON.parse(localStorage.getItem(DIRTY_KEY) || '[]')); } catch { return new Set(); }
}
function setDirtyKeys(set) {
  try { localStorage.setItem(DIRTY_KEY, JSON.stringify([...set])); } catch {}
}
const markKey = (key, on) => {
  const d = dirtyKeys();
  if (on) d.add(key); else d.delete(key);
  setDirtyKeys(d);
};

// key ↔ Firestore 路徑
const drawKey = (symbol) => `drawings.${symbolToFile(symbol)}`;
const SETTINGS_KEY = 'settings';
const isSettings = (key) => key === SETTINGS_KEY;
function remotePath(key) {
  if (isSettings(key)) return ['users', uid, 'settings', 'main'];
  return ['users', uid, 'drawings', key.slice('drawings.'.length)];
}

// ---------------------------------------------------------------- 欄位 ↔ 原本的資料形狀
const SETTINGS_FIELDS = ['watchlists', 'watchlist', 'workspace', 'known', 'favTools'];
function toFields(key, plain) {
  const f = {};
  if (!plain) return f;
  if (isSettings(key)) {
    for (const k of SETTINGS_FIELDS) if (plain[k] !== undefined) f[k] = plain[k];
    for (const [k, v] of Object.entries(plain.prefs ?? {})) if (v !== undefined) f[`prefs.${k}`] = v;
  } else {
    if (plain.symbol !== undefined) f.symbol = plain.symbol;
    if (plain.doc !== undefined) f.doc = plain.doc;
  }
  return f;
}
function fromFields(key, data) {
  if (isSettings(key)) {
    const out = { prefs: {} };
    for (const [k, v] of Object.entries(data)) {
      if (k.startsWith('prefs.')) out.prefs[k.slice(6)] = v;
      else out[k] = v;
    }
    return out;
  }
  return { symbol: data.symbol, doc: data.doc };
}

// ---------------------------------------------------------------- 本機紀錄
// { rec: 2, data: {欄位: 值}, v: {欄位: 版本}, base: {欄位: 版本}, dirty: [欄位], force: [欄位] }
const maxV = (v) => Math.max(0, ...Object.values(v ?? {}));

function readRec(key) {
  const raw = lsRaw(key);
  if (!raw) return null;
  if (raw.rec === 2) return raw;
  // 舊格式（整份一個 updated_at）：每個欄位的版本都當成那個時間；還沒上傳的就全部算改過
  const data = toFields(key, raw);
  const t = raw.updated_at ?? 0;
  const v = Object.fromEntries(Object.keys(data).map((k) => [k, t]));
  const wasDirty = dirtyKeys().has(key);
  return { rec: 2, data, v, base: wasDirty ? {} : { ...v }, dirty: wasDirty ? Object.keys(data) : [], force: [] };
}
function writeRec(key, rec) {
  lsSet(key, rec);
  const was = dirtyKeys().has(key);
  markKey(key, rec.dirty.length > 0);
  if (was !== rec.dirty.length > 0) notify(); // 同步按鈕亮／不亮
}
const plainOf = (key, rec) => (rec ? { ...fromFields(key, rec.data), updated_at: maxV(rec.v) } : null);

/** 雲端文件 → 欄位與版本（舊版網頁寫的沒有 _v，每個欄位都當成 updated_at） */
function remoteRec(key, raw) {
  if (!raw?.json) return null;
  let p;
  try { p = JSON.parse(raw.json); } catch { return null; }
  const data = toFields(key, p);
  const t = p.updated_at ?? raw.updated_at ?? 0;
  const v = {};
  for (const k of Object.keys(data)) v[k] = p._v?.[k] ?? t;
  return { data, v };
}
function toRemote(key, rec) {
  const p = { ...fromFields(key, rec.data), updated_at: maxV(rec.v), _v: rec.v };
  return { json: JSON.stringify(p), updated_at: p.updated_at };
}

/**
 * 合併本機與雲端（純函式，交易重跑也沒關係）。
 * 回傳 { rec: 合併後, fromRemote: 有欄位換成雲端的, needUpload: 雲端需要更新 }
 */
function merge(local, remote) {
  const rec = { rec: 2, data: {}, v: {}, base: {}, dirty: [], force: [] };
  let fromRemote = false;
  let needUpload = false;
  const dirty = new Set(local?.dirty ?? []);
  const force = new Set(local?.force ?? []);
  const fields = new Set([...Object.keys(local?.data ?? {}), ...Object.keys(remote?.data ?? {})]);
  for (const f of fields) {
    const lv = local?.v?.[f] ?? 0;
    const rv = remote?.v?.[f] ?? 0;
    const base = local?.base?.[f] ?? 0;
    const hasL = local && f in local.data;
    const hasR = remote && f in remote.data;
    let useLocal;
    if (dirty.has(f) && hasL) useLocal = force.has(f) || rv <= base; // 雲端從上次對齊後沒人改 → 這台的改動有效
    else useLocal = hasL && (!hasR || lv >= rv);
    if (useLocal) {
      rec.data[f] = local.data[f];
      rec.v[f] = Math.max(lv, rv + (rv && lv <= rv && JSON.stringify(local.data[f]) !== JSON.stringify(remote.data[f]) ? 1 : 0));
      if (!hasR || rec.v[f] !== rv || JSON.stringify(local.data[f]) !== JSON.stringify(remote.data[f])) needUpload = true;
    } else {
      rec.data[f] = remote.data[f];
      rec.v[f] = rv;
      if (!hasL || JSON.stringify(local.data[f]) !== JSON.stringify(remote.data[f])) fromRemote = true;
    }
    rec.base[f] = rec.v[f];
  }
  return { rec, fromRemote, needUpload };
}

/** 寫完雲端後，把結果套回本機；交易期間使用者又改了的欄位保留成「改過」 */
function settle(key, before, merged) {
  const now = readRec(key) ?? before;
  const out = { rec: 2, data: { ...merged.data }, v: { ...merged.v }, base: { ...merged.base }, dirty: [], force: [] };
  for (const f of now?.dirty ?? []) {
    const changedMeanwhile = (now.v[f] ?? 0) !== (before?.v?.[f] ?? 0);
    if (!changedMeanwhile) continue;
    out.data[f] = now.data[f];
    out.v[f] = Math.max(now.v[f], (merged.v[f] ?? 0) + 1);
    out.dirty.push(f);
    if (now.force?.includes(f)) out.force.push(f);
  }
  writeRec(key, out);
  return out;
}

// ---------------------------------------------------------------- 狀態
// authKnown：Firebase 已經回報過登入狀態（之前 user 是 null 不代表沒登入，只是還不知道）
export const status = { user: null, authKnown: false, syncing: 0, error: null, lastSync: null, enabled: cloud.cloudEnabled() };
export const pendingCount = () => dirtyKeys().size;
function notify() { for (const f of listeners) f(status); }
export function onStatus(f) { listeners.add(f); f(status); return () => listeners.delete(f); }
const tellNewer = (key, rec) => {
  const plain = plainOf(key, rec);
  for (const fn of newerFns.get(key) ?? []) try { fn(plain); } catch (e) { console.warn(e); }
};

// ---------------------------------------------------------------- 跟雲端同步一份
/** 交易：讀雲端 → 合併 → 有需要才寫。回傳合併後的資料（原本的形狀）。 */
async function sync(key) {
  if (!uid || !navigator.onLine) return plainOf(key, readRec(key));
  const before = readRec(key);
  status.syncing++; notify();
  try {
    const out = await cloud.transact(remotePath(key), (raw) => {
      const m = merge(before, remoteRec(key, raw));
      return { ...m, write: m.needUpload ? toRemote(key, m.rec) : null };
    });
    const rec = settle(key, before, out.rec);
    status.error = null;
    status.lastSync = new Date();
    if (out.fromRemote) tellNewer(key, rec);
    return plainOf(key, rec);
  } catch (e) {
    status.error = `同步失敗：${e.message}`;
    return plainOf(key, readRec(key));
  } finally {
    status.syncing--; notify();
  }
}

function schedule(key) {
  clearTimeout(timers.get(key));
  timers.set(key, setTimeout(() => { timers.delete(key); sync(key); }, DEBOUNCE_MS));
}

/** 本機存一份：只有值真的變了的欄位才算改過（重新整理時程式自己套回同樣的值，不會誤判成新的修改） */
function saveFields(key, fields, { force = false } = {}) {
  const rec = readRec(key) ?? { rec: 2, data: {}, v: {}, base: {}, dirty: [], force: [] };
  const dirty = new Set(rec.dirty);
  const forced = new Set(rec.force ?? []);
  let changed = false;
  for (const [f, val] of Object.entries(fields)) {
    if (val === undefined) continue;
    if (!force && f in rec.data && JSON.stringify(rec.data[f]) === JSON.stringify(val)) continue;
    rec.data[f] = structuredClone(val);
    rec.v[f] = Math.max(Date.now(), (rec.v[f] ?? 0) + 1, (rec.base[f] ?? 0) + 1);
    dirty.add(f);
    if (force) forced.add(f);
    changed = true;
  }
  if (!changed) return false;
  rec.dirty = [...dirty];
  rec.force = [...forced];
  writeRec(key, rec);
  schedule(key);
  return true;
}

export async function flushDirty() {
  for (const key of dirtyKeys()) await sync(key);
}

/** 手動「立即同步」：上傳所有沒傳的，再把設定和目前代號的畫線跟雲端對一次 */
export async function syncNow(extraKeys = []) {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  const keys = new Set([...dirtyKeys(), SETTINGS_KEY, ...extraKeys]);
  for (const key of keys) await sync(key);
  return { pending: pendingCount(), error: status.error, at: status.lastSync };
}

// ---------------------------------------------------------------- 畫線
export function loadDrawingsLocal(symbol) { return plainOf(drawKey(symbol), readRec(drawKey(symbol))); }
export function loadDrawings(symbol) { return sync(drawKey(symbol)); }
export function saveDrawings(symbol, doc, opts) {
  return saveFields(drawKey(symbol), { symbol, doc }, opts);
}
export const drawingsKey = drawKey;

// ---------------------------------------------------------------- 設定
export function loadSettingsLocal() { return plainOf(SETTINGS_KEY, readRec(SETTINGS_KEY)); }
export function loadSettings() { return sync(SETTINGS_KEY); }
export function saveSettings(settings, opts) {
  const { prefs, updated_at, ...rest } = settings;
  const fields = {};
  for (const k of SETTINGS_FIELDS) if (rest[k] !== undefined) fields[k] = rest[k];
  for (const [k, v] of Object.entries(prefs ?? {})) fields[`prefs.${k}`] = v;
  return saveFields(SETTINGS_KEY, fields, opts);
}

// ---------------------------------------------------------------- 登入
export async function initAuth(onChange) {
  window.addEventListener('online', () => flushDirty());
  // 保險：上傳失敗（網路斷、Firestore 暫時錯誤）時定期再試
  setInterval(() => { if (uid && navigator.onLine && pendingCount()) flushDirty(); }, RETRY_MS);
  // 切到別的分頁／關掉前，馬上把等著上傳的送出去
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && uid && pendingCount()) {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      flushDirty();
    }
  });
  await cloud.onUser(async (user) => {
    uid = user?.uid ?? null;
    status.authKnown = true;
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
    const key = k.slice(PREFIX.length);
    const v = plainOf(key, readRec(key));
    if (v?.symbol) out.drawings[v.symbol] = v;
  }
  if (uid && navigator.onLine) {
    try {
      for (const { id, data: raw } of await cloud.listDocs(['users', uid, 'drawings'])) {
        const r = remoteRec(`drawings.${id}`, raw);
        const data = r ? { ...fromFields(`drawings.${id}`, r.data), updated_at: maxV(r.v) } : null;
        if (data?.symbol && (data.updated_at ?? 0) > (out.drawings[data.symbol]?.updated_at ?? 0)) out.drawings[data.symbol] = data;
      }
    } catch {}
  }
  out.settings = await sync(SETTINGS_KEY);
  return out;
}

/** 匯入：全部當成「現在修改的」寫入，而且一定蓋過雲端 */
export function importAll(data) {
  if (!data || data.app !== 'my-chart') throw new Error('不是 my-chart 匯出的檔案');
  let n = 0;
  for (const [symbol, v] of Object.entries(data.drawings ?? {})) {
    if (v?.doc) { saveDrawings(symbol, v.doc, { force: true }); n++; }
  }
  if (data.settings) saveSettings(data.settings, { force: true });
  return n;
}

// ---------------------------------------------------------------- 即時同步
/**
 * 監聽雲端某份資料：別的裝置存檔後，逐欄位合併進本機，有欄位換成雲端的就呼叫 onNewer(合併後的資料)。
 * 回傳取消函式。沒登入時什麼都不做。
 */
async function watchKey(key, onNewer) {
  if (!newerFns.has(key)) newerFns.set(key, new Set());
  newerFns.get(key).add(onNewer);
  const offFn = () => newerFns.get(key)?.delete(onNewer);
  if (!uid) return offFn;
  const myUid = uid;
  const offSnap = await cloud.watchDoc(remotePath(key), (raw, err) => {
    if (err) { status.error = `即時同步中斷：${err.message}`; notify(); return; }
    if (uid !== myUid) return;
    const remote = remoteRec(key, raw);
    if (!remote) return;
    const before = readRec(key);
    const m = merge(before, remote);
    if (!m.fromRemote) return; // 是自己剛寫上去的，或雲端沒有比較新的欄位
    // 合併結果寫回本機：雲端較新的欄位換掉；這台改過、雲端沒動的欄位仍保留「改過」等著上傳
    const rec = { ...m.rec, dirty: [], force: [] };
    for (const f of before?.dirty ?? []) {
      if (rec.data[f] === before.data[f]) {
        rec.dirty.push(f);
        rec.base[f] = before.base?.[f] ?? 0;
        if (before.force?.includes(f)) rec.force.push(f);
      }
    }
    writeRec(key, rec);
    if (rec.dirty.length) schedule(key);
    status.lastSync = new Date(); notify();
    tellNewer(key, rec);
  });
  return () => { offFn(); offSnap(); };
}
export const watchDrawings = (symbol, onNewer) => watchKey(drawKey(symbol), onNewer);
export const watchSettings = (onNewer) => watchKey(SETTINGS_KEY, onNewer);
