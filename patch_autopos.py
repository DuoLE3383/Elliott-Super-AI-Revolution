#!/usr/bin/env python3
# patch_autopos.py - AN lenh flash khoi Open Positions ben /auto. Flash co close
# rieng (flashWatch server 10s/lan) nen khong can hien/close o UI nay. Loc tai
# nguon opens cua auto-panel -> modal, so luong, badge FLASH, PnL per-book tu
# bien mat. Idempotent (marker "AUTOPOS FLASH HIDE"), backup .bak_autopos.
import os, shutil, sys

P = os.path.join("src", "components", "auto-panel.tsx")

OLD = "  const opens = [...(auto?.opens ?? (auto?.open ? [auto.open] : [])), ...booksOpen];"
NEW = (
    "  // AUTOPOS FLASH HIDE - lenh flash (vi flash rieng) khong hien o Open Positions /auto;\n"
    "  // close do flashWatch (server) lo, khong can UI ben day.\n"
    "  const opens = [...(auto?.opens ?? (auto?.open ? [auto.open] : [])), ...booksOpen]\n"
    '    .filter((o: any) => !String((o as any).methodId ?? "").startsWith("flash"));'
)

def main():
    if not os.path.exists(P):
        print(f"KHONG THAY FILE: {P}"); sys.exit(1)
    src = open(P, encoding="utf-8").read()
    if "AUTOPOS FLASH HIDE" in src:
        print("da patch (autopos) - bo qua."); return
    n = src.count(OLD)
    if n != 1:
        print(f"  [anchor fail] grep -nF 'const opens = [' {P} (x{n})"); sys.exit(2)
    bak = P + ".bak_autopos"
    if not os.path.exists(bak):
        shutil.copy2(P, bak); print(f"  backup: {bak}")
    open(P, "w", encoding="utf-8").write(src.replace(OLD, NEW))
    print(f"+ sua {P} (an flash khoi Open Positions /auto)")

if __name__ == "__main__":
    main()
