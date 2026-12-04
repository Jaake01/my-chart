"""下載自選清單用的商品圖示，存到 public/logos/，並更新 src/logos.json（代號 → 圖示路徑）。

用法：
    python scripts/fetch_logos.py            # 只補還沒有圖示的代號
    python scripts/fetch_logos.py --force    # 全部重抓

來源：
- 加密貨幣：cryptocurrency-icons（CC0 授權）https://github.com/spothq/cryptocurrency-icons
- 美股、台股個股：financialmodelingprep.com 的公司 logo（免 API key）
- 指數、台股 ETF 等抓不到的：不下載，網頁用 symbols.json 的 badge／color 畫文字徽章

symbols.json 每檔可以另外寫：
- "logo": "TSM"        → 用這個美股代號的 logo（例如台股的 ADR）
- "badge": "500"       → 沒有 logo 時徽章上的字（預設取代號前兩個字）
- "color": "#e53935"   → 徽章底色
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SYMBOLS_FILE = ROOT / "symbols.json"
LOGO_DIR = ROOT / "public" / "logos"
MANIFEST = ROOT / "src" / "logos.json"

CRYPTO_URL = "https://cdn.jsdelivr.net/npm/cryptocurrency-icons@0.18.1/svg/color/{}.svg"
STOCK_URL = "https://financialmodelingprep.com/image-stock/{}.png"
QUOTES = ("USDT", "USDC", "BUSD", "FDUSD", "USD")


def file_name(symbol: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]", "_", symbol)


def candidates(s: dict) -> list[tuple[str, str]]:
    """(網址, 副檔名) 依序嘗試"""
    sym = s["symbol"]
    if s.get("market") == "crypto":
        pair = sym.split(":")[-1]
        base = next((pair[: -len(q)] for q in QUOTES if pair.endswith(q) and len(pair) > len(q)), pair)
        return [(CRYPTO_URL.format(base.lower()), "svg")]
    if s.get("market") == "index" or (s.get("badge") and not s.get("logo")):
        return []
    out = []
    if s.get("logo"):
        out.append((STOCK_URL.format(s["logo"]), "png"))
    out.append((STOCK_URL.format(sym), "png"))
    return out


def download(url: str) -> bytes | None:
    req = urllib.request.Request(url, headers={"User-Agent": "my-chart-logo-fetcher"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            body = r.read()
            ctype = r.headers.get("Content-Type", "")
    except urllib.error.HTTPError:
        return None
    if not ctype.startswith("image/") or len(body) < 200:
        return None
    return body


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()

    symbols = json.loads(SYMBOLS_FILE.read_text(encoding="utf-8"))
    LOGO_DIR.mkdir(parents=True, exist_ok=True)
    old = json.loads(MANIFEST.read_text(encoding="utf-8")) if MANIFEST.exists() else {}
    manifest: dict[str, str] = {}
    failed = 0

    for s in symbols:
        sym = s["symbol"]
        prev = old.get(sym)
        if prev and not args.force and (ROOT / "public" / prev).exists():
            manifest[sym] = prev
            continue
        got = None
        for url, ext in candidates(s):
            try:
                body = download(url)
            except Exception as e:  # 網路錯誤：這檔先跳過，下次再抓
                print(f"  {sym}: {e}")
                body = None
            if body:
                rel = f"logos/{file_name(sym)}.{ext}"
                (ROOT / "public" / rel).write_bytes(body)
                got = rel
                break
        if got:
            manifest[sym] = got
            print(f"✓ {sym} → {got}")
        elif candidates(s):
            failed += 1
            print(f"✗ {sym}：抓不到圖示，改用文字徽章")
        else:
            print(f"- {sym}：用文字徽章")

    MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"完成：{len(manifest)} 個圖示，{failed} 個抓不到")
    return 0  # 抓不到圖示不算失敗（網頁會用文字徽章）


if __name__ == "__main__":
    sys.exit(main())
