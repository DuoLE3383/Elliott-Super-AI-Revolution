#!/usr/bin/env python3
# patch_failopen.py - LLM_FAIL_OPEN=1: pool LLM chet/unreachable thi KHONG chan
# entry nua (entry di tiep theo code gates); LLM con song va noi "skip" thi van
# honored. Mac dinh (khong env) giu fail-closed nhu cu. Idempotent, backup .bak_failopen.
import os, shutil, sys

P = os.path.join("src", "lib", "engine.ts")

R1_OLD = '''        verdict: "unreachable",
        reason: "LLM provider pool unreachable \u2014 fail-closed blocks this entry",
        ms: timeoutMs,
        at: Date.now(),
      };
      persistEngine();
      vetoed = true;
      v.lastCycleStatus = `LLM pool unreachable \u2014 fail-closed blocks ${row.symbol} ${row.interval}`;'''
R1_NEW = '''        verdict: "unreachable",
        reason: process.env.LLM_FAIL_OPEN === "1"
          ? "LLM pool unreachable \u2014 fail-open: entry theo code gates (LLM_FAIL_OPEN=1)"
          : "LLM provider pool unreachable \u2014 fail-closed blocks this entry",
        ms: timeoutMs,
        at: Date.now(),
      };
      persistEngine();
      const failOpen = process.env.LLM_FAIL_OPEN === "1";
      if (!failOpen) vetoed = true;
      v.lastCycleStatus = failOpen
        ? `LLM pool unreachable \u2014 fail-open ${row.symbol} ${row.interval} (entry theo code gates)`
        : `LLM pool unreachable \u2014 fail-closed blocks ${row.symbol} ${row.interval}`;'''

R2_OLD = '''\u2014 fail-closed is blocking ALL new entries (latest: ${row.symbol} ${row.interval}).'''
R2_NEW = '''\u2014 ${failOpen ? "fail-open: entries follow code gates (LLM_FAIL_OPEN=1)" : "fail-closed is blocking ALL new entries"} (latest: ${row.symbol} ${row.interval}).'''

R3_OLD = '''    vetoed = true;
    v.lastCycleStatus = `LLM error \u2014 fail-closed blocks ${row.symbol} ${row.interval}`;'''
R3_NEW = '''    if (process.env.LLM_FAIL_OPEN !== "1") vetoed = true;
    v.lastCycleStatus = process.env.LLM_FAIL_OPEN === "1"
      ? `LLM error \u2014 fail-open ${row.symbol} ${row.interval} (entry theo code gates)`
      : `LLM error \u2014 fail-closed blocks ${row.symbol} ${row.interval}`;'''

def main():
    if not os.path.exists(P):
        print(f"KHONG THAY FILE: {P}"); sys.exit(1)
    src = open(P, encoding="utf-8").read()
    if "LLM_FAIL_OPEN" in src:
        print("da patch (failopen) - bo qua."); return
    bad = False
    for tag, old in (("R1 (unreachable)", R1_OLD), ("R2 (telegram)", R2_OLD), ("R3 (catch)", R3_OLD)):
        n = src.count(old)
        if n != 1:
            print(f"  [anchor fail {tag}] x{n} (ky vong 1) - grep -nF 'fail-closed' {P}"); bad = True
    if bad: sys.exit(2)
    bak = P + ".bak_failopen"
    if not os.path.exists(bak):
        shutil.copy2(P, bak); print(f"  backup: {bak}")
    src = src.replace(R1_OLD, R1_NEW).replace(R2_OLD, R2_NEW).replace(R3_OLD, R3_NEW)
    open(P, "w", encoding="utf-8").write(src)
    print(f"+ sua {P} (LLM_FAIL_OPEN=1 -> unreachable khong chan entry)")

if __name__ == "__main__":
    main()
