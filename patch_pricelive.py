#!/usr/bin/env python3
# patch_pricelive.py - giam lag gia hien thi (Mark Price tren card position /auto)
# Chuoi lag truoc: client poll 30s + browser cache 15s (Cache-Control max-age=15)
#   + server fetch cache 15s (next revalidate:15) => gia co the dong bang ~60s.
# Sau: client poll 5s + fetch no-store + Cache-Control no-store + server revalidate 5s
#   => tre hien thi ~5-10s. Display-only: SL/TP/dong lenh cua engine dung markPriceOf
#   (TTL 3s) rieng, khong di qua duong nay.
# Idempotent: chay nhieu lan khong loi. Backup .bak_pricelive.
import os, shutil, sys

TICKER = os.path.join("src", "app", "api", "ticker", "route.ts")
AUTO = os.path.join("src", "app", "auto", "page.tsx")

TICKER_PAIRS = [
    ("        next: { revalidate: 15 },", "        next: { revalidate: 5 },"),
    ('        { headers: { "Cache-Control": "public, max-age=15" } },', '        { headers: { "Cache-Control": "no-store" } },'),
]
AUTO_PAIRS = [
    ("        const res = await fetch(`/api/ticker?symbols=${encodeURIComponent(pairListKey)}`);",
     '        const res = await fetch(`/api/ticker?symbols=${encodeURIComponent(pairListKey)}`, { cache: "no-store" });'),
    ("    const id = window.setInterval(() => void load(), 30000);",
     "    const id = window.setInterval(() => void load(), 5000);"),
]

def patch(path, pairs, marker, label):
    if not os.path.exists(path):
        print(f"KHONG THAY FILE: {path}"); sys.exit(1)
    src = open(path, encoding="utf-8").read()
    if marker in src:
        print(f"da ton tai ({label}) - bo qua."); return
    for old, new in pairs:
        n = src.count(old)
        if n != 1:
            print(f"  [anchor fail {label}] grep -nF {old[:60]!r} {path} (x{n})"); sys.exit(2)
        src = src.replace(old, new)
    bak = path + ".bak_pricelive"
    if not os.path.exists(bak):
        shutil.copy2(path, bak); print(f"  backup: {bak}")
    open(path, "w", encoding="utf-8").write(src)
    print(f"+ sua {path} ({label})")

def main():
    patch(TICKER, TICKER_PAIRS, "revalidate: 5", "ticker route 5s/no-store")
    patch(AUTO, AUTO_PAIRS, "void load(), 5000", "auto poll 5s")
    print("  build lai: npx tsc --noEmit && npm run build && pm2 restart elliott")

if __name__ == "__main__":
    main()
