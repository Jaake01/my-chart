"""抓比特幣鏈上資料（持有者成本），寫到 data/onchain/BTC_cost_basis.json，存在自己的 repo 裡方便之後回測。

用法：
    python scripts/update_onchain.py            # 增量更新（第一次會抓完整歷史）
    python scripts/update_onchain.py --full     # 忽略現有檔案，全部重抓
    python scripts/update_onchain.py --dry-run  # 只抓資料、不寫檔（CI 檢查用）

資料來源：Bitview（Bitcoin Research Kit 的公開 API，免費、免金鑰）https://bitview.space/api
- realized_price      整體持有成本（Realized Price）：所有 BTC 最後一次移動時的價格，依數量加權平均
- sth_realized_price  短期持有者成本（STH，持有未滿 155 天的幣）
- lth_realized_price  長期持有者成本（LTH，持有 155 天以上的幣）
API 回傳一個陣列，第 0 筆是 2009-01-01，之後一天一筆（最後一筆是今天，盤中會變）。

規則：
- 時間戳：當天 UTC 00:00 的毫秒數（跟 K 線一樣）
- 增量更新：舊檔最後 REFETCH_LAST 天用新資料蓋掉，更早的保留舊值（來源之後改了也不會動到已記錄的歷史）
- 失敗就保留舊檔，exit code = 1
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from update_data import http_get_json, ms_to_date, utc_midnight_ms  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "onchain" / "BTC_cost_basis.json"
API = "https://bitview.space/api/series/{name}/day1/data"
DAY0 = date(2009, 1, 1)  # API 陣列第 0 筆的日期
REFETCH_LAST = 7
DAY_MS = 86_400_000

# 檔案裡的欄位名 → Bitview 的 series 名稱
FIELDS = {
    "realized": "realized_price",
    "sth": "sth_realized_price",
    "lth": "lth_realized_price",
}


def fetch() -> list[dict]:
    cols = {}
    for key, name in FIELDS.items():
        arr = http_get_json(API.format(name=name))
        if not isinstance(arr, list) or not arr:
            raise RuntimeError(f"{name}：回傳格式不對")
        cols[key] = arr
    n = min(len(a) for a in cols.values())
    rows = []
    for i in range(n):
        vals = {k: cols[k][i] for k in FIELDS}
        # 早期還沒有資料的日子是 null 或 0，不記錄；個別欄位沒有值就寫 null
        vals = {k: (round(float(v), 2) if isinstance(v, (int, float)) and v > 0 else None) for k, v in vals.items()}
        if all(v is None for v in vals.values()):
            continue
        rows.append({"t": utc_midnight_ms(DAY0 + timedelta(days=i)), **vals})
    return rows


def load_existing() -> list[dict]:
    if not OUT.exists():
        return []
    try:
        return json.loads(OUT.read_text(encoding="utf-8")).get("rows", [])
    except Exception:
        return []


def main() -> int:
    ap = argparse.ArgumentParser(description="更新 data/onchain/BTC_cost_basis.json")
    ap.add_argument("--full", action="store_true", help="忽略現有檔案，全部重抓")
    ap.add_argument("--dry-run", action="store_true", help="只抓資料、不寫檔")
    args = ap.parse_args()

    try:
        new = fetch()
    except Exception as e:
        print(f"[FAIL] BTC 持有者成本：{type(e).__name__}: {e}")
        return 1
    if not new:
        print("[FAIL] BTC 持有者成本：抓回 0 筆")
        return 1

    old = [] if args.full else load_existing()
    keep_before = old[-1]["t"] - (REFETCH_LAST - 1) * DAY_MS if old else -1
    merged = {r["t"]: r for r in old if r["t"] < keep_before}
    for r in new:
        if r["t"] >= keep_before:
            merged[r["t"]] = r
    rows = [merged[k] for k in sorted(merged)]

    changed = rows != old
    print(f"[OK]   BTC 持有者成本：{len(rows)} 天，{ms_to_date(rows[0]['t'])} ~ {ms_to_date(rows[-1]['t'])}，"
          f"最新 整體 {rows[-1]['realized']} / 短期 {rows[-1]['sth']} / 長期 {rows[-1]['lth']}，"
          f"{'有更新' if changed else '無變化'}")
    if changed and not args.dry_run:
        OUT.parent.mkdir(parents=True, exist_ok=True)
        doc = {
            "source": "https://bitview.space/api",
            "fields": {k: v for k, v in FIELDS.items()},
            "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "rows": rows,
        }
        tmp = OUT.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        tmp.replace(OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
