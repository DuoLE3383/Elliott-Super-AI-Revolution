#!/usr/bin/env python3
# patch_statusdedupe.py - Status log khong nhan ban cung mot status text.
import os, shutil, sys
E = os.path.join("src", "lib", "engine.ts")
OLD = '    if (status && (lastStatus?.status !== status || lastStatus.at !== v.lastCycleAt)) {'
NEW = '    if (status && lastStatus?.status !== status) {  // statusdedupe - chi push khi text doi'
def main():
    src = open(E, encoding="utf-8").read()
    if NEW in src and OLD not in src:
        print("da patch (statusdedupe) - bo qua."); return
    n = src.count(OLD)
    if n != 1:
        print(f"[anchor fail] x{n}"); sys.exit(2)
    bak = E + ".bak_sdedupe"
    if not os.path.exists(bak):
        shutil.copy2(E, bak); print(f"  backup: {bak}")
    open(E, "w", encoding="utf-8").write(src.replace(OLD, NEW))
    print("+ status log chi push khi status text thay doi")
main()
