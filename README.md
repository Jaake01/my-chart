# my-chart

自用的類 TradingView 看盤網頁（K 線、畫線、註解），圖表底層用 [Vela™](https://velacharts.dev)（LuxAlgo，Apache-2.0）。

規格見 [SPEC.md](SPEC.md)。目前進度：**階段二（資料管線）**。階段一試做的檢查表見 [SPIKE.md](SPIKE.md)。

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

## 資料

- 代號清單：`symbols.json`，每一檔是 `{ symbol, name_zh, source, market }`
  - `source`：`binance`（加密貨幣）或 `yahoo`（美股、台股、指數）
  - `market`：`crypto`、`us`、`tw`、`index`
- 資料檔：`data/<代號>.json`，格式 `{ symbol, name, updated_at, bars: [{ t, o, h, l, c, v }] }`
  - `t` 是交易日當天 UTC 00:00 的毫秒數；檔名裡的 `:`、`^` 等字元會換成 `_`

### 新增代號

1. 在 `symbols.json` 加一行，例如 `{ "symbol": "AAPL", "name_zh": "蘋果", "source": "yahoo", "market": "us" }`
   - 代號寫法跟 Yahoo Finance 網址上的一樣：台股 `2330.TW`、上櫃 `6488.TWO`、指數 `^TWII`、`^GSPC`
   - 加密貨幣寫 `BINANCE:ETHUSDT`
2. 本機先試抓一次（會從 2017-01-01 抓起）：

   ```bash
   pip install -r requirements.txt
   python scripts/update_data.py AAPL
   ```

3. commit `symbols.json` 和新的 `data/*.json`，push 到 `main`。

### 在本機更新資料

```bash
python scripts/update_data.py
```

只抓每檔最後 5 根之後的資料（並重抓最後 5 根蓋掉舊的）。`--full` 從頭重抓，`--dry-run` 只抓不寫檔。任何一檔失敗，exit code 不是 0，失敗的檔案保留舊資料。

### 自動更新與部署（GitHub Actions）

`.github/workflows/update-and-deploy.yml` 每天跑兩次：台灣時間 14:30（台股收盤後）、06:30（美股收盤後）。流程：抓資料 → commit → build 網頁 → 部署到 GitHub Pages，全部在同一個 workflow 裡。

**手動觸發**：GitHub repo 頁面 → Actions → 左邊選 `update-and-deploy` → 右邊 `Run workflow` → 選 `main` → `Run workflow`。

**第一次使用前要設定一次**：repo 頁面 → Settings → Pages → Build and deployment 的 Source 選 **GitHub Actions**。

網址：https://jaake01.github.io/my-chart/

## 授權

圖表左下角的 Vela™ 標記依照 Vela 的 NOTICE 規定保留。
