// my-chart 股票即時報價 Cloudflare Worker
//
// 用途：瀏覽器不能直接讀 Yahoo Finance（沒開 CORS），由這個 Worker 代抓再回傳。
// 只回傳最近 5 根日 K，歷史資料還是用 GitHub Pages 上的 data/*.json（混合模式）。
//
// 請求：GET https://<你的 worker>.workers.dev/?symbols=2330.TW,AAPL,^TWII
// 回應：{ "2330.TW": { "bars": [{ t, o, h, l, c, v }], "time": 最新成交時間(ms) }, ... }
//   t = 交易日當天 UTC 00:00 的毫秒數（跟 data/*.json 一樣），v = 股數（台股前端再 ÷1000 變張）
//   抓失敗的代號回傳 { "error": "..." }
//
// 部署方式見 README「股票即時（Cloudflare Worker）」。

// 允許哪些網頁呼叫（CORS）。GitHub Pages 網址＋本機開發。
const ALLOWED_ORIGINS = [
  /^https:\/\/jaake01\.github\.io$/i,
  /^http:\/\/localhost(:\d+)?$/,
  /^http:\/\/127\.0\.0\.1(:\d+)?$/,
  /^http:\/\/192\.168\.\d+\.\d+(:\d+)?$/, // 手機在區網測試
];

// 免費方案一次呼叫最多 50 個子請求，每檔最多用 4 個（快取讀、Yahoo×2、快取寫），所以上限 10 檔
const MAX_SYMBOLS = 10;
const CACHE_SECONDS = 10; // 同一檔 10 秒內只抓一次 Yahoo
const SYMBOL_RE = /^[A-Za-z0-9^=.\-]{1,20}$/;
const YAHOO_HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const DAY = 86_400_000;

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') ?? '';
    const allowed = ALLOWED_ORIGINS.some((re) => re.test(origin));
    const cors = allowed
      ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, OPTIONS', Vary: 'Origin' }
      : {};

    if (request.method === 'OPTIONS') return new Response(null, { status: allowed ? 204 : 403, headers: cors });
    if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405, cors);
    if (origin && !allowed) return json({ error: 'origin not allowed' }, 403, cors);

    const url = new URL(request.url);
    const symbols = [...new Set((url.searchParams.get('symbols') ?? '').split(',').map((s) => s.trim()).filter(Boolean))];
    if (symbols.length === 0) return json({ ok: true, usage: '/?symbols=2330.TW,AAPL' }, 200, cors);
    if (symbols.length > MAX_SYMBOLS) return json({ error: `too many symbols (max ${MAX_SYMBOLS})` }, 400, cors);
    const bad = symbols.find((s) => !SYMBOL_RE.test(s));
    if (bad) return json({ error: `bad symbol: ${bad}` }, 400, cors);

    const out = {};
    await Promise.all(
      symbols.map(async (s) => {
        try {
          out[s] = await getSymbol(s, ctx);
        } catch (e) {
          out[s] = { error: String(e?.message ?? e) };
        }
      }),
    );
    return json(out, 200, { ...cors, 'Cache-Control': 'no-store' });
  },
};

function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });
}

/** 先查 Cloudflare 快取，沒有才去抓 Yahoo */
async function getSymbol(symbol, ctx) {
  const cache = caches.default;
  const key = new Request(`https://cache.my-chart.internal/yahoo/${encodeURIComponent(symbol)}`);
  const hit = await cache.match(key);
  if (hit) return hit.json();
  const data = await fetchYahoo(symbol);
  ctx.waitUntil(
    cache.put(key, new Response(JSON.stringify(data), { headers: { 'Cache-Control': `max-age=${CACHE_SECONDS}` } })),
  );
  return data;
}

async function fetchYahoo(symbol) {
  const path = `/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=5d`;
  let lastErr;
  for (const host of YAHOO_HOSTS) {
    try {
      const r = await fetch(host + path, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
      if (!r.ok) throw new Error(`Yahoo HTTP ${r.status}`);
      const doc = await r.json();
      const res = doc?.chart?.result?.[0];
      if (!res) throw new Error(doc?.chart?.error?.description ?? 'Yahoo: no data');
      return parse(res);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

/** Yahoo 的日 K 時間是交易所當地的開盤時刻；換成「當地日期的 UTC 00:00」，跟 data/*.json 對齊 */
function parse(res) {
  const meta = res.meta ?? {};
  const off = (meta.gmtoffset ?? 0) * 1000;
  const dayOf = (sec) => Math.floor((sec * 1000 + off) / DAY) * DAY;
  const q = res.indicators?.quote?.[0] ?? {};
  const ts = res.timestamp ?? [];
  const bars = [];
  for (let i = 0; i < ts.length; i++) {
    const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
    if ([o, h, l, c].some((v) => v == null || !Number.isFinite(v))) continue;
    const t = dayOf(ts[i]);
    const bar = { t, o: round(o), h: round(h), l: round(l), c: round(c), v: q.volume?.[i] ?? 0 };
    if (bars.length && bars.at(-1).t === t) bars[bars.length - 1] = bar;
    else bars.push(bar);
  }
  // 日 K 偶爾比即時價慢一拍：用 regularMarketPrice 修正今天那根
  const px = meta.regularMarketPrice;
  const pt = meta.regularMarketTime;
  const last = bars.at(-1);
  if (last && Number.isFinite(px) && pt && dayOf(pt) === last.t) {
    last.c = round(px);
    if (px > last.h) last.h = round(px);
    if (px < last.l) last.l = round(px);
  }
  return { bars, time: pt ? pt * 1000 : null };
}

const round = (v) => Math.round(v * 10000) / 10000;
