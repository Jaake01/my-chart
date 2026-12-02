# my-chart

自用的類 TradingView 看盤網頁（K 線、畫線、註解），圖表底層用 [Vela™](https://velacharts.dev)（LuxAlgo，Apache-2.0）。

規格見 [SPEC.md](SPEC.md)。目前進度：**階段一（Vela 試做）**，檢查表見 [SPIKE.md](SPIKE.md)。

## 本機啟動

需要 Node.js 20 以上。

```bash
npm install
npm run dev
```

打開 http://localhost:5173 。

手機測試：手機跟電腦連同一個 Wi-Fi，用手機瀏覽器開 `http://<電腦的區網 IP>:5173`（啟動時終端機會列出 Network 網址）。

## 試做頁的功能

- 上方「試做面板」：切換滾輪縮放中心、一鍵隱藏全部畫線、手動存檔／讀檔、清除畫線。
- 畫線變動 1 秒後會自動存到瀏覽器的 localStorage，重新整理頁面會自動還原。
- 網址加 `?noagg`：實驗模式，provider 不合併週／月 K（用來確認 Vela 自己不會合併）。
- 按 `?` 可看全部快捷鍵；Alt+F 是自己加的斐波那契回撤快捷鍵。

## 更新試做資料

```bash
node scripts/spike_fetch_btc.mjs
```

會重抓 BTCUSDT 日 K，寫到 `data/BINANCE_BTCUSDT.json`。階段二會換成 Python 的 `scripts/update_data.py`。

## 授權

圖表左下角的 Vela™ 標記依照 Vela 的 NOTICE 規定保留。
