#!/usr/bin/env python3
# patch_autodesk.py - Redesign /auto theo chrome cua /desk (user chon
# "Desk chrome + luoi"): nen #05070d + font-mono + CRT glow, bo grid nen xanh;
# main xlai thanh grid 2 cot tren xl (MetricTiles/CommandBrief/StrategyCards/
# AutoPanel full-width, Tune2Card + AutoAnalytics dang canh nhau), van cuon doc.
# Giu nguyen 100% control/logic. Idempotent, backup .bak_deskchrome.
import os, shutil, sys

P = os.path.join("src", "app", "auto", "page.tsx")

R1_OLD = '''    <div
      className="flex min-h-screen flex-col bg-[#060a14] text-zinc-200"
      style={{
        backgroundImage:
          "linear-gradient(rgba(30,45,77,0.16) 1px, transparent 1px), linear-gradient(90deg, rgba(30,45,77,0.16) 1px, transparent 1px)",
        backgroundSize: "34px 34px",
      }}
    >'''
R1_NEW = '''    <div className="relative flex min-h-screen flex-col bg-[#05070d] font-mono text-zinc-200">
      {/* DESK-CHROME: nen + CRT glow giong /desk */}
      <div className="crt-glow pointer-events-none fixed inset-0 z-0" aria-hidden="true" />'''

R2_OLD = '''      <div className="flex min-w-0 flex-1 flex-col">'''
R2_NEW = '''      <div className="relative z-10 flex min-w-0 flex-1 flex-col">'''

R3_OLD = '''        <main className="mx-auto w-full max-w-[1240px] flex-1 space-y-4 px-3 py-4 sm:px-5">'''
R3_NEW = '''        <main className="mx-auto w-full max-w-[1560px] flex-1 px-3 py-4 sm:px-5">
          <div className="grid items-start gap-4 xl:grid-cols-2">
            <div className="space-y-4 xl:col-span-2">'''

R4_OLD = '''          <CommandBrief dryOn={cfg.on} liveOn={liveOn} />'''
R4_NEW = '''          <CommandBrief dryOn={cfg.on} liveOn={liveOn} />
            </div>'''

R5_OLD = '''          {/* Strategy Control Center — 4 card A/B/C/D + Auto-Flip */}
          <StrategyCards'''
R5_NEW = '''            <div className="space-y-4 xl:col-span-2">
          {/* Strategy Control Center — 4 card A/B/C/D + Auto-Flip */}
          <StrategyCards'''

R6_OLD = '''            onPushToast={pushToast}
          />

          {/* Level-2 Upgrade — RR & Quality Floor */}'''
R6_NEW = '''            onPushToast={pushToast}
          />
            </div>

          {/* Level-2 Upgrade — RR & Quality Floor */}'''

R7_OLD = '''          {/* AI Agents & Auto Settings (tab) + Positions & Performance */}
          <AutoPanel'''
R7_NEW = '''            <div className="min-w-0 xl:col-span-2">
          {/* AI Agents & Auto Settings (tab) + Positions & Performance */}
          <AutoPanel'''

R8_OLD = '''            onPickPair={handlePickPair}
            pushToast={pushToast}
          />

          {/* analytics chi tiet book B */}
          <AutoAnalyticsSection lang={lang} />
        </main>'''
R8_NEW = '''            onPickPair={handlePickPair}
            pushToast={pushToast}
          />
            </div>
          </div>
        </main>'''

R9_OLD = '''            onBcfgApplied={(patch) => patchCfg(patch as Partial<AutoConfig>)}
            pushToast={pushToast}
          />'''
R9_NEW = '''            onBcfgApplied={(patch) => patchCfg(patch as Partial<AutoConfig>)}
            pushToast={pushToast}
          />

          {/* analytics chi tiet book B */}
          <AutoAnalyticsSection lang={lang} />'''

REPL = [
    ("R1 (root+CRT)", R1_OLD, R1_NEW),
    ("R2 (wrapper z)", R2_OLD, R2_NEW),
    ("R3 (main grid)", R3_OLD, R3_NEW),
    ("R4 (close group1)", R4_OLD, R4_NEW),
    ("R5 (open strategy)", R5_OLD, R5_NEW),
    ("R6 (close strategy)", R6_OLD, R6_NEW),
    ("R7 (open autopanel)", R7_OLD, R7_NEW),
    ("R8 (close panel+grid)", R8_OLD, R8_NEW),
    ("R9 (analytics ke Tune2)", R9_OLD, R9_NEW),
]

def main():
    if not os.path.exists(P):
        print(f"KHONG THAY FILE: {P}"); sys.exit(1)
    src = open(P, encoding="utf-8").read()
    if "DESK-CHROME" in src:
        print("da patch (autodesk) - bo qua."); return
    bad = False
    for tag, old, _ in REPL:
        n = src.count(old)
        if n != 1:
            print(f"  [anchor fail {tag}] x{n} (ky vong 1)"); bad = True
    if bad: sys.exit(2)
    bak = P + ".bak_deskchrome"
    if not os.path.exists(bak):
        shutil.copy2(P, bak); print(f"  backup: {bak}")
    for _, old, new in REPL:
        src = src.replace(old, new)
    open(P, "w", encoding="utf-8").write(src)
    print(f"+ sua {P} (desk chrome + grid 2 cot)")

if __name__ == "__main__":
    main()
