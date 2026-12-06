#!/usr/bin/env python3
# patch_exitfresh.py - exit fill theo last THAT tai giay dong lenh (bypass cache 30s).
#
# BENH (audit 06/12): exitFillPrice lay tu lastPriceOf -> getTickers() cache board
# TTL 30s (hoặc triggerLast chụp từ cache tại tick trigger). Trong nến biến động
# 1-2%, fill trễ tới 30s => lệch 0.04-0.12% so với nến Binance (FIGHT -0.038%,
# LTC -0.12% dưới low của nến chứa exitTime).
#
# THUOC: exitPriceOf ưu tiên fetch /fapi/v1/ticker/price don-symbol (khong cache)
# trước; triggerLast / board cache chỉ còn là fallback khi fetch fresh lỗi.
# Chi 1 REST call moi lan DONG lenh — không phải hot loop.
#
# Idempotent, backup .bak_exitfresh.
import os, shutil, sys

TAG = "exitfresh"
MARK = "src/lib/mark-price.ts"
ENG = "src/lib/engine.ts"

A_IMPORT = 'import { getMarkPrice } from "./mark-price";'
N_IMPORT = 'import { getLastPrice, getMarkPrice } from "./mark-price";'

A_MARK = """  const bybit = await fetchBybitMarkPrice(symbol, AbortSignal.timeout(BYBIT_TIMEOUT_MS));
  if (bybit && bybit > 0) {
    cache.prices.set(symbol, { price: bybit, ts: Date.now() });
    return bybit;
  }
  return 0;
}"""
N_MARK = A_MARK + """

// exitfresh — last price (gia khop lenh that), don symbol, KHONG cache: dung tai
// giay dong lenh de fill khong tre theo board cache 30s. Fail -> 0, caller tu fallback.
const LAST_URL = "https://fapi.binance.com/fapi/v1/ticker/price"\;
export async function getLastPrice(symbol: string): Promise<number> {
  try {
    const res = await fetchBinance(`${LAST_URL}?symbol=${symbol}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(DIRECT_TIMEOUT_MS),
    });
    if (res.ok) {
      const price = Number(((await res.json()) as { price: string }).price);
      if (price > 0) return price;
    }
  } catch { /* ignore */ }
  return 0;
}"""

A_EXIT = """async function exitPriceOf(symbol: string, interval: string, triggerLast?: number): Promise<number> {
  // EXIT = lastPrice (Binance Futures market fill). triggerLast da chup tai tick trigger -> dung luon.
  if (triggerLast && triggerLast > 0) return triggerLast;"""
N_EXIT = """async function exitPriceOf(symbol: string, interval: string, triggerLast?: number): Promise<number> {
  // exitfresh: fill theo last THAT tai giay dong — fetch don-symbol bypass cache board 30s;
  // triggerLast / board cache chi con la fallback khi fetch fresh loi.
  try {
    const fresh = await getLastPrice(aliasFuturesSymbol(symbol) ?? symbol);
    if (fresh > 0) return fresh;
  } catch {}
  if (triggerLast && triggerLast > 0) return triggerLast;"""

A_COMMENT = """// triggerLast: last price da chup tai tick lam dieu kien thoa (WS/ticker cache).
// Neu co -> dung luon, khong fetch REST lai (tranh lech vai giay giua trigger va fill)."""
N_COMMENT = """// triggerLast: last price da chup tai tick lam dieu kien thoa (WS/ticker cache) —
// chi la FALLBACK; uu tien fetch fresh don-symbol (exitfresh) tai giay dong."""

def patch(path, pairs, marker):
    if not os.path.exists(path):
        print(f"KHONG THAY FILE: {path}"); sys.exit(1)
    src = open(path, encoding="utf-8").read()
    if marker in src:
        print(f"da ton tai ({marker}) trong {path} - bo qua"); return
    for old, new in pairs:
        if old in src:
            src = src.replace(old, new, 1)
            print(f"+ {path}: anchor '{old.splitlines()[0].strip()[:50]}...'")
        else:
            print(f"  [anchor fail] grep -n '{old.splitlines()[0].strip()[:60]}' {path}")
            sys.exit(2)
    bak = path + ".bak_" + TAG
    if not os.path.exists(bak):
        shutil.copy2(path, bak)
        print(f"  backup: {bak}")
    open(path, "w", encoding="utf-8").write(src)

def main():
    patch(MARK, [(A_MARK, N_MARK)], "exitfresh")
    patch(ENG, [(A_IMPORT, N_IMPORT), (A_EXIT, N_EXIT), (A_COMMENT, N_COMMENT)], "exitfresh")
    print("  build lai: npx tsc --noEmit && npm run build && pm2 restart elliott")

if __name__ == "__main__":
    main()
