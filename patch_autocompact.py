#!/usr/bin/env python3
# patch_autocompact.py - Nen /auto thanh 1 man hinh (xl) + bo left sidebar.
# Root khoi xl:h-screen xl:overflow-hidden; main grid rows [auto auto 1fr];
# AutoPanel cot trai cuon noi buc, Tune2+Analytics cot phai cuon noi buc;
# giam padding/gap. Yeu cau desk chrome da ap (patch_autodesk). Idempotent,
# backup .bak_compact.
import os, shutil, sys

P = os.path.join("src", "app", "auto", "page.tsx")

R1_OLD = '''import { AutoSidebar } from "@/components/auto/sidebar";
'''
R1_NEW = ''

R2_OLD = '''    <div className="relative flex min-h-screen flex-col bg-[#05070d] font-mono text-zinc-200">'''
R2_NEW = '''    <div className="relative flex min-h-screen flex-col bg-[#05070d] font-mono text-zinc-200 xl:h-screen xl:overflow-hidden">'''

R3_OLD = '''      <AutoSidebar />

      <div className="relative z-10 flex min-w-0 flex-1 flex-col">'''
R3_NEW = '''      <div className="relative z-10 flex min-w-0 flex-1 flex-col">'''

R4_OLD = '''        <main className="mx-auto w-full max-w-[1560px] flex-1 px-3 py-4 sm:px-5">
          <div className="grid items-start gap-4 xl:grid-cols-2">'''
R4_NEW = '''        <main className="mx-auto w-full max-w-[1560px] flex-1 px-2 py-2.5 sm:px-3 xl:min-h-0 xl:overflow-hidden">
          <div className="grid items-start gap-2.5 xl:h-full xl:grid-cols-2 xl:grid-rows-[auto_auto_minmax(0,1fr)]">'''

R5_OLD = '''            <div className="space-y-4 xl:col-span-2">'''
R5_NEW = '''            <div className="space-y-2.5 xl:col-span-2">'''

R6_OLD = '''          {/* Level-2 Upgrade — RR & Quality Floor */}
          <Tune2Card
            lang={lang}
            onBcfgApplied={(patch) => patchCfg(patch as Partial<AutoConfig>)}
            pushToast={pushToast}
          />

          {/* analytics chi tiet book B */}
          <AutoAnalyticsSection lang={lang} />'''
R6_NEW = '''            <div className="flex min-h-0 flex-col gap-2.5 xl:col-start-2 xl:row-start-3 xl:overflow-y-auto desk-scroll">
          {/* Level-2 Upgrade — RR & Quality Floor */}
          <Tune2Card
            lang={lang}
            onBcfgApplied={(patch) => patchCfg(patch as Partial<AutoConfig>)}
            pushToast={pushToast}
          />

          {/* analytics chi tiet book B */}
          <AutoAnalyticsSection lang={lang} />
            </div>'''

R7_OLD = '''            <div className="min-w-0 xl:col-span-2">
          {/* AI Agents & Auto Settings (tab) + Positions & Performance */}
          <AutoPanel'''
R7_NEW = '''            <div className="min-w-0 xl:col-start-1 xl:row-start-3 xl:overflow-y-auto desk-scroll">
          {/* AI Agents & Auto Settings (tab) + Positions & Performance */}
          <AutoPanel'''

REPL = [
    ("R1 (import sidebar)", R1_OLD, R1_NEW),
    ("R2 (root 1 man hinh)", R2_OLD, R2_NEW),
    ("R3 (bo sidebar)", R3_OLD, R3_NEW),
    ("R4 (main nen)", R4_OLD, R4_NEW),
    ("R5 (gap nho)", R5_OLD, R5_NEW),
    ("R6 (cot phai cuon)", R6_OLD, R6_NEW),
    ("R7 (AutoPanel cuon)", R7_OLD, R7_NEW),
]

def main():
    if not os.path.exists(P):
        print(f"KHONG THAY FILE: {P}"); sys.exit(1)
    src = open(P, encoding="utf-8").read()
    if "xl:grid-rows-[auto_auto_minmax(0,1fr)]" in src:
        print("da patch (autocompact) - bo qua."); return
    bad = False
    for tag, old, _ in REPL:
        n = src.count(old)
        expected = 2 if tag.startswith("R5") else 1
        if n != expected:
            print(f"  [anchor fail {tag}] x{n} (ky vong {expected})"); bad = True
    if bad: sys.exit(2)
    bak = P + ".bak_compact"
    if not os.path.exists(bak):
        shutil.copy2(P, bak); print(f"  backup: {bak}")
    for _, old, new in REPL:
        src = src.replace(old, new)
    open(P, "w", encoding="utf-8").write(src)
    print(f"+ sua {P} (1 man hinh, bo sidebar)")

if __name__ == "__main__":
    main()
