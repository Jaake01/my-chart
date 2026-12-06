"""記錄 BTC 永續合約的未平倉量（OI）和強制平倉（清算），存在自己的 repo 裡，之後做清算熱力圖、回測用。

用法：
    python scripts/update_futures.py oi         # 幣安未平倉量（每天跑一次就夠；第一次會從 2020 年補齊）
    python scripts/update_futures.py liq        # OKX 清算紀錄（要每小時跑：OKX 只保留最近一小段）
    python scripts/update_futures.py oi5m       # OKX 5 分鐘未平倉量（每小時跑，網頁的清算地圖用）
    python scripts/update_futures.py oi --dry-run

一、幣安 BTCUSDT 永續合約未平倉量 → data/futures/binance_BTCUSDT_oi/<YYYY-MM>.json
  來源：data.binance.vision 的每日 metrics 檔（幣安官方公開資料，5 分鐘一筆，2020-09 起）。
  幣安的即時 API（fapi.binance.com）在美國擋 IP，GitHub Actions 連不到，所以用這份每日檔，會晚一天。
  存成每小時一筆（整點那一筆）：
    t        UTC 毫秒
    oi       未平倉量（BTC）
    oi_usd   未平倉量（美元）
    top_acct 大戶多空比（帳戶數）
    top_pos  大戶多空比（持倉量）
    ls_acct  全體多空比（帳戶數）
    taker    主動買賣量比（買 / 賣）

二、OKX BTC-USDT 永續合約清算 → data/futures/okx_BTCUSDT_liq/<YYYY-MM>.json
  來源：OKX 公開 API /api/v5/public/liquidation-orders（免金鑰）。只能拿到最近一段時間的紀錄，
  所以要每小時抓一次自己存下來。幣安、Bybit 的清算資料在美國都擋 IP，所以先用 OKX。
  存成每小時一筆：
    t                     UTC 毫秒（該小時開始）
    long_n / long_btc / long_usd     多單被清算的筆數、BTC 數量、美元金額
    short_n / short_btc / short_usd  空單被清算的筆數、BTC 數量、美元金額

兩者都是每月一個檔，只改到最近的檔案，git 紀錄不會越來越肥。失敗就保留舊檔，exit code = 1。
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import sys
import time
import urllib.error
import urllib.request
import zipfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FUT_DIR = ROOT / "data" / "futures"
UA = {"User-Agent": "my-chart-updater"}
HOUR_MS = 3_600_000


def utc_ms(dt: datetime) -> int:
    return int(dt.replace(tzinfo=timezone.utc).timestamp() * 1000)


def month_key(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).strftime("%Y-%m")


def get(url: str, retries: int = 4) -> bytes | None:
    """回傳內容；404 回傳 None（檔案還沒產生）。"""
    last = None
    for i in range(retries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=30) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            if e.code in (403, 451):
                raise RuntimeError(f"HTTP {e.code}（可能是地區封鎖）：{url}") from e
            last = e
        except Exception as e:
            last = e
        time.sleep(2 ** i)
    raise RuntimeError(f"連線失敗：{last}")


def load_rows(folder: Path) -> dict[int, dict]:
    rows = {}
    for f in sorted(folder.glob("[0-9]*.json")):
        try:
            for r in json.loads(f.read_text(encoding="utf-8")).get("rows", []):
                rows[r["t"]] = r
        except Exception:
            pass
    return rows


def save_rows(folder: Path, rows: dict[int, dict], meta: dict, months: set[str]) -> int:
    """只重寫 months 裡的月份檔；回傳實際有變動的檔案數。"""
    by_month: dict[str, list[dict]] = {}
    for t in sorted(rows):
        by_month.setdefault(month_key(t), []).append(rows[t])
    folder.mkdir(parents=True, exist_ok=True)
    changed = 0
    for m in sorted(months):
        lst = by_month.get(m)
        if not lst:
            continue
        path = folder / f"{m}.json"
        try:
            old = json.loads(path.read_text(encoding="utf-8")).get("rows") if path.exists() else None
        except Exception:
            old = None
        if old == lst:
            continue
        doc = {**meta, "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "rows": lst}
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        tmp.replace(path)
        changed += 1
    return changed


def fmt(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).strftime("%Y-%m-%d %H:%M")


# ---------------------------------------------------------------- 幣安未平倉量

OI_DIR = FUT_DIR / "binance_BTCUSDT_oi"
OI_URL = "https://data.binance.vision/data/futures/um/daily/metrics/BTCUSDT/BTCUSDT-metrics-{d}.zip"
OI_START = date(2020, 9, 1)  # 幣安 metrics 檔大約從 2020-09 開始有


def num(x: str, nd: int) -> float | None:
    try:
        return round(float(x), nd)
    except (TypeError, ValueError):
        return None


def oi_day(d: date) -> list[dict] | None:
    raw = get(OI_URL.format(d=d.isoformat()))
    if raw is None:
        return None
    z = zipfile.ZipFile(io.BytesIO(raw))
    text = z.read(z.namelist()[0]).decode("utf-8")
    out = []
    for r in csv.DictReader(io.StringIO(text)):
        try:
            dt = datetime.strptime(r["create_time"], "%Y-%m-%d %H:%M:%S")
        except (KeyError, ValueError):
            continue
        if dt.minute != 0:  # 只留整點
            continue
        out.append({
            "t": utc_ms(dt),
            "oi": num(r.get("sum_open_interest"), 3),
            "oi_usd": num(r.get("sum_open_interest_value"), 0),
            "top_acct": num(r.get("count_toptrader_long_short_ratio"), 4),
            "top_pos": num(r.get("sum_toptrader_long_short_ratio"), 4),
            "ls_acct": num(r.get("count_long_short_ratio"), 4),
            "taker": num(r.get("sum_taker_long_short_vol_ratio"), 4),
        })
    return out


def update_oi(dry_run: bool) -> None:
    rows = load_rows(OI_DIR)
    today = datetime.now(timezone.utc).date()
    # 從最後一天重抓（那天可能不完整）；沒有資料就從頭
    start = datetime.fromtimestamp(max(rows) / 1000, tz=timezone.utc).date() if rows else OI_START
    months: set[str] = set()
    got = missing = 0
    d = start
    while d < today:
        day_rows = oi_day(d)
        if day_rows is None:
            missing += 1
        else:
            got += 1
            for r in day_rows:
                rows[r["t"]] = r
                months.add(month_key(r["t"]))
        d += timedelta(days=1)
        time.sleep(0.05)
    if not rows:
        raise RuntimeError("抓回 0 筆")
    # 最近兩天以內的檔案還沒產生是正常的；更早缺太多天就當作失敗
    if got == 0 and (today - start).days > 3:
        raise RuntimeError(f"{start} 之後的每日檔都抓不到")
    n = 0 if dry_run else save_rows(OI_DIR, rows, {"source": "https://data.binance.vision（BTCUSDT 永續 metrics）", "unit": "oi=BTC, oi_usd=USD，每小時整點"}, months)
    last = rows[max(rows)]
    print(f"[OK]   幣安 BTC 未平倉量：{len(rows)} 小時，{fmt(min(rows))} ~ {fmt(last['t'])}，"
          f"最新 {last['oi']:,} BTC（${last['oi_usd']:,.0f}），本次抓 {got} 天、{missing} 天還沒有檔案，改了 {n} 個檔")


# ---------------------------------------------------------------- OKX 清算

LIQ_DIR = FUT_DIR / "okx_BTCUSDT_liq"
LIQ_URL = "https://www.okx.com/api/v5/public/liquidation-orders?instType=SWAP&instFamily=BTC-USDT&state=filled&limit=100"
CT_VAL = 0.01  # BTC-USDT-SWAP 一張合約 = 0.01 BTC
LIQ_FIELDS = ("long_n", "long_btc", "long_usd", "short_n", "short_btc", "short_usd")


def update_liq(dry_run: bool) -> None:
    rows = load_rows(LIQ_DIR)
    # 從已記錄的最後一小時開始重算（那一小時上次可能只抓到一半）
    since = max(rows) if rows else 0
    fresh: dict[int, dict] = {}
    after = None
    oldest = None
    pages = 0
    while pages < 2000:
        data = json.loads(get(LIQ_URL + (f"&after={after}" if after else "")) or b"{}")
        if data.get("code") != "0":
            raise RuntimeError(f"OKX 回傳錯誤：{data.get('msg') or data}")
        details = data["data"][0]["details"] if data.get("data") else []
        pages += 1
        if not details:
            break
        for x in details:
            ts = int(x["ts"])
            oldest = ts if oldest is None else min(oldest, ts)
            if ts < since:
                continue
            h = ts - ts % HOUR_MS
            r = fresh.setdefault(h, {"t": h, **{k: 0 for k in LIQ_FIELDS}})
            btc = float(x["sz"]) * CT_VAL
            side = "long" if x.get("posSide") == "long" or (x.get("posSide") == "net" and x.get("side") == "sell") else "short"
            r[f"{side}_n"] += 1
            r[f"{side}_btc"] += btc
            r[f"{side}_usd"] += btc * float(x["bkPx"])
        if int(details[-1]["ts"]) < since:
            break
        after = details[-1]["ts"]
        time.sleep(0.06)  # OKX 限速 40 次 / 2 秒
    if rows and oldest is not None and oldest > since:
        print(f"[WARN] OKX 最舊只到 {fmt(oldest)}，上次記到 {fmt(since)}，中間可能漏了（排程間隔太久？）")
    for r in fresh.values():
        for k in ("long_btc", "short_btc"):
            r[k] = round(r[k], 4)
        for k in ("long_usd", "short_usd"):
            r[k] = round(r[k])
    rows.update(fresh)
    if not rows:
        raise RuntimeError("沒有任何清算紀錄")
    months = {month_key(t) for t in fresh}
    n = 0 if dry_run else save_rows(LIQ_DIR, rows, {"source": "https://www.okx.com/api/v5/public/liquidation-orders（BTC-USDT 永續）", "unit": "每小時；long=多單被清算、short=空單被清算；usd 以破產價計"}, months)
    tot_l = sum(r["long_usd"] for r in fresh.values())
    tot_s = sum(r["short_usd"] for r in fresh.values())
    print(f"[OK]   OKX BTC 清算：共 {len(rows)} 小時，{fmt(min(rows))} ~ {fmt(max(rows))}；"
          f"本次 {pages} 頁、{len(fresh)} 小時，多單 ${tot_l:,.0f}、空單 ${tot_s:,.0f}，改了 {n} 個檔")


# ---------------------------------------------------------------- OKX 5 分鐘未平倉量（清算地圖用）

OI5_DIR = FUT_DIR / "okx_BTCUSDT_oi5m"
OI5_URL = "https://www.okx.com/api/v5/rubik/stat/contracts/open-interest-history?instId=BTC-USDT-SWAP&period=5m&limit=100"


def update_oi5m(dry_run: bool) -> None:
    """OKX 只保留大約一天半的 5 分鐘 OI，所以跟清算一起每小時抓一次存下來。"""
    rows = load_rows(OI5_DIR)
    since = max(rows) if rows else 0
    fresh: dict[int, dict] = {}
    end = None
    pages = 0
    while pages < 50:
        data = json.loads(get(OI5_URL + (f"&end={end}" if end else "")) or b"{}")
        if data.get("code") != "0":
            raise RuntimeError(f"OKX 回傳錯誤：{data.get('msg') or data}")
        items = data.get("data") or []
        pages += 1
        if not items:
            break
        for ts, _contracts, oi_ccy, oi_usd in (x[:4] for x in items):
            t = int(ts)
            if t >= since:
                fresh[t] = {"t": t, "oi": round(float(oi_ccy), 2), "oi_usd": round(float(oi_usd))}
        oldest = int(items[-1][0])
        if oldest <= since:
            break
        end = oldest - 1
        time.sleep(0.15)
    if rows and fresh and min(fresh) > since + 5 * 60_000:
        print(f"[WARN] OKX 5 分鐘 OI 最舊只到 {fmt(min(fresh))}，上次記到 {fmt(since)}，中間漏了")
    rows.update(fresh)
    if not rows:
        raise RuntimeError("沒有任何 OI 資料")
    months = {month_key(t) for t in fresh}
    n = 0 if dry_run else save_rows(OI5_DIR, rows, {"source": "https://www.okx.com/api/v5/rubik/stat/contracts/open-interest-history（BTC-USDT 永續）", "unit": "每 5 分鐘；oi=BTC、oi_usd=USD"}, months)
    last = rows[max(rows)]
    print(f"[OK]   OKX BTC 5 分鐘未平倉量：共 {len(rows)} 筆，{fmt(min(rows))} ~ {fmt(last['t'])}，"
          f"最新 {last['oi']:,} BTC，本次 {pages} 頁、{len(fresh)} 筆，改了 {n} 個檔")


def main() -> int:
    ap = argparse.ArgumentParser(description="記錄 BTC 合約未平倉量／清算")
    ap.add_argument("what", choices=["oi", "liq", "oi5m"])
    ap.add_argument("--dry-run", action="store_true", help="只抓資料、不寫檔")
    args = ap.parse_args()
    try:
        {"oi": update_oi, "liq": update_liq, "oi5m": update_oi5m}[args.what](args.dry_run)
    except Exception as e:
        print(f"[FAIL] {args.what}: {type(e).__name__}: {e}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
