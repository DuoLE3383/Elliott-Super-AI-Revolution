#!/usr/bin/env python3
# patch_429cap.py - Cap moi cooldown 429 qua env LLM_429_COOLDOWN_MAX_MS.
# Ly do: pool chi con member duy nhat (primary :8888). 429 len cap 300s
# (hoac nhan "requests per day" -> khoa den nua dem UTC) = officer tat
# hang phut/hang gio du upstream da hoi phuc. Wrapper cap moi gia tri ve
# toi da LLM_429_COOLDOWN_MAX_MS (default 300000 = giu hanh vi cu).
# Idempotent, backup .bak_429cap.
import os, shutil, sys

P = os.path.join("src", "lib", "llm-pool.ts")

OLD = "export function cooldownFor429(\n"
NEW = """const LLM_429_CAP_MS = Number(process.env.LLM_429_COOLDOWN_MAX_MS || 300_000);
export function cooldownFor429(
  status: number,
  retryAfterHeader: string | null,
  bodySnippet: string,
  failStreak: number,
  now = Date.now(),
): number {
  return Math.min(cooldownFor429Base(status, retryAfterHeader, bodySnippet, failStreak, now), LLM_429_CAP_MS);
}

function cooldownFor429Base(
"""

def main():
    if not os.path.exists(P):
        print(f"KHONG THAY FILE: {P}"); sys.exit(1)
    src = open(P, encoding="utf-8").read()
    if "LLM_429_COOLDOWN_MAX_MS" in src:
        print("da patch (429cap) - bo qua."); return
    n = src.count(OLD)
    if n != 1:
        print(f"  [anchor fail] 'export function cooldownFor429(' x{n} (ky vong 1) - grep -nF 'cooldownFor429' {P}"); sys.exit(2)
    bak = P + ".bak_429cap"
    if not os.path.exists(bak):
        shutil.copy2(P, bak); print(f"  backup: {bak}")
    src = src.replace(OLD, NEW)
    open(P, "w", encoding="utf-8").write(src)
    print(f"+ sua {P} (cap moi cooldown 429 -> LLM_429_COOLDOWN_MAX_MS)")

if __name__ == "__main__":
    main()
