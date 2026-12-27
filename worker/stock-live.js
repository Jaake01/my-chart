// my-chart 股票即時報價 Cloudflare Worker
//
// 用途：瀏覽器不能直接讀 Yahoo Finance（沒開 CORS），由這個 Worker 代抓再回傳。
// 只回傳最近 5 根日 K，歷史資料還是用 GitHub Pages 上的 data/*.json（混合模式）。
//
// 請求：GET https://<你的 worker>.workers.dev/?symbols=2330.TW,AAPL,^TWII
// 回應：{ "2330.TW": { "bars": [{ t, o, h, l, c, v }], "time": 最新成交時間(ms), "ext": {...} }, ... }
//   ext（只有美股、正規時段以外才有）：{ price, time: 成交時間(ms), session: 'pre' | 'post' | 'overnight' }
//     美股 2026/12/6 起 23 小時交易：盤前 04:00–09:30、盤後 16:00–20:00、夜盤 21:00–隔天 04:00（美東時間）。
//     來源先用 Nasdaq 網站的報價 API（有成交時間），抓不到再用 Yahoo 的 fulldayPrice（時間用抓取當下）。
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

// 免費方案一次呼叫最多 50 個子請求，每檔最多用 6 個（快取讀、Yahoo×2、Nasdaq×2、快取寫），所以上限 8 檔
const MAX_SYMBOLS = 8;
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
      ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, X-Alert-Key', Vary: 'Origin' }
      : {};

    if (request.method === 'OPTIONS') return new Response(null, { status: allowed ? 204 : 403, headers: cors });
    // 價格警示（網頁關掉也通知）：見檔案最後面
    const path = new URL(request.url).pathname;
    if (path === '/telegram') return telegramWebhook(request, env);
    if (path.startsWith('/alerts')) {
      if (origin && !allowed) return json({ error: 'origin not allowed' }, 403, cors);
      return alertsApi(request, env, path, cors);
    }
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

  // 每分鐘跑一次（Cloudflare 的 Cron Trigger，設定見 README「價格警示推播到 Telegram」）
  async scheduled(event, env, ctx) {
    ctx.waitUntil(checkAlerts(env));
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
      const data = parse(res);
      if (US_RE.test(symbol)) {
        const ext = await fetchExt(symbol, res.meta ?? {}).catch(() => null);
        if (ext?.close) {
          // Nasdaq 官方的正規收盤價（Yahoo 的 regularMarketPrice 有時差幾分錢）
          const last = data.bars.at(-1);
          const off = (res.meta?.gmtoffset ?? 0) * 1000;
          if (last && Math.floor((ext.close.time + off) / DAY) * DAY === last.t) {
            last.c = ext.close.price;
            last.h = Math.max(last.h, last.c);
            last.l = Math.min(last.l, last.c);
          }
        }
        if (ext?.price) data.ext = { price: ext.price, time: ext.time, session: ext.session, src: ext.src };
      }
      return data;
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
    let o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
    const t = dayOf(ts[i]);
    // Yahoo 偶爾把當天日 K 的收盤價給空的（2026/12/7 美股改 23 小時交易那天就是）：用 regularMarketPrice 補
    const px = meta.regularMarketPrice;
    if (!Number.isFinite(c) && Number.isFinite(o) && Number.isFinite(px) && meta.regularMarketTime && dayOf(meta.regularMarketTime) === t) {
      c = px;
      h = Math.max(Number.isFinite(h) ? h : o, o, px, meta.regularMarketDayHigh ?? -Infinity);
      l = Math.min(Number.isFinite(l) ? l : o, o, px, meta.regularMarketDayLow ?? Infinity);
    }
    if ([o, h, l, c].some((v) => v == null || !Number.isFinite(v))) continue;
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

// ---------------------------------------------------------------- 美股延長時段（盤前／盤後／夜盤）
const US_RE = /^[A-Z]{1,5}$/; // 美股、美國 ETF（沒有 ^ = . 的代號）
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

/** 美東時間現在是哪一段：'regular' | 'pre' | 'post' | 'overnight' | 'closed'（週末） */
function sessionNow(gmtoffset, now = Date.now()) {
  const et = new Date(now + gmtoffset * 1000); // 用 UTC 的 getter 讀，就是美東的牆上時間
  const dow = et.getUTCDay();
  const m = et.getUTCHours() * 60 + et.getUTCMinutes();
  // 夜盤從週日晚上 21:00 開始，到週五 20:00 收（週五沒有夜盤）
  if (dow === 6 || (dow === 0 && m < 21 * 60) || (dow === 5 && m >= 20 * 60)) return 'closed';
  if (m >= 4 * 60 && m < 9 * 60 + 30) return 'pre';
  if (m >= 9 * 60 + 30 && m < 16 * 60) return 'regular';
  if (m >= 16 * 60 && m < 20 * 60) return 'post';
  return 'overnight'; // 20:00–21:00 是休息時間，沿用最後一筆
}

/** 'Dec 7, 2026 9:09 PM ET' → 毫秒（美東時間，用 Yahoo 給的 gmtoffset 換算） */
function parseEt(text, gmtoffset) {
  const m = /([A-Z][a-z]{2}) (\d{1,2}), (\d{4}) (\d{1,2}):(\d{2}) (AM|PM)/.exec(text ?? '');
  if (!m || !(m[1] in MONTHS)) return null;
  let hh = Number(m[4]) % 12;
  if (m[6] === 'PM') hh += 12;
  return Date.UTC(Number(m[3]), MONTHS[m[1]], Number(m[2]), hh, Number(m[5])) - gmtoffset * 1000;
}

async function fetchExt(symbol, meta) {
  const off = meta.gmtoffset ?? -18000;
  const session = sessionNow(off);
  if (session === 'regular') return null;
  for (const cls of ['stocks', 'etf']) {
    try {
      const r = await fetch(`https://api.nasdaq.com/api/quote/${symbol}/info?assetclass=${cls}`, {
        headers: { 'User-Agent': UA, Accept: 'application/json' },
      });
      if (!r.ok) continue;
      const d = (await r.json())?.data;
      const num = (x) => Number(String(x ?? '').replace(/[$,]/g, ''));
      const quote = (q) => {
        const price = num(q?.lastSalePrice);
        const time = parseEt(q?.lastTradeTimestamp, off);
        return Number.isFinite(price) && price > 0 && time ? { price: round(price), time } : null;
      };
      const p = d?.primaryData;
      // secondaryData＝「Closed at …」的正規收盤；primaryData 不是 Closed 時才是延長時段的成交
      const close = /closed/i.test(d?.secondaryData?.lastTradeTimestamp ?? '') ? quote(d.secondaryData) : null;
      const now = /closed/i.test(p?.lastTradeTimestamp ?? '') ? null : quote(p);
      if (now || close) {
        return { ...(now ?? {}), close, session: session === 'closed' ? 'post' : session, src: 'nasdaq' };
      }
    } catch {
      /* 換下一個 assetclass，或改用 Yahoo */
    }
  }
  const fd = meta.fulldayPrice;
  if (Number.isFinite(fd) && fd !== meta.regularMarketPrice) {
    return { price: round(fd), time: Date.now(), session: session === 'closed' ? 'post' : session, src: 'yahoo' };
  }
  return null;
}

// ================================================================ 價格警示推播（Telegram）
//
// 網頁開著時，價格警示由網頁自己檢查（src/alerts.js）；網頁關掉後改由這裡每分鐘檢查一次，碰到就傳 Telegram 訊息。
//
// 需要（都在 Cloudflare 的 Worker 設定裡加，沒設定的話這一段整個不啟用，股票即時報價照常）：
//   - KV 命名空間，綁定名稱 ALERTS
//   - 祕密變數 TELEGRAM_BOT_TOKEN（BotFather 給的權杖）、TELEGRAM_WEBHOOK_SECRET（自己亂打一串英數字）
//   - 一般變數 TELEGRAM_BOT_USERNAME（機器人的帳號，不含 @）
//   - Cron Trigger：* * * * *（每分鐘）
//
// 身分：網頁第一次用時隨機產生一把「警示金鑰」，存在使用者設定裡（登入後各裝置同步），請求時放在 X-Alert-Key 標頭。
// Worker 只存金鑰的 SHA-256，當作這個使用者的 id。
//
// KV：
//   u:<id>     { alerts: [{ id, symbol, label, price, dir }], fired: [警示 id…], log: [觸發紀錄], chat: Telegram chat id }
//   index      [id…]（每分鐘檢查時不用 KV 的 list，免費方案一天只有 1000 次 list）
//   link:<碼>  id（連結 Telegram 用的一次性代碼，10 分鐘過期）
//
// API（網頁呼叫）：
//   GET  /alerts        → { alerts, fired, log, telegram: 是否已連結, bot: 機器人帳號 }
//   PUT  /alerts        { alerts } → 換掉整份清單（已經觸發過的 id 會被濾掉，不會被舊分頁加回來）
//   POST /alerts/link   → { url }：打開這個網址、在 Telegram 按「開始」就連結完成
//   POST /alerts/test   → 傳一則測試訊息
//   POST /alerts/unlink → 取消連結

const ALERT_MAX = 100; // 每個人最多幾個警示
const FIRED_KEEP = 200;
const LOG_KEEP = 20;

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const blank = () => ({ alerts: [], fired: [], log: [], chat: null });
const readUser = async (env, id) => (await env.ALERTS.get(`u:${id}`, 'json')) ?? blank();
const writeUser = (env, id, u) => env.ALERTS.put(`u:${id}`, JSON.stringify(u));

/** 只收看起來正常的警示，避免奇怪的資料塞進 KV */
function cleanAlert(a) {
  if (!a || typeof a !== 'object') return null;
  const price = Number(a.price);
  if (typeof a.id !== 'string' || a.id.length > 40 || typeof a.symbol !== 'string' || a.symbol.length > 30) return null;
  if (!Number.isFinite(price) || price <= 0 || (a.dir !== 'up' && a.dir !== 'down')) return null;
  return { id: a.id, symbol: a.symbol, label: String(a.label ?? a.symbol).slice(0, 30), price, dir: a.dir, created: Number(a.created) || Date.now() };
}

async function alertsApi(request, env, path, cors) {
  if (!env.ALERTS) return json({ error: 'alerts not configured' }, 501, cors);
  const key = request.headers.get('X-Alert-Key') ?? '';
  if (!/^[A-Za-z0-9_-]{24,64}$/.test(key)) return json({ error: 'bad key' }, 401, cors);
  const id = await sha256(key);
  const u = await readUser(env, id);

  if (request.method === 'GET' && path === '/alerts') {
    return json({ alerts: u.alerts, fired: u.fired.slice(-50), log: u.log, telegram: !!u.chat, bot: env.TELEGRAM_BOT_USERNAME ?? null }, 200, { ...cors, 'Cache-Control': 'no-store' });
  }
  if (request.method === 'PUT' && path === '/alerts') {
    let body;
    try { body = await request.json(); } catch { return json({ error: 'bad json' }, 400, cors); }
    const fired = new Set(u.fired);
    const next = (Array.isArray(body?.alerts) ? body.alerts : []).map(cleanAlert).filter((a) => a && !fired.has(a.id)).slice(0, ALERT_MAX);
    if (JSON.stringify(next) !== JSON.stringify(u.alerts)) {
      u.alerts = next;
      await writeUser(env, id, u);
    }
    const index = (await env.ALERTS.get('index', 'json')) ?? [];
    if (!index.includes(id)) { index.push(id); await env.ALERTS.put('index', JSON.stringify(index)); }
    return json({ ok: true, alerts: u.alerts, fired: u.fired.slice(-50) }, 200, cors);
  }
  if (request.method === 'POST' && path === '/alerts/link') {
    if (!env.TELEGRAM_BOT_USERNAME) return json({ error: 'telegram not configured' }, 501, cors);
    const code = crypto.randomUUID().replace(/-/g, '');
    await env.ALERTS.put(`link:${code}`, id, { expirationTtl: 600 });
    return json({ url: `https://t.me/${env.TELEGRAM_BOT_USERNAME}?start=${code}` }, 200, cors);
  }
  if (request.method === 'POST' && path === '/alerts/test') {
    if (!u.chat) return json({ error: 'not linked' }, 400, cors);
    const ok = await tgSend(env, u.chat, '✅ my-chart 價格警示：連結成功，價格碰到你設的價位時會傳到這裡。');
    return json({ ok }, ok ? 200 : 502, cors);
  }
  if (request.method === 'POST' && path === '/alerts/unlink') {
    u.chat = null;
    await writeUser(env, id, u);
    return json({ ok: true }, 200, cors);
  }
  return json({ error: 'not found' }, 404, cors);
}

async function tgSend(env, chat, text) {
  if (!env.TELEGRAM_BOT_TOKEN) return false;
  try {
    const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
    });
    return r.ok;
  } catch { return false; }
}

/** Telegram 傳來的訊息（setWebhook 指到 /telegram）。只處理「/start 連結碼」 */
async function telegramWebhook(request, env) {
  if (!env.ALERTS || !env.TELEGRAM_WEBHOOK_SECRET || request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.TELEGRAM_WEBHOOK_SECRET) {
    return new Response('forbidden', { status: 403 });
  }
  let upd;
  try { upd = await request.json(); } catch { return new Response('ok'); }
  const msg = upd?.message;
  const chat = msg?.chat?.id;
  const m = /^\/start(?:\s+([a-f0-9]{32}))?/.exec(msg?.text ?? '');
  if (!chat || !m) return new Response('ok');
  const id = m[1] ? await env.ALERTS.get(`link:${m[1]}`) : null;
  if (!id) {
    await tgSend(env, chat, '請到 my-chart 網頁的價格警示（鈴鐺）按「連結 Telegram」，再從那裡打開這個機器人。');
    return new Response('ok');
  }
  const u = await readUser(env, id);
  u.chat = chat;
  await writeUser(env, id, u);
  await env.ALERTS.delete(`link:${m[1]}`);
  await tgSend(env, chat, '✅ 已連結 my-chart。網頁關掉時，價格警示也會傳到這裡。');
  return new Response('ok');
}

// ---------------------------------------------------------------- 每分鐘檢查
async function checkAlerts(env) {
  if (!env.ALERTS) return;
  const index = (await env.ALERTS.get('index', 'json')) ?? [];
  const users = (await Promise.all(index.map(async (id) => [id, await readUser(env, id)]))).filter(([, u]) => u.alerts.length);
  if (!users.length) return;
  const symbols = [...new Set(users.flatMap(([, u]) => u.alerts.map((a) => a.symbol)))];
  const prices = await fetchPrices(symbols);
  for (const [id, u] of users) {
    const hit = u.alerts.filter((a) => {
      const p = prices[a.symbol];
      return Number.isFinite(p) && (a.dir === 'up' ? p >= a.price : p <= a.price);
    });
    if (!hit.length) continue;
    const ids = new Set(hit.map((a) => a.id));
    u.alerts = u.alerts.filter((a) => !ids.has(a.id));
    u.fired = [...u.fired, ...ids].slice(-FIRED_KEEP);
    const now = Date.now();
    u.log = [...hit.map((a) => ({ ...a, firedAt: now, firedPrice: prices[a.symbol] })), ...u.log].slice(0, LOG_KEEP);
    await writeUser(env, id, u);
    if (u.chat) {
      for (const a of hit) {
        await tgSend(env, u.chat, `🔔 ${a.label} ${a.dir === 'up' ? '漲破' : '跌破'} ${fmtNum(a.price)}（現價 ${fmtNum(prices[a.symbol])}）`);
      }
    }
  }
}

const fmtNum = (v) => v.toLocaleString('en-US', { maximumFractionDigits: v >= 100 ? 2 : 4 });

/** 代號（symbols.json 的寫法）→ 最新價。加密貨幣一次問幣安；其他每檔問一次 Yahoo（免費方案一次最多 50 個子請求） */
async function fetchPrices(symbols) {
  const out = {};
  const coins = symbols.filter((s) => s.startsWith('BINANCE:'));
  const others = symbols.filter((s) => !s.startsWith('BINANCE:') && SYMBOL_RE.test(s)).slice(0, 40);
  if (coins.length) {
    try {
      const pairs = coins.map((s) => s.slice(8));
      const r = await fetch(`https://data-api.binance.vision/api/v3/ticker/price?symbols=${encodeURIComponent(JSON.stringify(pairs))}`);
      if (r.ok) for (const t of await r.json()) out[`BINANCE:${t.symbol}`] = Number(t.price);
    } catch {}
  }
  await Promise.all(others.map(async (s) => {
    for (const host of YAHOO_HOSTS) {
      try {
        const r = await fetch(`${host}/v8/finance/chart/${encodeURIComponent(s)}?interval=1d&range=1d`, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
        if (!r.ok) continue;
        const px = (await r.json())?.chart?.result?.[0]?.meta?.regularMarketPrice;
        if (Number.isFinite(px)) { out[s] = px; return; }
      } catch {}
    }
  }));
  return out;
}
