#!/usr/bin/env python3
# patch_flashreport_fix.py - sua patch_flashreport: autotrade.ts KHONG duoc
# import unified-balance (file nay bi bundle vao client page /ai; unified-balance
# keo node:fs -> Turbopack "does not support external modules" -> build chet).
# Thay bang helper LOCAL cung ten. Idempotent (marker "Helper LOCAL").
import os, shutil, sys

ATR = os.path.join("src", "lib", "autotrade.ts")

OLD = """import { isFlashMethod } from "./unified-balance";
// TACH FLASH - lenh methodId=flash (vi lab rieng) khong vao bao cao TG."""

NEW = """// TACH FLASH - lenh methodId=flash (vi lab rieng) khong vao bao cao TG.
// Helper LOCAL - khong import unified-balance: autotrade.ts bi bundle vao client
// (page /ai), unified-balance keo node:fs -> Turbopack build fail app-client chunk.
const isFlashMethod = (m?: string | null): boolean => typeof m === "string" && m.startsWith("flash");"""

def main():
    if not os.path.exists(ATR):
        print(f"KHONG THAY FILE: {ATR}"); sys.exit(1)
    src = open(ATR, encoding="utf-8").read()
    if "Helper LOCAL" in src:
        print("da patch (flashreport-fix) - bo qua."); return
    n = src.count(OLD)
    if n != 1:
        print(f"  [anchor fail] grep -nF 'unified-balance' {ATR} (x{n})"); sys.exit(2)
    bak = ATR + ".bak_flashfix"
    if not os.path.exists(bak):
        shutil.copy2(ATR, bak); print(f"  backup: {bak}")
    open(ATR, "w", encoding="utf-8").write(src.replace(OLD, NEW))
    print(f"+ sua {ATR} (isFlashMethod -> helper local)")
    print("  build lai: rm -rf .next/types && npx tsc --noEmit && npm run build && pm2 restart elliott")

if __name__ == "__main__":
    main()
