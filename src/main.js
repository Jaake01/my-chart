import { VelaWorkspace } from '@luxalgo/vela/workspace';
import { registerLocale } from '@luxalgo/vela/plugin';
import zhHant from '@luxalgo/vela/locales/zh-Hant';
import { LocalJsonProvider } from './localProvider.js';
import symbolList from '../symbols.json';

registerLocale(zhHant);

// 網址加 ?noagg 可實驗「只給日 K 資料」時 Vela 切週 K / 月 K 的行為
const params = new URLSearchParams(location.search);
const AGGREGATE = !params.has('noagg');

// 代號清單跟 Python 抓資料腳本共用 symbols.json
const MARKET = {
  crypto: { type: 'crypto', timezone: 'Etc/UTC', session: '24x7' },
  tw: { type: 'stock', timezone: 'Asia/Taipei', session: '0900-1330' },
  us: { type: 'stock', timezone: 'America/New_York', session: '0930-1600' },
  index: { type: 'index', timezone: 'America/New_York', session: '0930-1600' },
};
const SYMBOLS = symbolList.map((s) => ({
  ticker: s.symbol.split(':').pop(),
  symbol: s.symbol,
  name: s.name_zh,
  ...(MARKET[s.market] ?? MARKET.us),
}));

const provider = new LocalJsonProvider(SYMBOLS, { aggregate: AGGREGATE });
const DRAW_KEY = 'my-chart.spike.drawings.BTCUSDT';

const ws = new VelaWorkspace('#chart', {
  layout: false,
  symbol: 'BTCUSDT',
  timeframe: '1D',
  bars: 10000, // 預設只載入 500 根、往左捲也不會自動補載，所以一次要夠深（日 K 2017 至今約 3,400 根）
  timeframes: ['1D', 'W', '1M'],
  theme: 'dark',
  locale: 'zh-Hant',
  timezone: 'Asia/Taipei',
  live: false,
  persist: false, // 階段一：畫線存取由我們自己用 toJSON / fromJSON 處理（第 9 項）
  autofocus: true,
  providers: { local: () => provider },
  // 綠漲紅跌（Vela 預設就是 #089981 綠 / #f23645 紅）
  upColor: '#089981',
  downColor: '#f23645',
});
window.ws = ws; // 方便在 DevTools 主控台實驗
window.provider = provider;

const $ = (id) => document.getElementById(id);
const status = (msg) => { $('status').textContent = msg; };
const chart = () => ws.chart;

// ---- 第 5 項：Alt+F 斐波那契（workspace 內建只有 Alt+T / Alt+H / Alt+V）----
ws.keymap.register({
  id: 'drawings.fib',
  keys: 'alt+f',
  label: '斐波那契回撤',
  category: '畫線',
  run: () => chart().drawings.setTool('fibretracement'),
});

// ---- 第 1 項：滾輪縮放中心（renderer feature `zoomAnchor`: 'right' | 'cursor'）----
let zoomAnchor = 'cursor';
try { zoomAnchor = localStorage.getItem('my-chart.spike.zoomAnchor') || 'cursor'; } catch {}
function applyZoomAnchor() {
  chart().renderer.set('zoomAnchor', zoomAnchor);
  $('btn-zoom').textContent = `縮放中心：${zoomAnchor === 'cursor' ? '滑鼠位置' : '最右側'}`;
  $('btn-zoom').classList.toggle('on', zoomAnchor === 'cursor');
}
$('btn-zoom').onclick = () => {
  zoomAnchor = zoomAnchor === 'cursor' ? 'right' : 'cursor';
  try { localStorage.setItem('my-chart.spike.zoomAnchor', zoomAnchor); } catch {}
  applyZoomAnchor();
};

// ---- 第 10 項：一鍵隱藏全部畫線（Vela 沒有全域開關，只有 drawings.show(id, visible)）----
// 隱藏時記下「被我們藏起來的」id，顯示時只還原那些，避免動到使用者本來就個別隱藏的線。
let hiddenByToggle = null; // Set<string> | null
function setAllHidden(hide) {
  const d = chart().drawings;
  if (hide) {
    hiddenByToggle = new Set(d.all().filter((x) => x.visible !== false).map((x) => x.id));
    for (const id of hiddenByToggle) d.show(id, false);
  } else if (hiddenByToggle) {
    for (const id of hiddenByToggle) d.show(id, true);
    hiddenByToggle = null;
  }
  $('btn-hide').textContent = hide ? '顯示全部畫線' : '隱藏全部畫線';
  $('btn-hide').classList.toggle('on', hide);
}
$('btn-hide').onclick = () => setAllHidden(!hiddenByToggle);

// ---- 第 9 項：toJSON → localStorage → fromJSON ----
// 存檔時若正處於「全部隱藏」狀態，把被暫時隱藏的線還原成 visible 再存，避免把暫時狀態寫進存檔。
function snapshot() {
  const doc = chart().drawings.toJSON();
  if (hiddenByToggle && Array.isArray(doc?.drawings)) {
    doc.drawings = doc.drawings.map((x) => (hiddenByToggle.has(x.id) ? { ...x, visible: true } : x));
  }
  return doc;
}
function save(reason = '手動') {
  try {
    const doc = snapshot();
    localStorage.setItem(DRAW_KEY, JSON.stringify(doc));
    status(`已存檔（${reason}）：${doc?.drawings?.length ?? 0} 條畫線，${new Date().toLocaleTimeString('zh-TW')}`);
  } catch (e) {
    status(`存檔失敗：${e.message}`);
  }
}
function load() {
  let doc = null;
  try { doc = JSON.parse(localStorage.getItem(DRAW_KEY) || 'null'); } catch {}
  if (!doc) { status('localStorage 沒有存檔'); return; }
  hiddenByToggle = null;
  setAllHidden(false);
  chart().drawings.fromJSON(doc);
  status(`已從 localStorage 還原 ${chart().drawings.all().length} 條畫線`);
}
$('btn-save').onclick = () => save();
$('btn-load').onclick = () => load();
$('btn-clear').onclick = () => { chart().drawings.clear(); status('已清除（Ctrl+Z 可復原）'); };

// 自動存檔：畫線有變動 1 秒後寫入（階段三改成寫 Firestore）
let timer = 0;
const autosave = () => { clearTimeout(timer); timer = setTimeout(() => save('自動'), 1000); };

ws.chart.ready().then(() => {
  applyZoomAnchor();
  chart().renderer.set('countdown', false); // 收盤後日線資料，不需要 K 棒倒數
  // 讓工具列選單旁顯示 Alt+F 提示（workspace 自己會推 Alt+T/H/V）
  try { chart().drawings.setToolShortcuts({ trendline: 'Alt+T', hline: 'Alt+H', vline: 'Alt+V', fibretracement: 'Alt+F' }); } catch {}
  load();
  for (const ev of ['drawing:created', 'drawing:edited', 'drawing:removed', 'drawing:history', 'drawing:groups']) {
    chart().on(ev, autosave);
  }
  if (!AGGREGATE) status('實驗模式 ?noagg：provider 不合併週/月 K，不論哪個週期都只回日 K');
});
