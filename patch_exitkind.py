#!/usr/bin/env python3
import os, shutil, sys

ENG = os.path.expanduser("~/Elliot/src/lib/engine.ts")

OLD = '''  const claim = await db.autoTrade.updateMany({
    where: { id, status: "open" },
    data: { status: "closed", exitPrice, exitTime: new Date(), pnlPct, exitKind, exitBasis: "last", exitTriggerPrice: triggerPrice, exitFillPrice: effExit },
  });'''

NEW = '''  // 0.6.x - RE-TAG (SL-confirm bounce): caller ghi "sl" nhung exit co lai — gia
  // cham stop roi rut lai truoc khi step.close kip dong (ETH 06/12: +0.81% ROI
  // tag SL; BNB +3.87% tuong tu). movePct sign-correct: duong = lai.
  if (exitKind === "sl" && movePct > 0) {
    console.log(`[engine] exit re-tag ${row.symbol} ${row.interval} ${row.side}: sl-tagged but move +${movePct.toFixed(2)}% (SL-confirm bounce) -> trail`);
    exitKind = "trail";
  }
  const claim = await db.autoTrade.updateMany({
    where: { id, status: "open" },
    data: { status: "closed", exitPrice, exitTime: new Date(), pnlPct, exitKind, exitBasis: "last", exitTriggerPrice: triggerPrice, exitFillPrice: effExit },
  });'''

def die(m):
    print("PATCH FAILED:", m); sys.exit(1)

src = open(ENG, encoding="utf-8").read()
if "exit re-tag" in src and OLD not in src:
    print("already patched, skip"); sys.exit(0)
n = src.count(OLD)
if n != 1: die(f"anchor xuat hien {n} lan (expect 1)")
bak = ENG + ".bak_exitkind"
if not os.path.exists(bak): shutil.copy(ENG, bak)
open(ENG, "w", encoding="utf-8").write(src.replace(OLD, NEW))
print("patched, backup:", bak)
print("Tiep: npx tsc --noEmit && npm run build && pm2 restart elliott")
