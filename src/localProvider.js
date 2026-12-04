import { DataUnavailableError } from '@luxalgo/vela';
import { BINANCE_INTERVAL, fetchKlines, pairOf, subscribeKlines } from './binanceLive.js';
import { fetchStockBars, stockLiveEnabled, watchStock } from './stockLive.js';
import { iconUrl } from './symbolIcon.js';

// 自訂 DataProvider：讀取 data/<代號>.json 的日 K，週 K / 月 K 由前端自己合併。
// Vela 核心「不做」週期合併（docs/architecture/boundaries.md：There is no timeframe aggregation），
// 所以 provider 必須自己回傳對應週期的 K 棒。

const DAY = 86_400_000;

/** 代號 → 檔名：不合法字元（: ^ / 等）換成底線 */
export function symbolToFile(symbol) {
  return symbol.replace(/[^A-Za-z0-9._-]/g, '_');
}

/** 把各種寫法的週期字串正規化成 'D' | 'W' | 'M' */
export function normTf(tf) {
  const s = String(tf).trim();
  if (/^1?D$/i.test(s)) return 'D';
  if (/^1?W$/i.test(s)) return 'W';
  if (/^1?M$/.test(s)) return 'M'; // 大寫 M = 月；小寫 m 是分鐘
  return null;
}

/** 週 K：週一 UTC 00:00 開盤（跟 TradingView 一樣以週一為一週的開始） */
function weekStart(t) {
  const dow = new Date(t).getUTCDay(); // 0=週日
  const back = (dow + 6) % 7; // 距離週一幾天
  return t - back * DAY;
}

/** 月 K：每月 1 日 UTC 00:00 */
function monthStart(t) {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

/** 把較新的日 K（tail）接到舊資料後面；重疊的日期以 tail 為準 */
function mergeTail(bars, tail) {
  if (!tail.length) return bars;
  return bars.filter((b) => b.time < tail[0].time).concat(tail);
}

/** data/*.json 和 Worker 的 { t,o,h,l,c,v } → Vela 的 K 棒。div：台股成交量 ÷1000 顯示成「張」 */
const fromRaw = (b, div = 1) => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: div === 1 ? b.v : Math.round(b.v / div) });

/** 把日 K 合併成週 K 或月 K；K 棒時間 = 該週期第一天 UTC 00:00 */
export function aggregate(daily, tf) {
  if (tf === 'D') return daily;
  const keyOf = tf === 'W' ? weekStart : monthStart;
  const out = [];
  let cur = null;
  for (const b of daily) {
    const k = keyOf(b.time);
    if (!cur || cur.time !== k) {
      cur = { time: k, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume ?? 0 };
      out.push(cur);
    } else {
      if (b.high > cur.high) cur.high = b.high;
      if (b.low < cur.low) cur.low = b.low;
      cur.close = b.close;
      cur.volume += b.volume ?? 0;
    }
  }
  return out;
}

export class LocalJsonProvider {
  /**
   * @param {{symbol:string, name:string, timezone?:string}[]} symbols
   * @param {{aggregate?: boolean, base?: string}} opts aggregate=false 用來實驗「只給日 K」時 Vela 的行為
   */
  constructor(symbols, opts = {}) {
    this.list = symbols;
    this.doAggregate = opts.aggregate !== false;
    this.base = opts.base ?? './data/';
    this.cache = new Map(); // ticker → Promise<daily bars>
    this.log = [];
  }

  info() {
    return { name: 'local', displayName: '本機 JSON', supportedTimeframes: ['1D', 'W', '1M'] };
  }

  async listSymbols() {
    return this.list.map((s) => ({ ticker: s.ticker, description: s.name, type: s.type ?? 'crypto' }));
  }

  /** 商品圖示（狀態列、代號搜尋用）：public/logos/ 的 logo，沒有就畫文字徽章 */
  resolveSymbolIcon(d) {
    return iconUrl(this.list.find((x) => x.ticker === d?.ticker));
  }

  async getSymbolInfo(ticker) {
    const s = this.list.find((x) => x.ticker === ticker);
    return {
      ticker,
      description: s?.name ?? ticker,
      timezone: s?.timezone ?? 'Etc/UTC',
      ...(s?.session ? { session: s.session } : {}), // 股票不給交易時段，日線用不到盤中時段
      timeframes: { finest: '1D', default: '1D', list: ['1D', 'W', '1M'] },
    };
  }

  loadDaily(ticker) {
    if (!this.cache.has(ticker)) {
      const s = this.list.find((x) => x.ticker === ticker);
      const file = symbolToFile(s?.symbol ?? ticker);
      const p = fetch(`${this.base}${file}.json`, { cache: 'no-cache' })
        .then((r) => {
          if (!r.ok) throw new Error(`讀取 ${file}.json 失敗：HTTP ${r.status}`);
          return r.json();
        })
        .then((doc) => {
          // 台股成交量顯示成「張」（股數 ÷ 1000），其他市場維持原單位
          return doc.bars.map((b) => fromRaw(b, s?.volumeDivisor));
        })
        .then((bars) => this.fillTail(s, bars));
      this.cache.set(ticker, p);
      p.catch(() => this.cache.delete(ticker));
    }
    return this.cache.get(ticker);
  }

  /**
   * 混合模式：JSON 一天只更新兩次，打開時再向即時來源要最近的日 K 補上（最後一根也重抓，蓋掉沒收完的）。
   * 加密貨幣問 Binance REST，股票問 Cloudflare Worker。連不上就先用 JSON 的資料。
   */
  async fillTail(s, bars) {
    try {
      if (s?.source === 'binance') {
        const from = bars.length ? bars.at(-1).time : undefined;
        return mergeTail(bars, await fetchKlines(pairOf(s.symbol), '1d', { startTime: from }));
      }
      if (s?.source === 'yahoo' && stockLiveEnabled()) {
        const v = (await fetchStockBars([s.symbol]))[s.symbol];
        if (v) return mergeTail(bars, v.bars.map((b) => fromRaw(b, s.volumeDivisor)));
      }
    } catch {
      /* 即時來源失敗，用 JSON 的資料 */
    }
    return bars;
  }

  /**
   * 即時更新。Vela 有 subscribe 時就不會再輪詢 getBars。
   * - 加密貨幣：Binance kline WebSocket，日／週／月各有自己的串流
   * - 股票：每 15 秒問 Worker 拿最近 5 根日 K，寫回快取後再合併出目前週期的最後一根
   * - 沒設定 Worker：回傳空的取消函式，維持靜態資料
   */
  subscribe(ticker, timeframe, onBar) {
    const s = this.list.find((x) => x.ticker === ticker);
    const tf = normTf(timeframe);
    if (!s || !tf) return () => {};
    if (s.source === 'binance') {
      return subscribeKlines(pairOf(s.symbol), BINANCE_INTERVAL[tf], (bar) => {
        if (tf === 'D') this.patchDaily(ticker, [bar]); // 切到週／月 K 時，合併出來的最新一根也是新的
        onBar(bar);
      });
    }
    if (s.source === 'yahoo') {
      return watchStock(s.symbol, async (v) => {
        const daily = await this.patchDaily(ticker, v.bars.map((b) => fromRaw(b, s.volumeDivisor)));
        const last = daily && aggregate(daily, tf).at(-1);
        if (last) onBar({ ...last });
      });
    }
    return () => {};
  }

  /** 把即時收到的日 K 寫回快取（同一天覆蓋、較新的接在後面），回傳更新後的日 K 陣列 */
  async patchDaily(ticker, bars) {
    const p = this.cache.get(ticker);
    if (!p || !bars.length) return null;
    try {
      const daily = await p;
      for (const bar of bars) {
        const last = daily.at(-1);
        if (!last || bar.time > last.time) daily.push(bar);
        else if (bar.time === last.time) daily[daily.length - 1] = bar;
        // 比最後一根還舊的忽略（JSON 已經有收盤後的正式資料）
      }
      return daily;
    } catch {
      return null;
    }
  }

  async getBars(ticker, timeframe, range = {}) {
    this.log.push({ ticker, timeframe, range: { ...range } });
    const daily = await this.loadDaily(ticker);
    const tf = normTf(timeframe);
    let bars;
    if (!this.doAggregate) {
      bars = daily; // 實驗模式：不管要什麼週期都只回日 K
    } else {
      if (!tf) throw new DataUnavailableError({ reason: 'timeframe', symbol: ticker, timeframe, finest: '1D', default: '1D' });
      bars = aggregate(daily, tf);
    }
    const { from, to, limit } = range;
    let lo = 0;
    let hi = bars.length;
    if (from != null) while (lo < hi && bars[lo].time < from) lo++;
    if (to != null) while (hi > lo && bars[hi - 1].time > to) hi--;
    let out = bars.slice(lo, hi);
    if (limit != null && out.length > limit) out = out.slice(out.length - limit);
    return out;
  }
}
