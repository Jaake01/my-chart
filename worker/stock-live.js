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

  // 每分鐘跑一次（Cloudflare 的 Cron Trigger，設定見 README「價格警示推播」）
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

// ================================================================ 價格警示推播（瀏覽器推播 Web Push）
//
// 網頁開著時，價格警示由網頁自己檢查（src/alerts.js）；網頁關掉後改由這裡每分鐘檢查一次，碰到就送瀏覽器推播
// （電腦的系統通知、Android 通知；iPhone 要先把網站「加入主畫面」，從主畫面打開後才能開推播）。
//
// 需要（Cloudflare 後台的 Worker 設定；沒綁 KV 的話這一段整個不啟用，股票即時報價照常）：
//   - KV 命名空間，綁定名稱 ALERTS
//   - Cron Trigger：* * * * *（每分鐘）
//   推播用的 VAPID 金鑰第一次用到時自動產生、存在 KV 的 vapid（不用自己產生）。
//
// 身分：網頁第一次用時隨機產生一把「警示金鑰」，存在使用者設定裡（登入後各裝置同步），請求時放在 X-Alert-Key 標頭。
// Worker 只存金鑰的 SHA-256，當作這個使用者的 id。
//
// KV：
//   u:<id>   { alerts: [{ id, symbol, label, price, dir }], fired: [警示 id…], log: [觸發紀錄], subs: [推播訂閱…] }
//   index    [id…]（每分鐘檢查時不用 KV 的 list，免費方案一天只有 1000 次 list）
//   vapid    { publicKey: base64url, jwk: 私鑰 JWK }
//
// API（網頁呼叫）：
//   GET  /alerts              → { alerts, fired, log, vapid: 推播公鑰, devices: 已開推播的裝置數 }
//   PUT  /alerts              { alerts } → 換掉整份清單（已經觸發過的 id 會被濾掉，不會被舊分頁加回來）
//   POST /alerts/subscribe    { subscription } → 這台裝置開推播
//   POST /alerts/unsubscribe  { endpoint } → 這台裝置關推播
//   POST /alerts/test         { endpoint? } → 送一則測試推播（有 endpoint 就只送那台）

const ALERT_MAX = 100; // 每個人最多幾個警示
const SUB_MAX = 10; // 每個人最多幾台裝置
const FIRED_KEEP = 200;
const LOG_KEEP = 20;
const SITE_URL = 'https://jaake01.github.io/my-chart/'; // 推播點下去打開的網址，也當作 VAPID 的聯絡資訊

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const blank = () => ({ alerts: [], fired: [], log: [], subs: [] });
const readUser = async (env, id) => ({ ...blank(), ...((await env.ALERTS.get(`u:${id}`, 'json')) ?? {}) });
const writeUser = (env, id, u) => env.ALERTS.put(`u:${id}`, JSON.stringify(u));

/** 只收看起來正常的警示，避免奇怪的資料塞進 KV */
function cleanAlert(a) {
  if (!a || typeof a !== 'object') return null;
  const price = Number(a.price);
  if (typeof a.id !== 'string' || a.id.length > 40 || typeof a.symbol !== 'string' || a.symbol.length > 30) return null;
  if (!Number.isFinite(price) || price <= 0 || (a.dir !== 'up' && a.dir !== 'down')) return null;
  return { id: a.id, symbol: a.symbol, label: String(a.label ?? a.symbol).slice(0, 30), price, dir: a.dir, created: Number(a.created) || Date.now() };
}

/** 推播訂閱：只收 https 的 endpoint 和兩把鑰匙 */
function cleanSub(s) {
  const ep = s?.endpoint;
  const p256dh = s?.keys?.p256dh;
  const auth = s?.keys?.auth;
  if (typeof ep !== 'string' || !/^https:\/\//.test(ep) || ep.length > 1000) return null;
  if (typeof p256dh !== 'string' || typeof auth !== 'string' || p256dh.length > 200 || auth.length > 100) return null;
  return { endpoint: ep, keys: { p256dh, auth }, at: Date.now() };
}

async function alertsApi(request, env, path, cors) {
  if (!env.ALERTS) return json({ error: 'alerts not configured' }, 501, cors);
  const key = request.headers.get('X-Alert-Key') ?? '';
  if (!/^[A-Za-z0-9_-]{24,64}$/.test(key)) return json({ error: 'bad key' }, 401, cors);
  const id = await sha256(key);
  const u = await readUser(env, id);
  const body = request.method === 'GET' ? null : await request.json().catch(() => null);
  const addIndex = async () => {
    const index = (await env.ALERTS.get('index', 'json')) ?? [];
    if (!index.includes(id)) { index.push(id); await env.ALERTS.put('index', JSON.stringify(index)); }
  };

  if (request.method === 'GET' && path === '/alerts') {
    const vapid = await getVapid(env);
    return json({ alerts: u.alerts, fired: u.fired.slice(-50), log: u.log, vapid: vapid.publicKey, devices: u.subs.length }, 200, { ...cors, 'Cache-Control': 'no-store' });
  }
  if (request.method === 'PUT' && path === '/alerts') {
    const fired = new Set(u.fired);
    const next = (Array.isArray(body?.alerts) ? body.alerts : []).map(cleanAlert).filter((a) => a && !fired.has(a.id)).slice(0, ALERT_MAX);
    if (JSON.stringify(next) !== JSON.stringify(u.alerts)) { u.alerts = next; await writeUser(env, id, u); }
    await addIndex();
    return json({ ok: true, alerts: u.alerts, fired: u.fired.slice(-50) }, 200, cors);
  }
  if (request.method === 'POST' && path === '/alerts/subscribe') {
    const sub = cleanSub(body?.subscription);
    if (!sub) return json({ error: 'bad subscription' }, 400, cors);
    u.subs = [...u.subs.filter((x) => x.endpoint !== sub.endpoint), sub].slice(-SUB_MAX);
    await writeUser(env, id, u);
    await addIndex();
    return json({ ok: true, devices: u.subs.length }, 200, cors);
  }
  if (request.method === 'POST' && path === '/alerts/unsubscribe') {
    u.subs = u.subs.filter((x) => x.endpoint !== body?.endpoint);
    await writeUser(env, id, u);
    return json({ ok: true, devices: u.subs.length }, 200, cors);
  }
  if (request.method === 'POST' && path === '/alerts/test') {
    const subs = body?.endpoint ? u.subs.filter((x) => x.endpoint === body.endpoint) : u.subs;
    if (!subs.length) return json({ error: 'no devices' }, 400, cors);
    const res = await pushAll(env, id, u, subs, { title: '價格警示', body: '✅ 推播設定成功，價格碰到你設的價位時會通知這台裝置。', tag: 'test' });
    return json({ ok: res.sent > 0, ...res }, res.sent > 0 ? 200 : 502, cors);
  }
  return json({ error: 'not found' }, 404, cors);
}

// ---------------------------------------------------------------- Web Push（RFC 8291 加密＋RFC 8292 VAPID）
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const utf8 = (t) => new TextEncoder().encode(t);

let vapidCache = null;
/** VAPID 金鑰：第一次用到時產生，存在 KV（之後每次都用同一組，不然已經開推播的裝置會收不到） */
async function getVapid(env) {
  if (vapidCache) return vapidCache;
  let v = await env.ALERTS.get('vapid', 'json');
  if (!v) {
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    v = { publicKey: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)), jwk: await crypto.subtle.exportKey('jwk', kp.privateKey) };
    await env.ALERTS.put('vapid', JSON.stringify(v));
  }
  vapidCache = { ...v, key: await crypto.subtle.importKey('jwk', v.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']) };
  return vapidCache;
}

async function vapidAuth(env, endpoint) {
  const v = await getVapid(env);
  const head = b64u(utf8(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(utf8(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SITE_URL })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, v.key, utf8(`${head}.${claims}`));
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${v.publicKey}`;
}

async function hkdf(salt, ikm, info, bytes) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, bytes * 8));
}

/** 把通知內容加密成 aes128gcm（只有那台瀏覽器解得開） */
export async function encryptPush(sub, payload) {
  const uaPublic = unb64u(sub.keys.p256dh);
  const authSecret = unb64u(sub.keys.auth);
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const ikm = await hkdf(authSecret, shared, concat(utf8('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, utf8('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, utf8('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(utf8(payload), new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 0x10, 0]); // 記錄大小 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, ct);
}

/** 送一則推播；回傳 HTTP 狀態（404／410＝這個訂閱已經失效） */
async function sendPush(env, sub, msg) {
  const body = await encryptPush(sub, JSON.stringify(msg));
  const r = await fetch(sub.endpoint, {
    method: 'POST',
    headers: { Authorization: await vapidAuth(env, sub.endpoint), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '3600', Urgency: 'high' },
    body,
  });
  return r.status;
}

/** 送給這個使用者的每一台裝置；失效的訂閱順便刪掉（會寫回 u，呼叫端負責存檔或這裡存） */
async function pushAll(env, id, u, subs, msg) {
  let sent = 0;
  const dead = new Set();
  for (const s of subs) {
    try {
      const st = await sendPush(env, s, { url: SITE_URL, ...msg });
      if (st >= 200 && st < 300) sent++;
      else if (st === 404 || st === 410) dead.add(s.endpoint);
    } catch {}
  }
  if (dead.size) { u.subs = u.subs.filter((x) => !dead.has(x.endpoint)); await writeUser(env, id, u); }
  return { sent, removed: dead.size };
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
    for (const a of hit) {
      await pushAll(env, id, u, u.subs, {
        title: `${a.label} ${a.dir === 'up' ? '漲破' : '跌破'} ${fmtNum(a.price)}`,
        body: `現價 ${fmtNum(prices[a.symbol])}`,
        tag: a.id,
        symbol: a.symbol,
      });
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
