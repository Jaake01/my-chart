import { UP, DOWN } from './colors.js';
import { VelaWorkspace } from '@luxalgo/vela/workspace';
import { registerLocale, registerWidgetAction, registerWidgetAttachment, registerIcon } from '@luxalgo/vela/plugin';
import zhHant from '@luxalgo/vela/locales/zh-Hant';
import zhHantFix from './localeFix.js';
import { lastValues, COST_TYPE, VWAP_COST_TYPE } from './indicators.js';
import { LIQMAP_TYPE, setupLiqmapBar } from './liqmap.js';
import { MARGIN_TYPE, marginApplies } from './margin.js';
import { FNG_TYPE, fngApplies } from './fng.js';
import { ETF_TYPE, etfApplies } from './etf.js';
import { viewport as vp } from './candles.js';
import { setupInteraction } from './interact.js';
import { installSelectionMarks, wrapIndicators } from './selection.js';
import symbolList from '../symbols.json';
import { LocalJsonProvider, aggregate } from './localProvider.js';
import { startLiveSummary } from './binanceLive.js';
import { watchStock } from './stockLive.js';
import { registerWatchlist, refreshWatchlist, WATCHLIST_PANEL, migrateWatchlists, allSymbolsIn, isSection } from './watchlist.js';
import * as store from './store.js';
import { REF_LIST } from './presetLists.js';
import * as prefs from './prefs.js';
import { registerFrvpBox } from './frvpBox.js';
import { registerExtCandle, setExtQuote } from './extCandle.js';
import { setupFavbar } from './favbar.js';
import { setupIndbar } from './indbar.js';
import { setupLoginWarn } from './loginWarn.js';
import { openPopover, row, sep, confirmDialog } from './popover.js';
import * as alerts from './alerts.js';
import { setupReplay } from './replay.js';
import { setupBacktest } from './backtest/panel.js';
import { setupTitle } from './title.js';

registerLocale(zhHant);
registerLocale(zhHantFix); // Vela 翻譯缺的字（localeFix.js）
// 圖例「BTCUSDT · LOCAL · 1D」的 LOCAL 是資料來源的內部名稱，不顯示（vite.config.js 的 vela-hide-venue）
globalThis.__mcVenue = (p) => (String(p ?? '').toLowerCase() === 'local' ? '' : p);
// 選取標記（指標線上、K 線上的藍色小圓圈）：要在建立 workspace 之前裝好
installSelectionMarks(() => (typeof ws === 'undefined' ? null : ws.chart));

// ---------------------------------------------------------------- 代號
// 代號清單跟 Python 抓資料腳本共用 symbols.json
const MARKET = {
  crypto: { type: 'crypto', timezone: 'Etc/UTC', session: '24x7' },
  tw: { type: 'stock', timezone: 'Asia/Taipei', volumeDivisor: 1000 }, // 台股成交量顯示成「張」
  us: { type: 'stock', timezone: 'America/New_York' },
  index: { type: 'index', timezone: 'America/New_York' },
  twindex: { type: 'index', timezone: 'Asia/Taipei' }, // 台股指數：不換算成「張」
  fx: { type: 'forex', timezone: 'Etc/UTC' }, // 匯率、美元指數（Yahoo 沒有成交量）
  macro: { type: 'index', timezone: 'America/New_York' }, // 殖利率、VIX、期貨
};
const SYMBOLS = symbolList.map((s) => ({
  // 圖表上顯示的就是 ticker，所以指數、匯率、利率、期貨用中文名（symbols.json 的 label）；
  // 資料檔、Yahoo、Worker 仍用 symbol
  ticker: s.label ?? s.symbol.split(':').pop(),
  symbol: s.symbol,
  name: s.name_zh,
  market: s.market,
  source: s.source,
  badge: s.badge, // 沒有 logo 時圖示徽章上的字（見 symbolIcon.js）
  color: s.color,
  ...(MARKET[s.market] ?? MARKET.us),
}));
// 舊代號（TWD=X、^GSPC）也查得到，舊存檔裡的圖表代號才對得上
const byTicker = new Map(SYMBOLS.flatMap((s) => [[s.symbol.split(':').pop(), s], [s.ticker, s]]));
const tickerOf = (sym) => String(sym ?? '').split(':').pop();
/** 任何寫法（新 ticker、舊代號、LOCAL:xxx）→ 目前的 ticker；不認得就原樣 */
const canonTicker = (sym) => byTicker.get(tickerOf(sym))?.ticker ?? tickerOf(sym);
const symbolOf = (vsym) => byTicker.get(tickerOf(vsym))?.symbol ?? null;

// ---------------------------------------------------------------- 使用者設定
// { watchlists: { active, lists: [{ id, name, items }] }, workspace: <ws.getState() 去掉畫線>, known: string[] }
// （舊版只有一個清單 watchlist: string[]，讀進來時轉成 watchlists；存檔時也照樣寫一份 watchlist 給舊版網頁）
// known：這個使用者「看過」的 symbols.json 代號。之後 symbols.json 新增的代號會自動加到第一個清單最後面，
// 使用者自己刪掉的代號（還在 known 裡）不會被加回來。
const ALL_SYMBOLS = SYMBOLS.map((s) => s.symbol);
const LEGACY_KNOWN = ['BINANCE:BTCUSDT', '2330.TW']; // 還沒有 known 欄位時的 symbols.json 內容

/** 把任何版本的設定整理成目前的格式，並把 symbols.json 新增的代號加進第一個清單 */
// 參考清單（presetLists.js）裡的代號不加進第一個清單，而是放進「參考清單」對應的區段；
// 使用者還沒有這個清單時（第一次看到這些代號）自動建立，之後刪掉清單或代號也不會再加回來。
const REF_SYMBOLS = new Set(REF_LIST.groups.flatMap((g) => g.symbols));

function addToRefList(watchlists, syms) {
  const want = new Set(syms);
  let list = watchlists.lists.find((l) => l.id === REF_LIST.id);
  if (!list) {
    list = { id: REF_LIST.id, name: REF_LIST.name, items: [] };
    watchlists.lists.push(list);
  }
  REF_LIST.groups.forEach((g, i) => {
    const todo = g.symbols.filter((x) => want.has(x));
    if (!todo.length) return;
    const at = list.items.findIndex((x) => isSection(x) && x.section === g.section);
    if (at < 0) { list.items.push({ section: g.section, id: `ref-${i}` }, ...todo); return; }
    let end = at + 1; // 插在這個區段的最後面（下一個區段之前）
    while (end < list.items.length && !isSection(list.items[end])) end++;
    list.items.splice(end, 0, ...todo);
  });
}

function normalizeSettings(s) {
  const fresh = !s?.watchlists && !s?.watchlist; // 全新使用者：第一個清單不放參考清單的代號
  const watchlists = structuredClone(migrateWatchlists(s?.watchlists, s?.watchlist ?? ALL_SYMBOLS.filter((x) => !(fresh && REF_SYMBOLS.has(x)))));
  const known = new Set(s?.known ?? LEGACY_KNOWN);
  const inLists = new Set(allSymbolsIn(watchlists));
  const added = ALL_SYMBOLS.filter((x) => !known.has(x) && !inLists.has(x));
  watchlists.lists[0].items.push(...added.filter((x) => !REF_SYMBOLS.has(x)));
  const refAdded = added.filter((x) => REF_SYMBOLS.has(x));
  if (refAdded.length) addToRefList(watchlists, refAdded);
  return { next: { watchlists, workspace: s?.workspace ?? null, known: ALL_SYMBOLS, favTools: Array.isArray(s?.favTools) ? s.favTools : null, prefs: s?.prefs ?? null }, added: added.length > 0 };
}

let settings;
let applying = 0; // 套用設定中，不要回頭存檔

function persistSettings() {
  if (applying) return;
  const legacy = settings.watchlists.lists[0].items.filter((x) => !isSection(x));
  store.saveSettings({ watchlists: settings.watchlists, watchlist: legacy, workspace: settings.workspace, known: settings.known, favTools: settings.favTools, prefs: prefs.all() });
}

{
  const { next, added } = normalizeSettings(store.loadSettingsLocal());
  settings = next;
  // 縮放、價格範圍、副圖高度、工具列位置也跟設定一起存（舊版只存在這台瀏覽器，第一次讀進來）。
  // 搬家本身不存檔：存檔會更新時間戳記，可能讓這台舊的版面蓋掉雲端較新的設定；下次真的改東西時才一起存。
  prefs.init(settings.prefs);
  prefs.bindSave(persistSettings);
  if (added || !store.loadSettingsLocal()?.watchlists) persistSettings();
}

function stripState(state) {
  if (!state) return state;
  // mcLook：已經套過一次預設外觀，之後使用者自己改的背景、格線顏色就照存檔的
  // mcBase：已經套過一次「預設只有 K 線＋成交量」，之後使用者自己加的 RSI、MACD、改的圖表類型就照存檔的
  return { ...state, mcLook: 1, mcBase: 1, charts: (state.charts ?? []).map(({ drawings, ...c }) => c) };
}

// ---------------------------------------------------------------- 即時報價
// 加密貨幣：Binance WebSocket；股票：Cloudflare Worker（src/live-config.js 有設網址才會開）
const live = {};
const liveListeners = new Set();
const publishLive = (sym, v) => {
  live[sym] = v;
  alerts.onPrice(sym, v.c); // 價格警示（alerts.js）
  for (const f of liveListeners) f(sym, v);
};
// 最後收盤（還沒收到即時價時，價格警示、分頁標題用）
let summary = {};
fetch('./data/_summary.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : {})).then((s) => { summary = s; }).catch(() => {});
const lastQuote = (sym) => live[sym] ?? summary[sym] ?? null;
startLiveSummary(SYMBOLS.filter((s) => s.source === 'binance').map((s) => s.symbol), publishLive);
for (const s of SYMBOLS.filter((x) => x.source === 'yahoo')) {
  watchStock(s.symbol, ({ bars, ext }) => {
    const cur = bars.at(-1);
    // 美股盤前／盤後／夜盤：清單照樣顯示正規收盤和收盤漲跌；延長時段的價格和漲跌只畫在圖上（暫時 K 棒＋現價線標籤，extCandle.js）
    setExtQuote(s.symbol, ext, cur);
    publishLive(s.symbol, { t: cur.t, c: cur.c, prev: bars.length > 1 ? bars.at(-2).c : null });
  });
}

// ---------------------------------------------------------------- 外掛：自選清單
registerWatchlist({
  symbols: SYMBOLS,
  getState: () => settings.watchlists,
  setState: (st) => { settings.watchlists = st; persistSettings(); },
  loadSummary: () => fetch('./data/_summary.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : {})).then((s) => ({ ...s, ...live })),
  onLive: (f) => { liveListeners.add(f); return () => liveListeners.delete(f); },
});

// ---------------------------------------------------------------- 外掛：上方工具列按鈕
const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
registerIcon('mc-log', svg('<path d="M4 20V4M4 20h16"/><path d="M6 17c4-1 6-4 8-9 1-2 2-3 5-4"/>'));
registerIcon('mc-magnet', svg('<path d="M6 4v8a6 6 0 0 0 12 0V4"/><path d="M6 8h4M14 8h4"/><path d="M10 4v8a2 2 0 0 0 4 0V4"/>'));
registerIcon('mc-cost', svg('<path d="M3 20h18"/><path d="M4 16c3-1 5-6 8-6s5 3 8 2"/><path d="M4 12c3-2 5-7 8-7s5 4 8 3" stroke-dasharray="2 2"/>'));
registerIcon('mc-vwapcost', svg('<path d="M3 20h18"/><path d="M4 7c4 0 6 3 9 3s5-2 7-2"/><path d="M4 12c4 0 6 2 9 2s5-1 7-1"/><path d="M4 17c4 0 6-1 9-1s5 0 7 0"/>'));
registerIcon('mc-fng', svg('<path d="M3.5 17a8.5 8.5 0 0 1 17 0"/><path d="M12 17l4-5"/><circle cx="12" cy="17" r="1.2" fill="currentColor"/><path d="M5.5 11.5l1.2.8M12 8.5V10M18.5 11.5l-1.2.8"/>'));
registerIcon('mc-etf', svg('<path d="M4 20h16"/><path d="M7 12v-5M12 12V4M17 12v-3" stroke-width="2.4"/><path d="M7 14v3M17 14v4" opacity=".55" stroke-width="2.4"/>'));
registerIcon('mc-liqmap', svg('<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M3 9h6v3H3zM9 13h7v3H9zM14 6h7v3h-7z" fill="currentColor" stroke="none" opacity=".7"/>'));
registerIcon('mc-eye', svg('<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.5"/><path d="M4 20 20 4"/>'));
registerIcon('mc-gear', svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'));
registerIcon('mc-trash', svg('<path d="M4 7h16M10 11v6M14 11v6"/><path d="M6 7l1 13h10l1-13M9 7V4h6v3"/>'));
registerIcon('mc-bell', svg('<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>'));
registerIcon('mc-replay', svg('<path d="M4 12a8 8 0 1 0 2.3-5.6"/><path d="M4 4v4h4"/><path d="M10.5 9v6l4.5-3z" fill="currentColor"/>'));
registerIcon('mc-user', svg('<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>'));
registerIcon('mc-ma', svg('<path d="M3 17c3-1 4-6 7-7s5 3 8 0 2-4 3-5"/><path d="M3 20c3-1 5-4 8-4s5 1 10-2"/>'));
registerIcon('mc-volume', svg('<path d="M4 20h16"/><path d="M6 17v-4M10 17V8M14 17v-6M18 17V5" stroke-width="2.2"/>'));
registerIcon('mc-margin', svg('<path d="M4 20h16"/><path d="M4 15l5-4 4 3 7-7"/><path d="M15 7h5v5"/>'));

// 上方工具列的常用指標（見 indbar.js）：在「指標」選單按 ☆ 加進來，按一下加到圖上／拿掉，開著的會亮起來，按住可拖曳排序。
const findInd = (c, type) => c.indicators().find((h) => h.nativeType === type);
const indbar = setupIndbar({
  chart: () => (typeof ws === 'undefined' ? null : ws.chart),
  ws: () => ws,
  toast: (m) => toast(m),
  specs: {
    [VWAP_COST_TYPE]: { icon: 'mc-vwapcost', label: '成本線：短期／中期／長期（成交量加權，Alt+K）', name: '成本線' },
    [COST_TYPE]: { icon: 'mc-cost', label: 'BTC 持有者成本線：整體／短期／長期（Alt+C）', name: '持有者成本', applies: (s) => /BTC/i.test(s ?? ''), where: 'BTC' },
    [LIQMAP_TYPE]: { icon: 'mc-liqmap', label: 'BTC 清算地圖（估計，Alt+M）', name: '清算地圖', applies: (s) => /BTC/i.test(s ?? ''), where: 'BTC' },
    [FNG_TYPE]: { icon: 'mc-fng', label: '恐慌貪婪指數（副圖，Alt+G）', name: '恐慌貪婪指數', applies: fngApplies, where: '加密貨幣、標普500、0050／加權指數' },
    [ETF_TYPE]: { icon: 'mc-etf', label: 'ETF 流量（現貨 ETF 淨流入／流出，副圖，Alt+E）', name: 'ETF 流量', applies: etfApplies, where: 'BTC、ETH、SOL' },
    [MARGIN_TYPE]: { icon: 'mc-margin', label: '融資餘額（台股，副圖）', name: '融資餘額', applies: marginApplies, where: '台股' },
    'my.ma': { icon: 'mc-ma', label: '均線 MA（20／60／120／240）', name: '均線' },
    'my.volume': { icon: 'mc-volume', label: '成交量＋均量（副圖）', name: '成交量' },
  },
  // 還沒設定過：跟以前工具列上固定的五顆一樣
  defaults: [VWAP_COST_TYPE, COST_TYPE, LIQMAP_TYPE, FNG_TYPE, ETF_TYPE],
  // 成本線按鈕每一檔都要固定在上方工具列（線本身預設不開）；舊設定裡沒有的補一次
  addOnce: [VWAP_COST_TYPE],
});
const topAction = (d) => registerWidgetAction(indbar.noteAction(d)); // 有 active 的按鈕：開著時亮起來
const toggleInd = (type, c = chart()) => indbar.toggle(type, c);
const toggleCost = (c) => toggleInd(COST_TYPE, c);
const toggleVwapCost = (c) => toggleInd(VWAP_COST_TYPE, c);
const toggleLiqmap = (c) => toggleInd(LIQMAP_TYPE, c);
const toggleFng = (c) => toggleInd(FNG_TYPE, c);
const toggleEtf = (c) => toggleInd(ETF_TYPE, c);

let syncBusy = false; // 手動同步中（工具列按鈕會讀，要在註冊按鈕前宣告）
const TF_FAVS = ['1D', 'W', '1M'];
const SNAP_NEXT = { off: 'weak', weak: 'strong', strong: 'off' };
const SNAP_NAME = { off: '關閉', weak: '弱', strong: '強' };

topAction({
  id: 'mc.log',
  target: 'topbar',
  label: '對數刻度（Alt+L）',
  icon: 'mc-log',
  iconOnly: true,
  align: 'left',
  mobile: 'menu',
  active: (ctx) => !!ctx.chart.renderer.get('logScale'),
  run: (ctx) => {
    const next = !ctx.chart.renderer.get('logScale');
    if (next && ctx.chart.renderer.get('scaleMode') !== 'price') ctx.chart.renderer.set('scaleMode', 'price');
    ctx.chart.renderer.set('logScale', next);
  },
});
topAction({
  id: 'mc.magnet',
  target: 'topbar',
  label: '磁吸：關 → 弱 → 強（按住 Ctrl 暫時強磁吸）',
  icon: 'mc-magnet',
  iconOnly: true,
  align: 'left',
  mobile: 'menu',
  active: (ctx) => ctx.chart.drawings.getSnapMode() !== 'off',
  run: (ctx) => {
    const next = SNAP_NEXT[ctx.chart.drawings.getSnapMode()] ?? 'weak';
    ctx.chart.drawings.setSnapMode(next);
    ctx.toast(`磁吸：${SNAP_NAME[next]}`);
  },
});
let replay = null; // setupReplay（圖表建好後才有）
topAction({
  id: 'mc.alerts',
  target: 'topbar',
  label: '價格警示（Alt+A 在十字線所在價位新增；圖上按右鍵也可以）',
  icon: 'mc-bell',
  iconOnly: true,
  active: () => alerts.countFor(symbolOf(chart()?.market?.symbol)) > 0,
  run: () => alerts.openMenu(),
});
topAction({
  id: 'mc.replay',
  target: 'topbar',
  label: 'K 線回放：倒回過去一根一根看（Alt+Shift+R）',
  icon: 'mc-replay',
  iconOnly: true,
  active: () => !!replay?.active(),
  run: () => replay?.toggle(),
});
// 圖上按右鍵：在滑鼠所在的價位新增警示、從這根 K 棒開始回放
registerWidgetAction({
  id: 'mc.ctx.alert',
  target: 'context:body',
  label: '在這個價位新增價格警示',
  icon: 'mc-bell',
  order: 500,
  when: (ctx) => ctx.pointer?.paneKind === 'price' && Number.isFinite(ctx.pointer?.price),
  run: (ctx) => alerts.addAlert(symbolOf(chart().market?.symbol), +ctx.pointer.price.toPrecision(8)),
});
registerWidgetAction({
  id: 'mc.ctx.replay',
  target: 'context:body',
  label: '從這根 K 棒開始回放',
  icon: 'mc-replay',
  order: 501,
  when: (ctx) => ctx.pointer?.time != null,
  run: (ctx) => replay?.startAt(ctx.pointer.time),
});
topAction({
  id: 'mc.hide',
  target: 'topbar',
  label: '隱藏／顯示全部畫線',
  icon: 'mc-eye',
  iconOnly: true,
  active: () => !!hiddenByToggle,
  run: () => setAllHidden(!hiddenByToggle),
});
// 沒登入時提示文字改成說明後果（配合人像按鈕的驚嘆號，見 loginWarn.js）
const accountLabel = () => (store.status.enabled && store.status.authKnown && !store.status.user
  ? '還沒登入 Google：清單、畫線只存在這台電腦，其他電腦看不到。按這裡登入'
  : '帳號與資料：同步、備份、登入／登出');
let accountLabelNow = null;
const registerAccount = () => { accountLabelNow = accountLabel(); registerWidgetAction({
  id: 'mc.account',
  target: 'topbar',
  label: accountLabelNow,
  icon: 'mc-user',
  iconOnly: true,
  active: () => syncBusy || store.pendingCount() > 0,
  run: () => accountMenu(),
}); };
registerAccount();

// 桌面版一開啟就打開自選清單（手機版面板會蓋住圖，所以不自動開）
registerWidgetAttachment({
  id: 'mc.boot',
  mount: (ctx) => {
    if (window.innerWidth >= 900) setTimeout(() => ctx.togglePanel(WATCHLIST_PANEL, true), 0);
    return () => {};
  },
});

// 策略回測（右側面板）：側邊面板要在建立圖表前註冊
setupBacktest({
  symbolInfo: (vsym) => byTicker.get(tickerOf(vsym)) ?? null,
  chart: () => ws.chart,
});

// ---------------------------------------------------------------- 圖表
const firstListed = settings.watchlists.lists.find((l) => l.id === settings.watchlists.active)?.items.find((x) => !isSection(x));
const startTicker = canonTicker(settings.workspace?.charts?.[0]?.symbol) || canonTicker(firstListed) || SYMBOLS[0].ticker;
const provider = new LocalJsonProvider(SYMBOLS);

registerFrvpBox(() => ws.chart); // 固定範圍成交量分布的淺色底框（要在建立圖表前註冊）
registerExtCandle(() => ws.chart, symbolOf); // 美股延長時段的暫時 K 棒（同上，要在建立圖表前註冊）

const ws = new VelaWorkspace('#chart', {
  layout: false,
  symbol: byTicker.has(startTicker) ? startTicker : SYMBOLS[0].ticker,
  timeframe: '1D',
  timeframes: ['1D', 'W', '1M'],
  bars: 10000, // 預設只載入 500 根，往左捲也不會補，所以一次載入全部
  theme: 'dark',
  locale: 'zh-Hant',
  timezone: 'Asia/Taipei',
  live: true, // 加密貨幣由 Binance WebSocket、股票由 Worker 輪詢即時更新（見 localProvider.subscribe）
  volume: false, // 不用 Vela 疊在主圖的成交量，改用副圖的「成交量＋均量」
  persist: false, // 狀態由 store.js 存（localStorage ＋ Firestore）
  autofocus: true,
  formatters: {
    price: (v, ctx) => formatPrice(v, ctx),
    // 時間軸：跟 TradingView 一樣，1 月的刻度顯示年份（2026年），其他月份照舊（2月、3月…）
    timeTick: (t, ctx) => {
      if (ctx.unit !== 'month') return ctx.fallback();
      const d = new Date(t + (ctx.offsetMs ?? 0));
      return d.getUTCMonth() === 0 ? `${d.getUTCFullYear()}年` : ctx.fallback();
    },
  },
  priceAxis: { ticks: (ctx) => axisTicks(ctx) },
  providers: { local: () => provider },
  drawings: { clearOnSymbolChange: true }, // 畫線依代號分開
  upColor: UP, // 綠漲（src/colors.js）
  downColor: DOWN, // 紅跌
  topbar: {
    left: ['symbol', 'compare', 'timeframes', 'style', 'mc.log', 'mc.magnet', 'indicators', 'actions', 'undo-redo'], // actions：常用指標（indbar.js）
    right: ['mc.alerts', 'mc.replay', 'mc.hide', 'panels', 'screenshot', 'fullscreen', 'mc.account'],
  },
});
window.ws = ws; // 方便在 DevTools 除錯
// Vela 只把 upColor／downColor 套到每個圖表格，外層工作區（面板、資料視窗）還是預設紅綠，這裡統一換成 colors.js 的顏色
{
  const st = document.createElement('style');
  st.textContent = `.vela-workspace, .vela-workspace *, .vela-ui { --vela-up: ${UP} !important; --vela-down: ${DOWN} !important; --vela-profit: ${UP} !important; --vela-loss: ${DOWN} !important; }`;
  document.head.appendChild(st);
}
wrapIndicators(); // Vela 建立圖表時才註冊內建指標（RSI、MACD…），這時候才能替它們加上選取標記

const chart = () => ws.chart;
if (import.meta.env.DEV) { window.__chart = chart; window.__vp = vp; } // 只在 npm run dev 時給測試用

// ---------------------------------------------------------------- 外觀：盡量貼近 TradingView
const LOOK = {
  layout: {
    background: '#131722',
    textColor: '#d1d4dc',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, "Noto Sans TC", "Microsoft JhengHei", sans-serif',
    fontSize: 12,
  },
  grid: { vertLines: { visible: true, color: '#1c202b' }, horzLines: { visible: true, color: '#1c202b' } },
  priceScale: { borderColor: '#2a2e39' },
  panes: { separatorColor: '#2a2e39' },
};

function applyLook(colors = true) {
  if (colors) try { chart().renderer.applyConfig(LOOK); } catch (e) { console.warn('套用外觀失敗', e); }
  try { ws.active.setWatermarkVisible(false); } catch {}
  // 僅縮放價格圖表（跟 TradingView 同名選項）：自動縮放只看 K 棒，均線、畫線不會把上下範圍撐大、把 K 棒擠扁
  try { chart().renderer.set('scalePriceOnly', true); } catch {} // 拿掉畫面中間的大浮水印（左下 Vela 標記依授權保留）
}

// 一開啟、換代號、換週期時，畫面顯示多少根 K 棒（跟 TradingView 預設差不多，K 棒才夠粗）
const VIEW_BARS = { D: 150, W: 150, M: 120 };
const TF_MS = { D: 86_400_000, W: 7 * 86_400_000, M: 30.44 * 86_400_000 };
// 記住最後的畫面（K 棒寬度＋右邊留多少空白），跟設定一起同步到雲端（prefs.js）：重新整理、換代號都維持同一個畫面（跟 TradingView 一樣）。
// 日／週／月各記一份（K 棒寬度差很多），所有代號共用。
// 記的是 Vela 內部的 barSpacing（每根 K 棒幾 px）和 rightOffset（最新 K 棒右邊空幾根），
// 不能用 getVisibleRange：它的右邊界最多只到最後一根 K 棒，右邊留的空白會被吃掉。
// 使用者要求電腦、手機都同步同一份（2026-12）。
let zoomMemo = prefs.get('zoom', {});
prefs.onChange('zoom', (v) => { zoomMemo = v ?? {}; });
const tfKeyOf = () => {
  const tf = String(chart().market?.timeframe ?? '1D').replace(/^1/, '');
  return tf === 'W' ? 'W' : tf === 'M' ? 'M' : 'D';
};
const viewKeyOf = () => `${tickerOf(chart().market?.symbol)}|${tfKeyOf()}`;
let framedKey = null; // 目前畫面已經套用過縮放的「代號|週期」；換代號途中的 viewport 變化不要存
let zoomTimer = null;
function rememberZoom() {
  clearTimeout(zoomTimer);
  zoomTimer = setTimeout(() => {
    if (viewKeyOf() !== framedKey || !(vp.barSpacing > 0)) return;
    const k = tfKeyOf();
    const memo = { sp: +vp.barSpacing.toFixed(4), ro: +vp.rightOffset.toFixed(2) };
    const old = zoomMemo[k];
    if (old && old.sp === memo.sp && old.ro === memo.ro) return;
    zoomMemo[k] = memo;
    prefs.set('zoom', zoomMemo);
  }, 600);
}

let frameSeq = 0;
async function frameView() {
  const my = ++frameSeq;
  const key = tfKeyOf();
  const vk = viewKeyOf();
  framedKey = null;
  let bars = null;
  try { bars = aggregate(await provider.loadDaily(canonTicker(chart().market?.symbol)), key); } catch {}
  if (my !== frameSeq || viewKeyOf() !== vk) return; // 等資料的時候又換了
  const width = vp.width || chart().renderer?.width || 1000;
  const saved = zoomMemo[key];
  // 沒記過：顯示約 VIEW_BARS 根、右邊空 8 根（跟 TradingView 預設差不多）
  const ro = Number.isFinite(saved?.ro) ? saved.ro : 8;
  const n = saved?.sp > 0 ? width / saved.sp : VIEW_BARS[key] + 8;
  if (bars?.length) {
    const last = bars.length - 1;
    const left = Math.max(0, Math.min(last, Math.round(last + ro - n)));
    const to = bars[last].time + ro * TF_MS[key];
    // 左邊界在資料最前面之前（畫面比整段資料還寬）：用時間往回推
    const from = last + ro - n < 0 ? to - n * TF_MS[key] : bars[left].time;
    chart().setVisibleRange({ from, to });
  } else {
    const r = chart().getVisibleRange();
    if (r) chart().setVisibleRange({ from: r.to - n * TF_MS[key], to: r.to + ro * TF_MS[key] });
  }
  // setVisibleRange 會同步觸發 viewport:changed，等它過了再開始記錄這一檔的畫面
  setTimeout(() => { if (my === frameSeq) framedKey = vk; }, 700);
  if (!restorePrice(vk)) fitThenFreeze();
}

// 價格軸預設不勾「自動」（跟使用者在 TradingView 的習慣一樣）：上下可以直接拖、左右拖時上下範圍不會跟著跳。
// 但完全不自動的話，換代號（BTC 8 萬 → ETH 1,400）畫面會空掉，所以打開、換代號、換週期時
// 先自動對好一次範圍，再把「自動」取消。之後想要自動：雙擊價格軸、點價格軸右下的 A，或按 0。
let freezeTimer = null;

// 上下的縮放（價格範圍）：每一檔、每個週期各記一份（BTC 8 萬和 ETH 1,400 不能共用），同步到雲端。
// Vela 沒有公開的 API 讀寫價格範圍，用它內部的 scene.panes 裡價格窗格的 manualScale（關掉自動時固定的範圍）。
let priceMemo = prefs.get('price', {});
prefs.onChange('price', (v) => { priceMemo = v ?? {}; });
function sceneRenderer() {
  try {
    const r = chart().renderer.renderer;
    if (r?.scene?.panes) return r;
    return Object.values(r ?? {}).find((v) => v?.scene?.panes) ?? null;
  } catch { return null; }
}
const pricePane = () => {
  const r = sceneRenderer();
  return r ? [...r.scene.panes.values()].find((p) => p.kind === 'price') ?? null : null;
};
let priceTimer = null;
function rememberPrice() {
  clearTimeout(priceTimer);
  priceTimer = setTimeout(() => {
    const vk = viewKeyOf();
    if (vk !== framedKey) return;
    const p = pricePane();
    if (!p) return;
    const m = p.manualScale;
    const memo = m && Number.isFinite(m.min) && Number.isFinite(m.max) ? { min: m.min, max: m.max } : 'auto';
    if (JSON.stringify(priceMemo[vk]) === JSON.stringify(memo)) return;
    priceMemo[vk] = memo;
    prefs.set('price', priceMemo);
  }, 600);
}
/** 套用記住的價格範圍；回傳 false 表示沒記過（要自動對一次） */
function restorePrice(vk) {
  const saved = priceMemo[vk];
  if (!saved) return false;
  clearTimeout(freezeTimer);
  if (saved === 'auto') {
    try { chart().renderer.set('autoScale', true); } catch {}
    return true;
  }
  const apply = () => {
    if (viewKeyOf() !== vk) return;
    try { chart().renderer.set('autoScale', false); } catch {}
    const p = pricePane();
    if (!p) return;
    p.manualScale = { ...(p.manualScale ?? p.scale ?? {}), min: saved.min, max: saved.max };
    sceneRenderer()?.scheduler?.invalidate(4);
  };
  // 先讓所有窗格自動對好一次（副圖的成交量、RSI 等要靠這一步，不然資料還沒載入就被固定在錯的範圍），
  // 再固定、把主圖換成記住的價格範圍
  try { chart().renderer.set('autoScale', true); } catch {}
  freezeTimer = setTimeout(apply, 400);
  return true;
}

function fitThenFreeze() {
  clearTimeout(freezeTimer);
  try { chart().renderer.set('autoScale', true); } catch {}
  // 等自動縮放（含 80ms 的滑動動畫）對好範圍再固定
  freezeTimer = setTimeout(() => {
    try { chart().renderer.set('autoScale', false); } catch {}
  }, 400);
}

// 價格格式：加千分位；台股依股價決定小數位（跟升降單位一致：2330 顯示 2,310 而不是 2310.00）
function twDecimals(v) {
  const a = Math.abs(v);
  return a >= 500 ? 0 : a >= 50 ? 1 : 2;
}
function formatPrice(v, ctx) {
  if (!Number.isFinite(v) || ctx.mode !== 'price') return ctx.fallback();
  const sym = byTicker.get(tickerOf(ws?.chart?.market?.symbol));
  // 整數（例如成交量、整數價位）不顯示 .00
  const d = Number.isInteger(v) ? 0 : sym?.market === 'tw' ? twDecimals(v) : sym?.market === 'fx' ? 3 : ctx.decimals;
  return v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}

/** 依市場決定小數位（價格警示、分頁標題用；圖上的價格軸用上面的 formatPrice） */
function fmtPriceFor(v, market) {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  const d = market === 'tw' ? twDecimals(v) : market === 'fx' ? 3 : a >= 1000 ? 2 : a >= 1 ? 2 : 4;
  return v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}

// 成交量用「萬 / 億」顯示，數字比較短
function compactZh(v) {
  const a = Math.abs(v);
  if (a >= 1e8) return `${+(v / 1e8).toFixed(2)}億`;
  if (a >= 1e4) return `${+(v / 1e4).toFixed(a >= 1e6 ? 0 : 1)}萬`;
  return Math.round(v).toLocaleString('en-US');
}

// 各窗格的「價格 → y 座標」，給滑鼠判斷指到哪個物件用；成交量窗格的刻度改成萬 / 億
const paneGeom = new Map();
function axisTicks(ctx) {
  paneGeom.set(ctx.pane.id, { priceToY: ctx.priceToY });
  if (ctx.mode !== 'price' || ctx.pane.kind !== 'study') return null;
  const ids = (ws?.chart?.panes.list().find((x) => x.id === ctx.pane.id)?.indicators ?? []).map((i) => i.id);
  const isVolume = ids.some((id) => lastValues.get(id)?.lines?.[0]?.kind === 'columns');
  if (!isVolume) return null;
  return ctx.defaults.map((t) => ({ ...t, label: compactZh(t.price) }));
}

const toast = (m, kind) => { try { ws.toast(m, kind); } catch { console.log(m); } };

// Alt+F 斐波那契（workspace 內建只有 Alt+T / Alt+H / Alt+V）
ws.keymap.register({ id: 'mc.cost', keys: 'alt+c', label: 'BTC 持有者成本線', category: '指標', run: () => toggleCost() });
ws.keymap.register({ id: 'mc.vwapcost', keys: 'alt+k', label: '成本線（短／中／長期）', category: '指標', run: () => toggleVwapCost() });
ws.keymap.register({ id: 'mc.etf', keys: 'alt+e', label: 'ETF 流量', category: '指標', run: () => toggleEtf() });
ws.keymap.register({ id: 'mc.fng', keys: 'alt+g', label: '恐慌貪婪指數', category: '指標', run: () => toggleFng() });
// Ctrl+S（Mac：⌘S）：立即同步，不要跳出瀏覽器的「另存網頁」
window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') { e.preventDefault(); syncNow(); }
});
// Alt+A：跟 TradingView 一樣在十字線所在的價位新增警示（Vela 記在 cell 的 lastCrossPrice，Alt+H 水平線也是用它）；滑鼠不在圖上就用現價
ws.keymap.register({ id: 'mc.alert', keys: 'alt+a', label: '在十字線價位新增價格警示', category: '工具', run: () => {
  const sym = symbolOf(chart().market?.symbol);
  const cross = ws.active?.lastCrossPrice;
  const p = Number.isFinite(cross) ? +cross.toPrecision(8) : lastQuote(sym)?.c;
  if (p) alerts.addAlert(sym, p); else alerts.openMenu();
} });
ws.keymap.register({ id: 'mc.replay', keys: 'alt+shift+r', label: 'K 線回放', category: '工具', run: () => replay?.toggle() });
ws.keymap.register({ id: 'mc.liqmap', keys: 'alt+m', label: 'BTC 清算地圖', category: '指標', run: () => toggleLiqmap() });
ws.keymap.register({
  id: 'drawings.fib',
  keys: 'alt+f',
  label: '斐波那契回撤',
  category: '畫線',
  run: () => chart().drawings.setTool('fibretracement'),
});

// ---------------------------------------------------------------- 畫線：依代號存取
let drawingsSymbol = null; // 目前畫面上的畫線屬於哪個代號
let loadingDrawings = 0;
let hiddenByToggle = null; // 一鍵隱藏時記下被藏的 id

function setAllHidden(hide) {
  const d = chart().drawings;
  if (hide) {
    hiddenByToggle = new Set(d.all().filter((x) => x.visible !== false).map((x) => x.id));
    loadingDrawings++;
    for (const id of hiddenByToggle) d.show(id, false);
    loadingDrawings--;
    toast('已隱藏全部畫線');
  } else if (hiddenByToggle) {
    loadingDrawings++;
    for (const id of hiddenByToggle) d.show(id, true);
    loadingDrawings--;
    hiddenByToggle = null;
  }
  ws.refreshActions?.();
}

/** 存檔用的畫線：暫時被「全部隱藏」藏起來的線，存成可見 */
function snapshotDrawings() {
  const doc = chart().drawings.toJSON();
  if (hiddenByToggle && Array.isArray(doc?.drawings)) {
    doc.drawings = doc.drawings.map((x) => (hiddenByToggle.has(x.id) ? { ...x, visible: true } : x));
  }
  return doc;
}

function applyDrawings(entry) {
  loadingDrawings++;
  try {
    hiddenByToggle = null;
    chart().drawings.fromJSON(entry?.doc ?? null);
  } finally {
    loadingDrawings--;
  }
  ws.refreshActions?.();
}

let unwatchDrawings = null;
async function watchDrawingsFor(sym) {
  unwatchDrawings?.();
  unwatchDrawings = null;
  const off = await store.watchDrawings(sym, (remote) => {
    // 別的裝置存了這個代號的畫線 → 直接換上（不用重新整理）
    if (drawingsSymbol === sym) { applyDrawings(remote); toast('已同步其他裝置的畫線'); }
  });
  if (drawingsSymbol === sym) unwatchDrawings = off; else off();
}

async function loadDrawingsFor(sym) {
  if (!sym) return;
  drawingsSymbol = sym;
  watchDrawingsFor(sym);
  const local = store.loadDrawingsLocal(sym);
  applyDrawings(local);
  const best = await store.loadDrawings(sym); // 跟雲端比 updated_at
  if (drawingsSymbol === sym && best && best.updated_at !== local?.updated_at) applyDrawings(best);
}

function onDrawingChange() {
  if (loadingDrawings || !drawingsSymbol) return;
  store.saveDrawings(drawingsSymbol, snapshotDrawings());
}

// ---------------------------------------------------------------- 設定：套用與儲存
/** 舊存檔的圖表代號（TWD=X）換成目前的 ticker（美元／台幣） */
// 預設圖表＝K 線＋ Vela 內建成交量（疊在主圖底部）。舊存檔（沒有 mcBase）只轉換這一次：
// 當年預設加上的 RSI、MACD 拿掉，自己寫的成交量副圖（my.volume）換成內建的 volume，圖表類型改回 K 線。
const OLD_DEFAULT_PANES = new Set(['rsi', 'macd']);
const typeOfNative = (n) => (typeof n === 'string' ? n : n?.type);
function toBaseLayout(state) {
  if (!state?.charts || state.mcBase) return state;
  return {
    ...state,
    mcBase: 1,
    charts: state.charts.map((c) => {
      const natives = c.indicators?.natives;
      return {
        ...c,
        priceStyle: 'candles',
        ...(natives ? { indicators: { ...c.indicators, natives: [...new Set(natives
          .filter((n) => !OLD_DEFAULT_PANES.has(typeOfNative(n)))
          .map((n) => (typeOfNative(n) === 'my.volume' ? 'volume' : n)))] } } : {}),
      };
    }),
  };
}

function migrateWorkspace(state) {
  state = toBaseLayout(state);
  if (!state?.charts) return state;
  return {
    ...state,
    charts: state.charts.map((c) => {
      if (typeof c.symbol !== 'string') return c;
      const t = canonTicker(c.symbol);
      if (t === tickerOf(c.symbol)) return c;
      const i = c.symbol.lastIndexOf(':');
      return { ...c, symbol: i >= 0 ? c.symbol.slice(0, i + 1) + t : t };
    }),
  };
}

function applyWorkspace(state) {
  if (!state) return;
  state = migrateWorkspace(state);
  applying++;
  try {
    const { mcLook, mcBase, ...st } = state;
    ws.applyState(st);
    // 舊存檔（沒有 mcLook）的外觀設定不算數，先套一次 LOOK；之後使用者在設定裡改的顏色會存下來，不再蓋掉
    applyLook(!mcLook);
  } catch (e) {
    console.warn('套用設定失敗', e);
  } finally {
    setTimeout(() => applying--, 1500); // applyState 之後的 state:changed 也忽略
    setTimeout(restorePanes, 800); // applyState 會把窗格高度重設，套回記住的
  }
}

// 主圖、副圖的高度比例：拖分隔線調過的要記住（Vela 的存檔不含高度）。
// 用窗格裡第一個指標的種類當名字（price、my.volume、rsi、macd…），窗格 id 每次可能不同。
let paneMemo = prefs.get('panes', null);
prefs.onChange('panes', (v) => { paneMemo = v ?? null; if (panesReady) restorePanes(); });
let panesReady = false;
function paneSig(pane) {
  if (pane.kind === 'price') return 'price';
  const first = pane.indicators?.[0];
  const h = first && chart().indicators().find((x) => x.id === first.id);
  return h?.nativeType ?? first?.title ?? pane.id;
}
let paneTimer = null;
function rememberPanes() {
  if (!panesReady) return;
  clearTimeout(paneTimer);
  paneTimer = setTimeout(() => {
    const memo = {};
    for (const pane of chart().panes.list()) if (Number.isFinite(pane.heightWeight)) memo[paneSig(pane)] = pane.heightWeight;
    if (JSON.stringify(memo) === JSON.stringify(paneMemo)) return;
    paneMemo = memo;
    prefs.set('panes', memo);
  }, 600);
}
function restorePanes() {
  try {
    if (paneMemo) {
      for (const pane of chart().panes.list()) {
        const w = paneMemo[paneSig(pane)];
        if (Number.isFinite(w) && w > 0 && w !== pane.heightWeight) chart().panes.setHeightWeight(pane.id, w);
      }
    }
  } catch {}
  panesReady = true;
}

function addDefaultIndicators() {
  // 預設：K 線＋ Vela 內建成交量（疊在主圖底部，沒有副圖）。RSI、MACD、MA、自訂成交量（含均量）等從指標選單自己加。
  try { chart().renderer.set('priceStyle', 'candles'); } catch {}
  chart().addNativeIndicator('volume');
}

// ---------------------------------------------------------------- 匯出 / 匯入 / 登入
async function exportJson() {
  if (drawingsSymbol) store.saveDrawings(drawingsSymbol, snapshotDrawings());
  const data = await store.exportAll();
  const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `my-chart-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast(`已匯出 ${Object.keys(data.drawings).length} 個代號的畫線`);
}

function importJson() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json,.json';
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const ok = await confirmDialog({ title: '匯入備份', message: `匯入「${file.name}」會覆蓋檔案裡那些代號目前的畫線和設定。`, ok: '匯入' });
      if (!ok) return;
      const n = store.importAll(data);
      settings = normalizeSettings({ ...settings, ...(store.loadSettingsLocal() ?? {}) }).next;
      if (settings.workspace) applyWorkspace(settings.workspace);
      prefs.applyRemote(settings.prefs);
      refreshWatchlist();
      await loadDrawingsFor(symbolOf(chart().market?.symbol));
      toast(`已匯入 ${n} 個代號的畫線`);
    } catch (e) {
      toast(`匯入失敗：${e.message}`, 'error');
    }
  };
  input.click();
}

// 手動「立即同步」：平常改完 1 秒就自動上傳，這顆按鈕（或 Ctrl+S）是想確定的時候用
async function syncNow() {
  if (!store.status.enabled) { toast('尚未設定 Firebase：目前只存在這台瀏覽器（見 README）', 'error'); return; }
  if (!store.status.user) { toast('還沒登入 Google，目前只存在這台瀏覽器。按右上角人像登入後才會同步', 'error'); return; }
  if (!navigator.onLine) { toast(`目前離線，${store.pendingCount()} 筆修改會在恢復網路後自動上傳`, 'error'); return; }
  if (syncBusy) return;
  syncBusy = true;
  ws.refreshActions?.();
  try {
    // 先把畫面上最新的狀態存進本機（沒變的欄位不會重傳）
    if (drawingsSymbol && !loadingDrawings) store.saveDrawings(drawingsSymbol, snapshotDrawings());
    const r = await store.syncNow(drawingsSymbol ? [store.drawingsKey(drawingsSymbol)] : []);
    if (r.error) toast(r.error, 'error');
    else toast(`已同步 ${r.at.toLocaleTimeString('zh-TW', { hour12: false })}${r.pending ? `（還有 ${r.pending} 筆待上傳）` : '，全部都在雲端了'}`);
  } finally {
    syncBusy = false;
    ws.refreshActions?.();
  }
}

const ICON = {
  sync: svg('<path d="M20 11a8 8 0 0 0-14.3-4.9L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.3 4.9L20 16"/><path d="M20 20v-4h-4"/>'),
  export: svg('<path d="M12 4v11M7 10l5 5 5-5"/><path d="M4 18v2h16v-2"/>'),
  import: svg('<path d="M12 15V4M7 9l5-5 5 5"/><path d="M4 18v2h16v-2"/>'),
  login: svg('<path d="M14 4h5v16h-5"/><path d="M10 8l4 4-4 4M14 12H3"/>'),
  logout: svg('<path d="M10 4H5v16h5"/><path d="M16 8l4 4-4 4M20 12H9"/>'),
};

/** 同步狀態的一句話＋顏色點 */
function syncSummary() {
  const st = store.status;
  const n = store.pendingCount();
  if (!st.enabled) return { color: '#787b86', text: '只存在這台瀏覽器（尚未設定雲端同步）' };
  if (!st.user) return { color: '#f0a020', text: '還沒登入：清單、畫線只存在這台瀏覽器' };
  if (st.error) return { color: '#f6465d', text: `同步失敗：${st.error}` };
  if (!navigator.onLine) return { color: '#f0a020', text: `離線中，${n} 筆修改會在恢復網路後上傳` };
  if (syncBusy) return { color: '#2962ff', text: '同步中…' };
  if (n) return { color: '#f0a020', text: `${n} 筆修改等待上傳` };
  return { color: UP, text: st.lastSync ? `全部已同步（${st.lastSync.toLocaleTimeString('zh-TW', { hour12: false })}）` : '已連線雲端' };
}

// 右上角人像：帳號與資料選單（同步、匯出／匯入備份、登入／登出）。以前是三顆分開的按鈕＋瀏覽器的 confirm 視窗。
function accountMenu() {
  const anchor = document.querySelector('[data-action-id="mc.account"]');
  openPopover('account', anchor, (el, close) => {
    const st = store.status;
    const head = document.createElement('div');
    head.className = 'mc-pop-head';
    const av = document.createElement('div');
    av.className = 'mc-pop-avatar';
    if (st.user?.photoURL) av.append(Object.assign(document.createElement('img'), { src: st.user.photoURL, alt: '', referrerPolicy: 'no-referrer' }));
    else av.textContent = (st.user?.displayName || st.user?.email || '?').slice(0, 1).toUpperCase();
    if (!st.user) av.style.background = '#434651';
    const who = document.createElement('div');
    who.style.minWidth = '0';
    const t = document.createElement('div');
    t.className = 'mc-pop-title';
    t.textContent = st.user ? (st.user.displayName || '已登入') : '尚未登入';
    const sub = document.createElement('div');
    sub.className = 'mc-pop-sub';
    sub.textContent = st.user?.email ?? '登入 Google 後，電腦和手機的清單、畫線會自動同步';
    who.append(t, sub);
    head.append(av, who);

    const stat = document.createElement('div');
    stat.className = 'mc-pop-note';
    stat.style.cssText = 'display:flex;align-items:center;gap:8px;padding-top:10px';
    const { color, text } = syncSummary();
    const dot = document.createElement('span');
    dot.className = 'mc-pop-dot';
    dot.style.background = color;
    stat.append(dot, Object.assign(document.createElement('span'), { textContent: text }));

    const body = document.createElement('div');
    body.className = 'mc-pop-body';
    body.append(
      row({ icon: ICON.sync, text: '立即同步到雲端', kbd: matchMedia('(pointer: coarse)').matches ? '' : /Mac/.test(navigator.platform) ? '⌘S' : 'Ctrl+S', disabled: !st.user, onClick: () => { close(); syncNow(); } }),
      row({ icon: ICON.export, text: '匯出備份（JSON）', onClick: () => { close(); exportJson(); } }),
      row({ icon: ICON.import, text: '匯入備份…', onClick: () => { close(); importJson(); } }),
      sep(),
      st.user
        ? row({ icon: ICON.logout, text: '登出', onClick: async () => {
          close();
          const ok = await confirmDialog({ title: '登出 Google？', message: '這台瀏覽器的畫線和設定會保留，只是不再同步。', ok: '登出', danger: true });
          if (ok) try { await store.signOut(); toast('已登出'); } catch (e) { toast(`登出失敗：${e.message}`, 'error'); }
        } })
        : row({ icon: ICON.login, text: '用 Google 登入', disabled: !st.enabled, onClick: async () => {
          close();
          try { await store.signIn(); } catch (e) { toast(`登入失敗：${e.message}`, 'error'); }
        } }),
    );
    el.append(head, stat, body);
  });
}

// ---------------------------------------------------------------- 固定範圍成交量分布
// Vela 內建的畫線工具 fixedrangevp：在圖上拖出一段時間（例如 10/1～10/30），統計這段 K 棒的成交量落在哪些價位，
// 從範圍左邊往右畫橫條。跟其他畫線一樣可以選取、拖曳兩端、改設定、刪除，也跟著代號存檔。
// Vela 預設的樣式很淡又窄，這裡改成跟 TradingView 類似：藍＝上漲量、黃＝下跌量，價值區（70% 成交量）較亮，
// 紅線是 POC（成交量最大的價位），橫跨整個範圍。
const FRVP_DEFAULTS = {
  style: { lineWidth: 2 },
  props: {
    rows: 30,
    widthPct: 30,
    anchor: 'left',
    valueAreaPct: 70,
    upColor: '#2962ff59',
    downColor: '#f9a82559',
    vaUpColor: '#2962ffd9',
    vaDownColor: '#f9a825d9',
    showVah: false,
    showVal: false,
    showPoc: true,
    pocColor: '#ff1744',
    pocStyle: 'solid',
  },
};
function setupVolumeProfileTool() {
  const d = chart().drawings;
  try {
    const cur = d.toolDefaults();
    if (!cur.fixedrangevp) d.setToolDefaults({ ...cur, fixedrangevp: FRVP_DEFAULTS });
    // 常用工具（☆）：Vela 的 persist 關掉了，所以清單自己存在使用者設定；第一次預設放成交量分布
    d.setFavorites(settings.favTools ?? ['fixedrangevp']);
  } catch (e) {
    console.warn('設定成交量分布工具失敗', e);
  }
  try {
    // Alt+P 已經是 Vela 的「百分比刻度」，所以用 Alt+B
    ws.keymap.register({ id: 'mc.fixedrangevp', keys: 'alt+b', label: '固定範圍成交量分布', category: '畫線', run: () => chart().drawings.setTool('fixedrangevp') });
  } catch (e) {
    console.warn('設定成交量分布工具失敗', e);
  }
}

// ---------------------------------------------------------------- 啟動
// 載入畫面（index.html 的 #mc-splash）：圖表準備好就淡出；萬一卡住，15 秒後也拿掉，免得整個畫面被擋住
function hideSplash() {
  const el = document.querySelector('#mc-splash');
  if (!el) return;
  el.classList.add('mc-done');
  setTimeout(() => el.remove(), 400);
}
setTimeout(hideSplash, 15_000);
ws.chart.ready().then(async () => {
  chart().renderer.set('zoomAnchor', 'cursor'); // 滾輪以滑鼠位置為中心縮放
  // 跟 TradingView 一樣：在圖上拖曳可以同時左右、上下移動（一拖就從自動縮放切成手動）。
  // 雙擊右邊價格軸、或按鍵盤 0，回到自動縮放。
  chart().renderer.set('freePan', true);
  chart().renderer.set('countdown', false); // 收盤後日線資料，不需要 K 棒倒數
  applyLook();
  try { chart().drawings.setToolShortcuts({ trendline: 'Alt+T', hline: 'Alt+H', vline: 'Alt+V', fibretracement: 'Alt+F', fixedrangevp: 'Alt+B' }); } catch {}
  setupVolumeProfileTool();
  // 常用工具列（可拖曳）：左側工具選單按 ☆ 的工具會出現在這裡
  indbar.attach(); // 常用指標：開著的亮起來、拖曳排序、指標選單的 ☆
  setupFavbar({
    chart,
    onChange: (favs) => {
      if (JSON.stringify(favs) === JSON.stringify(settings.favTools)) return;
      settings.favTools = favs;
      persistSettings();
    },
  });

  if (settings.workspace) applyWorkspace(settings.workspace);
  else addDefaultIndicators();
  setTimeout(restorePanes, 800); // 套用記住的窗格高度
  setupLiqmapBar({ chart, anchor: () => document.querySelector('#chart') });
  replay = setupReplay({ ws, chart, toast, refresh: () => ws.refreshActions?.() });
  alerts.setupAlerts({
    currentSymbol: () => symbolOf(chart().market?.symbol),
    label: (sym) => SYMBOLS.find((x) => x.symbol === sym)?.ticker ?? tickerOf(sym),
    fmt: (v, sym) => fmtPriceFor(v, SYMBOLS.find((x) => x.symbol === sym)?.market),
    lastClose: (sym) => lastQuote(sym)?.c,
    goto: (sym) => { const t = SYMBOLS.find((x) => x.symbol === sym)?.ticker; if (t) ws.active?.setSymbol(t); },
    repaint: () => sceneRenderer()?.scheduler?.invalidate(4),
    refresh: () => ws.refreshActions?.(),
    toast,
  });
  // 分頁標題：代號＋最新價＋漲跌%（跟 TradingView 一樣，切到別的分頁也看得到）
  setupTitle({
    current: () => { const sym = symbolOf(chart().market?.symbol); return { sym, label: SYMBOLS.find((x) => x.symbol === sym)?.ticker }; },
    quote: lastQuote,
    fmt: (v, sym) => fmtPriceFor(v, SYMBOLS.find((x) => x.symbol === sym)?.market),
    onLive: (f) => liveListeners.add(f),
    onSymbol: (f) => chart().on('market:changed', () => setTimeout(f, 0)),
  });
  // 上方工具列直接顯示日 / 週 / 月按鈕。這個「常用週期」只能經由 applyState 設定（建構參數不吃）
  if (!ws.getState().timeframeFavorites?.length) applyWorkspace({ ...ws.getState(), timeframeFavorites: TF_FAVS });

  for (const ev of ['drawing:created', 'drawing:edited', 'drawing:removed', 'drawing:history', 'drawing:groups']) {
    chart().on(ev, onDrawingChange);
  }
  chart().on('viewport:changed', rememberZoom);
  chart().on('viewport:changed', rememberPrice);
  // 拖分隔線改高度：放開滑鼠後記一次；狀態變化（加減指標、收合）也記
  document.querySelector('#chart').addEventListener('pointerup', rememberPanes, { passive: true });
  ws.on('state:changed', rememberPanes);
  // 上下拖、滾輪、雙擊價格軸、按 A／0 切自動：都可能改到價格範圍，結束後記一次
  for (const ev of ['pointerup', 'wheel', 'dblclick', 'keyup']) document.querySelector('#chart').addEventListener(ev, rememberPrice, { passive: true });
  window.addEventListener('keyup', rememberPrice);
  chart().on('market:changed', ({ symbol }) => {
    framedKey = null;
    setTimeout(frameView, 0);
    ws.refreshActions?.(); // BTC 專用按鈕（持有者成本、清算地圖）只在 BTC 顯示
    const sym = symbolOf(symbol);
    if (sym !== drawingsSymbol) loadDrawingsFor(sym);
    alerts.onSymbolChange();
  });
  // K 線、指標：滑鼠移上去變手指、點一下選取、點兩下開設定、右鍵選單（見 interact.js）
  setupInteraction({ chart, paneGeom, root: document.querySelector('#chart') });
  // 只有 BTC 有資料的指標（清算地圖、持有者成本）：切到其他代號時，左上角圖例那一列也藏起來，切回 BTC 再出現。
  // 指標本身不移除、不改隱藏狀態，所以不會影響存檔。
  {
    const BTC_ONLY = new Set([LIQMAP_TYPE, COST_TYPE]);
    const root = document.querySelector('#chart');
    let raf = 0;
    const apply = () => {
      raf = 0;
      try {
        const isBtc = /BTC/i.test(chart().market?.symbol ?? '');
        const types = new Map(chart().indicators().map((h) => [h.id, h.nativeType]));
        for (const pane of chart().panes.list()) {
          const box = root.querySelector(`[data-vela-pane="${CSS.escape(pane.id)}"]`);
          if (!box) continue;
          const rows = [...box.children].filter((c) => c.tagName === 'DIV');
          pane.indicators.forEach((info, i) => {
            const hide = !isBtc && BTC_ONLY.has(types.get(info.id));
            if (rows[i] && (rows[i].style.display === 'none') !== hide) rows[i].style.display = hide ? 'none' : '';
          });
        }
      } catch {}
    };
    const later = () => { if (!raf) raf = requestAnimationFrame(apply); };
    new MutationObserver(later).observe(root, { childList: true, subtree: true });
    chart().on('market:changed', later);
    later();
  }
  // 自己一個副圖、只有部分代號有資料的指標（融資餘額只有台股）：切到沒有資料的代號時先拿掉（連同空的副圖），
  // 設定記在 prefs 'parked'（會同步到雲端）；切回有資料的代號再自動加回來、套回原本的設定。
  {
    const PARKABLE = [
      { type: MARGIN_TYPE, applies: marginApplies, name: '融資餘額', where: '台股（上市股票、ETF、加權指數）', back: '切到台股' },
      { type: FNG_TYPE, applies: fngApplies, name: '恐慌貪婪指數', where: '加密貨幣、標普500、0050／加權指數', back: '切到這些代號' },
      { type: ETF_TYPE, applies: etfApplies, name: 'ETF 流量', where: 'BTC、ETH、SOL', back: '切到這些幣' },
    ];
    let busy = false;
    const check = () => {
      if (busy || applying) return;
      busy = true;
      try {
        const c = chart();
        const sym = c.market?.symbol;
        const parked = prefs.get('parked', {});
        let changed = false;
        for (const { type, applies, name, where, back } of PARKABLE) {
          const h = findInd(c, type);
          if (h && !applies(sym)) {
            parked[type] = h.inputValues();
            h.remove();
            changed = true;
            toast(`${name}只有${where}的資料，${back}就會再出現`);
          } else if (!h && parked[type] && applies(sym)) {
            c.addNativeIndicator(type);
            try { findInd(c, type)?.setInputs(parked[type]); } catch {}
            delete parked[type];
            changed = true;
          }
        }
        if (changed) prefs.set('parked', parked);
      } finally { busy = false; }
    };
    let t = null;
    const soon = () => { clearTimeout(t); t = setTimeout(check, 50); };
    chart().on('market:changed', soon);
    ws.on('state:changed', soon); // 在沒有資料的代號上從指標選單加入時，也馬上收起來並提示
    soon();
  }
  const saveWorkspace = () => {
    if (applying) return;
    settings.workspace = stripState(ws.getState());
    persistSettings();
  };
  ws.on('state:changed', saveWorkspace);
  // 在設定視窗改顏色、格線、字體等外觀，有時不會觸發 state:changed，這裡也存一次
  let cfgTimer = null;
  try {
    chart().renderer.onConfigChanged?.(() => {
      clearTimeout(cfgTimer);
      cfgTimer = setTimeout(saveWorkspace, 500);
    });
  } catch {}
  hideSplash(); // 不用等雲端的畫線（可能要等網路）
  await loadDrawingsFor(symbolOf(chart().market?.symbol));
  frameView();

  // 沒登入時人像按鈕多一個橘色驚嘆號（工具列重畫後也要重新標）
  const loginWarn = setupLoginWarn({ store });
  indbar.onPaint(() => loginWarn.update());
  let lastErr = null;
  store.onStatus((s) => {
    if (s.error && s.error !== lastErr) toast(s.error, 'error');
    lastErr = s.error;
    if (accountLabel() !== accountLabelNow) registerAccount();
    ws.refreshActions?.();
    loginWarn.update();
  });

  const applyRemoteSettings = (remote) => {
    const changed = JSON.stringify(remote.workspace) !== JSON.stringify(settings.workspace);
    const merged = normalizeSettings({
      watchlists: remote.watchlists ?? (remote.watchlist ? null : settings.watchlists),
      watchlist: remote.watchlist,
      workspace: remote.workspace ?? settings.workspace,
      known: remote.known,
      favTools: remote.favTools ?? settings.favTools,
    });
    settings = merged.next;
    if (changed && settings.workspace) applyWorkspace(settings.workspace);
    if (settings.favTools) try { chart().drawings.setFavorites(settings.favTools); } catch {}
    prefs.applyRemote(remote.prefs);
    if (merged.added) persistSettings();
    refreshWatchlist();
  };
  let unwatchSettings = null;
  // 回到這個分頁時，再跟雲端比一次（手機切回瀏覽器、另一台電腦改過時特別有用）
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !store.status.user) return;
    store.loadSettings(); // 有比較新的欄位會經由 watchSettings 的 callback 套用
    loadDrawingsFor(drawingsSymbol);
  });
  await store.initAuth(async (user) => {
    unwatchSettings?.();
    unwatchSettings = null;
    if (!user) { unwatchDrawings?.(); unwatchDrawings = null; return; }
    toast(`已登入：${user.email}，畫線會自動同步`);
    // 先掛上監聽再比對：逐欄位合併，雲端較新的欄位（例如另一台電腦排好的清單順序）會經由 callback 套用
    unwatchSettings = await store.watchSettings(applyRemoteSettings);
    await store.loadSettings();
    await loadDrawingsFor(symbolOf(chart().market?.symbol));
  });
});
