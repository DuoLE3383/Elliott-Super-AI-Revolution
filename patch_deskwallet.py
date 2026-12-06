#!/usr/bin/env python3
# patch_deskwallet.py - /desk doc SAI cap JSON cua /api/flash/wallet
# GET /api/flash/wallet tra {ok, wallet:{settled,locked,available}, stats:{closed,wins,winRate,netPnlPct}}
# nhung use-desk-live.ts (ban desklive ac1d2f9) doc m.wallet?.settled / m.wallet?.locked
# (m.wallet = TOAN BO response JSON) -> luon undefined:
#   - FLASH BALANCE: settled fallback 100000, LOCKED luon $0, AVAILABLE luon 100000
#   - REALIZED PNL = settled - 100000 = 0 vinh vien, EQUITY mat phan loi da chot
#   - footer WIN RATE / TRADES doc lan lech cung cap
# Fix: doc dung cap — ws = res.wallet (hoac flat fallback), stats = res.stats.
# Idempotent (marker skip). Backup .bak_deskwallet.
import os, shutil, sys

UDL = os.path.join("src", "hooks", "use-desk-live.ts")

OLD1 = """  const unrealized = positions.reduce((s, p) => s + p.uPnlUsd, 0);
  const settled = Number(m.wallet?.settled ?? FLASH_START_CAP);
  const locked = Number(m.wallet?.locked ?? 0);
  const available = Math.max(0, settled - locked);
  const realized = settled - FLASH_START_CAP;"""

NEW1 = """  const unrealized = positions.reduce((s, p) => s + p.uPnlUsd, 0);
  // /api/flash/wallet tra {ok, wallet:{settled,locked,available}, stats:{...}} —
  // doc sai cap truoc day (m.wallet.settled = undefined) -> FLASH BALANCE luon
  // 100000, LOCKED $0, AVAILABLE 100000, REALIZED PNL $0 du lenh flash that.
  const wj: any = (m.wallet ?? {}) as any;
  const ws: any = wj?.wallet ?? wj;
  const wstats: any = wj?.stats ?? null;
  const settled = Number(ws?.settled ?? FLASH_START_CAP);
  const locked = Number(ws?.locked ?? 0);
  const available = Math.max(0, settled - locked);
  const realized = settled - FLASH_START_CAP;"""

OLD2 = """  base.trades = Number(m.wallet?.stats?.closed ?? 0);
  base.wins = Number(m.wallet?.stats?.wins ?? 0);"""

NEW2 = """  base.trades = Number(wstats?.closed ?? 0);
  base.wins = Number(wstats?.wins ?? 0);"""

def main():
    if not os.path.exists(UDL):
        print(f"KHONG THAY FILE: {UDL}"); sys.exit(1)
    src = open(UDL, encoding="utf-8").read()
    if "wj?.wallet" in src:
        print("da patch (deskwallet) - bo qua."); return
    for i, (old, new) in enumerate([(OLD1, NEW1), (OLD2, NEW2)], 1):
        n = src.count(old)
        if n != 1:
            key = old.strip().splitlines()[1 if i == 1 else 0][:60]
            print(f"  [anchor fail deskwallet #{i}] grep -nF {key!r} {UDL} (x{n})"); sys.exit(2)
        src = src.replace(old, new)
    bak = UDL + ".bak_deskwallet"
    if not os.path.exists(bak):
        shutil.copy2(UDL, bak); print(f"  backup: {bak}")
    open(UDL, "w", encoding="utf-8").write(src)
    print(f"+ sua {UDL} (doc dung cap JSON wallet flash)")
    print("  build lai: rm -rf .next/types && npx tsc --noEmit && npm run build && pm2 restart elliott")

if __name__ == "__main__":
    main()
