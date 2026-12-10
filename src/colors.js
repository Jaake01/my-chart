// 全站共用的漲跌（綠漲紅跌）顏色。改這裡就會套到 K 棒、圖例、自選清單、量柱、清算圖。
export const UP = '#0ecb81';
export const DOWN = '#f6465d';

// 以前的預設色（TradingView 預設）。指標設定會把顏色存起來，所以存著舊預設色的一律當成「沒改過」換成新色；使用者自己挑的顏色照舊。
const OLD = { '#089981': UP, '#22ab94': UP, '#f23645': DOWN };
export const fresh = (c, fallback) => {
  if (!c) return fallback;
  const m = /^(#[0-9a-f]{6})([0-9a-f]{2})?$/i.exec(c);
  return m && OLD[m[1].toLowerCase()] ? OLD[m[1].toLowerCase()] + (m[2] ?? '') : c;
};
