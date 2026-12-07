#!/usr/bin/env python3
# patch_hardtop50.py - Hard-set UNIVERSE_TOP = 50 (bo doc pval/param-store).
# Truoc do rankUniverse va submitScan doc pval("UNIVERSE_TOP") tai cho goi,
# param store (panel /ai / tuner) ghi de duoc va da tu xuong 25. Fix cung 50
# o ca 2 diem doc. Idempotent, backup .bak_top50.
import os, shutil, sys

U = os.path.join("src", "lib", "universe.ts")
E = os.path.join("src", "lib", "engine.ts")

A_OLD = 'export function rankUniverse(rows: UniverseRow[], top = pval("UNIVERSE_TOP", UNIVERSE_TOP)): UniverseRow[] {'
A_NEW = 'export function rankUniverse(rows: UniverseRow[], top = 50): UniverseRow[] { // HARD TOP 50 - khong doc param store nua'

B_OLD = 'await submitScan({ pairs: uniSyms.slice(0, pval("UNIVERSE_TOP", UNIVERSE_TOP)), intervals: ["1h", "4h"] }).promise;'
B_NEW = 'await submitScan({ pairs: uniSyms.slice(0, 50), intervals: ["1h", "4h"] }).promise; // HARD TOP 50'

def patch(path, old, new, tag):
    if not os.path.exists(path):
        print(f"KHONG THAY FILE: {path}"); return False
    src = open(path, encoding="utf-8").read()
    if "HARD TOP 50" in src:
        print(f"da patch ({tag}) - bo qua."); return True
    n = src.count(old)
    if n != 1:
        print(f"  [anchor fail {tag}] x{n} (ky vong 1)"); return False
    bak = path + ".bak_top50"
    if not os.path.exists(bak):
        shutil.copy2(path, bak); print(f"  backup: {bak}")
    open(path, "w", encoding="utf-8").write(src.replace(old, new))
    print(f"+ sua {path} ({tag})")
    return True

def main():
    ok = patch(U, A_OLD, A_NEW, "rankUniverse")
    ok = patch(E, B_OLD, B_NEW, "submitScan") and ok
    if not ok: sys.exit(2)

if __name__ == "__main__":
    main()
