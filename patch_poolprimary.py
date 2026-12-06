#!/usr/bin/env python3
# patch_poolprimary.py - Officer chi di LiteLLM :8888 + cap cooldown 429 5 phut.
import os, shutil, sys

P = os.path.join("src", "lib", "llm-pool.ts")

SIG = 'export function poolChatMembers(primary: { chatBase: string; model: string; apiKey: string; flavor: PoolFlavor } | null): PoolCandidate[] {'
B1_NEW = '''  // PRIMARY-ONLY khi LLM_URL la LiteLLM :8888 — pool tu loai hoac fallback
  // (zai/gemini trong config.yaml). Khong nem member direct (groq/openrouter/...)
  // vao duong review — chung canh tranh quota va gay 402/429 ao.
  if (primary && primary.chatBase && primary.chatBase.includes("8888")) {
    return [{ id: "primary", chatBase: primary.chatBase, model: () => primary.model, apiKey: () => primary.apiKey, flavor: primary.flavor, schemaSupport: false, label: "api-pool 8888", isPrimary: true }];
  }'''

B2_OLD = '  return Math.min(COOLDOWN_MIN_MS * 2 ** Math.max(0, failStreak - 1), COOLDOWN_MAX_MS);'
B2_NEW = '  return Math.min(COOLDOWN_MIN_MS * 2 ** Math.max(0, failStreak - 1), 5 * 60_000);  // poolprimary: 429 thoang — cap 5p, khong leo thang gio'

def main():
    if not os.path.exists(P):
        print(f"KHONG THAY FILE: {P}"); sys.exit(1)
    src = open(P, encoding="utf-8").read()
    bak = P + ".bak_ppri"

    if 'api-pool 8888' in src:
        print("  B1: da co nhanh primary-only (:8888) - bo qua")
    else:
        n = src.count(SIG)
        if n != 1:
            print(f"  [anchor fail B1] x{n}"); sys.exit(2)
        if not os.path.exists(bak):
            shutil.copy2(P, bak); print(f"  backup: {bak}")
        src = src.replace(SIG, SIG + "\n" + B1_NEW)
        print("  B1: + nhanh primary-only cho LLM_URL :8888")

    if 'cap 5p' in src:
        print("  B2: da cap cooldown 429 - bo qua")
    else:
        n = src.count(B2_OLD)
        if n != 1:
            print(f"  [anchor fail B2] x{n}"); sys.exit(2)
        if not os.path.exists(bak):
            shutil.copy2(P, bak); print(f"  backup: {bak}")
        src = src.replace(B2_OLD, B2_NEW)
        print("  B2: cooldown 429 cap 5 phut")

    open(P, "w", encoding="utf-8").write(src)
    print("+ poolprimary: officer chi di :8888 + 429 cooldown tran 5p")

if __name__ == "__main__":
    main()
