#!/usr/bin/env python3
# patch_auditnoflash.py - Audit/repair so dry-run CHI cham so chinh, khong dong
# den flash (methodId=flash*). Truoc day route audit lay toan bo bang AutoTrade
# ke ca flash rows -> repair se viet ROI flash + pha chuoi von. Flash co so
# rieng (book flash) nen phai loai. Idempotent, backup .bak_anf.
import os, shutil, sys

P = os.path.join("src", "app", "api", "autotrade", "route.ts")

A_OLD = '''  if (body.action === "audit") {
    const rows = await db.autoTrade.findMany({ orderBy: { createdAt: "asc" } });
    const report = auditBook(rows);'''
A_NEW = '''  if (body.action === "audit") {
    const allRows = await db.autoTrade.findMany({ orderBy: { createdAt: "asc" } });
    // TACH FLASH - audit/repair chi cham so chinh; flash co so rieng, khong sui.
    const rows = allRows.filter((r: any) => !isFlashMethod(r.methodId));
    const flashSkipped = allRows.length - rows.length;
    const report = auditBook(rows);'''

B_OLD = '''      const after = await db.autoTrade.findMany({ orderBy: { createdAt: "asc" } });
      const reportAfter = auditBook(after);'''
B_NEW = '''      const after = (await db.autoTrade.findMany({ orderBy: { createdAt: "asc" } })).filter((r: any) => !isFlashMethod(r.methodId));
      const reportAfter = auditBook(after);'''

C_OLD = '''    return NextResponse.json({ ok: true, repaired: false, report });'''
C_NEW = '''    return NextResponse.json({ ok: true, repaired: false, flashSkipped, report });'''

def main():
    if not os.path.exists(P):
        print(f"KHONG THAY FILE: {P}"); sys.exit(1)
    src = open(P, encoding="utf-8").read()
    if "TACH FLASH - audit/repair" in src:
        print("da patch (auditnoflash) - bo qua."); return
    bad = False
    for tag, old in (("A (rows)", A_OLD), ("B (after)", B_OLD), ("C (return)", C_OLD)):
        n = src.count(old)
        if n != 1:
            print(f"  [anchor fail {tag}] x{n} (ky vong 1)"); bad = True
    if bad: sys.exit(2)
    bak = P + ".bak_anf"
    if not os.path.exists(bak):
        shutil.copy2(P, bak); print(f"  backup: {bak}")
    src = src.replace(A_OLD, A_NEW).replace(B_OLD, B_NEW).replace(C_OLD, C_NEW)
    open(P, "w", encoding="utf-8").write(src)
    print(f"+ sua {P} (audit/repair loai flash rows)")

if __name__ == "__main__":
    main()
