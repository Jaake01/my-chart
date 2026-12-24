// 自選清單「依類別自動分類」用的類別表（清單 ⋯ 選單 → 依類別自動分類）。
// 依這裡的順序把清單裡還沒分區段的代號分進各區段；同一類裡維持原本的先後順序。
// 不在表裡的代號（例如之後新加、還沒歸類的）放到最後的「其他」。
// 類別名稱跟參考清單（presetLists.js）一致，兩邊看起來才不會打架。

export const CATEGORIES = [
  { section: '加密貨幣', symbols: ['BINANCE:BTCUSDT', 'BINANCE:ETHUSDT', 'BINANCE:BNBUSDT', 'BINANCE:SOLUSDT'] },
  { section: '加密概念股', symbols: ['MSTR', 'STRC', 'CRCL', 'COIN', 'HOOD'] },
  { section: '美股指數', symbols: ['^GSPC', '^NDX', '^SOX'] },
  { section: '指數 ETF', symbols: ['QQQ', 'SPY'] },
  { section: '匯率', symbols: ['TWD=X', 'DX-Y.NYB', 'JPY=X'] },
  { section: '利率與原物料', symbols: ['^TNX', '^TYX', '^VIX', 'GC=F', 'CL=F'] },
  {
    section: '半導體',
    symbols: ['NVDA', 'AVGO', 'AMD', 'ARM', 'MRVL', 'MU', 'ASML', 'QCOM', 'INTC', 'TXN', 'ADI', 'MCHP', 'NXPI', 'ON', 'MPWR', 'CDNS', 'SNPS', 'AMAT', 'LRCX', 'KLAC', 'TER', 'ENTG', 'MKSI', 'ONTO', 'FORM', 'ACLS', 'KLIC', 'AMKR'],
  },
  { section: '科技巨頭', symbols: ['AAPL', 'MSFT', 'GOOGL', 'AMZN', 'META', 'TSLA'] },
  { section: 'AI 軟體與雲端', symbols: ['PLTR', 'ORCL', 'ANT', 'CRWV'] },
  { section: '軟體與網路平台', symbols: ['ADBE', 'CRM', 'NOW', 'INTU', 'ADSK', 'WDAY', 'PANW', 'FTNT', 'NFLX', 'BKNG', 'EBAY', 'PINS', 'UBER', 'ABNB', 'EXPE'] },
  { section: '科技硬體與網通', symbols: ['DELL', 'HPE', 'HPQ', 'IBM', 'ANET', 'CSCO', 'CIEN', 'COHR', 'LITE', 'GLW', 'APH', 'MSI'] },
  { section: '金融', symbols: ['BRK-B'] },
  {
    section: '電力與工業',
    symbols: ['VRT', 'ETN', 'CEG', 'ROK', 'GEV', 'EMR', 'HUBB', 'AME', 'PH', 'NVT', 'JCI', 'PWR', 'VST', 'NEE', 'DUK', 'SO', 'AEP', 'EXC', 'D', 'NRG', 'SRE', 'XEL', 'ED', 'GE', 'CAT', 'BA', 'SPCX', 'XOM'],
  },
  // 台股放一起（使用者習慣這樣看），不拆進半導體、電力
  { section: '台股', symbols: ['^TWII', '0050.TW', '0056.TW', '2330.TW', '2308.TW', '2454.TW', '3711.TW', '2345.TW', '3017.TW', '3324.TWO', '2301.TW'] },
];

/** 沒改過名字的區段（「新增區段」的預設標題）：當成還沒分類，分類時拆掉重分 */
export const PLACEHOLDER_SECTION = '新區段';

const OTHER = '其他';
const catOf = new Map(CATEGORIES.flatMap((c, i) => c.symbols.map((s) => [s, i])));

/**
 * 清單項目（代號字串和區段混在一起）→ 依類別分好的項目。
 * - 已經放在某個有取名字的區段底下的代號（使用者自己分好的）原封不動，區段順序也不動。
 * - 還沒有區段的代號（清單最上面、第一個區段之前的那些），以及標題還是預設「新區段」的區段裡的代號，依類別分組
 *   （「新區段」標題本身拿掉）：
 *   類別名稱跟現有區段同名就接在那個區段最後面，否則照類別順序新增區段，放在現有區段後面。
 * @param {(string|{section:string,id:string,collapsed?:boolean})[]} items
 * @param {() => string} newId
 */
export function groupByCategory(items, newId) {
  const isSec = (it) => typeof it === 'object' && it !== null && 'section' in it;
  // 拆成：[沒有區段的代號] + [[區段, ...代號]]
  const loose = [];
  const blocks = [];
  for (const it of items) {
    if (isSec(it)) blocks.push([it]);
    else if (blocks.length && blocks.at(-1)[0].section !== PLACEHOLDER_SECTION) blocks.at(-1).push(it);
    else loose.push(it);
  }
  const buckets = CATEGORIES.map(() => []);
  const other = [];
  for (const sym of loose) {
    const i = catOf.get(sym);
    (i == null ? other : buckets[i]).push(sym);
  }
  const groups = CATEGORIES.map((c, i) => [c.section, buckets[i]]);
  groups.push([OTHER, other]);
  const kept = blocks.filter((b) => b[0].section !== PLACEHOLDER_SECTION);
  for (const [section, syms] of groups) {
    if (!syms.length) continue;
    const same = kept.find((b) => b[0].section === section);
    if (same) same.push(...syms);
    else kept.push([{ section, id: newId() }, ...syms]);
  }
  return kept.flat();
}
