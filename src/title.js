// 瀏覽器分頁標題：「BTCUSDT 49,360.39 ▲0.03% · my-chart」，跟 TradingView 一樣切到別的分頁也看得到價格。
// 價格跟著即時報價更新（最多每秒改一次，避免分頁標題一直閃）。

const BASE = document.title || 'my-chart';

/**
 * current()：{ sym, label } 目前代號；quote(sym)：{ c, prev }；fmt(v, sym)：價格格式
 * onLive(f(sym))：即時報價；onSymbol(f)：換代號
 */
export function setupTitle({ current, quote, fmt, onLive, onSymbol }) {
  let timer = null;
  const update = () => {
    timer = null;
    const { sym, label } = current();
    if (!label) { document.title = BASE; return; }
    const q = quote(sym);
    if (!Number.isFinite(q?.c)) { document.title = `${label} · ${BASE}`; return; }
    const pct = Number.isFinite(q.prev) && q.prev ? ((q.c - q.prev) / q.prev) * 100 : null;
    const chg = pct == null ? '' : ` ${pct >= 0 ? '▲' : '▼'}${Math.abs(pct).toFixed(2)}%`;
    document.title = `${label} ${fmt(q.c, sym)}${chg} · ${BASE}`;
  };
  const soon = () => { if (!timer) timer = setTimeout(update, 1000); };
  onLive((sym) => { if (sym === current().sym) soon(); });
  onSymbol(update);
  update();
  setTimeout(update, 3000); // 最後收盤（_summary.json）載入後再補一次
}
