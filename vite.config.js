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

export default defineConfig({
  base: './', // GitHub Pages 的網址是 /my-chart/，用相對路徑就不用寫死 repo 名稱
  plugins: [copyData()],
  server: { host: true, port: 5173 },
  preview: { host: true, port: 4173 },
});
