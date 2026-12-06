#!/usr/bin/env python3
# patch_capital_eq.py - fix /api/capital equity thieu Locked (von bi khoa cua lenh open).
# BENH: equity = settled.balance + L.pnlOpen. Nhung settled.balance (= wallet-settled)
# la FREE - da bi tru stake cac lenh open luc settleOpen. pnlOpen lai tinh unrealized
# tren margin DAY DU => equity thieu dung Σ stakeAmt lenh open.
# THUOC: equity = Free + Locked + pnlOpen (mark-to-market dung).
# Idempotent: chay nhieu lan khong loi. Backup .bak_capeq.
import os, shutil, sys

TAG = "capeq"
F = os.path.join("src", "app", "api", "capital", "route.ts")

ANCHOR_IMPORT = 'import { readUnifiedSettled } from "@/lib/unified-balance";'
NEW_IMPORT = 'import { getLockedMargin, readUnifiedSettled } from "@/lib/unified-balance";'

ANCHOR = """  const equityBase = settled ? settled.balance : start + L.pnlClosed;
  return {
    mode: "dry",
    equity: r2(equityBase + L.pnlOpen),"""

REPL = """  // capeq: settled.balance = Free (da tru stake lenh open); pnlOpen tinh tren margin
  // day du -> phai cong lai Locked de equity khong thieu von bi khoa.
  const lockedOpen = settled ? await getLockedMargin().catch(() => 0) : 0;
  const equityBase = (settled ? settled.balance + lockedOpen : start + L.pnlClosed);
  return {
    mode: "dry",
    equity: r2(equityBase + L.pnlOpen),"""

def main():
    if not os.path.exists(F):
        print(f"KHONG THAY FILE: {F}"); sys.exit(1)
    src = open(F, encoding="utf-8").read()
    if "capeq:" in src:
        print("da ton tai (capeq) - bo qua."); return
    if ANCHOR_IMPORT in src:
        src = src.replace(ANCHOR_IMPORT, NEW_IMPORT, 1)
        print(f"+ import getLockedMargin: {F}")
    elif NEW_IMPORT in src:
        print("  import da co getLockedMargin - bo qua")
    else:
        print("  [anchor fail import] grep -n 'unified-balance' " + F); sys.exit(2)
    if ANCHOR in src:
        src = src.replace(ANCHOR, REPL, 1)
        print(f"+ equity cong them Locked: {F}")
    else:
        print("  [anchor fail equity] grep -n 'equityBase' " + F); sys.exit(2)
    bak = F + ".bak_" + TAG
    shutil.copy2(F, bak); print(f"  backup: {bak}")
    open(F, "w", encoding="utf-8").write(src)
    print("  build lai: npx tsc --noEmit && npm run build && pm2 restart elliott")

if __name__ == "__main__":
    main()
