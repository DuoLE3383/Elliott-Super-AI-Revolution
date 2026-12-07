#!/usr/bin/env python3
# patch_deskconnect.py - Gan ExchangeConnect vao header /desk.
import os, shutil, sys
P = os.path.join("src", "app", "desk", "page.tsx")
A_OLD = '''import { FlashBox } from "@/components/desk/flash-box";'''
A_NEW = '''import { FlashBox } from "@/components/desk/flash-box";
import { ExchangeConnect } from "@/components/exchange-connect";'''
B_OLD = '''      <header className="z-10 shrink-0 border-b border-white/10 bg-black/70 backdrop-blur-sm">'''
B_NEW = '''      <header className="z-30 shrink-0 border-b border-white/10 bg-black/70 backdrop-blur-sm">'''
C_OLD = '''            <FlashBox />'''
C_NEW = '''            <ExchangeConnect />
            <FlashBox />'''
def main():
    if not os.path.exists(P):
        print(f"KHONG THAY FILE: {P}"); sys.exit(1)
    src = open(P, encoding="utf-8").read()
    if "exchange-connect" in src:
        print("da patch (deskconnect) - bo qua."); return
    bad = False
    for tag, old in (("A (import)", A_OLD), ("B (z header)", B_OLD), ("C (chen pill)", C_OLD)):
        n = src.count(old)
        if n != 1:
            print(f"  [anchor fail {tag}] x{n} (ky vong 1)"); bad = True
    if bad: sys.exit(2)
    bak = P + ".bak_xconn"
    if not os.path.exists(bak):
        shutil.copy2(P, bak); print(f"  backup: {bak}")
    src = src.replace(A_OLD, A_NEW).replace(B_OLD, B_NEW).replace(C_OLD, C_NEW)
    open(P, "w", encoding="utf-8").write(src)
    print(f"+ sua {P} (ExchangeConnect vao header desk)")
if __name__ == "__main__":
    main()
