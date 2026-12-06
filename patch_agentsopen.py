#!/usr/bin/env python3
# patch_agentsopen.py - bo mau "/12" khoi badge AGENTS OPEN tren /desk (yeu cau:
# "xoa cai /12 di ke no mo nhieu mo"). Badge chi con hien so unit SIM dang cam
# lenh ao. Idempotent, backup .bak_agopen.
import os, shutil, sys

P = os.path.join("src", "app", "desk", "page.tsx")

OLD = "AGENTS OPEN {openAgents.length}/12"
NEW = "AGENTS OPEN {openAgents.length}"

def main():
    if not os.path.exists(P):
        print(f"KHONG THAY FILE: {P}"); sys.exit(1)
    src = open(P, encoding="utf-8").read()
    if OLD not in src:
        if NEW in src:
            print("da patch (agentsopen) - bo qua."); return
        print("  [anchor fail] grep -nF 'AGENTS OPEN' " + P); sys.exit(2)
    bak = P + ".bak_agopen"
    if not os.path.exists(bak):
        shutil.copy2(P, bak); print(f"  backup: {bak}")
    open(P, "w", encoding="utf-8").write(src.replace(OLD, NEW))
    print(f"+ sua {P} (bo /12 khoi badge AGENTS OPEN)")

if __name__ == "__main__":
    main()
