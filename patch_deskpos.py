#!/usr/bin/env python3
# patch_deskpos.py - /desk positions doc TU /api/autotrade?part=open (bo /api/flash)
# /api/flash o mot so host tra openRows RUT GON (chi symbol/side/pnlPct) thieu
# entryPrice/leverage/stakeAmt -> the vi the hien E 0.000000, 1x, $0.0K, +0.00% roe
# du mark LIVE. /api/autotrade?part=open tra opens day du field (serialize) —
# filter methodId=flash lay dung lenh flash. Wallet van doc /api/flash/wallet.
# Idempotent (marker skip). Backup .bak_deskpos.
import os, shutil, sys

UDL = os.path.join("src", "hooks", "use-desk-live.ts")

OLD_A = """async function fetchFlashState(): Promise<{ openRows?: FlashRow[] } | null> {
  const res = await fetch("/api/flash", { cache: "no-store" });
  if (res.ok === false) return null;
  return (await res.json().catch(() => null)) as { openRows?: FlashRow[] } | null;
}"""

NEW_A = """// Nguon positions: /api/autotrade?part=open (rows day du entryPrice/leverage/
// stakeAmt, filter methodId=flash) — /api/flash o mot so host tra openRows
// rut gon thieu field -> the vi the hien E 0.000000 / 1x / $0.0K.
async function fetchFlashOpens(): Promise<FlashRow[]> {
  const res = await fetch("/api/autotrade?part=open", { cache: "no-store" });
  if (res.ok === false) return [];
  const j: any = await res.json().catch(() => null);
  const opens: any[] = Array.isArray(j?.opens) ? j.opens : j?.open ? [j.open] : [];
  return opens.filter((r) => String(r?.methodId ?? "") === "flash") as FlashRow[];
}"""

OLD_B = """        const [flash, wallet] = await Promise.all([fetchFlashState().catch(() => null), fetchWallet().catch(() => null)]);
        const rows = (flash?.openRows ?? []) as FlashRow[];"""

NEW_B = """        const [rows, wallet] = await Promise.all([fetchFlashOpens().catch(() => []), fetchWallet().catch(() => null)]);"""

def main():
    if not os.path.exists(UDL):
        print(f"KHONG THAY FILE: {UDL}"); sys.exit(1)
    src = open(UDL, encoding="utf-8").read()
    if "fetchFlashOpens" in src:
        print("da patch (deskpos) - bo qua."); return
    for i, (old, new) in enumerate([(OLD_A, NEW_A), (OLD_B, NEW_B)], 1):
        n = src.count(old)
        if n != 1:
            key = old.strip().splitlines()[0][:60]
            print(f"  [anchor fail deskpos #{i}] grep -nF {key!r} {UDL} (x{n})"); sys.exit(2)
        src = src.replace(old, new)
    bak = UDL + ".bak_deskpos"
    if not os.path.exists(bak):
        shutil.copy2(UDL, bak); print(f"  backup: {bak}")
    open(UDL, "w", encoding="utf-8").write(src)
    print(f"+ sua {UDL} (positions doc /api/autotrade?part=open, filter flash)")
    print("  build lai: rm -rf .next/types && npx tsc --noEmit && npm run build && pm2 restart elliott")

if __name__ == "__main__":
    main()
