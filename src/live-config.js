// 股票即時報價的 Cloudflare Worker 網址（部署方式見 README「股票即時（Cloudflare Worker）」）。
// 空字串 = 不開股票即時，維持每天更新兩次的靜態資料。
// 例：'https://my-chart-live.<你的帳號>.workers.dev'
export const STOCK_LIVE_URL = 'https://my-chart-live.aa90154.workers.dev';

// 多久問一次 Worker（秒）。Worker 自己有 10 秒快取，設更短沒有意義。
export const STOCK_POLL_SECONDS = 15;
