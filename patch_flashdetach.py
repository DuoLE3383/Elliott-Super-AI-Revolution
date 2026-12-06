#!/usr/bin/env python3
# patch_flashdetach.py - TACH book flash KHOI book B (engine chinh) — 2 lop:
#
# LOP 1 — src/lib/engine.ts (hanh vi):
#   1. cycleTick manage loop: BO QUA lenh methodId=flash — book B khong con
#      evalExit (TP1/runner/trail), auto-flip, DCA len lanh flash (dcaRescue
#      truoc day rut margin TU VI CHINH bu vao lenh flash!).
#   2. watcher loop: bo qua flash — flash co flashWatch rieng (10s).
#   3. openKeys + dedupe open (entry & flip): flash khong chan entry book B
#      cung symbol|combo nua (lab song song, KHONG dong ma engine chinh).
#   4. cooldown/memory/chase-guard dung st.trades LOC flash — lenh flash thua
#      khong con dot cooldown/combo-memory cua book B.
#
# LOP 2 — src/lib/autostate.ts (thong ke):
#   anaB (Book B), recentByBook ALL/B, equity curve, stats (track record LLM
#   Risk Officer), byCombo, capital fallback — loai row methodId=flash.
#   opens/trades GIU NGUYEN flash de UI /auto van tag FLASH (posgroup).
#
# 2-pha: validate TOAN BO anchor tren CA HAI file truoc khi ghi bat ky file nao.
# Idempotent (marker skip per file). Backup .bak_flashdetach.
import os, shutil, sys

ENG = os.path.join("src", "lib", "engine.ts")
AST = os.path.join("src", "lib", "autostate.ts")
BAK = ".bak_flashdetach"

ENG_EDITS = [
    (
        'import { getLockedMargin, readUnifiedSettled, isFlashMethod } from "./unified-balance";',
        'import { getLockedMargin, readUnifiedSettled, isFlashMethod } from "./unified-balance";'
        '\n// TACH FLASH — flash la vi lab rieng (flashEngine tu watch); book B khong manage/flip/DCA'
        '\n// lenh flash, khong de flash chan entry, khong de flash dot cooldown/memory book B.',
        "import-noop",
    ),
    (
        """    // 1) manage the open position against the live price
    const opens = st.opens ?? (st.open ? [st.open] : []);
    for (const open of opens) {""",
        """    // 1) manage the open position against the live price
    // TACH FLASH: lenh methodId=flash do flashEngine tu quan ly (flashWatch 10s) —
    // book B khong evalExit/flip/DCA len flash (dcaRescue truoc day rut margin vi CHINH).
    const opens = (st.opens ?? (st.open ? [st.open] : [])).filter((o) => !isFlashMethod(o.methodId));
    const mainTrades = (st.trades ?? []).filter((t) => !isFlashMethod(t.methodId));
    for (const open of opens) {""",
        "manage-loop",
    ),
    (
        "const flipCd = flipCooldownLeft(st.trades, open.symbol, open.interval, c.flipCooldownMin);",
        "const flipCd = flipCooldownLeft(mainTrades, open.symbol, open.interval, c.flipCooldownMin);",
        "flip-cd",
    ),
    (
        """      fl.minAcc,
      st.trades,
      c.cooldownMin,""",
        """      fl.minAcc,
      mainTrades,
      c.cooldownMin,""",
        "best-avoid",
    ),
    (
        "const openKeys = new Set((st.opens ?? (st.open ? [st.open] : [])).map((o) => `${o.symbol}|${o.interval}`));",
        "const openKeys = new Set((st.opens ?? (st.open ? [st.open] : [])).filter((o) => !isFlashMethod(o.methodId)).map((o) => `${o.symbol}|${o.interval}`));",
        "open-keys",
    ),
    (
        "if (slCooldownLeft(st.trades, cand.symbol, cand.interval, c.cooldownMin) !== 0) continue;",
        "if (slCooldownLeft(mainTrades, cand.symbol, cand.interval, c.cooldownMin) !== 0) continue;",
        "sl-cd",
    ),
    (
        "const mem = comboMemoryOf(st.trades, cand.symbol, cand.interval, memCfg.lookback);",
        "const mem = comboMemoryOf(mainTrades, cand.symbol, cand.interval, memCfg.lookback);",
        "combo-mem",
    ),
    (
        "if (!passesChaseGuard(st.trades, cand.symbol, cand.interval, cand.bias, px)) {",
        "if (!passesChaseGuard(mainTrades, cand.symbol, cand.interval, cand.bias, px)) {",
        "chase-guard",
    ),
    (
        'if ((await db.autoTrade.count({ where: { status: "open", symbol: best.symbol } })) > 0) { throw new Error(`dedupe: ${best.symbol} dang co lenh open`); }',
        'if ((await db.autoTrade.count({ where: { status: "open", symbol: best.symbol, OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] } })) > 0) { throw new Error(`dedupe: ${best.symbol} dang co lenh open`); }',
        "dedupe-entry",
    ),
    (
        'const existing = await db.autoTrade.findFirst({ where: { status: "open", symbol: row.symbol, interval: row.interval } });',
        'const existing = await db.autoTrade.findFirst({ where: { status: "open", symbol: row.symbol, interval: row.interval, OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] } });',
        "flip-existing",
    ),
    (
        'if ((await db.autoTrade.count({ where: { status: "open", symbol: row.symbol } })) > 0) { throw new Error(`dedupe: ${row.symbol} dang co lenh open`); }',
        'if ((await db.autoTrade.count({ where: { status: "open", symbol: row.symbol, OR: [{ methodId: null }, { NOT: { methodId: { startsWith: "flash" } } }] } })) > 0) { throw new Error(`dedupe: ${row.symbol} dang co lenh open`); }',
        "dedupe-flip",
    ),
    (
        """    const opens = st.opens ?? (st.open ? [st.open] : []);
    if (opens.length === 0) return;""",
        """    // TACH FLASH: watcher book B bo qua lenh flash — flashEngine tu watch rieng.
    const opens = (st.opens ?? (st.open ? [st.open] : [])).filter((o) => !isFlashMethod(o.methodId));
    if (opens.length === 0) return;""",
        "watcher-loop",
    ),
]

AST_EDITS = [
    (
        'import { readUnifiedSettled } from "@/lib/unified-balance";',
        'import { readUnifiedSettled, isFlashMethod } from "@/lib/unified-balance";',
        "import",
    ),
    (
        'select: { symbol: true, interval: true, status: true, pnlPct: true },',
        'select: { symbol: true, interval: true, status: true, pnlPct: true, methodId: true },',
        "allclosed-select",
    ),
    (
        """      stakeAmt: true,
    },
  });""",
        """      stakeAmt: true,
      methodId: true,
    },
  });
  // TACH FLASH — lenh methodId=flash la vi lab rieng: khong tinh vao book B
  // (anaB/recent/equity/stats/combo) hay chuoi von main.
  const closedMain = closedAsc.filter((r: any) => !isFlashMethod(r.methodId));""",
        "closedmain",
    ),
    (
        "const bRows: Array<ClosedRow> = closedAsc.map(",
        "const bRows: Array<ClosedRow> = closedMain.map(",
        "brows",
    ),
    (
        '...closedAsc.map((r) => ({ book: "B" as BookKey,',
        '...closedMain.map((r) => ({ book: "B" as BookKey,',
        "allevents",
    ),
    (
        "const capital = _settled ? _settled.balance : (wallet.capital ?? 1000) + closedAsc.reduce(",
        "const capital = _settled ? _settled.balance : (wallet.capital ?? 1000) + closedMain.reduce(",
        "capital-fb",
    ),
    (
        "const wins = closedAsc.filter((r) => (r.pnlPct ?? 0) > 0).length;",
        "const wins = closedMain.filter((r) => (r.pnlPct ?? 0) > 0).length;",
        "wins",
    ),
    (
        """      closed: closedAsc.length,
      wins,
      winRate: closedAsc.length ? (wins / closedAsc.length) * 100 : 0,""",
        """      closed: closedMain.length,
      wins,
      winRate: closedMain.length ? (wins / closedMain.length) * 100 : 0,""",
        "stats",
    ),
    (
        "netPnlPct: (() => { const usdt = closedAsc.reduce((sum, r) => sum + (((r as any).stakeAmt ?? 0) * (r.pnlPct ?? 0)) / 100, 0); const start = wallet.capital ?? null;",
        "netPnlPct: (() => { const usdt = closedMain.reduce((sum, r) => sum + (((r as any).stakeAmt ?? 0) * (r.pnlPct ?? 0)) / 100, 0); const start = wallet.capital ?? null;",
        "netpnl",
    ),
    (
        "byCombo: comboStats(allClosed),",
        "byCombo: comboStats(allClosed.filter((r: any) => !isFlashMethod(r.methodId))),",
        "bycombo",
    ),
    (
        'rows.filter((r) => r.status === "closed")',
        'rows.filter((r) => r.status === "closed" && !isFlashMethod((r as any).methodId))',
        "recent",
    ),
]

def load(path):
    if not os.path.exists(path):
        print(f"KHONG THAY FILE: {path}"); sys.exit(1)
    return open(path, encoding="utf-8").read()

def apply(path, src, edits, marker, label):
    if marker in src:
        print(f"da patch ({label}) - bo qua."); return src, False
    for i, (old, new, name) in enumerate(edits, 1):
        n = src.count(old)
        if n < 1 or (name != "recent" and n != 1):
            key = old.strip().splitlines()[0][:60]
            print(f"  [anchor fail {label}#{i}:{name}] grep -nF {key!r} {path} (x{n})"); sys.exit(2)
        src = src.replace(old, new)
    return src, True

def main():
    eng_src = load(ENG)
    ast_src = load(AST)
    eng_new, eng_chg = apply(ENG, eng_src, ENG_EDITS, "TACH FLASH", "engine")
    ast_new, ast_chg = apply(AST, ast_src, AST_EDITS, "const closedMain", "autostate")
    if not eng_chg and not ast_chg:
        print("ca hai file da patch - khong lam gi."); return
    for path, new, chg in [(ENG, eng_new, eng_chg), (AST, ast_new, ast_chg)]:
        if not chg: continue
        bak = path + BAK
        if not os.path.exists(bak):
            shutil.copy2(path, bak); print(f"  backup: {bak}")
        open(path, "w", encoding="utf-8").write(new)
        print(f"+ sua {path}")
    print("  build lai: rm -rf .next/types && npx tsc --noEmit && npm run build && pm2 restart elliott")

if __name__ == "__main__":
    main()
