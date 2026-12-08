// 股票即時報價：定時向 Cloudflare Worker（worker/stock-live.js）要最近 5 根日 K。
// 圖表和自選清單共用同一個輪詢器，每次只發一個請求，包含所有正在看的代號。
// 分頁切到背景時暫停，切回來馬上抓一次。

import { STOCK_LIVE_URL, STOCK_POLL_SECONDS } from './live-config.js';

export const stockLiveEnabled = () => Boolean(STOCK_LIVE_URL);

// 一次最多問幾檔。Cloudflare 免費方案每次 Worker 呼叫最多 50 個子請求，
// 每檔要「查快取＋抓 Yahoo（失敗再換一台）＋寫快取」最多 4 個，所以一批 10 檔。
// 以前設 30，超過的代號會拿到 Too many subrequests 錯誤，價格停在靜態資料。
const BATCH = 8; // 不能超過 worker/stock-live.js 的 MAX_SYMBOLS（Worker 多抓美股夜盤報價，一檔多用 2 個子請求）

/** 一次抓多檔。回傳 { [symbol]: { bars:[{t,o,h,l,c,v}], time } }，失敗的代號不會出現 */
export async function fetchStockBars(symbols) {
  if (!STOCK_LIVE_URL || symbols.length === 0) return {};
  if (symbols.length > BATCH) {
    const parts = [];
    for (let i = 0; i < symbols.length; i += BATCH) parts.push(symbols.slice(i, i + BATCH));
    const results = await Promise.allSettled(parts.map(fetchStockBars));
    const ok = results.filter((r) => r.status === 'fulfilled');
    if (ok.length === 0) throw results[0].reason;
    return Object.assign({}, ...ok.map((r) => r.value));
  }
  const url = `${STOCK_LIVE_URL.replace(/\/$/, '')}/?symbols=${symbols.map(encodeURIComponent).join(',')}`;
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`股票即時報價 HTTP ${r.status}`);
  const doc = await r.json();
  const out = {};
  for (const [sym, v] of Object.entries(doc)) if (v?.bars?.length) out[sym] = v;
  return out;
}

const watchers = new Map(); // symbol → Set<callback>
let timer = null;
let inflight = false;

async function tick() {
  clearTimeout(timer);
  timer = null;
  if (!STOCK_LIVE_URL || watchers.size === 0) return;
  if (document.hidden) return; // 背景分頁不抓，visibilitychange 時再開始
  if (!inflight) {
    inflight = true;
    try {
      const data = await fetchStockBars([...watchers.keys()]);
      for (const [sym, v] of Object.entries(data)) for (const cb of watchers.get(sym) ?? []) cb(v);
    } catch {
      /* 網路或 Worker 暫時失敗：下一輪再試 */
    } finally {
      inflight = false;
    }
  }
  if (watchers.size && !timer) timer = setTimeout(tick, STOCK_POLL_SECONDS * 1000);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) tick();
});

/** 訂閱一檔股票的報價更新，回傳取消函式。新訂閱會立刻觸發一次抓取。 */
export function watchStock(symbol, cb) {
  if (!STOCK_LIVE_URL) return () => {};
  if (!watchers.has(symbol)) watchers.set(symbol, new Set());
  watchers.get(symbol).add(cb);
  queueMicrotask(tick);
  return () => {
    const set = watchers.get(symbol);
    set?.delete(cb);
    if (set && set.size === 0) watchers.delete(symbol);
  };
}
