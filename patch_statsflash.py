#!/usr/bin/env python3
# patch_statsflash.py - TACH flash KHOI stats.ts ledger + arena.ts bookStats
# (buoc cuoi cua flashdetach — issue #10):
#   1. src/lib/stats.ts  — ledger book B (autoTrade) loai row methodId=flash:
#      /auto 4 tiles (Balance/Total PnL/ROI/Win rate), strategy card Elliott
#      (PnL/WR), /stats TOTAL EQUITY/PNL/WR/TRADES con dang gom flash ->
#      Total PnL -159.36 trong khi Balance +542.86 so start (2 cong thuc khac nhau).
#      pnlOpen cua ledger cung loai flash open (uPnL flash chi o /desk).
#   2. src/lib/arena.ts  — bookStats B nClosed/nOpen loai flash (card Elliott
#      "Closed / Open 100 / 2" dang dem 20 flash closed + 2 flash open).
# 2-pha: validate TOAN BO anchor ca hai file truoc khi ghi. Idempotent (marker
# skip per file). Backup .bak_statsflash.
import os, shutil, sys

STA = os.path.join("src", "lib", "stats.ts")
ARE = os.path.join("src", "lib", "arena.ts")
BAK = ".bak_statsflash"

STA_EDITS = [
    (
        'import { readUnifiedSettled } from "@/lib/unified-balance";',
        'import { readUnifiedSettled, isFlashMethod } from "@/lib/unified-balance";'
        '\n// TACH FLASH — flash la vi lab rieng (settle o flash-settled): khong tinh'
        '\n// vao ledger book B cua /auto tiles + strategy cards + /stats.',
        "import",
    ),
    (
        '            const br: any[] = await (db as any)[b.model].findMany({ take: 5000, orderBy: { createdAt: "asc" } });',
        '            // TACH FLASH — book B (autoTrade) loai row methodId=flash.\n'
        '            const br: any[] = await (db as any)[b.model].findMany(b.model === "autoTrade"\n'
        '              ? { where: { OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] }, take: 5000, orderBy: { createdAt: "asc" } }\n'
        '              : { take: 5000, orderBy: { createdAt: "asc" } });',
        "ledger-b",
    ),
    (
        """        for (const x of allOpens as any[]) {
          const m = marginOfL(x);""",
        """        const ledgerOpens = (allOpens as any[]).filter((x) => !isFlashMethod(x.methodId));
        for (const x of ledgerOpens) {
          const m = marginOfL(x);""",
        "pnl-open",
    ),
    (
        "open: (allOpens as any[]).length,",
        "open: ledgerOpens.length,",
        "open-count",
    ),
]

ARE_EDITS = [
    (
        '    db.autoTrade.findMany({ where: { status: "closed" }, orderBy: { exitTime: "asc" } }),',
        '    // TACH FLASH — book B stats khong tinh lenh flash (vi flash rieng).\n'
        '    db.autoTrade.findMany({ where: { status: "closed", OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] }, orderBy: { exitTime: "asc" } }),',
        "bclosed",
    ),
    (
        '    db.autoTrade.count({ where: { status: "open" } }),',
        '    db.autoTrade.count({ where: { status: "open", OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] } }),',
        "bopen",
    ),
]

def load(path):
    if not os.path.exists(path):
        print(f"KHONG THAY FILE: {path}"); sys.exit(1)
    return open(path, encoding="utf-8").read()

def apply(path, src, edits, marker, label):
    if marker in src:
        print(f"da patch ({label}) - bo qua."); return src, False
    for i, (old, new, name) in enumerate(edits, 1):
        n = src.count(old)
        if n != 1:
            key = old.strip().splitlines()[0][:60]
            print(f"  [anchor fail {label}#{i}:{name}] grep -nF {key!r} {path} (x{n})"); sys.exit(2)
        src = src.replace(old, new)
    return src, True

def main():
    sta_src = load(STA)
    are_src = load(ARE)
    sta_new, sta_chg = apply(STA, sta_src, STA_EDITS, "TACH FLASH", "stats")
    are_new, are_chg = apply(ARE, are_src, ARE_EDITS, "TACH FLASH", "arena")
    if not sta_chg and not are_chg:
        print("ca hai file da patch - khong lam gi."); return
    for path, new, chg in [(STA, sta_new, sta_chg), (ARE, are_new, are_chg)]:
        if not chg: continue
        bak = path + BAK
        if not os.path.exists(bak):
            shutil.copy2(path, bak); print(f"  backup: {bak}")
        open(path, "w", encoding="utf-8").write(new)
        print(f"+ sua {path}")
    print("  build lai: rm -rf .next/types && npx tsc --noEmit && npm run build && pm2 restart elliott")

if __name__ == "__main__":
    main()
