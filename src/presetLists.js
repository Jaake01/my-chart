// 預設的「參考清單」：使用者第一次看到這些代號時自動建立（見 main.js normalizeSettings）。
// 這些代號不會像其他 symbols.json 新代號一樣自動加到第一個清單。
export const REF_LIST = {
  id: 'ref',
  name: '參考清單',
  groups: [
    { section: '指數 ETF', symbols: ['QQQ', 'SPY'] },
    { section: '半導體', symbols: ['AMD', 'QCOM', 'INTC', '2454.TW', 'TXN', 'ADI', 'MCHP', 'NXPI', 'ON', 'MPWR', 'CDNS', 'SNPS', 'AMAT', 'LRCX', 'KLAC', 'TER', 'ENTG', 'MKSI', 'ONTO', 'FORM', 'ACLS', 'KLIC', 'AMKR', '3711.TW'] },
    { section: '科技硬體與網通', symbols: ['AAPL', 'DELL', 'HPE', 'HPQ', 'IBM', 'CRWV', 'ANET', 'CSCO', 'CIEN', 'COHR', 'LITE', 'GLW', 'APH', 'MSI', '2345.TW', '3017.TW', '3324.TWO', '2301.TW'] },
    { section: '軟體與網路平台', symbols: ['ADBE', 'CRM', 'NOW', 'INTU', 'ADSK', 'WDAY', 'PANW', 'FTNT', 'NFLX', 'BKNG', 'EBAY', 'PINS', 'UBER', 'ABNB', 'EXPE'] },
    { section: '金融', symbols: ['COIN', 'HOOD', 'BRK-B'] },
    { section: '電力與工業', symbols: ['GEV', 'EMR', 'HUBB', 'AME', 'PH', 'NVT', 'JCI', 'PWR', 'VST', 'NEE', 'DUK', 'SO', 'AEP', 'EXC', 'D', 'NRG', 'SRE', 'XEL', 'ED', 'GE', 'CAT', 'BA', 'SPCX', 'XOM'] },
  ],
};
