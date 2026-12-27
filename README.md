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

- **上方工具列**：代號、比較商品（⊕）、日／週／月（1D / 1W / 1M）、圖表類型（K 線／線圖／平均 K…）、對數刻度、磁吸（關 → 弱 → 強）、指標選單、復原／重做；右邊是價格警示（鈴鐺）、K 線回放、隱藏全部畫線、側邊面板、截圖、全螢幕、帳號選單。
- **帳號選單**（右上角人像）：登入狀態、同步狀態（綠＝全部已同步、橘＝有修改待上傳或還沒登入、紅＝同步失敗），立即同步（Ctrl+S）、匯出／匯入 JSON 備份、登入／登出。
- **價格警示**：按鈴鐺輸入價格（比現價高＝漲破、低＝跌破），或在圖上按右鍵「在這個價位新增價格警示」，或 Alt+A（十字線所在價位）。圖上畫橘色虛線＋標籤；觸發時跳提示、系統通知（第一次會問要不要允許）、提示音，然後從清單移除、記在「最近觸發」。清單跟著設定同步到雲端。網頁開著（可以在背景分頁）時由網頁檢查；設定好 Worker 後，網頁關掉也會傳 Telegram（見下方「價格警示推播到 Telegram」，`src/alerts.js`）。
- **K 線回放**：右上角回放按鈕（或 Alt+Shift+R）→ 在圖上點一下 K 棒當起點，或按「隨機起點」；圖上也可以按右鍵「從這根 K 棒開始回放」。控制列可以播放／暫停（Shift+空白鍵）、下一根（Shift+→）、調速度（0.5x～20x）、重選起點、結束。用的是 Vela 內建的回放引擎（`src/replay.js`）。
- **分頁標題**顯示代號、最新價、漲跌%（例如「BTCUSDT 49,360 ▲0.03%」），切到別的分頁也看得到。
- **可以加到手機桌面**（PWA）：Safari「分享 → 加入主畫面」、Chrome「安裝應用程式」，開起來是全螢幕、沒有網址列。
- **左側**：Vela 的畫線工具列。快捷鍵 Alt+T 趨勢線、Alt+H 水平線、Alt+V 垂直線、Alt+F 斐波那契、Alt+B 固定範圍成交量分布；按 `?` 看全部快捷鍵。
- **右側自選清單**（樣子參考 TradingView）：每列有商品圖示、代號、最新價、漲跌%（中文名在滑鼠提示裡，搜尋時也看得到），點一下切換。手機版在右下「⋯」選單裡。
  - **多個清單**：點上方清單名稱 ▾（或 ⋯）切換、新增、複製、重新命名、刪除清單。
  - **區段（分類標題）**：清單選單裡「新增區段」，或在某一列按右鍵「在這上面插入區段」。點區段標題收合／展開，右鍵重新命名或刪除。
  - **依類別自動分類**：清單選單（清單名稱 ▾）裡「依類別自動分類…」。還沒放進區段的代號會依類別（加密貨幣、半導體、電力與工業…）分進區段；已經自己取名的區段和順序不動；標題還是預設「新區段」的區段會拆掉重分。類別表在 `src/categories.js`，新增代號時記得順便歸類，不然會進「其他」。
  - **排序**：按住左鍵拖曳。代號可以在組內換順序或拖到別組；拖區段標題會整組（含收合中的代號）一起搬，只會落在兩組之間。
  - **新增代號**：右上「＋」搜尋代號或中文名，點一下加入／移出（Enter 也可以）。
  - **移除**：滑過去按 ✕；或右鍵，右鍵選單也可以把這檔加到其他清單。
- **縮小時 K 棒照樣看得清楚**：Vela 原本在每根 K 棒寬度小於 3px 時只畫一條細線（看不出開盤、收盤），縮小看一年以上的日 K 就變成一堆線。現在每根 K 棒小於 6px 時另外補畫比較寬的實體（K 棒之間只留約 1 個像素的間隔），跟 TradingView 一樣縮小後還看得到紅綠實體。只對「K 線」樣式生效（`src/candles.js`）。
- **副圖**：成交量＋20 日均量、RSI(14)、MACD(12,26,9)。拖曳分隔線調高度、雙擊副圖最大化、副圖標題的按鈕可以收合。
- **主圖均線**：指標選單搜尋「均線 MA」，一次加入 20 / 60 / 120 / 240 四條，每條可以在設定裡開關、改週期和顏色。
- **成本線（成交量加權，每一檔都有）**：上方工具列「指標」右邊第一顆按鈕（或 **Alt+K**）按一下，在主圖疊上三條線，再按一下拿掉；預設不開。按鈕每一檔都固定在工具列上（舊設定沒有的會自動補上一次）。三條線估算這段期間買進的人的平均成本：紅＝短期（20 根 K 棒）、黃＝中期（60 根）、藍＝長期（240 根），用典型價 (高+低+收)/3 × 成交量加權；沒有成交量的指數、匯率改用典型價的簡單平均。從圖例打開設定可以改週期、顏色、個別關掉某條線。
- **BTC 持有者成本線**：上方工具列「指標」右邊那顆按鈕（或 **Alt+C**）按一下，在主圖疊上三條線，再按一下拿掉：黃色＝整體持有成本（Realized Price，所有 BTC 上次移動時的平均價格）、紅色＝短期持有者成本（持有未滿 155 天）、藍色＝長期持有者成本（持有 155 天以上）。每條線的最右端有同色的名稱標籤（「整體成本」「短期持有者」「長期持有者」＋最新值），圖例也寫明順序是整體／短期／長期。從圖例打開這個指標的設定，可以個別關掉某條線、改顏色，或關掉線尾名稱標籤。週 K、月 K 取每期最後一天的值。只有 BTC 有資料，其他代號不會畫。
- **BTC 清算地圖（估計）**：上方工具列持有者成本按鈕右邊那顆（或 **Alt+M**）開關，直接疊在 K 線圖右側、跟價格軸對齊：每個價位往左長的橫條是估計會被清算的量，紅色是多單（在現價下面）、綠色是空單（在現價上面），紅／綠粗線（底下塗色）是從現價往下／往上的累計量，線尾標出多單、空單累計總額，上緣有累計金額刻度，整區有深色底框。圖的右上角有一條小控制列：切換時間窗（24H／7D）、價格範圍（±2%／±5%／全部），寫出「漲 2%、跌 2% 各會清算多少」，以及多單／空單總額和佔比條；抓標題可以拖到別的位置，按 ⚙ 開設定、按 × 關閉。滑鼠移到橫條上看那一條的金額和累計。設定（⚙，或在左上角指標名稱上雙擊）可以改：多單／空單／現價線／底框顏色、橫條和底框不透明度、寬度，開關累計線、累計總額標籤、累計金額刻度、底框、現價線，以及估計模型的 10x／25x／50x／100x 槓桿佔比（會自動換算成加總 100%）。控制列的多空顏色也跟著設定變。每 30 秒更新。估計方式：時間窗內每 5 分鐘未平倉量增加多少，就當作在當時價格開了同樣多的多單和空單，依 10x／25x／50x／100x（預設 30／30／25／15%）算出清算價；OI 減少時按比例扣掉，之後價格碰到的就移除。資料先試幣安（瀏覽器直接連，台灣連得到），連不到就用 OKX（5 分鐘 OI 由 GitHub Actions 每小時記錄，價格用 OKX 即時 K 線）。這是估計，不是交易所的真實掛單；只有 BTC 會畫。
- **恐慌貪婪指數（副圖）**：上方工具列的儀表圖示按鈕（或 **Alt+G**）按一下開、再按一下關（只在有資料的代號出現），也可以從指標選單搜尋「恐慌貪婪」加入，在下方開一個 0–100 的副圖：一條折線，背景分五段色帶（極度恐懼 0–25 紅、恐懼 25–45 橘、中性 45–55 灰、貪婪 55–75 淺綠、極度貪婪 75–100 綠），段名寫在右側（設定裡可改左側），線尾標出最新值和分級（例如「7 極度恐懼」）。資料來源依代號自動切換，圖例寫出目前用哪一個：
  - 加密貨幣（BTC、ETH 等）：[alternative.me](https://alternative.me/crypto/fear-and-greed-index/) 的 Crypto Fear & Greed Index（2018-02 起）。
  - 標普500：CNN Fear & Greed Index（2020-09 起）；CNN 沒有值的日子自動改用自算的。設定裡可以改成只用 CNN、只用自算，或另外畫一條自算的虛線來比較。
  - 0050、台灣加權指數：沒有免費的官方數值，自己算（見下方「資料」）。
  - 其他代號沒有資料，會暫時收起來，切回這些代號再出現（跟融資餘額一樣）。
  - 設定：分級門檻、均線（預設關，週期 7）、每條線的顏色／粗細／線型、每段背景顏色（含透明度）、段名和線尾標籤的顏色／大小，都可以改、會存檔同步。週 K、月 K 取每期最後一天的值。
- **固定範圍成交量分布**：統計一段時間（例如 10/1～10/30）的成交量大多落在哪些價位。按 **Alt+B**、點下方常用工具列的成交量分布按鈕，或從左側工具列從上往下第 5 顆、方框中間一條橫線的「測量」按鈕（滑鼠移上去，點右邊出現的小箭頭 ›，選單最下面「成交量」→「固定範圍成交量分布」；不是下面那顆尺的圖示，那是量距離用的），在圖上點起點、再點終點，就會從起點往右畫出橫條，後面有一塊淺色底框標出範圍：藍色是上漲 K 棒的量、黃色是下跌 K 棒的量，顏色亮的是價值區（佔 70% 成交量的價位），紅線是 POC（成交量最大的價位）。上下範圍自動抓這段 K 棒的最高、最低價。跟其他畫線一樣可以拖曳兩端改範圍（底框在放開滑鼠後跟上）、點兩下改設定（列數、寬度、顏色），選取後按 Delete 或工具列的垃圾桶刪除，也會跟著代號存檔。同一組裡還有「錨定 VWAP」。
- **常用工具列**：一條浮動的小工具列（預設在畫面下方中間），抓左邊的 ⋮⋮ 可以拖到任何地方，位置記在這台瀏覽器。左側工具選單裡每個工具右邊有 ☆（滑鼠移到那一列才出現），按下去就加到常用工具列；在常用工具列的圖示上按右鍵移除；按住圖示左右拖曳可以改順序。點一下圖示選用工具，再點一下取消。清單存在使用者設定，登入後手機、電腦同步。
- **點選物件（K 線、指標、畫線、圖示）**：滑鼠移到 K 線、指標的線／柱子、畫線或旗子等圖示上會變手指；點一下選取（K 線和指標線上出現藍色小圓圈，指標的圖例那一列標亮；畫線、圖示會出現控制點和工具列），點兩下打開它的設定，右鍵選單最上面有「指標設定／隱藏此指標／移除此指標」（K 線是「K 線樣式設定」）。選取指標後按 Delete 移除、Esc 取消選取。點兩下空白處仍是 Vela 原本的「放大這個窗格」。清算地圖這種自己畫的圖層也一樣：滑鼠移到它的框裡變手指，點一下出現藍色外框和四角方塊，點兩下開設定，右鍵有同樣的選單（在框裡點，就算點到框裡的 K 棒也算點清算地圖）。左上角圖例的指標名稱：點一下選取、按右鍵出現「指標設定／隱藏此指標／移除此指標」選單；清算地圖右上角的控制列按右鍵也有這個選單。
- **設定都會存起來**：指標的設定（顏色、開關、參數）、K 線樣式、圖表外觀（背景、格線等）改了就存在這台瀏覽器，登入 Google 的話也同步到雲端，重新整理或換電腦都會保留。第一次開新版時會先套一次預設外觀，之後就照你改的。
- **總經代號**：除了股票、加密貨幣，也有台灣加權、費城半導體、美元／台幣、美元指數、美元／日圓、美 10／30 年期殖利率、VIX、黃金、WTI 原油，都從 Yahoo 抓。指數、匯率、利率、期貨在自選清單和圖表上顯示中文名（`symbols.json` 的 `label`），原代號（例如 `TWD=X`）在滑鼠提示和搜尋裡。匯率顯示 3 位小數；匯率、殖利率、VIX 沒有成交量。
- **不用灰字**：Vela 的次要文字（圖例的「· LOCAL · 1D」「開 高 低 收」、選單和設定視窗的說明）、自選清單標題列等都改成跟主要文字一樣的白色（`index.html` 覆寫 `--vela-fg-muted`）；只有不能按的選項維持淡色。
- 台股成交量顯示成「張」；時間用台灣時區；綠漲紅跌。
- **拖曳**：價格軸預設不勾「自動」，在圖上可以直接左右、上下拖曳，左右拖時上下範圍不會跟著跳。打開網頁、換代號、換週期時會先自動對好一次範圍再固定。想要自動縮放：雙擊右邊價格軸、點價格軸右下的 **A**、按鍵盤 `0`，或在價格軸按右鍵勾「自動」。
- **僅縮放價格圖表**（預設開啟，跟 TradingView 同名選項）：自動縮放只看 K 棒，均線等指標不會把上下範圍撐大、把 K 棒擠扁。
- **時間軸一個月一格**（跟 TradingView 一樣）：畫面上大約 13 個月以內，刻度文字和直的格線都是每個月一條，1 月的位置顯示年份；拉到約 2 年半以內是每季一條，再寬才只剩年份。Vela 沒有這個設定，是在 `vite.config.js` 建置時改它挑刻度的那一行（升級 Vela 後若對不上會建置失敗，要重新確認）。
- **畫面位置會記住**：你把 K 線圖拖到哪裡、縮放成多寬（包括最新 K 棒右邊留的空白），重新整理、換代號都維持一樣，跟 TradingView 一樣。日／週／月 K 各記一份（K 棒寬度差很多），所有代號共用。停在最新那邊的話，之後有新 K 棒也會看到。上下的縮放（價格範圍，含拖價格軸、上下拖曳）每一檔、每個週期各記一份（價位差太多不能共用）；切成「自動」（雙擊價格軸、按 A）也會記住。主圖和副圖（成交量、RSI、MACD）之間拖分隔線調的高度也會記住。只存在這台瀏覽器，手機和電腦各記各的。
- **畫線依代號分開存**，日／週／月看到同一組畫線（用時間＋價格定位）。
- **儲存**：畫線、指標設定、自選清單、最後開啟的代號與週期，都先存在這台瀏覽器（localStorage），登入 Google 後自動同步到 Firestore（停止操作 1 秒後寫入）。沒登入或沒網路時只存在本機，恢復後再補傳；兩邊衝突時以 `updated_at` 比較新的為準。
- **匯出／匯入 JSON**：所有代號的畫線＋設定，當作手動備份。
- **即時更新（混合模式）**：歷史 K 棒用 `data/*.json`，打開時再向即時來源補上最近幾根，之後持續更新最新一根（日／週／月 K 都有），右側清單的價格和漲跌% 也會跟著跳。
  - 加密貨幣：Binance 公開行情（有開 CORS，瀏覽器直接連），WebSocket 每 1～2 秒推送（`src/binanceLive.js`）。
  - 股票：每 15 秒問一次自己的 Cloudflare Worker，由它代抓 Yahoo Finance（`src/stockLive.js`、`worker/stock-live.js`）。要先部署 Worker，見下方「股票即時」；沒設定就維持每天更新兩次的靜態資料。Yahoo 的報價可能有延遲，以 Yahoo 網站上顯示的為準。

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

- 鏈上資料：`data/onchain/BTC_cost_basis.json`，格式 `{ source, fields, updated_at, rows: [{ t, realized, sth, lth }] }`
  - 來源是 [Bitview](https://bitview.space/api)（Bitcoin Research Kit 的公開 API，免費、免金鑰），2010-08 起每天一筆；`t` 一樣是 UTC 00:00 毫秒，沒有值的欄位是 `null`
  - 每次只重抓最後 7 天，更早的保留已記錄的值，所以這份檔案就是自己的歷史紀錄，可以直接拿來回測
  - 本機更新：`python scripts/update_onchain.py`（`--full` 全部重抓、`--dry-run` 只抓不寫檔）

- 恐慌貪婪指數：`data/sentiment/fear_greed.json`，格式 `{ updated_at, crypto: { rows: [{ t, v }] }, us: { rows: [{ t, cnn, calc }] }, tw: { rows: [{ t, calc }] } }`
  - `crypto` 來自 alternative.me；`us.cnn` 來自 CNN 網站圖表用的資料（CNN 會擋程式，請求帶一般瀏覽器的標頭；抓不到時保留已記錄的歷史，網頁改用 `calc`）
  - `calc` 是自己算的：動能（收盤價相對 125 日均線）、強度（在 52 週高低之間的位置）、RSI(14)、波動（美股用 VIX 相對 50 日均線；台股用 20 日實現波動率相對 50 日均線，越高越恐懼），台股再加全市場融資金額 20 日變化率（融資資料 2025 起才有，之前不算這項）。每項用過去 252 個交易日換成 z 分數、再用 logistic 壓到 0–100，最後平均。美股版本跟 CNN 歷史比，相關係數約 0.80、平均差約 10 分
  - 本機更新：`python scripts/update_sentiment.py`（`--dry-run` 只抓、只算不寫檔）；要先有最新的 K 線和融資資料，排程裡排在它們後面

- 合約資料（清算地圖、回測用）：
  - `data/futures/binance_BTCUSDT_oi/<YYYY-MM>.json`：幣安 BTCUSDT 永續合約的未平倉量，每小時一筆，2020-09 起。欄位 `t, oi`（BTC）`, oi_usd, top_acct, top_pos, ls_acct`（大戶／全體多空比）`, taker`（主動買賣比）。來源是幣安官方每日公開檔 data.binance.vision，所以會晚一天。
  - `data/futures/okx_BTCUSDT_liq/<YYYY-MM>.json`：OKX BTC-USDT 永續合約的強制平倉（清算），每小時一筆：`long_*` 是多單被清算、`short_*` 是空單被清算，各有筆數 `_n`、BTC 數量 `_btc`、美元金額 `_usd`。OKX 只保留大約 24 小時，所以從開始記錄那天起才有資料，由 `.github/workflows/record-liquidations.yml` 每小時抓一次。
  - 幣安和 Bybit 的即時合約 API 會擋美國 IP（GitHub Actions 在美國），所以未平倉量用幣安的每日公開檔，清算用 OKX。
  - `data/futures/okx_BTCUSDT_oi5m/<YYYY-MM>.json`：OKX BTC-USDT 永續合約每 5 分鐘的未平倉量 `t, oi`（BTC）`, oi_usd`，清算地圖用。OKX 只保留約 5 天，跟清算一起每小時記錄。
  - 本機更新：`python scripts/update_futures.py oi`、`liq`、`oi5m`

### 新增代號

1. 在 `symbols.json` 加一行，例如 `{ "symbol": "AAPL", "name_zh": "蘋果", "source": "yahoo", "market": "us" }`
   - 代號寫法跟 Yahoo Finance 網址上的一樣：台股 `2330.TW`、上櫃 `6488.TWO`、指數 `^TWII`、`^GSPC`
   - 加密貨幣寫 `BINANCE:ETHUSDT`
2. 本機先試抓一次（會從 2017-01-01 抓起）：

   ```bash
   pip install -r requirements.txt
   python scripts/update_data.py AAPL
   ```

3. 抓商品圖示：`python scripts/fetch_logos.py`（存到 `public/logos/`，對照表在 `src/logos.json`；GitHub Actions 每次更新資料也會自動補抓）。
   - 加密貨幣來自 [cryptocurrency-icons](https://github.com/spothq/cryptocurrency-icons)（CC0），股票來自 financialmodelingprep.com 的公司 logo。
   - 抓不到的（指數、ETF）顯示圓形文字徽章，可以在 `symbols.json` 指定字和顏色：`"badge": "500", "color": "#e53935"`；台股想用 ADR 的 logo 可以寫 `"logo": "TSM"`。
4. commit `symbols.json`、新的 `data/*.json` 和圖示，push 到 `main`。新代號會自動加到每個人第一個自選清單的最後面（以前自己刪掉的代號不會被加回來），也搜尋得到。

### 在本機更新資料

```bash
python scripts/update_data.py
```

另外會產生 `data/_summary.json`（每檔最後兩根收盤，給自選清單用）。

只抓每檔最後 5 根之後的資料（並重抓最後 5 根蓋掉舊的）。`--full` 從頭重抓，`--dry-run` 只抓不寫檔。任何一檔失敗，exit code 不是 0，失敗的檔案保留舊資料。

### 自動更新與部署（GitHub Actions）

`.github/workflows/update-and-deploy.yml` 每天跑兩次：台灣時間 14:30（台股收盤後）、06:30（美股收盤後）。流程：抓資料（K 線＋鏈上資料）→ commit → build 網頁 → 部署到 GitHub Pages，全部在同一個 workflow 裡。程式合併到 `main` 時也會自動跑一次，讓新版網頁馬上上線。

**手動觸發**：GitHub repo 頁面 → Actions → 左邊選 `update-and-deploy` → 右邊 `Run workflow` → 選 `main` → `Run workflow`。

**第一次使用前要設定一次**：repo 頁面 → Settings → Pages → Build and deployment 的 Source 選 **GitHub Actions**。

網址：https://jaake01.github.io/my-chart/

## 股票即時（Cloudflare Worker）

瀏覽器不能直接讀 Yahoo Finance（沒開 CORS），所以要一個小小的雲端程式代抓。Cloudflare Worker 免費方案每天 10 萬次請求，一個人用綽綽有餘（網頁每 15 秒問一次，每次按 8 檔一批分開送；30 多檔、整天開著約 3 萬次）。

1. 到 https://dash.cloudflare.com/sign-up 註冊（免費，不用信用卡）。
2. 左側 **Compute (Workers)** → **Workers & Pages** → **Create** → **Start with Hello World!** → 名稱填 `my-chart-live` → **Deploy**。
3. 部署完按 **Edit code**，把編輯器裡的程式全部刪掉，貼上 repo 裡 `worker/stock-live.js` 的內容 → 右上 **Deploy**。
4. 記下網址，長得像 `https://my-chart-live.<你的帳號>.workers.dev`。用瀏覽器打開 `<網址>/?symbols=2330.TW`，看到 JSON 就是成功了。
5. 把網址填進 `src/live-config.js` 的 `STOCK_LIVE_URL`，commit、push 到 `main`，網頁自動重新部署。

- 會用指令的話也可以：`npx wrangler login`，然後 `npx wrangler deploy --config worker/wrangler.toml`。
- 只允許 `https://jaake01.github.io` 和本機開發（localhost、區網 IP）的網頁呼叫，要改就改 `worker/stock-live.js` 最上面的 `ALLOWED_ORIGINS`。
- 改了 `worker/stock-live.js` 要再貼一次（或再 `wrangler deploy` 一次），push 到 GitHub 不會自動更新 Worker。
- 分頁切到背景時會暫停輪詢，切回來馬上更新。
- 美股盤前／盤後／夜盤（2026/12/6 起 23 小時交易）：Worker 另外向 Nasdaq 網站的報價 API 拿延長時段的最新成交（抓不到改用 Yahoo 的 fulldayPrice），回傳在 `ext`。網頁上自選清單的價格會換成那個時段的價格（前面小字「盤前／盤後／夜」），日 K 圖最後一根後面多一根半透明虛框的「暫時 K 棒」（旁邊標「夜盤 128.56」），報價時間寫在左上角圖例那一行的漲跌後面（仿 TradingView：時段小色塊「☾ 夜盤」＋白字「報價 12/9 14:28」，盤前是橘色太陽、盤後是藍色月亮）；這根只是顯示，不存檔，正規時段開盤就換成正式 K 棒（`src/extCandle.js`）。

## 價格警示推播到 Telegram（網頁關掉也通知）

網頁開著時，價格警示由網頁自己檢查。要在網頁關掉後也收到通知，讓股票即時那個 Cloudflare Worker 每分鐘幫你檢查，碰到就傳 Telegram 訊息。全部用免費方案就夠。沒設定的話鈴鐺選單會寫「網頁開著時才會檢查」，其他功能不受影響。

1. **建立 Telegram 機器人**：在 Telegram 搜尋 `@BotFather` → 傳 `/newbot` → 取名字 → 取帳號（要用 `bot` 結尾，例如 `jaake_chart_bot`）。它會回一串權杖（token），像 `123456:ABC-...`，先記下來。
2. **建立 KV**（Worker 用來存警示清單）：Cloudflare 後台左側 **Storage & Databases → KV → Create** → 名稱填 `my-chart-alerts`。
3. **把 KV 接到 Worker**：Workers & Pages → `my-chart-live` → **Settings → Bindings → Add → KV namespace** → Variable name 填 `ALERTS`、選剛剛的 `my-chart-alerts` → Deploy。
4. **設定變數**：同一頁 **Settings → Variables and Secrets → Add**，加三個：
   - `TELEGRAM_BOT_TOKEN`，類型 Secret，值是第 1 步的權杖
   - `TELEGRAM_WEBHOOK_SECRET`，類型 Secret，值自己亂打一串英文和數字（例如 30 個字）
   - `TELEGRAM_BOT_USERNAME`，類型 Text，值是機器人帳號（不含 @）
5. **每分鐘檢查一次**：**Settings → Trigger Events → Add → Cron Triggers** → 選每分鐘（`* * * * *`）。
6. **更新 Worker 程式**：**Edit code** → 全部刪掉，貼上 repo 裡最新的 `worker/stock-live.js` → **Deploy**。
7. **讓 Telegram 把訊息轉給 Worker**：瀏覽器打開下面這個網址（換掉 `<權杖>`、`<帳號>`、`<祕密>`），看到 `Webhook was set` 就好：

   ```
   https://api.telegram.org/bot<權杖>/setWebhook?url=https://my-chart-live.<帳號>.workers.dev/telegram&secret_token=<祕密>
   ```
8. **連結**：網頁右上角鈴鐺 → 「連結 Telegram」→ 在 Telegram 按「開始」→ 回到網頁，鈴鐺選單會變成「✓ 已連結」，可以按「傳測試訊息」試一下。

- 用 wrangler 部署的話，`worker/wrangler.toml` 最後面有對應的設定（拿掉 `#` 就好）。
- 誰是誰：網頁第一次用時隨機產生一把「警示金鑰」，跟著使用者設定同步（登入 Google 後電腦、手機共用同一組警示和同一個 Telegram）。Worker 只存金鑰的雜湊值。
- 觸發後兩邊都會從清單移除、記在「最近觸發」；網頁開著時可能網頁和 Telegram 都通知一次。
- 股票價格用 Yahoo 的正規時段價格，加密貨幣用幣安；每分鐘一次，所以極短暫的穿價可能抓不到。

## 授權

圖表左下角的 Vela™ 標記依照 Vela 的 NOTICE 規定保留。
