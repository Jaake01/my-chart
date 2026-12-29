// 策略回測引擎（純計算，不碰畫面）：
// 用「條件句」組合買進／賣出規則，在 K 棒上模擬下單，算出交易明細、資產曲線和績效。
//
// 條件句 = 左邊的值 + 比較方式 + 右邊的值（數字或另一個指標）＋ 差距 % ＋ 連續幾根，例如
//   收盤價 低於 20 日均線，連續 15 天
//   當日漲跌幅 低於 -5 %
//   持倉報酬 高於 15 %（停利）
// 訊號在 K 棒收盤時判斷，預設在下一根開盤價成交（也可以選當根收盤價）。

// ---------------------------------------------------------------- 可以選的值
// params：參數（名稱、預設值）；side：只在賣出條件出現（跟持倉有關）
// def：選了這個值當「左邊」時自動帶入的比較方式和右邊（buy／sell 各一組）
export const SOURCES = {
  close: { name: '收盤價', group: '價格', unit: 'price', def: { op: 'lt', right: { src: 'sma', p: { n: 20 } } }, sellDef: { op: 'gt', right: { src: 'sma', p: { n: 20 } } } },
  open: { name: '開盤價', group: '價格', unit: 'price', def: { op: 'lt', right: { src: 'sma', p: { n: 20 } } } },
  high: { name: '最高價', group: '價格', unit: 'price', def: { op: 'gt', right: { src: 'hh', p: { n: 20 } } } },
  low: { name: '最低價', group: '價格', unit: 'price', def: { op: 'lt', right: { src: 'll', p: { n: 20 } } } },
  chg: { name: '當日漲跌幅', group: '價格', unit: '%', def: { op: 'lt', right: { src: 'value', v: -5 } }, sellDef: { op: 'gt', right: { src: 'value', v: 5 } } },
  chgN: { name: '近 N 日漲跌幅', group: '價格', unit: '%', params: [['n', 5, '日']], label: (p) => `近 ${p.n} 日漲跌幅`, def: { op: 'lt', right: { src: 'value', v: -10 } }, sellDef: { op: 'gt', right: { src: 'value', v: 20 } } },
  hh: { name: '前 N 日最高價', group: '價格', unit: 'price', params: [['n', 20, '日']], label: (p) => `前 ${p.n} 日最高價`, def: { op: 'lt', right: { src: 'close' } } },
  ll: { name: '前 N 日最低價', group: '價格', unit: 'price', params: [['n', 20, '日']], label: (p) => `前 ${p.n} 日最低價`, def: { op: 'gt', right: { src: 'close' } } },
  sma: { name: '均線', group: '均線', unit: 'price', params: [['n', 20, '日']], label: (p) => `${p.n} 日均線`, def: { op: 'xup', right: { src: 'sma', p: { n: 60 } } }, sellDef: { op: 'xdown', right: { src: 'sma', p: { n: 60 } } } },
  ema: { name: '指數均線 EMA', group: '均線', unit: 'price', params: [['n', 12, '日']], label: (p) => `EMA ${p.n}`, def: { op: 'xup', right: { src: 'ema', p: { n: 26 } } }, sellDef: { op: 'xdown', right: { src: 'ema', p: { n: 26 } } } },
  bbu: { name: '布林通道上軌', group: '均線', unit: 'price', params: [['n', 20, '日'], ['k', 2, '倍標準差']], label: (p) => `布林上軌（${p.n}, ${p.k}）`, def: { op: 'lt', right: { src: 'close' } } },
  bbl: { name: '布林通道下軌', group: '均線', unit: 'price', params: [['n', 20, '日'], ['k', 2, '倍標準差']], label: (p) => `布林下軌（${p.n}, ${p.k}）`, def: { op: 'gt', right: { src: 'close' } } },
  st: { name: 'Supertrend 超級趨勢線', group: '均線', unit: 'price', params: [['n', 10, '日 ATR'], ['k', 3, '倍']], label: (p) => `Supertrend（${p.n}, ${p.k}）`, def: { op: 'lt', right: { src: 'close' } }, sellDef: { op: 'gt', right: { src: 'close' } } },
  rsi: { name: 'RSI', group: '指標', unit: 'osc', params: [['n', 14, '日']], label: (p) => `RSI ${p.n}`, def: { op: 'lt', right: { src: 'value', v: 30 } }, sellDef: { op: 'gt', right: { src: 'value', v: 70 } } },
  k: { name: 'KD 的 K 值', group: '指標', unit: 'osc', params: [['n', 9, '日']], label: (p) => `K 值（${p.n}）`, def: { op: 'xup', right: { src: 'd', p: { n: 9 } } }, sellDef: { op: 'xdown', right: { src: 'd', p: { n: 9 } } } },
  d: { name: 'KD 的 D 值', group: '指標', unit: 'osc', params: [['n', 9, '日']], label: (p) => `D 值（${p.n}）`, def: { op: 'lt', right: { src: 'value', v: 20 } }, sellDef: { op: 'gt', right: { src: 'value', v: 80 } } },
  dif: { name: 'MACD 快線 DIF', group: '指標', unit: 'macd', params: [['f', 12, '快'], ['s', 26, '慢']], label: (p) => `DIF（${p.f}, ${p.s}）`, def: { op: 'xup', right: { src: 'dea', p: { f: 12, s: 26, g: 9 } } }, sellDef: { op: 'xdown', right: { src: 'dea', p: { f: 12, s: 26, g: 9 } } } },
  dea: { name: 'MACD 慢線 DEA', group: '指標', unit: 'macd', params: [['f', 12, '快'], ['s', 26, '慢'], ['g', 9, '訊號']], label: (p) => `DEA（${p.f}, ${p.s}, ${p.g}）`, def: { op: 'lt', right: { src: 'value', v: 0 } } },
  hist: { name: 'MACD 柱狀體', group: '指標', unit: 'macd', params: [['f', 12, '快'], ['s', 26, '慢'], ['g', 9, '訊號']], label: (p) => `MACD 柱（${p.f}, ${p.s}, ${p.g}）`, def: { op: 'xup', right: { src: 'value', v: 0 } }, sellDef: { op: 'xdown', right: { src: 'value', v: 0 } } },
  vol: { name: '成交量', group: '成交量', unit: 'vol', def: { op: 'gt', right: { src: 'vma', p: { n: 20 } }, pct: 50 } },
  vma: { name: '均量', group: '成交量', unit: 'vol', params: [['n', 20, '日']], label: (p) => `${p.n} 日均量`, def: { op: 'lt', right: { src: 'vol' } } },
  fng: { name: '恐慌貪婪指數', group: '市場情緒', unit: 'osc', needs: 'fng', def: { op: 'lt', right: { src: 'value', v: 20 } }, sellDef: { op: 'gt', right: { src: 'value', v: 80 } } },
  sth: { name: '短期持有者成本（BTC 鏈上）', group: 'BTC 專用', unit: 'price', needs: 'sth', label: () => '短期持有者成本', def: { op: 'lt', right: { src: 'close' } }, sellDef: { op: 'gt', right: { src: 'close' } } },
  cycle: { name: '4 年週期冬天（BTC 減半）', group: 'BTC 專用', unit: 'flag', params: [['s', 18, '個月起'], ['g', 11, '個月']], label: (p) => `週期冬天（減半後 ${p.s}～${p.s + p.g} 個月）`, def: { op: 'lt', right: { src: 'value', v: 1 } }, sellDef: { op: 'gte', right: { src: 'value', v: 1 } } },
  pnl: { name: '持倉報酬', group: '持倉', unit: '%', side: 'sell', def: { op: 'gt', right: { src: 'value', v: 15 } } },
  dd: { name: '從最高點回落', group: '持倉', unit: '%', side: 'sell', def: { op: 'gt', right: { src: 'value', v: 10 } } },
  held: { name: '持有天數', group: '持倉', unit: 'bars', side: 'sell', def: { op: 'gte', right: { src: 'value', v: 90 } } },
  value: { name: '數值', group: '數值', unit: 'any', rightOnly: true },
};

export const OPS = {
  lt: '低於',
  gt: '高於',
  lte: '小於等於',
  gte: '大於等於',
  xup: '往上穿越',
  xdown: '往下穿越',
};
export const isCross = (op) => op === 'xup' || op === 'xdown';

/** 這個值的參數，缺的補預設值 */
export function paramsOf(src, p = {}) {
  const s = SOURCES[src];
  const out = {};
  for (const [key, def] of s?.params ?? []) out[key] = Number.isFinite(+p[key]) && +p[key] > 0 ? +p[key] : def;
  return out;
}
/** 給人看的名稱，例如「20 日均線」 */
export function labelOf(side) {
  const s = SOURCES[side.src];
  if (!s) return '?';
  if (side.src === 'value') return String(side.v);
  return s.label ? s.label(paramsOf(side.src, side.p)) : s.name;
}

/** 選了左邊的值之後，自動帶入的一整句條件 */
export function defaultCondition(src, kind = 'buy') {
  const s = SOURCES[src];
  const d = (kind === 'sell' && s.sellDef) || s.def || { op: 'lt', right: { src: 'value', v: 0 } };
  return {
    left: { src, p: paramsOf(src) },
    op: d.op,
    right: d.right.src === 'value' ? { src: 'value', v: d.right.v } : { src: d.right.src, p: paramsOf(d.right.src, d.right.p) },
    pct: d.pct ?? 0,
    days: 1,
  };
}
/** 換了右邊的值之後，帶入合適的預設（數值就給一個跟左邊同類的數字） */
export function defaultRight(leftSrc, rightSrc, kind = 'buy') {
  if (rightSrc !== 'value') return { src: rightSrc, p: paramsOf(rightSrc) };
  const s = SOURCES[leftSrc];
  const d = (kind === 'sell' && s.sellDef) || s.def;
  if (d?.right?.src === 'value') return { src: 'value', v: d.right.v };
  return { src: 'value', v: 0 };
}

// ---------------------------------------------------------------- 指標計算
function smaOf(v, n) {
  const out = new Array(v.length).fill(null);
  let sum = 0;
  let cnt = 0;
  for (let i = 0; i < v.length; i++) {
    if (v[i] != null) { sum += v[i]; cnt++; }
    if (i >= n && v[i - n] != null) { sum -= v[i - n]; cnt--; }
    if (i >= n - 1 && cnt === n) out[i] = sum / n;
  }
  return out;
}
function emaOf(v, n) {
  const out = new Array(v.length).fill(null);
  const a = 2 / (n + 1);
  let e = null;
  let seed = 0;
  let cnt = 0;
  for (let i = 0; i < v.length; i++) {
    if (v[i] == null) continue;
    if (e == null) {
      seed += v[i];
      cnt++;
      if (cnt === n) { e = seed / n; out[i] = e; }
      continue;
    }
    e = v[i] * a + e * (1 - a);
    out[i] = e;
  }
  return out;
}
/** Wilder 平滑（RSI、ATR 用） */
function rmaOf(v, n) {
  const out = new Array(v.length).fill(null);
  let e = null;
  let seed = 0;
  let cnt = 0;
  for (let i = 0; i < v.length; i++) {
    if (v[i] == null) continue;
    if (e == null) {
      seed += v[i];
      cnt++;
      if (cnt === n) { e = seed / n; out[i] = e; }
      continue;
    }
    e = (e * (n - 1) + v[i]) / n;
    out[i] = e;
  }
  return out;
}
function stdevOf(v, n) {
  const out = new Array(v.length).fill(null);
  for (let i = n - 1; i < v.length; i++) {
    let s = 0;
    let s2 = 0;
    for (let k = i - n + 1; k <= i; k++) { s += v[k]; s2 += v[k] * v[k]; }
    const m = s / n;
    out[i] = Math.sqrt(Math.max(0, s2 / n - m * m));
  }
  return out;
}
const sub = (a, b) => a.map((x, i) => (x == null || b[i] == null ? null : x - b[i]));

/**
 * 算出一個值在每根 K 棒上的序列（同一組參數只算一次）
 * ctx：{ bars, cache, extra: { fng?: number[] } }
 */
export function seriesOf(ctx, side) {
  const { bars, cache } = ctx;
  const p = paramsOf(side.src, side.p);
  const key = `${side.src}:${JSON.stringify(p)}`;
  if (cache.has(key)) return cache.get(key);
  const C = bars.map((b) => b.close);
  const H = bars.map((b) => b.high);
  const L = bars.map((b) => b.low);
  let out;
  switch (side.src) {
    case 'close': out = C; break;
    case 'open': out = bars.map((b) => b.open); break;
    case 'high': out = H; break;
    case 'low': out = L; break;
    case 'vol': out = bars.map((b) => b.volume ?? null); break;
    case 'vma': out = smaOf(bars.map((b) => b.volume ?? null), p.n); break;
    case 'chg': out = C.map((c, i) => (i > 0 && C[i - 1] ? (c / C[i - 1] - 1) * 100 : null)); break;
    case 'chgN': out = C.map((c, i) => (i >= p.n && C[i - p.n] ? (c / C[i - p.n] - 1) * 100 : null)); break;
    case 'hh':
    case 'll': {
      // 不含當根：「突破前 20 日最高價」才有意義
      const src = side.src === 'hh' ? H : L;
      const pick = side.src === 'hh' ? Math.max : Math.min;
      out = src.map((_, i) => (i >= p.n ? pick(...src.slice(i - p.n, i)) : null));
      break;
    }
    case 'sma': out = smaOf(C, p.n); break;
    case 'ema': out = emaOf(C, p.n); break;
    case 'bbu':
    case 'bbl': {
      const m = smaOf(C, p.n);
      const sd = stdevOf(C, p.n);
      const sign = side.src === 'bbu' ? 1 : -1;
      out = m.map((x, i) => (x == null || sd[i] == null ? null : x + sign * p.k * sd[i]));
      break;
    }
    case 'rsi': {
      const up = C.map((c, i) => (i ? Math.max(0, c - C[i - 1]) : null));
      const dn = C.map((c, i) => (i ? Math.max(0, C[i - 1] - c) : null));
      const ru = rmaOf(up, p.n);
      const rd = rmaOf(dn, p.n);
      out = ru.map((u, i) => (u == null || rd[i] == null ? null : rd[i] === 0 ? 100 : 100 - 100 / (1 + u / rd[i])));
      break;
    }
    case 'k':
    case 'd': {
      // 台灣常用的 KD：RSV(n)，K、D 各用 1/3 平滑，起始 50
      const K = new Array(bars.length).fill(null);
      const D = new Array(bars.length).fill(null);
      let k = 50;
      let d = 50;
      for (let i = p.n - 1; i < bars.length; i++) {
        const hi = Math.max(...H.slice(i - p.n + 1, i + 1));
        const lo = Math.min(...L.slice(i - p.n + 1, i + 1));
        const rsv = hi === lo ? 50 : ((C[i] - lo) / (hi - lo)) * 100;
        k = (2 / 3) * k + rsv / 3;
        d = (2 / 3) * d + k / 3;
        K[i] = k;
        D[i] = d;
      }
      cache.set(`k:${JSON.stringify({ n: p.n })}`, K);
      cache.set(`d:${JSON.stringify({ n: p.n })}`, D);
      out = side.src === 'k' ? K : D;
      break;
    }
    case 'dif':
    case 'dea':
    case 'hist': {
      const dif = sub(emaOf(C, p.f), emaOf(C, p.s));
      if (side.src === 'dif') { out = dif; break; }
      const dea = emaOf(dif, p.g);
      out = side.src === 'dea' ? dea : sub(dif, dea);
      break;
    }
    case 'st': {
      const tr = bars.map((b, i) => (i ? Math.max(b.high - b.low, Math.abs(b.high - C[i - 1]), Math.abs(b.low - C[i - 1])) : b.high - b.low));
      const atr = rmaOf(tr, p.n);
      out = new Array(bars.length).fill(null);
      let upper = null;
      let lower = null;
      let dir = 1;
      for (let i = 0; i < bars.length; i++) {
        if (atr[i] == null) continue;
        const mid = (H[i] + L[i]) / 2;
        let u = mid + p.k * atr[i];
        let l = mid - p.k * atr[i];
        if (upper != null) {
          if (!(u < upper || C[i - 1] > upper)) u = upper;
          if (!(l > lower || C[i - 1] < lower)) l = lower;
          if (dir === 1 && C[i] < l) dir = -1;
          else if (dir === -1 && C[i] > u) dir = 1;
        }
        upper = u;
        lower = l;
        out[i] = dir === 1 ? l : u;
      }
      break;
    }
    case 'fng': out = ctx.extra?.fng ?? new Array(bars.length).fill(null); break;
    case 'cycle': out = bars.map((b) => (inCycleWinter(b.time, p.s, p.g) ? 1 : 0)); break;
    case 'sth': out = ctx.extra?.sth ?? new Array(bars.length).fill(null); break;
    default: out = new Array(bars.length).fill(null);
  }
  cache.set(key, out);
  return out;
}

// BTC 減半日（UTC）。2028 年是估計值（約每 21 萬個區塊一次），之後確定了再改。
const HALVINGS = ['2012-11-28', '2016-07-09', '2020-05-11', '2024-04-20', '2028-04-15'].map((d) => Date.parse(`${d}T00:00:00Z`));
const addMonths = (t, m) => { const d = new Date(t); d.setUTCMonth(d.getUTCMonth() + m); return d.getTime(); };
/** 週期冬天：每次減半後第 s 個月起、持續 g 個月（回測分析得出 18、11：過去高點多在減半後 12～18 個月，低點在 26～32 個月） */
function inCycleWinter(t, s, g) {
  return HALVINGS.some((h) => t >= addMonths(h, s) && t < addMonths(h, s + g));
}

// ---------------------------------------------------------------- 判斷條件
/** 持倉相關的值（每根 K 棒當下才知道） */
function positionValue(src, pos, i, close) {
  if (!pos) return null;
  if (src === 'pnl') return (close / pos.avg - 1) * 100;
  if (src === 'dd') return (1 - close / pos.peak) * 100;
  if (src === 'held') return i - pos.entryIdx;
  return null;
}
const positional = (src) => SOURCES[src]?.side === 'sell';

function compare(op, a, b) {
  if (a == null || b == null || !Number.isFinite(a) || !Number.isFinite(b)) return false;
  switch (op) {
    case 'lt': return a < b;
    case 'gt': return a > b;
    case 'lte': return a <= b;
    case 'gte': return a >= b;
    default: return false;
  }
}

/** 準備一個條件：先把會用到的序列算好，回傳 test(i, pos) */
function prepare(ctx, cond) {
  const left = positional(cond.left.src) ? null : seriesOf(ctx, cond.left);
  const rightVal = cond.right.src === 'value' ? Number(cond.right.v) : null;
  const right = cond.right.src === 'value' || positional(cond.right.src) ? null : seriesOf(ctx, cond.right);
  const factor = 1 + (Number(cond.pct) || 0) / 100;
  const days = Math.max(1, Math.floor(Number(cond.days) || 1));
  const C = ctx.bars.map((b) => b.close);
  const L = (i, pos) => (left ? left[i] : positionValue(cond.left.src, pos, i, C[i]));
  const R = (i, pos) => {
    const v = rightVal ?? (right ? right[i] : positionValue(cond.right.src, pos, i, C[i]));
    // 差距 %：只對指標有意義（數值直接改數字就好）
    return v == null || rightVal != null ? v : v * factor;
  };
  if (isCross(cond.op)) {
    const up = cond.op === 'xup';
    return (i, pos) => {
      if (i < 1) return false;
      const a0 = L(i - 1, pos);
      const b0 = R(i - 1, pos);
      const a1 = L(i, pos);
      const b1 = R(i, pos);
      if ([a0, b0, a1, b1].some((x) => x == null || !Number.isFinite(x))) return false;
      return up ? a0 <= b0 && a1 > b1 : a0 >= b0 && a1 < b1;
    };
  }
  // 連續 N 根：持倉類的值只看當根（持倉在之前可能還不存在）
  const usesPos = positional(cond.left.src) || positional(cond.right.src);
  return (i, pos) => {
    const need = usesPos ? 1 : days;
    if (i - need + 1 < 0) return false;
    for (let k = i - need + 1; k <= i; k++) if (!compare(cond.op, L(k, pos), R(k, pos))) return false;
    return true;
  };
}

function prepareGroup(ctx, group) {
  const tests = (group?.conds ?? []).filter((c) => c.enabled !== false).map((c) => prepare(ctx, c));
  if (!tests.length) return () => false;
  return group.mode === 'any'
    ? (i, pos) => tests.some((t) => t(i, pos))
    : (i, pos) => tests.every((t) => t(i, pos));
}

// ---------------------------------------------------------------- 成本與市場
/**
 * 依商品自動帶入的手續費與交易稅（2026-12 查證）：
 * - 台股：手續費 0.1425%（券商牌告上限，實際多有折扣），每筆最低 20 元；
 *   證交稅賣出時收，股票 0.3%、ETF 0.1%、債券 ETF 停徵（代號 00 開頭、B 結尾）。
 * - 美股：多數美國券商免手續費；賣出時有 SEC 規費 0.00206%（每百萬美元 20.6 元，2026-04-04 起）。
 *   用台灣券商複委託的話手續費通常是 0.1%～0.25%，可以自己改。
 * - 加密貨幣：幣安現貨一般用戶買賣各 0.1%，沒有交易稅。
 * - 指數、匯率、期貨等不能直接買賣：預設不計費。
 */
export function costDefaults(sym) {
  const s = sym?.symbol ?? '';
  const m = sym?.market;
  if (m === 'tw') {
    const code = s.split('.')[0];
    const etf = /^00/.test(code);
    const bond = etf && /B$/i.test(code);
    return {
      fee: 0.1425, minFee: 20, tax: bond ? 0 : etf ? 0.1 : 0.3, lot: 1, currency: 'NT$', capital: 1_000_000,
      note: bond ? '台股債券 ETF：手續費 0.1425%（最低 20 元），證交稅停徵' : etf ? '台股 ETF：手續費 0.1425%（最低 20 元），賣出證交稅 0.1%' : '台股：手續費 0.1425%（最低 20 元），賣出證交稅 0.3%',
    };
  }
  if (m === 'us') return { fee: 0, minFee: 0, tax: 0.00206, lot: 1, currency: 'US$', capital: 100_000, note: '美股：美國券商多半免手續費，賣出 SEC 規費 0.00206%（複委託請自己改手續費）' };
  if (m === 'crypto') return { fee: 0.1, minFee: 0, tax: 0, lot: 0, currency: 'US$', capital: 100_000, note: '加密貨幣：幣安現貨手續費買賣各 0.1%，沒有交易稅' };
  return { fee: 0, minFee: 0, tax: 0, lot: 0, currency: '', capital: 1_000_000, note: '指數、匯率、期貨不能直接買賣，預設不計費（可以自己填）' };
}

// ---------------------------------------------------------------- 模擬下單
/**
 * cfg：{
 *   buy: { mode: 'all'|'any', conds: [...] },
 *   sell: { mode, conds },
 *   capital, sizePct（每次買進用總資產的 %）, maxEntries（最多分幾次買）,
 *   fee（%）, minFee, tax（賣出 %）, lot（1 = 整數股；0 = 可買小數）,
 *   fillAt: 'nextOpen' | 'close', from?, to?（毫秒）
 * }
 * extra：{ fng?: number[], sth?: number[] }（跟 bars 對齊）
 */
export function runBacktest(bars, cfg, extra = {}) {
  const ctx = { bars, cache: new Map(), extra };
  const buyTest = prepareGroup(ctx, cfg.buy);
  const sellTest = prepareGroup(ctx, cfg.sell);
  const capital = Math.max(1, Number(cfg.capital) || 0);
  const sizePct = Math.min(100, Math.max(1, Number(cfg.sizePct) || 100));
  const maxEntries = Math.max(1, Math.floor(Number(cfg.maxEntries) || 1));
  const feeRate = Math.max(0, Number(cfg.fee) || 0) / 100;
  const minFee = Math.max(0, Number(cfg.minFee) || 0);
  const taxRate = Math.max(0, Number(cfg.tax) || 0) / 100;
  const lot = Number(cfg.lot) >= 1 ? Math.floor(cfg.lot) : 0;
  const nextOpen = cfg.fillAt !== 'close';

  let i0 = 0;
  let i1 = bars.length - 1;
  if (cfg.from != null) while (i0 < bars.length && bars[i0].time < cfg.from) i0++;
  if (cfg.to != null) while (i1 >= 0 && bars[i1].time > cfg.to) i1--;
  const empty = { trades: [], fills: [], equity: [], stats: null, range: null };
  if (i1 - i0 < 1) return empty;

  let cash = capital;
  let pos = null; // { qty, cost（含費用的總成本）, avg（每股均價，不含費用）, entryIdx, peak, entries, fees, tradeId }
  let pending = null; // 'buy' | 'sell'（下一根開盤成交）
  let lastBuySignal = false;
  let feesTotal = 0;
  let taxTotal = 0;
  const fills = [];
  const trades = [];
  const equity = [];
  let seq = 0;

  const feeOf = (value) => (value > 0 ? Math.max(minFee, value * feeRate) : 0);
  const roundQty = (q) => (lot ? Math.floor(q / lot) * lot : Math.floor(q * 1e6) / 1e6);

  const doBuy = (i, price) => {
    const total = cash + (pos ? pos.qty * price : 0);
    const budget = Math.min(cash, total * (sizePct / 100));
    let qty = roundQty(budget / (price * (1 + feeRate)));
    while (qty > 0 && qty * price + feeOf(qty * price) > cash + 1e-9) qty = roundQty(qty - (lot || qty * 0.001));
    if (!(qty > 0)) return false;
    const value = qty * price;
    const fee = feeOf(value);
    cash -= value + fee;
    feesTotal += fee;
    if (!pos) pos = { qty: 0, cost: 0, gross: 0, entryIdx: i, peak: price, entries: 0, fees: 0, tradeId: `t${++seq}`, entryPrice: price };
    pos.qty += qty;
    pos.cost += value + fee;
    pos.gross += value;
    pos.avg = pos.gross / pos.qty;
    pos.entries++;
    pos.fees += fee;
    fills.push({ time: bars[i].time, idx: i, side: 'buy', price, qty, fee, tradeId: pos.tradeId, n: pos.entries });
    return true;
  };
  const doSell = (i, price, reason) => {
    if (!pos) return;
    const value = pos.qty * price;
    const fee = feeOf(value);
    const tax = value * taxRate;
    cash += value - fee - tax;
    feesTotal += fee;
    taxTotal += tax;
    const pnl = value - fee - tax - pos.cost;
    fills.push({ time: bars[i].time, idx: i, side: 'sell', price, qty: pos.qty, fee, tax, tradeId: pos.tradeId });
    trades.push({
      id: pos.tradeId,
      entryTime: bars[pos.entryIdx].time, entryIdx: pos.entryIdx, entryPrice: pos.avg, entries: pos.entries,
      exitTime: bars[i].time, exitIdx: i, exitPrice: price,
      qty: pos.qty, cost: pos.cost, pnl, ret: (pnl / pos.cost) * 100, bars: i - pos.entryIdx,
      fees: pos.fees + fee, tax, reason, open: false,
    });
    pos = null;
  };

  for (let i = i0; i <= i1; i++) {
    const b = bars[i];
    // 前一根收盤的訊號，在這根開盤成交
    if (pending === 'sell') doSell(i, b.open, 'signal');
    else if (pending === 'buy') doBuy(i, b.open);
    pending = null;

    if (pos) pos.peak = Math.max(pos.peak, b.close);
    const last = i === i1;
    // 先看要不要賣，沒賣才看要不要買（同一根不會又賣又買）
    let sold = false;
    if (pos && sellTest(i, pos)) {
      if (!nextOpen) doSell(i, b.close, 'signal');
      else if (!last) pending = 'sell';
      sold = true;
    }
    const buySig = buyTest(i, pos);
    // 分批加碼：買進條件要「重新成立」（前一根不成立、這根成立）才再買一次
    const canAdd = !pos ? true : pos.entries < maxEntries && !lastBuySignal;
    if (!sold && buySig && canAdd && pending == null) {
      if (!nextOpen) doBuy(i, b.close);
      else if (!last) pending = 'buy';
    }
    lastBuySignal = buySig;
    if (pos) pos.peak = Math.max(pos.peak, b.close);
    equity.push({ time: b.time, value: cash + (pos ? pos.qty * b.close : 0) });
  }

  // 回測結束還沒賣：用最後收盤價估值，列成「持有中」
  if (pos) {
    const b = bars[i1];
    const value = pos.qty * b.close;
    const fee = feeOf(value);
    const tax = value * taxRate;
    const pnl = value - fee - tax - pos.cost;
    trades.push({
      id: pos.tradeId,
      entryTime: bars[pos.entryIdx].time, entryIdx: pos.entryIdx, entryPrice: pos.avg, entries: pos.entries,
      exitTime: b.time, exitIdx: i1, exitPrice: b.close,
      qty: pos.qty, cost: pos.cost, pnl, ret: (pnl / pos.cost) * 100, bars: i1 - pos.entryIdx,
      fees: pos.fees, tax: 0, reason: 'open', open: true,
    });
  }

  return { trades, fills, equity, stats: statsOf({ bars, i0, i1, equity, trades, capital, feesTotal, taxTotal, cfg, feeOf, taxRate }), range: { i0, i1 } };
}

function statsOf({ bars, i0, i1, equity, trades, capital, feesTotal, taxTotal, feeOf, taxRate }) {
  const endValue = equity[equity.length - 1].value;
  const years = (bars[i1].time - bars[i0].time) / (365.25 * 86_400_000);
  const totalRet = (endValue / capital - 1) * 100;
  const cagr = years > 0.05 && endValue > 0 ? (Math.pow(endValue / capital, 1 / years) - 1) * 100 : null;
  // 一直抱著：第一根收盤全部買進、最後一根收盤估值（同樣扣手續費與稅）
  const p0 = bars[i0].close;
  const p1 = bars[i1].close;
  const bhBuyFee = feeOf(capital);
  const bhQtyNet = (capital - bhBuyFee) / p0;
  const bhEnd = bhQtyNet * p1 - feeOf(bhQtyNet * p1) - bhQtyNet * p1 * taxRate;
  const buyHold = (bhEnd / capital - 1) * 100;
  let peak = -Infinity;
  let mdd = 0;
  for (const e of equity) {
    peak = Math.max(peak, e.value);
    if (peak > 0) mdd = Math.max(mdd, (1 - e.value / peak) * 100);
  }
  let bhPeak = -Infinity;
  let bhMdd = 0;
  for (let i = i0; i <= i1; i++) {
    bhPeak = Math.max(bhPeak, bars[i].close);
    bhMdd = Math.max(bhMdd, (1 - bars[i].close / bhPeak) * 100);
  }
  const closed = trades.filter((t) => !t.open);
  const wins = closed.filter((t) => t.pnl > 0);
  const losses = closed.filter((t) => t.pnl <= 0);
  const grossWin = wins.reduce((s, t) => s + t.pnl, 0);
  const grossLoss = -losses.reduce((s, t) => s + t.pnl, 0);
  const inMarket = trades.reduce((s, t) => s + (t.exitIdx - t.entryIdx), 0);
  return {
    capital, endValue, totalRet, cagr, buyHold, mdd, bhMdd, years,
    trades: closed.length, openTrade: trades.some((t) => t.open),
    winRate: closed.length ? (wins.length / closed.length) * 100 : null,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : null,
    avgRet: closed.length ? closed.reduce((s, t) => s + t.ret, 0) / closed.length : null,
    bestRet: closed.length ? Math.max(...closed.map((t) => t.ret)) : null,
    worstRet: closed.length ? Math.min(...closed.map((t) => t.ret)) : null,
    avgBars: closed.length ? closed.reduce((s, t) => s + t.bars, 0) / closed.length : null,
    exposure: i1 > i0 ? (inMarket / (i1 - i0)) * 100 : 0,
    fees: feesTotal, tax: taxTotal,
    from: bars[i0].time, to: bars[i1].time,
  };
}

// ---------------------------------------------------------------- 範本
const C = (left, op, right, extra = {}) => ({ left, op, right, pct: 0, days: 1, ...extra });
const v = (n) => ({ src: 'value', v: n });
export const TEMPLATES = [
  {
    id: 'dip', name: '跌深買進（連續在均線下＋大跌）',
    desc: '股價連續 15 天低於 20 日均線，而且當天跌超過 5% 時買進；比成本漲 15% 停利、跌 8% 停損。',
    buy: { mode: 'all', conds: [C({ src: 'close' }, 'lt', { src: 'sma', p: { n: 20 } }, { days: 15 }), C({ src: 'chg' }, 'lt', v(-5))] },
    sell: { mode: 'any', conds: [C({ src: 'pnl' }, 'gt', v(15)), C({ src: 'pnl' }, 'lt', v(-8))] },
  },
  {
    id: 'ma', name: '均線黃金交叉',
    desc: '20 日均線往上穿越 60 日均線買進，往下穿越賣出。',
    buy: { mode: 'all', conds: [C({ src: 'sma', p: { n: 20 } }, 'xup', { src: 'sma', p: { n: 60 } })] },
    sell: { mode: 'any', conds: [C({ src: 'sma', p: { n: 20 } }, 'xdown', { src: 'sma', p: { n: 60 } })] },
  },
  {
    id: 'rsi', name: 'RSI 超賣反彈',
    desc: 'RSI 14 低於 30 買進，高於 70 賣出；跌 10% 停損。',
    buy: { mode: 'all', conds: [C({ src: 'rsi', p: { n: 14 } }, 'lt', v(30))] },
    sell: { mode: 'any', conds: [C({ src: 'rsi', p: { n: 14 } }, 'gt', v(70)), C({ src: 'pnl' }, 'lt', v(-10))] },
  },
  {
    id: 'macd', name: 'MACD 黃金交叉',
    desc: 'DIF 往上穿越 DEA 買進，往下穿越賣出。',
    buy: { mode: 'all', conds: [C({ src: 'dif', p: { f: 12, s: 26 } }, 'xup', { src: 'dea', p: { f: 12, s: 26, g: 9 } })] },
    sell: { mode: 'any', conds: [C({ src: 'dif', p: { f: 12, s: 26 } }, 'xdown', { src: 'dea', p: { f: 12, s: 26, g: 9 } })] },
  },
  {
    id: 'kd', name: 'KD 低檔黃金交叉',
    desc: 'K 值往上穿越 D 值、而且 D 值低於 30 時買進；K 值往下穿越 D 值且 D 值高於 70 時賣出。',
    buy: { mode: 'all', conds: [C({ src: 'k', p: { n: 9 } }, 'xup', { src: 'd', p: { n: 9 } }), C({ src: 'd', p: { n: 9 } }, 'lt', v(30))] },
    sell: { mode: 'all', conds: [C({ src: 'k', p: { n: 9 } }, 'xdown', { src: 'd', p: { n: 9 } }), C({ src: 'd', p: { n: 9 } }, 'gt', v(70))] },
  },
  {
    id: 'bb', name: '布林通道下軌反彈',
    desc: '收盤價低於布林下軌買進，高於布林上軌賣出。',
    buy: { mode: 'all', conds: [C({ src: 'close' }, 'lt', { src: 'bbl', p: { n: 20, k: 2 } })] },
    sell: { mode: 'any', conds: [C({ src: 'close' }, 'gt', { src: 'bbu', p: { n: 20, k: 2 } })] },
  },
  {
    id: 'st', name: 'Supertrend 趨勢跟隨',
    desc: '收盤價往上穿越 Supertrend 線買進，往下穿越賣出。',
    buy: { mode: 'all', conds: [C({ src: 'close' }, 'xup', { src: 'st', p: { n: 10, k: 3 } })] },
    sell: { mode: 'any', conds: [C({ src: 'close' }, 'xdown', { src: 'st', p: { n: 10, k: 3 } })] },
  },
  {
    id: 'breakout', name: '突破 20 日新高',
    desc: '收盤價高於前 20 日最高價買進，低於前 10 日最低價賣出。',
    buy: { mode: 'all', conds: [C({ src: 'close' }, 'gt', { src: 'hh', p: { n: 20 } })] },
    sell: { mode: 'any', conds: [C({ src: 'close' }, 'lt', { src: 'll', p: { n: 10 } })] },
  },
  {
    id: 'fng', name: '恐慌時分批買進',
    desc: '恐慌貪婪指數低於 20 時買進總資產的 20%（最多 5 次），高於 80 時全部賣出。',
    needs: 'fng',
    sizePct: 20, maxEntries: 5,
    buy: { mode: 'all', conds: [C({ src: 'fng' }, 'lt', v(20))] },
    sell: { mode: 'any', conds: [C({ src: 'fng' }, 'gt', v(80))] },
  },
  {
    id: 'sth', name: '站上短期持有者成本（BTC）',
    desc: '收盤價高於短期持有者成本（最近約 5 個月內買進的人的平均成本）就買進，跌破就賣出。只有 BTC 有這個資料。',
    needs: 'sth',
    buy: { mode: 'all', conds: [C({ src: 'close' }, 'gt', { src: 'sth' })] },
    sell: { mode: 'any', conds: [C({ src: 'close' }, 'lt', { src: 'sth' })] },
  },
  {
    id: 'cycle_sth', name: '4 年週期＋短期持有者成本（BTC）',
    desc: '減半後 18 個月起的 11 個月是「週期冬天」，這段時間不持有；其他時間收盤價高於短期持有者成本就買，跌破就賣。只有 BTC 有這個資料。',
    needs: 'sth',
    buy: { mode: 'all', conds: [C({ src: 'close' }, 'gt', { src: 'sth' }), C({ src: 'cycle', p: { s: 18, g: 11 } }, 'lt', v(1))] },
    sell: { mode: 'any', conds: [C({ src: 'close' }, 'lt', { src: 'sth' }), C({ src: 'cycle', p: { s: 18, g: 11 } }, 'gte', v(1))] },
  },
];
