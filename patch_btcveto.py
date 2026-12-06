#!/usr/bin/env python3
# patch_btcveto.py - Xoa hard-gate 'BTC regime trend_up - SHORT alt vetoed (code)'.
# Chi xoa dung 1 dong SHORT; cac hard-rule khac GIU NGUYEN (fee inversion,
# liquidation, rr<1, stake>30, lev>25, LONG veto khi BTC trend_down).
# Idempotent, backup .bak_btcveto.
import os, shutil, sys

P = os.path.join("src", "lib", "llm.ts")
OLD = '  if (hardRegime.includes("up") && s.side === "SHORT") hard.push(`BTC regime "${s.btcRegime}" - SHORT alt vetoed (code)`);'
NEW = '  // BTC-SHORT-VETO removed 07/12 per user request - SHORT alt cho phep ca khi BTC trend_up'

def main():
    if not os.path.exists(P):
        print(f"KHONG THAY FILE: {P}"); sys.exit(1)
    src = open(P, encoding="utf-8").read()
    if "SHORT alt vetoed" not in src:
        print("da patch (btcveto) - bo qua."); return
    n = src.count(OLD)
    if n != 1:
        print(f"  [anchor fail] dong SHORT veto x{n} (ky vong 1) - grep -nF 'SHORT alt vetoed' {P}"); sys.exit(2)
    bak = P + ".bak_btcveto"
    if not os.path.exists(bak):
        shutil.copy2(P, bak); print(f"  backup: {bak}")
    src = src.replace(OLD, NEW)
    open(P, "w", encoding="utf-8").write(src)
    print(f"+ sua {P} (xoa SHORT-alt BTC veto, giu LONG veto)")

if __name__ == "__main__":
    main()
