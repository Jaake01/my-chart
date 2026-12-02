# 專案規格：my-chart（自用的類 TradingView 看盤網頁）

> 給 Claude Code 的說明：請先完整讀完這份文件，依照「階段」順序進行。
> 每一個階段結束都要停下來，等我（使用者）確認後才能繼續下一個階段。
> 對話和介面一律使用繁體中文。

---

## 0. 背景與目標

- 我想要一個**獨立**的網頁看盤工具，取代 TradingView 上的「看 K 線＋畫線＋寫註解」。
- 任何瀏覽器（電腦、手機）都能打開來看圖、畫線。
- 只需要**收盤後的日線資料**，不需要即時報價。
- 標的包含加密貨幣、美股、台股、指數；最終大約 50 檔，**試做只放 2 檔**：`BINANCE:BTCUSDT`、`2330.TW`。
- 回測是之後的獨立專案，這次**不做**。

---

## 1. 技術選型（已定案）

| 項目 | 選擇 | 備註 |
|---|---|---|
| 圖表底層 | **LuxAlgo Vela**（`npm install @luxalgo/vela`，Apache 2.0） | 2026-09 才發布，見下方警告 |
| 備案 | KLineChart v10.1.1 | 只有在 Vela 試做不合格時才改用 |
| 網頁託管 | GitHub Pages（repo 設成 **public**，免費方案的 Pages 需要 public） | |
| 資料更新 | GitHub Actions 每天排程執行 Python 腳本 | 失敗時的備案：家裡 Windows 電腦用工作排程器跑同一支腳本 |
| 畫線儲存 | Firebase Firestore + Google 登入 | **開一個新的 Firebase 專案**，不要跟 investment-dashboard 共用 |

### ⚠ 關於 Vela 的重要提醒
- Vela 比你的訓練資料還新。**寫任何 Vela 程式碼之前，先讀**：
  - repo README：https://github.com/LuxAlgo/Vela
  - 官方文件：https://docs.luxalgo.com/vela （至少看 drawing tools、data providers、persistence 這幾頁）
  - 安裝後的 `node_modules/@luxalgo/vela` 型別定義檔
- **不要猜 API**。文件沒寫的部分，就去讀原始碼或做小實驗確認，再告訴我結果。
- 授權條件：官方版本帶有的 Vela 標記要保留。

---

## 2. 階段一：Vela 試做（spike）——只驗證手感

**範圍**：一頁網頁，只放 BTCUSDT 日 K（可以先用 Vela 內建的 Binance provider，或用一份靜態 JSON 檔）。在本機跑，不用部署。

**讓我實測以下項目，並請你先自己驗證、回報每一項是「內建可用／要自己做／做不到」**：

1. 滾輪縮放：縮放中心是滑鼠位置，還是固定在最右邊？能不能設定？
2. 拖曳右側價格軸可以上下縮放；雙擊價格軸恢復自動縮放
3. 對數刻度切換
4. 磁吸（弱／強），按住 Ctrl 暫時切換成強磁吸
5. 快捷鍵 Alt+T 趨勢線、Alt+H 水平線、Alt+V 垂直線、Alt+F 斐波那契
6. callout 便利貼（帶箭頭指向某根 K 棒的文字框，可以多行、可以改顏色）
7. Shift＋點一下測量
8. 撤銷／重做、複製貼上、方向鍵微調、Delete 刪除
9. 畫線 `toJSON()` → 重新整理頁面 → `fromJSON()` 還原（這一步先存在 localStorage）
10. 能不能一鍵隱藏全部畫線（文件沒寫，要確認）
11. 日／週／月 K 切換：只給 Vela 日 K 資料的話，它會不會自己合併出週 K、月 K？不會的話就自己寫合併程式
12. 手機瀏覽器能不能用手指捲動、縮放、畫線

**交付**：可以在本機打開的試做頁＋上面 12 項的檢查表。
**停下來等我試用。** 我說 OK 才進入階段二；我說不行，就改用 KLineChart v10.1.1 重做階段一。

---

## 3. 階段二：資料管線

### 3.1 抓資料的腳本 `scripts/update_data.py`
- **加密貨幣**：`https://data-api.binance.vision/api/v3/klines`（這是幣安只提供公開市場資料的網址，不需要金鑰），`interval=1d`，從 2017-01-01 開始（BTCUSDT 實際從 2017-08-17 才有資料），每次最多 1000 根，要分頁抓。
- **美股／台股／指數**：`yfinance`，日 K，`auto_adjust=False`（價格只調整分割、不調整股利，跟 TradingView 預設一致），從 2017-01-01 開始。
- **時間戳**：一律用「交易日當天 UTC 00:00」的毫秒數，避免時區造成日期錯一天。
- **輸出**：`data/<代號>.json`，格式為 `{symbol, name, updated_at, bars:[{t,o,h,l,c,v}]}`。檔名裡不合法的字元（例如 `:`、`^`）要換掉。
- **只補新資料**（增量更新）：讀取現有檔案的最後日期，只抓那之後的資料。**另外每次都重抓最後 5 根**蓋掉舊的，用來修正前幾天可能不完整的資料。
- 每檔之間 sleep 2–3 秒，避免被 Yahoo 限流。
- 某一檔失敗就保留舊檔案、繼續下一檔，最後印出失敗清單；有任何一檔失敗，exit code 就不是 0。
- 代號清單放在 `symbols.json`：`[{symbol, name_zh, source: "binance"|"yahoo", market: "crypto"|"us"|"tw"|"index"}]`。中文名稱自己填，因為 Yahoo 只給英文名。

### 3.2 GitHub Actions `.github/workflows/update-and-deploy.yml`
- **排程**：每天兩次。台股收盤後約台灣時間 14:30（UTC 06:30）一次；美股收盤後約台灣時間早上 06:30（UTC 22:30）一次。另外要能手動觸發（`workflow_dispatch`）。
- 在 workflow 裡設定 `permissions: contents: write, pages: write, id-token: write`。
- ⚠ **用 GITHUB_TOKEN 推上去的 commit 不會觸發 GitHub Pages 重新部署**。所以「抓資料 → commit → 部署 Pages」要放在**同一個 workflow** 裡完成，不要寫成兩個 workflow 互相觸發。
- **第一次跑完要回報給我**：幣安的網址在 Actions 上會不會被擋（例如回傳 451）、Yahoo 會不會被限流。如果被擋，就改成「家裡 Windows 電腦用工作排程器跑 `update_data.py`，跑完自動 git push」，並附上設定步驟。

### 3.3 驗收
- 2 檔的最後 10 根 K 棒，開高低收和成交量都跟 TradingView 一致（我會自己對照）。
- 回報 2330.TW 從 Yahoo 實際抓到的最早日期。

---

## 4. 階段三：正式網頁（第一版功能）

### 4.1 版面（深色主題，參考 TradingView）
- **上方工具列**：代號、日／週／月 K 切換、對數刻度、磁吸開關、指標選單、截圖。
- **左側**：Vela 的畫線工具列。
- **右側**：自選清單（代號、中文名、最新收盤價、漲跌%；點一下就切換；可以新增和刪除，清單也存在 Firestore）。
- **主圖**：K 線；**副圖**：成交量。
- 台股成交量顯示成「張」（股數 ÷ 1000），其他市場維持原單位。
- 時間顯示用台灣時區。
- K 棒漲跌顏色：**綠漲紅跌**（跟 TradingView 預設一樣）。成交量柱、漲跌%也用同一套顏色。

### 4.2 指標（第一版）
- **主圖**：預設只顯示 K 線，不疊任何指標。
  - 指標選單裡要有 MA，週期預設 20 / 60 / 120 / 240（月線、季線、半年線、年線），**預設關閉**，需要時再打開。
- **副圖**（由上到下）：
  1. 成交量＋成交量均線（20 日均量）
  2. RSI（預設 14）
  3. MACD（預設 12 / 26 / 9）
- 每個指標的參數都可以修改；開關狀態和參數要記住（存在 Firestore 的使用者設定裡）。
- 副圖的高度可以拖曳調整，也可以收合。

### 4.3 畫線與註解
- 使用 Vela 內建的畫線工具。第一版至少要能用：趨勢線、射線、水平線、垂直線、平行通道、斐波那契回撤、矩形、日期＋價格區間、callout 便利貼、文字。
- 畫線**依代號分開儲存**，同一個代號在日／週／月 K 都看得到同一組畫線。
- 換週期之後畫線的位置不能跑掉（用時間＋價格定位，不要用 K 棒的序號）。

### 4.4 Firestore 儲存
- Google 登入（使用 `signInWithPopup`）。
- 資料結構建議：
  - `users/{uid}/drawings/{symbol}` → `{ doc: <toJSON() 的結果>, updated_at }`
  - `users/{uid}/settings/main` → 自選清單、指標設定、最後開啟的代號與週期
- 安全規則：只有 `request.auth.uid == uid` 才能讀寫自己的資料。
- 畫線有變動時自動存檔，加 debounce（停止操作約 1 秒後才寫入，減少寫入次數）。
- 沒登入或沒網路時先存在 localStorage，恢復後再同步上去。如果 localStorage 和 Firestore 的資料衝突，以 `updated_at` 比較新的那份為準。
- 另外提供「匯出／匯入 JSON」按鈕，當作手動備份。

### 4.5 驗收
- 電腦上畫線 → 手機打開同一個代號，看得到同樣的線。
- 重新整理頁面後，畫線、指標、自選清單都還在。
- 切換日／週／月 K 後，畫線位置正確。
- 手機瀏覽器可以正常看圖、捲動、縮放。

---

## 5. 之後再做（這次**不要**做）
- 擴充到約 50 檔（屆時再處理 Yahoo 限流、台股改用 FinMind 或證交所資料當備援）
- 更多指標：MACD、KD、成交量均線、Volume Profile（依價格區間統計成交量）、Minervini Trend Template
- 回測（另開專案，用 Python 的 Backtesting.py 或 vectorbt）

---

## 6. 開發原則
- 每個階段結束都要停下來，讓我驗收。
- 遇到文件沒寫清楚的地方，先做實驗確認，再告訴我結論；不要用猜的。
- 任何金鑰都不要寫進 repo。Firebase 的 web config 本來就是公開的，可以放；資料安全靠 Firestore 安全規則保護。
- 寫一份 README（繁體中文）：怎麼在本機啟動、怎麼新增代號、怎麼手動觸發資料更新。
