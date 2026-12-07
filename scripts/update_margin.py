"""抓台股融資餘額（證交所每日信用交易統計），寫到 data/margin/TW_margin.json。

用法：
    python scripts/update_margin.py                 # 增量更新：從檔案最後一天的隔天抓到今天
    python scripts/update_margin.py --since 2025-01-01   # 補抓歷史（從這天開始、已經有的日子跳過）
    python scripts/update_margin.py --dry-run       # 只抓最近幾天、不寫檔（CI 檢查用）

資料來源：證交所「融資融券彙總」https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?date=YYYYMMDD&selectType=ALL
- 第 1 張表「信用交易統計」：融資金額（仟元）今日餘額 → 全市場（加權指數用）
- 第 2 張表「融資融券彙總」：每一檔的融資今日餘額（張）→ 只存 symbols.json 裡的上市股票／ETF（代號.TW）
非交易日回傳 stat「很抱歉，沒有符合條件的資料」，跳過。證交所有頻率限制，每次請求之間等 SLEEP 秒。

檔案格式：{ "updated_at", "source", "rows": [ { "t": 當天 UTC 00:00 毫秒（跟 K 線一樣）, "mkt": 全市場融資金額（元）,
"s": { "0050": 張, "2330": 張, ... } } ] }，依時間排序。
失敗就保留舊檔（已抓到的照樣寫入），exit code = 1。
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from update_data import http_get_json, ms_to_date, utc_midnight_ms  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "margin" / "TW_margin.json"
API = "https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?date={d}&selectType=ALL&response=json"
SLEEP = 3
RETRY_WAIT = 30  # 被擋（證交所會回 307 轉址）時多等一下再試
TPE = timezone(timedelta(hours=8))


def tw_codes() -> set[str]:
    syms = json.loads((ROOT / "symbols.json").read_text(encoding="utf-8"))
    return {s["symbol"][:-3] for s in syms if s["symbol"].endswith(".TW")}


def num(x: str) -> int | None:
    try:
        return int(str(x).replace(",", "").strip())
    except ValueError:
        return None


def fetch_day(d: date, codes: set[str]) -> dict | None:
    """回傳那天的一筆資料；非交易日回傳 None"""
    doc = http_get_json(API.format(d=d.strftime("%Y%m%d")))
    if doc.get("stat") != "OK":
        if "沒有符合條件" in str(doc.get("stat")):
            return None
        raise RuntimeError(f"{d}：{doc.get('stat')}")
    tables = doc.get("tables") or []
    mkt = None
    for row in (tables[0].get("data") if tables else None) or []:
        if str(row[0]).startswith("融資金額"):
            v = num(row[5])
            mkt = v * 1000 if v is not None else None
    per = {}
    for row in (tables[1].get("data") if len(tables) > 1 else None) or []:
        code = str(row[0]).strip()
        if code in codes:
            per[code] = num(row[6])
    if mkt is None and not per:
        raise RuntimeError(f"{d}：表格格式不對")
    return {"t": utc_midnight_ms(d), "mkt": mkt, "s": per}


def save(rows: dict) -> None:
    out = {
        "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": "證交所 融資融券彙總（MI_MARGN）",
        "rows": [rows[t] for t in sorted(rows)],
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--since", help="補抓歷史的起始日 YYYY-MM-DD")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    codes = tw_codes()
    old = {"rows": []}
    if OUT.exists():
        old = json.loads(OUT.read_text(encoding="utf-8"))
    rows = {r["t"]: r for r in old.get("rows", [])}

    today = datetime.now(TPE).date()
    if args.dry_run:
        start = today - timedelta(days=6)
    elif args.since:
        start = date.fromisoformat(args.since)
    elif rows:
        # 最後兩天重抓一次（盤後資料偶爾會更正）
        start = ms_to_date(max(rows)) - timedelta(days=2)
    else:
        start = today - timedelta(days=400)

    ok = True
    got = 0
    d = start
    while d <= today:
        if d.weekday() < 5 and (args.dry_run or not args.since or utc_midnight_ms(d) not in rows or d >= today - timedelta(days=2)):
            r = None
            for attempt in range(2):
                try:
                    r = fetch_day(d, codes)
                    break
                except Exception as e:  # noqa: BLE001
                    if attempt == 0:
                        time.sleep(RETRY_WAIT)
                        continue
                    print(f"失敗 {d}：{e}", file=sys.stderr)
                    ok = False
            if r:
                rows[r["t"]] = r
                got += 1
                if got % 20 == 0 and not args.dry_run:
                    save(rows)  # 補抓很久的時候中途先存，被中斷也不會白抓
            time.sleep(SLEEP)
        d += timedelta(days=1)

    print(f"抓到 {got} 個交易日，共 {len(rows)} 筆")
    if args.dry_run:
        return 0 if ok and got > 0 else 1
    save(rows)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
