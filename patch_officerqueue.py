#!/usr/bin/env python3
# patch_officerqueue.py - Officer QUEUE + min-gap 139s giua cac call LLM that su.
import os, shutil, sys

LLM = os.path.join("src", "lib", "llm.ts")
WDG = os.path.join("scripts", "watchdog.mjs")

A1_OLD = 'export const LLM_VERDICT_TIMEOUT_MS = 25_000;'
A1_NEW = 'export const LLM_VERDICT_TIMEOUT_MS = pval("LLM_VERDICT_TIMEOUT_MS", 200_000);'

A2_OLD = '''let llmChain: Promise<unknown> = Promise.resolve();
function withLlmLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = llmChain.then(fn, fn);
  llmChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}'''
A2_NEW = '''let llmChain: Promise<unknown> = Promise.resolve();
// OFFICER QUEUE - moi call LLM THAT SU (review HTTP) cach nhau toi thieu
// LLM_MIN_GAP_MS (mac dinh 139s) de free-tier RPM khong tran. Call vao hang
// doi tu dong: lock da serialize, gap them khoang nghi giua 2 call lien tiep.
// Cache hit / skip-code khong qua lock -> khong tinh gap, khong ton quota.
let lastLlmCallAt = 0;
function withLlmLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = llmChain.then(async () => {
    const gap = pval("LLM_MIN_GAP_MS", 139_000);
    const waitMs = lastLlmCallAt + gap - Date.now();
    if (waitMs > 0) await new Promise<void>((r) => setTimeout(r, waitMs));
    lastLlmCallAt = Date.now();
    return fn();
  });
  llmChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}'''

A3_OLD = 'const LLM_EVERY_MS = 120_000;'
A3_NEW = 'const LLM_EVERY_MS = 139_000; // spaced like LLM_MIN_GAP_MS - probe khong tranh slot voi engine review'

def patch(path, old, new, marker, bak):
    if not os.path.exists(path):
        print(f"KHONG THAY FILE: {path}"); sys.exit(1)
    src = open(path, encoding="utf-8").read()
    if marker in src and old not in src:
        print(f"da patch ({marker[:24]}...) - bo qua."); return
    n = src.count(old)
    if n != 1:
        print(f"  [anchor fail] {path} x{n}"); sys.exit(2)
    b = path + bak
    if not os.path.exists(b):
        shutil.copy2(path, b); print(f"  backup: {b}")
    open(path, "w", encoding="utf-8").write(src.replace(old, new))
    print(f"+ sua {path}")

def main():
    patch(LLM, A1_OLD, A1_NEW, 'LLM_VERDICT_TIMEOUT_MS = pval("LLM_VERDICT_TIMEOUT_MS"', ".bak_oqueue")
    patch(LLM, A2_OLD, A2_NEW, "OFFICER QUEUE", ".bak_oqueue")
    patch(WDG, A3_OLD, A3_NEW, "LLM_EVERY_MS = 139_000", ".bak_oqueue")
    print("+ officer queue: gap 139s giua cac call + deadline 200s + watchdog 139s")

if __name__ == "__main__":
    main()
