// 價格警示的瀏覽器推播：網頁關掉時，Cloudflare Worker（worker/stock-live.js）每分鐘檢查價格，碰到就送推播到這裡。
// 這個檔案只負責顯示通知、點通知打開網頁，不快取任何東西（網頁和資料照舊從網路讀）。

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let msg = {};
  try { msg = e.data ? e.data.json() : {}; } catch { msg = { body: e.data?.text() }; }
  e.waitUntil(self.registration.showNotification(msg.title || '價格警示', {
    body: msg.body || '',
    tag: msg.tag || undefined,
    icon: 'icon-192.png',
    badge: 'icon-192.png',
    data: { url: msg.url || self.registration.scope, symbol: msg.symbol || null },
    requireInteraction: msg.tag !== 'test',
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const { url, symbol } = e.notification.data || {};
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find((w) => w.url.startsWith(self.registration.scope));
    if (win) {
      await win.focus();
      if (symbol) win.postMessage({ type: 'mc-goto', symbol });
      return;
    }
    await self.clients.openWindow(symbol ? `${url}#symbol=${encodeURIComponent(symbol)}` : url);
  })());
});
