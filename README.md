# my-chart

自用的類 TradingView 看盤網頁（K 線、畫線、註解），圖表底層用 [Vela™](https://velacharts.dev)（LuxAlgo，Apache-2.0）。

規格見 [SPEC.md](SPEC.md)。目前進度：**階段三（正式網頁第一版）**。階段一試做的檢查表見 [SPIKE.md](SPIKE.md)。

網址：https://jaake01.github.io/my-chart/

## 本機啟動

需要 Node.js 20 以上。

```bash
npm install
npm run dev
```

打開 http://localhost:5173 。

手機測試：手機跟電腦連同一個 Wi-Fi，用手機瀏覽器開 `http://<電腦的區網 IP>:5173`（啟動時終端機會列出 Network 網址）。

## 功能

- **上方工具列**：代號、日／週／月（1D / 1W / 1M）、對數刻度、磁吸（關 → 弱 → 強）、指標選單、復原／重做；右邊是隱藏全部畫線、匯出／匯入 JSON、側邊面板、截圖、全螢幕、Google 登入。
- **左側**：Vela 的畫線工具列。快捷鍵 Alt+T 趨勢線、Alt+H 水平線、Alt+V 垂直線、Alt+F 斐波那契；按 `?` 看全部快捷鍵。
- **右側**：自選清單（代號、中文名、最新收盤、漲跌%），點一下切換，下方可新增、滑過去按 ✕ 刪除。手機版在右下「⋯」選單裡。
- **副圖**：成交量＋20 日均量、RSI(14)、MACD(12,26,9)。拖曳分隔線調高度、雙擊副圖最大化、副圖標題的按鈕可以收合。
- **主圖均線**：指標選單搜尋「均線 MA」，一次加入 20 / 60 / 120 / 240 四條，每條可以在設定裡開關、改週期和顏色。
- **點選物件（K 線、指標）**：滑鼠移到 K 線或指標的線／柱子上會變手指；點一下選取（自訂指標線上出現藍色小圓圈、圖例那一列標亮），點兩下打開它的設定，右鍵選單最上面有「指標設定／隱藏此指標／移除此指標」（K 線是「K 線樣式設定」）。選取指標後按 Delete 移除、Esc 取消選取。點兩下空白處仍是 Vela 原本的「放大這個窗格」。
- 台股成交量顯示成「張」；時間用台灣時區；綠漲紅跌。
- **畫線依代號分開存**，日／週／月看到同一組畫線（用時間＋價格定位）。
- **儲存**：畫線、指標設定、自選清單、最後開啟的代號與週期，都先存在這台瀏覽器（localStorage），登入 Google 後自動同步到 Firestore（停止操作 1 秒後寫入）。沒登入或沒網路時只存在本機，恢復後再補傳；兩邊衝突時以 `updated_at` 比較新的為準。
- **匯出／匯入 JSON**：所有代號的畫線＋設定，當作手動備份。
- **加密貨幣即時更新**：Binance 的代號開啟時，先用 Binance REST 補上 `data/*.json` 之後的 K 棒，再用 WebSocket 即時更新最新一根（日／週／月 K 都有），右側清單的價格和漲跌% 也會跟著跳。Binance 的公開行情有開 CORS，瀏覽器直接連，不需要後端（`src/binanceLive.js`）。股票仍然是每天更新兩次的靜態資料。

## Firebase 設定（第一次）

1. 到 https://console.firebase.google.com/ → 新增專案（**新開一個**，不要跟 investment-dashboard 共用）。Google Analytics 可以不開。
2. 專案首頁 → 新增應用程式 → 網頁（`</>`）→ 取個名字 → 註冊，會看到一段 `firebaseConfig = { apiKey: ..., authDomain: ..., projectId: ..., ... }`。
3. 把這段貼到 `src/firebase-config.js`，取代 `export const firebaseConfig = null;`（這組值本來就是公開的，可以 commit）。
4. 左側 Build → **Authentication** → 開始使用 → 登入方式選 **Google** → 啟用 → 儲存。
5. Authentication → 設定 → **已授權網域** → 新增 `jaake01.github.io`（`localhost` 預設已有）。
6. 左側 Build → **Firestore Database** → 建立資料庫 → 地區選 `asia-east1`（台灣）→ 以「正式版模式」開始。
7. Firestore → **規則** 分頁 → 貼上 repo 裡 `firestore.rules` 的內容 → 發布。

資料結構：`users/{uid}/drawings/{代號}`、`users/{uid}/settings/main`，內容是 JSON 字串（Firestore 不接受陣列裡的陣列）。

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

3. commit `symbols.json` 和新的 `data/*.json`，push 到 `main`。新代號會自動出現在自選清單的「新增」選單裡。

### 在本機更新資料

```bash
python scripts/update_data.py
```

另外會產生 `data/_summary.json`（每檔最後兩根收盤，給自選清單用）。

只抓每檔最後 5 根之後的資料（並重抓最後 5 根蓋掉舊的）。`--full` 從頭重抓，`--dry-run` 只抓不寫檔。任何一檔失敗，exit code 不是 0，失敗的檔案保留舊資料。

### 自動更新與部署（GitHub Actions）

`.github/workflows/update-and-deploy.yml` 每天跑兩次：台灣時間 14:30（台股收盤後）、06:30（美股收盤後）。流程：抓資料 → commit → build 網頁 → 部署到 GitHub Pages，全部在同一個 workflow 裡。程式合併到 `main` 時也會自動跑一次，讓新版網頁馬上上線。

**手動觸發**：GitHub repo 頁面 → Actions → 左邊選 `update-and-deploy` → 右邊 `Run workflow` → 選 `main` → `Run workflow`。

**第一次使用前要設定一次**：repo 頁面 → Settings → Pages → Build and deployment 的 Source 選 **GitHub Actions**。

網址：https://jaake01.github.io/my-chart/

## 授權

圖表左下角的 Vela™ 標記依照 Vela 的 NOTICE 規定保留。
