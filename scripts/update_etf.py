"""美國現貨加密貨幣 ETF 每日淨流入／流出：寫到 data/etf/etf_flows.json，給副圖「ETF 流量」用。

用法：
    python scripts/update_etf.py            # 更新（抓最近 90 天，跟檔案裡的歷史合併）
    python scripts/update_etf.py --dry-run  # 只抓、不寫檔（CI 檢查用）

資料來源：CoinMarketCap ETF 頁面用的資料（免金鑰）
    https://api.coinmarketcap.com/data-api/v3/etf/overview/netflow/chart?category=btc&range=90d
- category：btc（比特幣現貨 ETF，IBIT、FBTC、GBTC…加總）、eth、sol
- range=90d 是每日資料；更長的區間 CoinMarketCap 只給每週／每月加總，所以歷史靠每次執行累積起來
  （最近幾天的值 CoinMarketCap 會修正，新抓到的覆蓋舊的）。
- CoinMarketCap 偶爾回「The system is busy」，重試幾次。

檔案格式：{ "updated_at", "source", "btc": {"rows": [{t, v}]}, "eth": {...}, "sol": {...} }，
t 是美國交易日當天 UTC 00:00 毫秒（跟 K 線一樣），v 是淨流量（美元，正＝流入、負＝流出）。
失敗的幣種保留舊資料，exit code = 1。
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "etf" / "etf_flows.json"
DAY_MS = 86_400_000
API = "https://api.coinmarketcap.com/data-api/v3/etf/overview/netflow/chart?category={c}&range=90d"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
}
COINS = ["btc", "eth", "sol"]


def fetch(coin: str) -> dict[int, float]:
    last = None
    for i in range(6):
        try:
            req = urllib.request.Request(API.format(c=coin), headers=HEADERS)
            with urllib.request.urlopen(req, timeout=30) as r:
                doc = json.load(r)
            pts = (doc.get("data") or {}).get("points") or []
            if not pts:
                raise RuntimeError((doc.get("status") or {}).get("error_message") or "沒有資料")
            out = {}
            for p in pts:
                t = int(p["timestamp"]) // DAY_MS * DAY_MS
                v = p.get("value")
                if v is not None:
                    out[t] = round(float(v))
            # 90 天大約 60 個交易日；太少表示拿到的不是每日資料
            if len(out) < 40:
                raise RuntimeError(f"筆數太少：{len(out)}")
            return out
        except Exception as e:  # 網路錯誤、「system is busy」
            last = e
            time.sleep(3 * (i + 1))
    raise RuntimeError(f"{coin}：{last}")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    doc = {}
    if OUT.exists():
        doc = json.loads(OUT.read_text(encoding="utf-8"))
    ok = True
    for i, coin in enumerate(COINS):
        if i:
            time.sleep(2)
        try:
            new = fetch(coin)
        except Exception as e:
            print(f"::warning::ETF 流量 {e}（保留舊資料）")
            ok = False
            continue
        rows = {r["t"]: r["v"] for r in (doc.get(coin) or {}).get("rows", [])}
        before = len(rows)
        rows.update(new)
        doc[coin] = {"rows": [{"t": t, "v": rows[t]} for t in sorted(rows)]}
        last = max(new)
        print(f"{coin}：抓到 {len(new)} 天，新增 {len(rows) - before} 天，最新 "
              f"{datetime.fromtimestamp(last / 1000, timezone.utc):%Y-%m-%d} {new[last] / 1e6:+,.1f}M 美元")

    if args.dry_run:
        print("dry-run：不寫檔")
        return 0 if ok else 1
    doc["updated_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    doc["source"] = "CoinMarketCap ETF netflow (US spot ETFs)"
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
