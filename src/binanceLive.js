// Binance 即時行情：REST 補齊 K 棒 + WebSocket 串流正在形成的 K 棒。
// Binance 的公開行情端點有開 CORS，瀏覽器可以直接連，不需要後端。
// 優先用 binance.vision（純行情網域，比較不會被地區封鎖），失敗再試 binance.com。

const REST_HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com'];
const WS_HOSTS = ['wss://data-stream.binance.vision/ws', 'wss://stream.binance.com:9443/ws'];

/** 'D' | 'W' | 'M' → Binance 的 interval 字串（週 K 從週一、月 K 從 1 日 UTC 00:00 開始，跟本機合併的一樣） */
export const BINANCE_INTERVAL = { D: '1d', W: '1w', M: '1M' };

/** 'BINANCE:BTCUSDT' → 'BTCUSDT' */
export const pairOf = (symbol) => String(symbol).split(':').pop().toUpperCase();

const toBar = (k) => ({ time: k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5] });

/** 抓 K 棒（最多 1000 根）。startTime 之後的全部，或最後 limit 根。 */
export async function fetchKlines(pair, interval, { startTime, limit = 1000 } = {}) {
  const q = new URLSearchParams({ symbol: pair, interval, limit: String(limit) });
  if (startTime != null) q.set('startTime', String(startTime));
  let lastErr;
  for (const host of REST_HOSTS) {
    try {
      const r = await fetch(`${host}/api/v3/klines?${q}`, { cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return (await r.json()).map(toBar);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

/**
 * 訂閱 K 線串流。每次 Binance 推送（大約每 1～2 秒）就呼叫 onBar(bar)。
 * 斷線會自動重連（逐步拉長間隔，最多 30 秒），並輪流試不同主機。
 * 回傳取消訂閱的函式。
 */
export function subscribeKlines(pair, interval, onBar) {
  const stream = `${pair.toLowerCase()}@kline_${interval}`;
  let ws = null;
  let closed = false;
  let attempt = 0;
  let timer = null;

  const connect = () => {
    if (closed) return;
    const host = WS_HOSTS[attempt % WS_HOSTS.length];
    ws = new WebSocket(`${host}/${stream}`);
    ws.onmessage = (ev) => {
      attempt = 0;
      try {
        const k = JSON.parse(ev.data).k;
        if (k) onBar({ time: k.t, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v });
      } catch {
        /* 忽略看不懂的訊息 */
      }
    };
    ws.onclose = () => {
      if (closed) return;
      attempt++;
      timer = setTimeout(connect, Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5)));
    };
    ws.onerror = () => ws.close();
  };
  connect();

  return () => {
    closed = true;
    clearTimeout(timer);
    if (ws) {
      ws.onclose = null;
      ws.close();
    }
  };
}

/**
 * 自選清單用的即時報價：每個代號訂閱一條日 K 串流。
 * listener(symbol, { t, c, prev })：t = 今天日 K 的時間、c = 最新價、prev = 昨天收盤。
 */
export function startLiveSummary(symbols, listener) {
  const offs = symbols.map((symbol) => {
    const pair = pairOf(symbol);
    let prev = null;
    let cur = null;
    let off = null;
    let stopped = false;
    fetchKlines(pair, '1d', { limit: 2 })
      .then((bars) => {
        if (stopped) return;
        cur = bars.at(-1) ?? null;
        prev = bars.length > 1 ? bars.at(-2).close : null;
        if (cur) listener(symbol, { t: cur.time, c: cur.close, prev });
      })
      .catch(() => {})
      .finally(() => {
        if (stopped) return;
        off = subscribeKlines(pair, '1d', (bar) => {
          if (cur && bar.time > cur.time) prev = cur.close; // 換日了，昨天收盤 = 前一根的收盤
          cur = bar;
          listener(symbol, { t: bar.time, c: bar.close, prev });
        });
      });
    return () => {
      stopped = true;
      off?.();
    };
  });
  return () => offs.forEach((f) => f());
}
