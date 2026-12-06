#!/usr/bin/env python3
# patch_capitalfix.py - sua hau qua fix_ledger.sh chay nham. fix_ledger ghi de
# dryStats() trong src/app/api/capital/route.ts bang ban "Freqtrade" GO lenh
# flash vao vi main: Locked tinh ca stake flash open, Book B tinh ca realized
# flash. Patch nay CHI them dieu kien loai flash cho 2 findMany do.
# Idempotent (marker "CAPITAL FLASH FIX"), backup .bak_capfix.
import os, shutil, sys

P = os.path.join("src", "app", "api", "capital", "route.ts")
DAMAGED = 'const models = ["autoTrade", "vulcanBook", "wyckoffBook", "liquidBook"] as const;'

EDITS = [
    (
        'const rows: any[] = await (db as any)[model].findMany({ where: { status: "open" }, select: { stakeAmt: true } });',
        '// CAPITAL FLASH FIX - lenh flash* thu vi flash rieng, khong phai margin main.\n'
        '    const rows: any[] = await (db as any)[model].findMany({ where: model === "autoTrade" ? { status: "open", OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] } : { status: "open" }, select: { stakeAmt: true } });',
        "locked",
    ),
    (
        'const rows: any[] = await (db as any)[model].findMany({ where: { status: "closed" }, select: { stakeAmt: true, [col]: true } });',
        '// CAPITAL FLASH FIX - realized main khong gom realized flash.\n'
        '    const rows: any[] = await (db as any)[model].findMany({ where: model === "autoTrade" ? { status: "closed", OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] } : { status: "closed" }, select: { stakeAmt: true, [col]: true } });',
        "closed",
    ),
]

def main():
    if not os.path.exists(P):
        print(f"KHONG THAY FILE: {P}"); sys.exit(1)
    src = open(P, encoding="utf-8").read()
    if "CAPITAL FLASH FIX" in src:
        print("da patch (capitalfix) - bo qua."); return
    if DAMAGED not in src:
        print("file khong o trang thai bi fix_ledger ghi de - khong lam gi (an toan)."); return
    for i, (old, new, name) in enumerate(EDITS, 1):
        n = src.count(old)
        if n != 1:
            print(f"  [anchor fail #{i}:{name}] grep -nF 'findMany' {P} (x{n})"); sys.exit(2)
    bak = P + ".bak_capfix"
    if not os.path.exists(bak):
        shutil.copy2(P, bak); print(f"  backup: {bak}")
    for old, new, _ in EDITS:
        src = src.replace(old, new)
    open(P, "w", encoding="utf-8").write(src)
    print(f"+ sua {P} (dryStats loai flash khoi main)")

if __name__ == "__main__":
    main()
