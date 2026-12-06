#!/usr/bin/env python3
# patch_408cooldown.py - HTTP 408 (request timeout thoang) cooldown 30s, KHONG 30p.
import os, shutil, sys

P = os.path.join("src", "lib", "llm-pool.ts")

OLD = '''      if (res.status >= 500) {
        markFail(m.id, HEALTH_COOLDOWN_MS, `http-${res.status} server`);
        console.log(`[llm-pool] ${m.id} ${res.status} health cooldown 30s`);
        continue;
      }'''
NEW = '''      if (res.status >= 500 || res.status === 408) {
        markFail(m.id, HEALTH_COOLDOWN_MS, `http-${res.status} server`);
        console.log(`[llm-pool] ${m.id} ${res.status} health cooldown 30s`);
        continue;
      }'''

def main():
    if not os.path.exists(P):
        print(f"KHONG THAY FILE: {P}"); sys.exit(1)
    src = open(P, encoding="utf-8").read()
    if "res.status >= 500 || res.status === 408" in src and OLD not in src:
        print("da patch (408cooldown) - bo qua."); return
    n = src.count(OLD)
    if n != 1:
        print(f"  [anchor fail] x{n}"); sys.exit(2)
    bak = P + ".bak_408"
    if not os.path.exists(bak):
        shutil.copy2(P, bak); print(f"  backup: {bak}")
    open(P, "w", encoding="utf-8").write(src.replace(OLD, NEW))
    print("+ 408 -> health cooldown 30s (khong con 30m)")

if __name__ == "__main__":
    main()
