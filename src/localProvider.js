import { DataUnavailableError } from '@luxalgo/vela';
import { BINANCE_INTERVAL, fetchKlines, pairOf, subscribeKlines } from './binanceLive.js';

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
          const div = s?.volumeDivisor ?? 1;
          return doc.bars.map((b) => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: div === 1 ? b.v : Math.round(b.v / div) }));
        })
        .then((bars) => (s?.source === 'binance' ? this.fillBinanceTail(s.symbol, bars) : bars));
      this.cache.set(ticker, p);
      p.catch(() => this.cache.delete(ticker));
    }
    return this.cache.get(ticker);
  }

  /** JSON 一天只更新兩次：用 Binance REST 把最後一根之後的日 K 補上（最後一根也重抓，蓋掉沒收完的） */
  async fillBinanceTail(symbol, bars) {
    const from = bars.length ? bars.at(-1).time : undefined;
    let tail;
    try {
      tail = await fetchKlines(pairOf(symbol), '1d', { startTime: from });
    } catch {
      return bars; // 連不上 Binance 就先用 JSON 的資料
    }
    if (!tail.length) return bars;
    const keep = bars.filter((b) => b.time < tail[0].time);
    return keep.concat(tail);
  }

  /**
   * 即時串流：只有 Binance 的代號有。Vela 有 subscribe 時就不會再輪詢 getBars。
   * 股票（Yahoo）回傳空的取消函式，維持每天更新兩次的靜態資料。
   */
  subscribe(ticker, timeframe, onBar) {
    const s = this.list.find((x) => x.ticker === ticker);
    const tf = normTf(timeframe);
    if (s?.source !== 'binance' || !tf) return () => {};
    return subscribeKlines(pairOf(s.symbol), BINANCE_INTERVAL[tf], (bar) => {
      if (tf === 'D') this.patchDaily(ticker, bar); // 切到週／月 K 時，合併出來的最新一根也是新的
      onBar(bar);
    });
  }

  /** 把串流收到的日 K 寫回快取 */
  patchDaily(ticker, bar) {
    const p = this.cache.get(ticker);
    if (!p) return;
    p.then((daily) => {
      const last = daily.at(-1);
      if (!last || bar.time > last.time) daily.push(bar);
      else if (bar.time === last.time) daily[daily.length - 1] = bar;
    }).catch(() => {});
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
