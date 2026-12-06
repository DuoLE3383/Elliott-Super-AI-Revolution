#!/usr/bin/env python3
# patch_reviewtimeout.py - Nang timeout call review 8s -> 45s (pval).
import os, shutil, sys

P = os.path.join("src", "lib", "llm.ts")

OLD = '''          timeoutMs: Math.min(8000, Math.max(1, deadline - Date.now())),
          totalTimeoutMs: Math.max(1, deadline - Date.now()),
          preferFast: true,
          schemaRetry: true,'''
NEW = '''          timeoutMs: Math.min(pval("LLM_REVIEW_CALL_TIMEOUT_MS", 45_000), Math.max(1, deadline - Date.now())),
          totalTimeoutMs: Math.max(1, deadline - Date.now()),
          preferFast: true,
          schemaRetry: true,'''

def main():
    if not os.path.exists(P):
        print(f"KHONG THAY FILE: {P}"); sys.exit(1)
    src = open(P, encoding="utf-8").read()
    if 'LLM_REVIEW_CALL_TIMEOUT_MS' in src and OLD not in src:
        print("da patch (reviewtimeout) - bo qua."); return
    n = src.count(OLD)
    if n != 1:
        print(f"  [anchor fail] x{n}"); sys.exit(2)
    bak = P + ".bak_rto"
    if not os.path.exists(bak):
        shutil.copy2(P, bak); print(f"  backup: {bak}")
    open(P, "w", encoding="utf-8").write(src.replace(OLD, NEW))
    print("+ call review: timeout 8s -> 45s (LLM_REVIEW_CALL_TIMEOUT_MS)")

if __name__ == "__main__":
    main()
