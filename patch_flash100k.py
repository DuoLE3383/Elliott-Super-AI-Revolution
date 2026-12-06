#!/usr/bin/env python3
# patch_flash100k.py - flash wallet 100K + bo desk order/wallet
# 1) FLASH_START 1000 -> 100000 (unified-balance.ts)
#    + resize 1 lan: POST /api/flash/wallet se nang 2 row "flash"/"flash-settled"
#      len 100000 CHI KHI chua co lenh flash* nao (open+closed = 0) - guard
#      tranh nang vo tren chuoi von da co PnL.
# 2) Bo desk: retire /api/desk/order, /api/desk/wallet, lib/desk/wallet.ts
#    (rename .bak_removedesk, khong xoa mat file). /desk page GIU NGUYEN
#    (con FLASH panel); header equity cua /desk doi sang doc vi FLASH (100K).
# Idempotent: chay nhieu lan khong loi. Backup .bak_flash100k.
import os, shutil, sys

UB = os.path.join("src", "lib", "unified-balance.ts")
UDL = os.path.join("src", "hooks", "use-desk-live.ts")

RESIZE_OLD = r"""  if (existing && existing.note === "flash-split") {
    return { ok: true, alreadySplit: true, flashSettled: r2(existing.capital ?? FLASH_START), flashDelta: agg.delta, flashOpen, rebased: false };
  }"""
RESIZE_NEW = r"""  if (existing && existing.note === "flash-split") {
    const flashRows = await db.autoTrade.count({ where: { methodId: { startsWith: FLASH_PREFIX } } }).catch(() => -1);
    if (flashRows === 0 && r2(existing.capital ?? FLASH_START) !== FLASH_START) {
      await db.dryRunState.update({ where: { id: SCOPES.flash.settled }, data: { capital: FLASH_START } });
      await db.dryRunState.upsert({
        where: { id: SCOPES.flash.start },
        create: { id: SCOPES.flash.start, capital: FLASH_START, resetAt: new Date(), note: "flash-start" },
        update: { capital: FLASH_START },
      }).catch(() => null);
      return { ok: true, alreadySplit: true, flashSettled: FLASH_START, flashDelta: 0, flashOpen: 0, rebased: true };
    }
    return { ok: true, alreadySplit: true, flashSettled: r2(existing.capital ?? FLASH_START), flashDelta: agg.delta, flashOpen, rebased: false };
  }"""

PLACE_OLD = r"""export async function placeDeskOrder(sym: string, side: string, sizeUsd: number) {
  const body = JSON.stringify({ symbol: normSym(sym), side: side, sizeUsd: sizeUsd });
  let res = await fetch("/api/desk/order", { method: "POST", headers: { "Content-Type": "application/json" }, body: body }).catch(() => null);
  if (res && res.ok) return await res.json().catch(() => null);
  res = await fetch("/api/autotrade", { method: "POST", headers: { "Content-Type": "application/json" }, body: body }).catch(() => null);
  if (res && res.ok) return await res.json().catch(() => null);
  return null;
}
"""

RETIRE = [
    os.path.join("src", "app", "api", "desk", "order", "route.ts"),
    os.path.join("src", "app", "api", "desk", "wallet", "route.ts"),
    os.path.join("src", "lib", "desk", "wallet.ts"),
]

def edit(path, pairs, marker, label):
    if not os.path.exists(path):
        print(f"KHONG THAY FILE: {path}"); sys.exit(1)
    src = open(path, encoding="utf-8").read()
    if marker in src:
        print(f"da ton tai ({label}) - bo qua."); return
    for old, new in pairs:
        n = src.count(old)
        if n != 1:
            print(f"  [anchor fail {label}] grep -nF {old[:60]!r} {path} (x{n})"); sys.exit(2)
        src = src.replace(old, new)
    bak = path + ".bak_flash100k"
    if not os.path.exists(bak):
        shutil.copy2(path, bak); print(f"  backup: {bak}")
    open(path, "w", encoding="utf-8").write(src)
    print(f"+ sua {path} ({label})")

def retire(path):
    bak = path + ".bak_removedesk"
    if not os.path.exists(path):
        print(f"  retire bo qua (khong co): {path}"); return
    if os.path.exists(bak):
        os.remove(path); print(f"  retire: {path} (bak da co)"); return
    shutil.move(path, bak); print(f"+ retire {path} -> {os.path.basename(bak)}")

def main():
    edit(UB, [
        ("const FLASH_START = 1000;", "const FLASH_START = 100000;"),
        (RESIZE_OLD, RESIZE_NEW),
    ], "flashRows", "flash wallet 100K + resize guard")
    edit(UDL, [
        ('  const res = await fetch("/api/desk/wallet", { cache: "no-store" });',
         '  const res = await fetch("/api/flash/wallet", { cache: "no-store" });'),
        (PLACE_OLD, ""),
    ], "/api/flash/wallet", "desk header doc vi FLASH + bo placeDeskOrder")
    for p in RETIRE:
        retire(p)
    print("  build lai: npx tsc --noEmit && npm run build && pm2 restart elliott")
    print("  sau build: curl -s -X POST localhost:3000/api/flash/wallet   # nang flash wallet len 100K")

if __name__ == "__main__":
    main()
