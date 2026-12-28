import { cpSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// build 完把 data/ 複製進 dist/，GitHub Pages 上的網址就是 ./data/<代號>.json
const copyData = () => ({
  name: 'copy-data',
  closeBundle() {
    if (existsSync('data')) cpSync('data', resolve('dist', 'data'), { recursive: true });
  },
});

// 時間軸跟 TradingView 一樣盡量「一個月一格」（刻度文字和直的格線都是）。
// Vela 會依畫面上的時間跨度挑刻度：大約超過 8 個月就跳成一季一格，而且沒有設定可以改，
// 所以建置時改它一行：放得下的話（跨度 ≤ 約 13 個月）一律用月；跨度兩個半月以上、原本是週的也改成月；
// 跨度在約 2 年半以內、原本只剩年份的改成每季一格。
// 刻度文字太擠時 Vela 本來就會自動跳過放不下的。
// 升級 Vela 後這段程式對不上會直接建置失敗（不會悄悄失效），到時要重新確認。
const VELA_TICK_FROM = 'const step = pickStep(span / Math.max(1, target));';
const VELA_TICK_TO =
  'let step = pickStep(span / Math.max(1, target));' +
  ' if (step > MONTH && step < YEAR && span <= Math.max(8, target) * 1.6 * MONTH) step = MONTH;' +
  ' else if (step < MONTH && span >= 75 * DAY) step = MONTH;' +
  ' else if (step >= YEAR && span <= Math.max(8, target) * 4 * MONTH) step = 3 * MONTH;';
const monthTicks = () => ({
  name: 'vela-month-ticks',
  enforce: 'pre',
  transform(code, id) {
    if (!/@luxalgo[\\/]vela[\\/]dist[\\/]chunk-[^\\/]+\.js(\?|$)/.test(id) || !code.includes('function timeTickCandidates(')) return null;
    if (!code.includes(VELA_TICK_FROM)) throw new Error('vela-month-ticks：Vela 的時間刻度程式改了，請更新 vite.config.js');
    return { code: code.replace(VELA_TICK_FROM, VELA_TICK_TO), map: null };
  },
});

// 固定範圍成交量分布（FRVP）的 VAH／VAL／POC／發展中 POC／發展中價值區：每條線可以各自選粗細；底框可以選顏色。
// Vela 的設定視窗只有開關、顏色、線型，粗細全部共用同一個 style.lineWidth，所以建置時改兩處：
//   1. 設定視窗每一列在線型選單前面加一個粗細選單（存在 frvp.vahWidth 等欄位，跟著畫線一起存檔、同步）
//   2. 畫線時用各自的粗細；沒設過的維持原本的寬度
// 升級 Vela 後對不上會直接建置失敗，到時要重新確認。
const FRVP_WIDTH_PATCHES = [
  ['hLine = (show, color, style, y) => {', 'hLine = (show, color, style, y, lw = w) => {'],
  ['this.stroke(ctx, { lineColor: color, lineWidth: w, lineStyle: style }, () => {', 'this.stroke(ctx, { lineColor: color, lineWidth: lw, lineStyle: style }, () => {'],
  ['hLine(s.showVah, s.vahColor, s.vahStyle, L.vahY);', 'hLine(s.showVah, s.vahColor, s.vahStyle, L.vahY, s.vahWidth ?? w);'],
  ['hLine(s.showVal, s.valColor, s.valStyle, L.valY);', 'hLine(s.showVal, s.valColor, s.valStyle, L.valY, s.valWidth ?? w);'],
  ['s.pocStyle, L.pocY);', 's.pocStyle, L.pocY, s.pocWidth ?? w);'],
  ['lineWidth: devW,\n        lineStyle: s.developingPocStyle', 'lineWidth: s.developingPocWidth ?? devW,\n        lineStyle: s.developingPocStyle'],
  ['{ lineColor: s.developingVaColor, lineWidth: devW,', '{ lineColor: s.developingVaColor, lineWidth: s.developingVaWidth ?? devW,'],
  ['const levelRow = (label, showPath, colorPath, stylePath) => {', 'const levelRow = (label, showPath, colorPath, stylePath, widthPath) => {'],
  [
    'row2.append(sw.el, lbl, col.el, style.el);',
    'const lw = buildFieldControl({ kind: "width", theme, get: () => s[widthPath] ?? 1,' +
      ' onChange: (v) => actions.patch({ [`frvp.${widthPath}`]: v }) });' +
      ' row2.append(sw.el, lbl, col.el, lw.el, style.el);',
  ],
  ['"vahColor", "vahStyle");', '"vahColor", "vahStyle", "vahWidth");'],
  ['"valColor", "valStyle");', '"valColor", "valStyle", "valWidth");'],
  ['"pocColor", "pocStyle");', '"pocColor", "pocStyle", "pocWidth");'],
  ['"developingPocColor", "developingPocStyle");', '"developingPocColor", "developingPocStyle", "developingPocWidth");'],
  ['"developingVaColor", "developingVaStyle");', '"developingVaColor", "developingVaStyle", "developingVaWidth");'],
  // 後面那塊淺色底框（frvpBox.js 畫的）的顏色，存在 frvp.boxColor；顏色可以調透明度，調到全透明就等於不顯示
  ['get: () => styleOf()[path],', 'get: () => styleOf()[path] ?? (path === "boxColor" ? "rgba(120, 144, 200, 0.10)" : void 0),'],
  ['colorRow(t10(TEXT8.valueAreaDown), "vaDownColor");', 'colorRow(t10(TEXT8.valueAreaDown), "vaDownColor"); colorRow("底框", "boxColor");'],
];
const frvpWidths = () => ({
  name: 'vela-frvp-widths',
  enforce: 'pre',
  transform(code, id) {
    if (!/@luxalgo[\\/]vela[\\/]dist[\\/]chunk-[^\\/]+\.js(\?|$)/.test(id) || !code.includes('const levelRow = (label, showPath')) return null;
    for (const [from, to] of FRVP_WIDTH_PATCHES) {
      if (code.split(from).length !== 2) throw new Error(`vela-frvp-widths：Vela 的 FRVP 程式改了，請更新 vite.config.js（${from}）`);
      code = code.replace(from, to);
    }
    return { code, map: null };
  },
});

// 策略回測的買賣點（src/backtest/panel.js）：Vela 的原生指標輸出沒有把 trades（買賣箭頭）傳下去，
// 只有 Pine 引擎能用。建置時在原生指標轉成畫面資料的地方補上 trades，畫法和 Pine 策略的一樣。
// 升級 Vela 後對不上會直接建置失敗。
const NATIVE_TRADES_FROM = '...out.tables ? { tables: out.tables } : {},\n      inputs: d.inputsSchema(),';
const NATIVE_TRADES_TO = '...out.tables ? { tables: out.tables } : {},\n      ...out.trades ? { trades: out.trades } : {},\n      inputs: d.inputsSchema(),';
const nativeTrades = () => ({
  name: 'vela-native-trades',
  enforce: 'pre',
  transform(code, id) {
    if (!/@luxalgo[\\/]vela[\\/]dist[\\/]chunk-[^\\/]+\.js(\?|$)/.test(id) || !code.includes('inputs: d.inputsSchema(),')) return null;
    if (code.split(NATIVE_TRADES_FROM).length !== 2) throw new Error('vela-native-trades：Vela 的原生指標程式改了，請更新 vite.config.js');
    return { code: code.replace(NATIVE_TRADES_FROM, NATIVE_TRADES_TO), map: null };
  },
});

// 美股盤前／盤後／夜盤時，價格軸上的「最新價」標籤和虛線改用那個時段的最新價（src/extCandle.js 提供）。
// Vela 這兩處（標籤佔的位置、畫標籤與虛線）都直接用最後一根 K 棒的收盤價，沒有設定可以換，所以建置時改：
// globalThis.__mcLastPrice(scene) 回傳一根「假的最後一根」（只換開盤＝正規收盤、收盤＝延長時段價）就用它，沒有就照原本。
// 正式 K 棒資料完全不動。升級 Vela 後對不上會直接建置失敗。
const LAST_PRICE_PATCHES = [
  [
    'const last = scene.bars[n - 1];\n    const y = coords.priceToY(last.close, pricePane.scale, pricePane.bounds);\n    if (y < pricePane.bounds.top || y > pricePane.bounds.top + pricePane.bounds.height) return null;',
    'const last = globalThis.__mcLastPrice?.(scene) ?? scene.bars[n - 1];\n    const y = coords.priceToY(last.close, pricePane.scale, pricePane.bounds);\n    if (y < pricePane.bounds.top || y > pricePane.bounds.top + pricePane.bounds.height) return null;',
  ],
  [
    'const last = scene.bars[n - 1];\n    const y = coords.priceToY(last.close, pricePane.scale, pricePane.bounds);\n    if (y < pricePane.bounds.top || y > pricePane.bounds.top + pricePane.bounds.height) return;',
    'const last = globalThis.__mcLastPrice?.(scene) ?? scene.bars[n - 1];\n    const y = coords.priceToY(last.close, pricePane.scale, pricePane.bounds);\n    if (y < pricePane.bounds.top || y > pricePane.bounds.top + pricePane.bounds.height) return;',
  ],
  // 延長時段時，標籤多一行「漲跌%」（對正規收盤）：globalThis.__mcLastSub(scene) 回傳文字就多畫一行，佔的高度也跟著加
  [
    'return { top: y - 8, height: scene.showPriceLabel && countdown ? 32 : 16, fixed: true };',
    'return { top: y - 8, height: (scene.showPriceLabel && countdown ? 32 : 16) + (scene.showPriceLabel && globalThis.__mcLastSub?.(scene) ? 16 : 0), fixed: true };',
  ],
  [
    '    if (showLabel && cdText !== null) {\n      const w2 =',
    '    const mcSub = showLabel ? globalThis.__mcLastSub?.(scene) : null;\n' +
      '    if (mcSub) {\n' +
      '      const lines = cdText !== null ? [priceText, mcSub, cdText] : [priceText, mcSub];\n' +
      '      const w3 = Math.max(...lines.map((t) => ctx.measureText(t).width)) + PAD;\n' +
      '      ctx.fillStyle = color;\n' +
      '      ctx.fillRect(x, y - 8, w3, 16 * lines.length);\n' +
      '      ctx.fillStyle = textColor;\n' +
      '      ctx.textAlign = "left";\n' +
      '      lines.forEach((t, i) => ctx.fillText(t, x + PAD / 2, y + 16 * i));\n' +
      '      ctx.textAlign = "start";\n' +
      '      return;\n' +
      '    }\n' +
      '    if (showLabel && cdText !== null) {\n      const w2 =',
  ],
];
const extLastPrice = () => ({
  name: 'vela-ext-last-price',
  enforce: 'pre',
  transform(code, id) {
    if (!/@luxalgo[\\/]vela[\\/]dist[\\/]chunk-[^\\/]+\.js(\?|$)/.test(id) || !code.includes('drawPriceLineAndCountdown(')) return null;
    for (const [from, to] of LAST_PRICE_PATCHES) {
      if (code.split(from).length !== 2) throw new Error('vela-ext-last-price：Vela 的最新價標籤程式改了，請更新 vite.config.js');
      code = code.replace(from, to);
    }
    return { code, map: null };
  },
});

// 圖例代號後面的「· LOCAL · 1D」：LOCAL 是資料來源（本機 JSON）的內部名稱，對使用者沒有意義。
// Vela 沒有設定可以關，所以建置時改成先問 globalThis.__mcVenue(provider)（main.js 提供），回傳空字串就不顯示。
const VENUE_FROM = 'this.metaEl.textContent = `${provider ? `· ${provider.toUpperCase()} ` : ""}· ${timeframeLabel(timeframe, this.i18n)}`;';
const VENUE_TO = 'const mcVenue = globalThis.__mcVenue ? globalThis.__mcVenue(provider) : provider;' +
  ' this.metaEl.textContent = `${mcVenue ? `· ${mcVenue.toUpperCase()} ` : ""}· ${timeframeLabel(timeframe, this.i18n)}`;';
const hideVenue = () => ({
  name: 'vela-hide-venue',
  enforce: 'pre',
  transform(code, id) {
    if (!/@luxalgo[\\/]vela[\\/]dist[\\/]chunk-[^\\/]+\.js(\?|$)/.test(id) || !code.includes('setMeta(timeframe, provider) {')) return null;
    if (code.split(VENUE_FROM).length !== 2) throw new Error('vela-hide-venue：Vela 的圖例程式改了，請更新 vite.config.js');
    return { code: code.replace(VENUE_FROM, VENUE_TO), map: null };
  },
});

export default defineConfig({
  base: './', // GitHub Pages 的網址是 /my-chart/，用相對路徑就不用寫死 repo 名稱
  plugins: [monthTicks(), frvpWidths(), extLastPrice(), hideVenue(), nativeTrades(), copyData()],
  optimizeDeps: { exclude: ['@luxalgo/vela'] }, // 開發模式也要經過 monthTicks（預先打包的套件不會走 transform）
  server: { host: true, port: 5173 },
  preview: { host: true, port: 4173 },
});
