#!/usr/bin/env python3
# patch_failopen2.py - Noi toggle "Fail-CLOSED" o AI panel vao engine.
# Truoc day toggle chi luu cfg.llmFailClosed ma engine khong doc (tick vo tac).
# Sau patch: fail-open khi env LLM_FAIL_OPEN=1 HOAC panel bo tick Fail-CLOSED
# (cfg.llmFailClosed === false). Chay SAU patch_failopen (v1). Idempotent,
# backup .bak_failopen2.
import os, shutil, sys

P = os.path.join("src", "lib", "engine.ts")

A_OLD = '''        reason: process.env.LLM_FAIL_OPEN === "1"
          ? "LLM pool unreachable \u2014 fail-open: entry theo code gates (LLM_FAIL_OPEN=1)"
          : "LLM provider pool unreachable \u2014 fail-closed blocks this entry",'''
A_NEW = '''        reason: (process.env.LLM_FAIL_OPEN === "1" || c.llmFailClosed === false)
          ? "LLM pool unreachable \u2014 fail-open: entry theo code gates (env LLM_FAIL_OPEN hoac panel Fail-CLOSED off)"
          : "LLM provider pool unreachable \u2014 fail-closed blocks this entry",'''

B_OLD = '''      const failOpen = process.env.LLM_FAIL_OPEN === "1";
      if (!failOpen) vetoed = true;'''
B_NEW = '''      const failOpen = process.env.LLM_FAIL_OPEN === "1" || c.llmFailClosed === false;
      if (!failOpen) vetoed = true;'''

C_OLD = '''    if (process.env.LLM_FAIL_OPEN !== "1") vetoed = true;
    v.lastCycleStatus = process.env.LLM_FAIL_OPEN === "1"
      ? `LLM error \u2014 fail-open ${row.symbol} ${row.interval} (entry theo code gates)`
      : `LLM error \u2014 fail-closed blocks ${row.symbol} ${row.interval}`;'''
C_NEW = '''    const fo = process.env.LLM_FAIL_OPEN === "1" || c.llmFailClosed === false;
    if (!fo) vetoed = true;
    v.lastCycleStatus = fo
      ? `LLM error \u2014 fail-open ${row.symbol} ${row.interval} (entry theo code gates)`
      : `LLM error \u2014 fail-closed blocks ${row.symbol} ${row.interval}`;'''

def main():
    if not os.path.exists(P):
        print(f"KHONG THAY FILE: {P}"); sys.exit(1)
    src = open(P, encoding="utf-8").read()
    if "c.llmFailClosed" in src:
        print("da patch (failopen2) - bo qua."); return
    if "LLM_FAIL_OPEN" not in src:
        print("CHUA ap patch_failopen (v1) - chay v1 truoc roi chay lai."); sys.exit(3)
    bad = False
    for tag, old in (("A (reason)", A_OLD), ("B (const)", B_OLD), ("C (catch)", C_OLD)):
        n = src.count(old)
        if n != 1:
            print(f"  [anchor fail {tag}] x{n} (ky vong 1) - grep -nF 'LLM_FAIL_OPEN' {P}"); bad = True
    if bad: sys.exit(2)
    bak = P + ".bak_failopen2"
    if not os.path.exists(bak):
        shutil.copy2(P, bak); print(f"  backup: {bak}")
    src = src.replace(A_OLD, A_NEW).replace(B_OLD, B_NEW).replace(C_OLD, C_NEW)
    open(P, "w", encoding="utf-8").write(src)
    print(f"+ sua {P} (toggle Fail-CLOSED panel + env LLM_FAIL_OPEN deu dieu khien fail-open)")

if __name__ == "__main__":
    main()
