"""抓日 K 資料，寫到 data/<代號>.json。

用法：
    python scripts/update_data.py            # 依 symbols.json 增量更新全部
    python scripts/update_data.py 2330.TW    # 只更新指定代號
    python scripts/update_data.py --full     # 忽略現有檔案，從 2017-01-01 重抓
    python scripts/update_data.py --dry-run  # 只抓資料、不寫檔（CI 檢查用）

規則（見 SPEC.md 3.1）：
- 加密貨幣：data-api.binance.vision，interval=1d，每次最多 1000 根，分頁抓
- 美股／台股／指數：yfinance，auto_adjust=False（只調整分割、不調整股利）
- 時間戳：交易日當天 UTC 00:00 的毫秒數
- 增量更新：從現有檔案「倒數第 5 根」開始重抓，蓋掉舊的
- 某一檔失敗就保留舊檔、繼續下一檔；有任何失敗，exit code = 1
"""

from __future__ import annotations

import argparse
import json
import math
import random
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
SYMBOLS_FILE = ROOT / "symbols.json"

START = date(2017, 1, 1)
REFETCH_LAST = 5
BINANCE_URL = "https://data-api.binance.vision/api/v3/klines"
DAY_MS = 86_400_000


def symbol_to_file(symbol: str) -> str:
    """檔名裡不合法的字元（: ^ / 等）換成底線；前端 src/localProvider.js 用同一套規則。"""
    return re.sub(r"[^A-Za-z0-9._-]", "_", symbol)


def utc_midnight_ms(d: date) -> int:
    return int(datetime(d.year, d.month, d.day, tzinfo=timezone.utc).timestamp() * 1000)


def ms_to_date(ms: int) -> date:
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).date()


# ---------------------------------------------------------------- 幣安


def http_get_json(url: str, retries: int = 4):
    last = None
    for i in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "my-chart-updater"})
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            # 451 / 403 = 地區封鎖，重試沒用，直接回報
            if e.code in (403, 451):
                raise RuntimeError(f"HTTP {e.code}（可能是地區封鎖）：{url}") from e
            last = e
        except Exception as e:  # 網路錯誤
            last = e
        time.sleep(2 ** i)
    raise RuntimeError(f"連線失敗：{last}")


def fetch_binance(symbol: str, start_ms: int) -> list[dict]:
    ticker = symbol.split(":", 1)[-1]
    out: list[dict] = []
    t = start_ms
    while True:
        url = f"{BINANCE_URL}?symbol={ticker}&interval=1d&limit=1000&startTime={t}"
        rows = http_get_json(url)
        for r in rows:
            out.append({"t": int(r[0]), "o": float(r[1]), "h": float(r[2]), "l": float(r[3]),
                        "c": float(r[4]), "v": float(r[5])})
        if len(rows) < 1000:
            break
        t = int(rows[-1][0]) + 1
        time.sleep(0.3)
    return out


# ---------------------------------------------------------------- Yahoo


def clean(x: float, nd: int = 4) -> float:
    # Yahoo 給的是 float32 轉來的值（例如 150.14999389648438），四捨五入回正常價格
    return round(float(x), nd)


def fetch_yahoo(symbol: str, start: date) -> list[dict]:
    import yfinance as yf  # 延後 import，只抓幣安時不需要安裝

    yf.config.debug.hide_exceptions = False  # 出錯時丟例外，不要默默回傳空表

    df = yf.Ticker(symbol).history(
        start=start.isoformat(),
        end=(date.today() + timedelta(days=2)).isoformat(),
        interval="1d",
        auto_adjust=False,
        actions=False,
    )
    out: list[dict] = []
    gaps: dict[date, float] = {}  # 日 K 收盤價是空的日子 → 那天的成交量（有的話）
    for idx, row in df.iterrows():
        o, h, l, c = row["Open"], row["High"], row["Low"], row["Close"]
        if any(v is None or math.isnan(v) for v in (o, h, l, c)):
            vol = row.get("Volume", 0)
            gaps[idx.date()] = 0 if vol is None or math.isnan(vol) else float(vol)
            continue
        v = row.get("Volume", 0)
        v = 0 if v is None or math.isnan(v) else v
        # idx 是交易所當地時區的日期（台股 Asia/Taipei 00:00），取「日期」再轉成 UTC 00:00
        d = idx.date()
        out.append({"t": utc_midnight_ms(d), "o": clean(o), "h": clean(h), "l": clean(l),
                    "c": clean(c), "v": float(v)})
    # 最近 10 天內缺的平日也試著用小時 K 補（Yahoo 有時整天的日 K 都不見；真的休市的話小時 K 也是空的，不會多出 K 棒）
    have = {b["t"] for b in out}
    for i in range(10):
        d = date.today() - timedelta(days=i)
        if d >= start and d.weekday() < 5 and utc_midnight_ms(d) not in have:
            gaps.setdefault(d, 0)
    if gaps:
        out = fill_from_hourly(yf, symbol, gaps, out)
    return out


def fill_from_hourly(yf, symbol: str, gaps: dict, out: list[dict]) -> list[dict]:
    """Yahoo 偶爾會把已經收盤的那天日 K 收盤價給空的（例如 TSLA、加權指數某天），但小時 K 是完整的：
    用那天的小時 K 組回日 K（開＝第一根開、高低＝最高最低、收＝最後一根收）。小時 K 只抓得到最近一段，更早的就算了。"""
    have = {b["t"] for b in out}
    want = [d for d in gaps if utc_midnight_ms(d) not in have and d >= date.today() - timedelta(days=50)]
    if not want:
        return out
    try:
        hdf = yf.Ticker(symbol).history(start=min(want).isoformat(), end=(max(want) + timedelta(days=1)).isoformat(),
                                        interval="60m", auto_adjust=False, actions=False)
    except Exception as e:  # noqa: BLE001
        print(f"       {symbol}：小時 K 補日 K 失敗：{e}")
        return out
    days: dict[date, list] = {}
    for idx, row in hdf.iterrows():
        vals = [row["Open"], row["High"], row["Low"], row["Close"]]
        if any(v is None or math.isnan(v) for v in vals):
            continue
        vol = row.get("Volume", 0)
        days.setdefault(idx.date(), []).append((*vals, 0 if vol is None or math.isnan(vol) else float(vol)))
    for d in want:
        rows = days.get(d)
        if not rows:
            continue
        v = gaps[d] or sum(r[4] for r in rows)
        out.append({"t": utc_midnight_ms(d), "o": clean(rows[0][0]), "h": clean(max(r[1] for r in rows)),
                    "l": clean(min(r[2] for r in rows)), "c": clean(rows[-1][3]), "v": float(v)})
        print(f"       {symbol} {d}：日 K 缺或收盤價空白，用小時 K 補")
    out.sort(key=lambda b: b["t"])
    return out


# ---------------------------------------------------------------- 主流程


def load_existing(path: Path) -> list[dict]:
    if not path.exists():
        return []
    try:
        return json.loads(path.read_text(encoding="utf-8")).get("bars", [])
    except Exception:
        return []


def update_one(item: dict, full: bool, dry_run: bool) -> str:
    symbol = item["symbol"]
    path = DATA_DIR / f"{symbol_to_file(symbol)}.json"
    old = [] if full else load_existing(path)

    if len(old) >= REFETCH_LAST:
        start_ms = old[-REFETCH_LAST]["t"]
    elif old:
        start_ms = old[0]["t"]
    else:
        start_ms = utc_midnight_ms(START)

    if item["source"] == "binance":
        new = fetch_binance(symbol, start_ms)
    elif item["source"] == "yahoo":
        new = fetch_yahoo(symbol, ms_to_date(start_ms))
    else:
        raise ValueError(f"未知的 source：{item['source']}")

    if not new:
        raise RuntimeError("抓回 0 根（可能被限流或代號錯誤）")

    # 去重、排序：同一天以新資料為準；這次沒抓到的日子保留舊的。
    # （Yahoo 偶爾會把已經收盤的那天回傳成空的收盤價，被跳過的話不能把原本存好的那根刪掉）
    merged = {b["t"]: b for b in old}
    for b in new:
        merged[b["t"]] = b
    bars = [merged[k] for k in sorted(merged)]

    changed = bars != old
    summary = (f"{len(bars)} 根，{ms_to_date(bars[0]['t'])} ~ {ms_to_date(bars[-1]['t'])}，"
               f"本次抓 {len(new)} 根，{'有更新' if changed else '無變化'}")
    if changed and not dry_run:
        DATA_DIR.mkdir(exist_ok=True)
        doc = {
            "symbol": symbol,
            "name": item.get("name_zh", symbol),
            "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "bars": bars,
        }
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        tmp.replace(path)
    return summary


def write_summary(items: list[dict]) -> None:
    """data/_summary.json：每檔最後兩根收盤，給網頁的自選清單顯示最新價與漲跌%，不必載入整份歷史。"""
    out = {}
    for item in items:
        bars = load_existing(DATA_DIR / f"{symbol_to_file(item['symbol'])}.json")
        if not bars:
            continue
        last = bars[-1]
        prev = bars[-2] if len(bars) > 1 else None
        out[item["symbol"]] = {"t": last["t"], "c": last["c"], "prev": prev["c"] if prev else None}
    path = DATA_DIR / "_summary.json"
    new_text = json.dumps(out, ensure_ascii=False, separators=(",", ":"))
    if not path.exists() or path.read_text(encoding="utf-8") != new_text:
        path.write_text(new_text, encoding="utf-8")


def main() -> int:
    ap = argparse.ArgumentParser(description="更新 data/*.json 日 K 資料")
    ap.add_argument("symbols", nargs="*", help="只更新這些代號（預設全部）")
    ap.add_argument("--full", action="store_true", help="忽略現有檔案，從 2017-01-01 重抓")
    ap.add_argument("--dry-run", action="store_true", help="只抓資料、不寫檔")
    args = ap.parse_args()

    items = json.loads(SYMBOLS_FILE.read_text(encoding="utf-8"))
    if args.symbols:
        unknown = set(args.symbols) - {x["symbol"] for x in items}
        if unknown:
            print(f"symbols.json 裡沒有這些代號：{', '.join(sorted(unknown))}")
            return 1
        items = [x for x in items if x["symbol"] in args.symbols]

    failed: list[tuple[str, str]] = []
    for i, item in enumerate(items):
        if i > 0 and item["source"] == "yahoo":
            time.sleep(random.uniform(2, 3))  # 避免被 Yahoo 限流
        try:
            print(f"[OK]   {item['symbol']}: {update_one(item, args.full, args.dry_run)}", flush=True)
        except Exception as e:
            failed.append((item["symbol"], f"{type(e).__name__}: {e}"))
            print(f"[FAIL] {item['symbol']}: {type(e).__name__}: {e}", flush=True)

    if not args.dry_run and not args.symbols:
        write_summary(json.loads(SYMBOLS_FILE.read_text(encoding="utf-8")))

    if failed:
        print("\n失敗清單（已保留舊檔案）：")
        for s, err in failed:
            print(f"  - {s}: {err}")
        return 1
    print(f"\n全部完成，共 {len(items)} 檔。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
