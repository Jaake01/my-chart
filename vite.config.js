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

export default defineConfig({
  base: './', // GitHub Pages 的網址是 /my-chart/，用相對路徑就不用寫死 repo 名稱
  plugins: [monthTicks(), copyData()],
  optimizeDeps: { exclude: ['@luxalgo/vela'] }, // 開發模式也要經過 monthTicks（預先打包的套件不會走 transform）
  server: { host: true, port: 5173 },
  preview: { host: true, port: 4173 },
});
