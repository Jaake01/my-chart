// 階段一試做用：從幣安公開市場資料 API 抓 BTCUSDT 日 K，寫成 data/BINANCE_BTCUSDT.json。
// 階段二會改用 Python 的 scripts/update_data.py 取代這支腳本。
import { writeFileSync, mkdirSync } from 'node:fs';

const BASE = 'https://data-api.binance.vision/api/v3/klines';
const START = Date.UTC(2017, 0, 1);

async function fetchAll(symbol) {
  const out = [];
  let startTime = START;
  for (;;) {
    const url = `${BASE}?symbol=${symbol}&interval=1d&limit=1000&startTime=${startTime}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
    const rows = await res.json();
    if (rows.length === 0) break;
    for (const r of rows) {
      out.push({ t: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5] });
    }
    if (rows.length < 1000) break;
    startTime = rows[rows.length - 1][0] + 1;
  }
  return out;
}

const bars = await fetchAll('BTCUSDT');
mkdirSync('data', { recursive: true });
writeFileSync(
  'data/BINANCE_BTCUSDT.json',
  JSON.stringify({ symbol: 'BINANCE:BTCUSDT', name: '比特幣', updated_at: new Date().toISOString(), bars }),
);
console.log(`寫入 ${bars.length} 根，${new Date(bars[0].t).toISOString().slice(0, 10)} ~ ${new Date(bars.at(-1).t).toISOString().slice(0, 10)}`);
