#!/usr/bin/env python3
# patch_posmark.py - Mark price card open position het freeze
# Goc: /api/ticker cap .slice(0, 80) nhung PATCH 3/3b noi symbol vi the mo
#   VAO CUOI pairListKey (sau allPairs). allPairs >= 80 -> symbol vi the bi
#   cat -> response thieu ticker vi the -> modal rinh nhanh STALE:
#   mark = entryPrice, ROI 0.00% — dong bang vinh vien.
# Endpoint /fapi/v1/ticker/24hr cua futures BO QUA params symbols va luon tra
#   ca board (comment trong route tu xac nhan) — nen cap 80 vo nghia ve payload.
# Fix:
#   1) route: cap 80 -> 500 (van la filter, khong phai gioi han payload).
#   2) /auto: pairListKey UU TIEN symbol vi the mo len DAU (openSymbols +
#      booksOpenSymbols truoc allPairs) — cat bao gio cung cat watchlist truoc.
#   3) /auto: backfill alias nguoc vao map (PEPEUSDT -> 1000PEPEUSDT) het
#      lookup hun cho vi the luu ten spot legacy.
# Idempotent. Backup .bak_posmark.
import os, shutil, sys

RT = os.path.join("src", "app", "api", "ticker", "route.ts")
PG = os.path.join("src", "app", "auto", "page.tsx")

def edit(path, pairs, marker, label):
    if not os.path.exists(path):
        print(f"KHONG THAY FILE: {path}"); sys.exit(1)
    src = open(path, encoding="utf-8").read()
    if marker in src:
        print(f"da patch ({label}) - bo qua."); return
    for old, new in pairs:
        n = src.count(old)
        if n != 1:
            print(f"  [anchor fail {label}] grep -nF {old[:60]!r} {path} (x{n})"); sys.exit(2)
        src = src.replace(old, new)
    bak = path + ".bak_posmark"
    if not os.path.exists(bak):
        shutil.copy2(path, bak); print(f"  backup: {bak}")
    open(path, "w", encoding="utf-8").write(src)
    print(f"+ sua {path} ({label})")

def main():
    edit(RT, [
        ("  ).slice(0, 80);",
         '''  ).slice(0, 500);'''),
    ], "slice(0, 500)", "ticker route: cap 500")

    edit(PG, [
        (r'''  const pairListKey = useMemo(
    () => [...new Set([...allPairs, ...openSymbols, ...booksOpenSymbols])].join(","),
    [allPairs, openSymbols, booksOpenSymbols],
  );''',
         r'''  const pairListKey = useMemo(
    // UU TIEN symbol vi the mo len DAU — /api/ticker cap 80 (cu) cat phan duoi,
    // opens o cuoi danh sach nen bi cut -> Mark dong bang o entry. Vi the moi
    // quan trong hon watchlist: opens truoc, watchlist sau.
    () => [...new Set([...openSymbols, ...booksOpenSymbols, ...allPairs])].join(","),
    [allPairs, openSymbols, booksOpenSymbols],
  );'''),
        (r'''        const map: Record<string, Ticker> = {};
        for (const tk of json.tickers) map[tk.symbol] = tk;
        setTickers(map);''',
         r'''        const map: Record<string, Ticker> = {};
        for (const tk of json.tickers) map[tk.symbol] = tk;
        // backfill alias nguoc — vi the luu ten spot legacy (PEPEUSDT) nhung
        // response chua symbol perp (1000PEPEUSDT); khong backfill thi lookup
        // hun -> Mark = entry (STALE).
        for (const s of pairListKey.split(",")) {
          const al = aliasFuturesSymbol(s);
          if (al && al !== s && map[al] && !map[s]) map[s] = map[al];
        }
        setTickers(map);'''),
    ], "backfill alias nguoc", "auto page: opens-first + alias backfill")

    print("  build lai: rm -rf .next/types && npx tsc --noEmit && npm run build && pm2 restart elliott")

if __name__ == "__main__":
    main()
