#!/usr/bin/env python3
# patch_statsnoflash.py - Loai flash (methodId=flash*) khoi 4 section stats doc
# bang AutoTrade: combo (+ count cheo), equity/H8 chain, hist (by hour/day),
# flow. Section "books" da tu loai tu truoc. Flash co so rieng - thong ke so
# chinh phai khong con "dinh" flash. Idempotent, backup .bak_snf.
import os, shutil, sys

P = os.path.join("src", "lib", "stats.ts")

P1_OLD = '''    const rows = await db.autoTrade.findMany({
      where: { status: "closed" },
      select: { symbol: true, interval: true, status: true, pnlPct: true },
    });'''
P1_NEW = '''    const rows = (await db.autoTrade.findMany({
      where: { status: "closed" },
      select: { symbol: true, interval: true, status: true, pnlPct: true, methodId: true },
    })).filter((r: any) => !isFlashMethod(r.methodId)); // TACH FLASH - so chinh khong tinh flash'''

P2_OLD = '''    const winsByCount = await db.autoTrade.count({ where: { status: "closed", pnlPct: { gt: 0 } } });'''
P2_NEW = '''    const winsByCount = await db.autoTrade.count({ where: { status: "closed", pnlPct: { gt: 0 }, OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] } });'''

P3_OLD = '''    const closedCurve = await db.autoTrade.findMany({
      where: { status: "closed", exitTime: { not: null } },
      select: { exitTime: true, stakeAmt: true, pnlPct: true },
      orderBy: { exitTime: "desc" },
      take: 300,
    });'''
P3_NEW = '''    const closedCurve = (await db.autoTrade.findMany({
      where: { status: "closed", exitTime: { not: null } },
      select: { exitTime: true, stakeAmt: true, pnlPct: true, methodId: true },
      orderBy: { exitTime: "desc" },
      take: 300,
    })).filter((r: any) => !isFlashMethod(r.methodId)); // TACH FLASH'''

P4_OLD = '''    const rows = await db.autoTrade.findMany({
      select: { status: true, exitKind: true, pnlPct: true, exitTime: true, symbol: true, interval: true, side: true, capitalBefore: true, stakePct: true, capitalAfter: true, entryTime: true, leverage: true, entryPrice: true, exitPrice: true, stakeAmt: true },
      orderBy: { createdAt: "desc" },
      take: 2000,
    });'''
P4_NEW = '''    const rows = (await db.autoTrade.findMany({
      select: { status: true, exitKind: true, pnlPct: true, exitTime: true, symbol: true, interval: true, side: true, capitalBefore: true, stakePct: true, capitalAfter: true, entryTime: true, leverage: true, entryPrice: true, exitPrice: true, stakeAmt: true, methodId: true },
      orderBy: { createdAt: "desc" },
      take: 2000,
    })).filter((r: any) => !isFlashMethod(r.methodId)); // TACH FLASH - hist khong tinh flash'''

P5_OLD = '''      const rows = await db.autoTrade.findMany({ // lay full: can margin/entry/exit/leverage/p1Pct/p1Share de tinh PARTIAL
        orderBy: { createdAt: "desc" },
        take: 2000,
      });'''
P5_NEW = '''      const rows = (await db.autoTrade.findMany({ // lay full: can margin/entry/exit/leverage/p1Pct/p1Share de tinh PARTIAL
        orderBy: { createdAt: "desc" },
        take: 2000,
      })).filter((r: any) => !isFlashMethod((r as any).methodId)); // TACH FLASH'''

def main():
    if not os.path.exists(P):
        print(f"KHONG THAY FILE: {P}"); sys.exit(1)
    src = open(P, encoding="utf-8").read()
    if "TACH FLASH - hist khong tinh flash" in src:
        print("da patch (statsnoflash) - bo qua."); return
    bad = False
    for tag, old in (("P1 (combo)", P1_OLD), ("P2 (count)", P2_OLD), ("P3 (curve)", P3_OLD), ("P4 (hist)", P4_OLD), ("P5 (flow)", P5_OLD)):
        n = src.count(old)
        if n != 1:
            print(f"  [anchor fail {tag}] x{n} (ky vong 1)"); bad = True
    if bad: sys.exit(2)
    bak = P + ".bak_snf"
    if not os.path.exists(bak):
        shutil.copy2(P, bak); print(f"  backup: {bak}")
    for o, n in ((P1_OLD, P1_NEW), (P2_OLD, P2_NEW), (P3_OLD, P3_NEW), (P4_OLD, P4_NEW), (P5_OLD, P5_NEW)):
        src = src.replace(o, n)
    open(P, "w", encoding="utf-8").write(src)
    print(f"+ sua {P} (4 section stats loai flash)")

if __name__ == "__main__":
    main()
