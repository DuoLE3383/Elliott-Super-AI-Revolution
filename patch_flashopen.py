#!/usr/bin/env python3
# patch_flashopen.py - FLASH engine: bo officer (mac dinh OFF) + stake tu vi flash
# 1) Officer mac dinh OFF: khong goi /api/llm/review nua — signal quet duoc la
#    quat (con hardGate vi-trong: fee inversion + liq vs SL). Bat lai bang
#    env FLASH_OFFICER=1 + pm2 restart neu muon officer vetolai.
# 2) equity() doc VI FLASH (getWallet("flash") = flash-settled - locked) thay
#    vi capitalState cua engine chinh — stakeAmt linh flash tinh tren vi 100K,
#    khong an vao vi dry-run chinh. Fallback 100000 (anchor flash moi).
# Giu nguyen: EMA 9/21 cross + EMA50, max 3 lenh mo, cooldown 60m, kill-switch.
# Idempotent. Backup .bak_flashopen.
import os, shutil, sys

FE = os.path.join("src", "lib", "flashEngine.ts")

PAIRS = [
    ('import { clampLev, clampStake } from "./params";',
     'import { clampLev, clampStake } from "./params";\nimport { getWallet } from "./staking";'),
    ('  if (process.env.FLASH_OFFICER === "0") return true;',
     '  if (process.env.FLASH_OFFICER !== "1") return true;'),
    (r'''async function equity(): Promise<number> {
  const cs = await db.capitalState.findMany({ orderBy: { updatedAt: "desc" }, take: 1 });
  return cs[0]?.equity ?? 1000;
}''',
     r'''async function equity(): Promise<number> {
  const w = await getWallet("flash").catch(() => 0);
  return w > 0 ? w : 100000;
}'''),
]

def main():
    if not os.path.exists(FE):
        print(f"KHONG THAY FILE: {FE}"); sys.exit(1)
    src = open(FE, encoding="utf-8").read()
    if 'FLASH_OFFICER !== "1"' in src:
        print("da patch (flashopen) - bo qua."); return
    for old, new in PAIRS:
        n = src.count(old)
        if n != 1:
            print(f"  [anchor fail] grep -nF {old[:60]!r} {FE} (x{n})"); sys.exit(2)
        src = src.replace(old, new)
    bak = FE + ".bak_flashopen"
    if not os.path.exists(bak):
        shutil.copy2(FE, bak); print(f"  backup: {bak}")
    open(FE, "w", encoding="utf-8").write(src)
    print(f"+ sua {FE} (officer OFF mac dinh + equity tu vi flash)")
    print("  build lai: rm -rf .next/types && npx tsc --noEmit && npm run build && pm2 restart elliott")

if __name__ == "__main__":
    main()
