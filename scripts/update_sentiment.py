"""恐慌貪婪指數（Fear & Greed）：寫到 data/sentiment/fear_greed.json，給副圖「恐慌貪婪指數」用。

用法：
    python scripts/update_sentiment.py            # 更新（加密貨幣、CNN 抓網路；自算的兩條用 data/ 裡的 K 線重算）
    python scripts/update_sentiment.py --dry-run  # 只抓、只算，不寫檔（CI 檢查用）

三個市場：
- crypto：alternative.me 的 Crypto Fear & Greed Index（免費、免金鑰，2018-02 起每天一筆）
  https://api.alternative.me/fng/?limit=0
- us：
  - cnn：CNN Fear & Greed Index（CNN 網站圖表用的資料，2020-09 起）。CNN 會擋程式，所以請求要帶一般瀏覽器的標頭；
    哪天被擋了，網頁會自動改用 calc。已經抓到的歷史保留在檔案裡，之後抓不到也不會不見。
  - calc：自己算（仿 CNN 的方法，見 composite()），用標普 500（^GSPC）和 VIX。
- tw：自己算，用台灣加權指數（^TWII），外加全市場融資餘額（data/margin/TW_margin.json，2025 起才有）。

自己算的方法（每一項先換成 0–100，再平均）：
- 動能：收盤價相對 125 日均線的距離
- 強度：收盤價在過去 52 週（252 根）最高、最低之間的位置
- RSI(14)
- 波動：美股用 VIX 相對 50 日均線（越高越恐懼）；台股沒有免費的 VIX 日資料，用 20 日實現波動率相對 50 日均線
- 融資（只有台股）：全市場融資金額 20 日變化率（融資增加＝貪婪）；資料不足半年的日子這一項不算
每一項用過去 252 個交易日的平均、標準差換成 z 分數，再用 logistic 函數壓到 0–100。
拿 2020-09 起的 CNN 歷史比對：相關係數約 0.80，平均差約 10 分。

檔案格式：{ "updated_at", "crypto": {"source", "rows": [{t, v}]}, "us": {"source", "rows": [{t, cnn, calc}]},
"tw": {"source", "rows": [{t, calc}]} }，t 是當天 UTC 00:00 毫秒（跟 K 線一樣），沒有值是 null。
失敗的部分保留舊資料，exit code = 1。
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from update_data import http_get_json  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
OUT = DATA / "sentiment" / "fear_greed.json"
DAY_MS = 86_400_000

FNG_API = "https://api.alternative.me/fng/?limit=0&format=json"
CNN_API = "https://production.dataviz.cnn.io/index/fearandgreed/graphdata/{start}"
CNN_START = "2020-09-01"  # 更早的 CNN 沒有提供
CNN_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Referer": "https://edition.cnn.com/",
    "Origin": "https://edition.cnn.com",
}
WIN = 252  # z 分數用的期間（約一年）


def day_ms(ms: float) -> int:
    return int(ms) // DAY_MS * DAY_MS


# ---------------------------------------------------------------- 抓資料
def fetch_crypto() -> list[dict]:
    doc = http_get_json(FNG_API)
    rows = {}
    for x in doc.get("data") or []:
        rows[day_ms(int(x["timestamp"]) * 1000)] = int(x["value"])
    if len(rows) < 1000:
        raise RuntimeError(f"alternative.me 回傳筆數太少：{len(rows)}")
    return [{"t": t, "v": rows[t]} for t in sorted(rows)]


def fetch_cnn() -> dict[int, float]:
    last = None
    for i in range(4):
        try:
            req = urllib.request.Request(CNN_API.format(start=CNN_START), headers=CNN_HEADERS)
            with urllib.request.urlopen(req, timeout=30) as r:
                doc = json.load(r)
            out = {}
            for x in doc["fear_and_greed_historical"]["data"]:
                out[day_ms(x["x"])] = round(float(x["y"]), 1)  # 當天最後一筆（23:59:59 那筆）蓋過 00:00 那筆
            if len(out) < 100:
                raise RuntimeError(f"CNN 回傳筆數太少：{len(out)}")
            return out
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(2 ** i)
    raise RuntimeError(f"CNN 抓不到：{last}")


# ---------------------------------------------------------------- 自己算
def load_bars(name: str) -> list[dict]:
    return json.loads((DATA / f"{name}.json").read_text(encoding="utf-8"))["bars"]


def ffill(series: dict[int, float], ts: list[int]) -> list[float | None]:
    keys = sorted(series)
    out, j, last = [], 0, None
    for t in ts:
        while j < len(keys) and keys[j] <= t:
            last = series[keys[j]]
            j += 1
        out.append(last)
    return out


def sma(a: list, n: int, i: int):
    w = a[i - n + 1 : i + 1] if i >= n - 1 else None
    if not w or any(x is None for x in w):
        return None
    return sum(w) / n


def rsi(c: list[float], n: int = 14) -> list[float | None]:
    out: list[float | None] = [None] * len(c)
    ag = al = 0.0
    for i in range(1, len(c)):
        d = c[i] - c[i - 1]
        g, l = max(d, 0.0), max(-d, 0.0)
        if i <= n:
            ag += g / n
            al += l / n
        else:
            ag = (ag * (n - 1) + g) / n
            al = (al * (n - 1) + l) / n
        if i >= n:
            out[i] = 100.0 if al == 0 else 100 - 100 / (1 + ag / al)
    return out


def score(a: list, win: int = WIN) -> list[float | None]:
    """z 分數（對過去 win 筆）→ logistic → 0–100；有值的不到一半就不算"""
    out: list[float | None] = [None] * len(a)
    for i, x in enumerate(a):
        if x is None:
            continue
        w = [v for v in a[max(0, i - win + 1) : i + 1] if v is not None]
        if len(w) < win // 2:
            continue
        m = sum(w) / len(w)
        sd = math.sqrt(sum((v - m) ** 2 for v in w) / len(w)) or 1.0
        out[i] = 100 / (1 + math.exp(-1.2 * (x - m) / sd))
    return out


def composite(c: list[float], vol: list[float | None], extra: list[list] = ()) -> list[float | None]:
    n = len(c)
    mom = [(c[i] / m - 1) if (m := sma(c, 125, i)) else None for i in range(n)]
    rng = [None] * n
    for i in range(251, n):
        lo, hi = min(c[i - 251 : i + 1]), max(c[i - 251 : i + 1])
        rng[i] = (c[i] - lo) / (hi - lo) if hi > lo else 0.5
    vix = [(-(vol[i] / m - 1)) if vol[i] is not None and (m := sma(vol, 50, i)) else None for i in range(n)]
    parts = [score(mom), score(rng), score(vix), score(rsi(c)), *[score(e) for e in extra]]
    core = parts[:4]
    out: list[float | None] = [None] * n
    for i in range(n):
        if any(p[i] is None for p in core):
            continue
        vals = [p[i] for p in parts if p[i] is not None]
        out[i] = round(sum(vals) / len(vals), 1)
    return out


def calc_us() -> dict[int, float]:
    spx = load_bars("_GSPC")
    ts = [b["t"] for b in spx]
    c = [b["c"] for b in spx]
    vix = ffill({b["t"]: b["c"] for b in load_bars("_VIX")}, ts)
    return {t: v for t, v in zip(ts, composite(c, vix)) if v is not None}


def calc_tw() -> dict[int, float]:
    tw = load_bars("_TWII")
    ts = [b["t"] for b in tw]
    c = [b["c"] for b in tw]
    # 20 日實現波動率（年化不重要，只看相對自己的均線）
    rets = [None] + [math.log(c[i] / c[i - 1]) for i in range(1, len(c))]
    vol: list[float | None] = [None] * len(c)
    for i in range(20, len(c)):
        w = rets[i - 19 : i + 1]
        m = sum(w) / 20
        vol[i] = math.sqrt(sum((x - m) ** 2 for x in w) / 20) or None
    # 融資金額 20 日變化率（沒有資料的日子 None）
    margin: list[float | None] = [None] * len(c)
    try:
        rows = json.loads((DATA / "margin" / "TW_margin.json").read_text(encoding="utf-8"))["rows"]
        mk = {r["t"]: r["mkt"] for r in rows if r.get("mkt")}
        mv = [mk.get(t) for t in ts]
        for i in range(20, len(c)):
            if mv[i] and mv[i - 20]:
                margin[i] = mv[i] / mv[i - 20] - 1
    except FileNotFoundError:
        pass
    return {t: v for t, v in zip(ts, composite(c, vol, [margin])) if v is not None}


# ---------------------------------------------------------------- 主程式
def load_existing() -> dict:
    try:
        return json.loads(OUT.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return {}


def main() -> int:
    ap = argparse.ArgumentParser(description="更新 data/sentiment/fear_greed.json")
    ap.add_argument("--dry-run", action="store_true", help="只抓、只算，不寫檔")
    args = ap.parse_args()

    old = load_existing()
    failed = []

    try:
        crypto = fetch_crypto()
        # 舊檔有、新資料沒有的日子保留（來源偶爾會少幾天）
        have = {r["t"] for r in crypto}
        crypto = sorted(crypto + [r for r in (old.get("crypto") or {}).get("rows", []) if r["t"] not in have], key=lambda r: r["t"])
        print(f"加密貨幣：{len(crypto)} 筆，最新 {crypto[-1]['v']}")
    except Exception as e:  # noqa: BLE001
        print(f"::warning::加密貨幣恐慌貪婪指數抓取失敗：{e}")
        failed.append("crypto")
        crypto = (old.get("crypto") or {}).get("rows", [])

    old_us = {r["t"]: r for r in (old.get("us") or {}).get("rows", [])}
    cnn = {t: r["cnn"] for t, r in old_us.items() if r.get("cnn") is not None}
    try:
        cnn.update(fetch_cnn())  # 新抓到的蓋過舊的；舊檔有、這次沒有的保留
        print(f"CNN：{len(cnn)} 筆，最新 {cnn[max(cnn)]}")
    except Exception as e:  # noqa: BLE001
        print(f"::warning::{e}（保留已記錄的 CNN 歷史，網頁會改用自算值）")
        failed.append("cnn")

    us_calc = calc_us()
    us = [{"t": t, "cnn": cnn.get(t), "calc": us_calc.get(t)} for t in sorted(set(cnn) | set(us_calc))]
    tw_calc = calc_tw()
    tw = [{"t": t, "calc": v} for t, v in sorted(tw_calc.items())]
    print(f"美股自算：{len(us_calc)} 筆，最新 {us[-1]['calc']}；台股自算：{len(tw)} 筆，最新 {tw[-1]['calc'] if tw else None}")

    doc = {
        "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "crypto": {"source": "alternative.me Crypto Fear & Greed Index", "rows": crypto},
        "us": {"source": "cnn: CNN Fear & Greed Index；calc: 自算（標普 500 動能／52 週位置／RSI／VIX）", "rows": us},
        "tw": {"source": "calc: 自算（加權指數動能／52 週位置／RSI／波動率／融資金額變化）", "rows": tw},
    }
    if not args.dry_run:
        OUT.parent.mkdir(parents=True, exist_ok=True)
        OUT.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        print(f"寫入 {OUT.relative_to(ROOT)}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
