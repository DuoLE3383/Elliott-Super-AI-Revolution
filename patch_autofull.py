#!/usr/bin/env python3
# patch_autofull.py - /auto full-width nhu /desk: bo mx-auto max-w-[1560px].
import os, shutil, sys
P = os.path.join("src", "app", "auto", "page.tsx")
A_OLD = '''        <main className="mx-auto w-full max-w-[1560px] flex-1 px-2 py-2.5 sm:px-3 xl:min-h-0 xl:overflow-hidden">'''
A_NEW = '''        <main className="w-full flex-1 px-2 py-2.5 sm:px-3 xl:min-h-0 xl:overflow-hidden">'''
def main():
    if not os.path.exists(P):
        print(f"KHONG THAY FILE: {P}"); sys.exit(1)
    src = open(P, encoding="utf-8").read()
    if 'main className="w-full flex-1 px-2 py-2.5' in src:
        print("da patch (autofull) - bo qua."); return
    n = src.count(A_OLD)
    if n != 1:
        print(f"  [anchor fail main] x{n} (ky vong 1)"); sys.exit(2)
    bak = P + ".bak_fullw"
    if not os.path.exists(bak):
        shutil.copy2(P, bak); print(f"  backup: {bak}")
    open(P, "w", encoding="utf-8").write(src.replace(A_OLD, A_NEW))
    print(f"+ sua {P} (full width)")
if __name__ == "__main__":
    main()
