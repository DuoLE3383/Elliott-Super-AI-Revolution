#!/usr/bin/env python3
# patch_deskfix.py - /desk header doc SAI field vi flash wallet
# GET /api/flash/wallet tra {ok, wallet:{settled,locked,available}, stats}
# nhung use-desk-live.ts doc wallet.settled (undefined) -> luon fallback 100000
# -> Equity /desk = 100000 + PnL sim, khong lien quan DB (flash-settled that).
# Fix: doc wallet.wallet?.settled (giu fallback cu cho an toan).
# Idempotent. Backup .bak_deskfix.
import os, shutil, sys

UDL = os.path.join("src", "hooks", "use-desk-live.ts")

OLD = "        if (wallet) settled = wallet.settled ?? 100000;"
NEW = "        if (wallet) settled = wallet.wallet?.settled ?? wallet.settled ?? 100000;"

def main():
    if not os.path.exists(UDL):
        print(f"KHONG THAY FILE: {UDL}"); sys.exit(1)
    src = open(UDL, encoding="utf-8").read()
    if "wallet.wallet?.settled" in src:
        print("da patch (deskfix) - bo qua."); return
    n = src.count(OLD)
    if n != 1:
        print(f"  [anchor fail deskfix] grep -nF 'wallet.settled ?? 100000' {UDL} (x{n})"); sys.exit(2)
    bak = UDL + ".bak_deskfix"
    if not os.path.exists(bak):
        shutil.copy2(UDL, bak); print(f"  backup: {bak}")
    open(UDL, "w", encoding="utf-8").write(src.replace(OLD, NEW))
    print(f"+ sua {UDL} (doc dung wallet.wallet.settled)")
    print("  build lai: rm -rf .next/types && npx tsc --noEmit && npm run build && pm2 restart elliott")

if __name__ == "__main__":
    main()
