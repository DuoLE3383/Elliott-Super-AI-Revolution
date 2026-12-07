#!/usr/bin/env python3
# patch_autometrics.py - Gom khoi Balance 4 tile lon cua /auto thanh dai inline
# nho ngay topbar (ke pill Session Asia): BAL - PNL - ROI - WR(n) - cung nguon
# /api/capital (useCapital). Go MetricTiles khoi content de tiet kiem chieu
# doc. Idempotent, backup .bak_minline.
import os, shutil, sys

T = os.path.join("src", "components", "auto", "topbar.tsx")
P = os.path.join("src", "app", "auto", "page.tsx")

T1_OLD = '''import { Button } from "@/components/ui/button";'''
T1_NEW = '''import { Button } from "@/components/ui/button";
import { MetricInline } from "@/components/auto/metric-inline";'''

T2_OLD = '''          <Globe className="h-3.5 w-3.5 text-sky-400" aria-hidden />
          Asia
          <ChevronDown className="h-3 w-3 text-zinc-500" aria-hidden />
        </span>'''
T2_NEW = '''          <Globe className="h-3.5 w-3.5 text-sky-400" aria-hidden />
          Asia
          <ChevronDown className="h-3 w-3 text-zinc-500" aria-hidden />
        </span>
        <MetricInline liveOn={liveOn} />'''

P1_OLD = '''import { MetricTiles } from "@/components/auto/metric-tiles";
'''
P1_NEW = ''

P2_OLD = '''          {/* 4 only so chinh — Total Equity · Net ROI · Win Rate · Total Trades */}
          <MetricTiles liveOn={arena?.live?.on ?? false} />
          <CommandBrief dryOn={cfg.on} liveOn={liveOn} />'''
P2_NEW = '''          {/* MINLINE: MetricTiles da chuyen len topbar (metric-inline.tsx) */}
          <CommandBrief dryOn={cfg.on} liveOn={liveOn} />'''

def patch(path, repls, marker, bak_tag):
    if not os.path.exists(path):
        print(f"KHONG THAY FILE: {path}"); return False
    src = open(path, encoding="utf-8").read()
    if marker in src:
        print(f"da patch ({os.path.basename(path)}) - bo qua."); return True
    bad = False
    for tag, old, _ in repls:
        if old == "":
            continue
        n = src.count(old)
        if n != 1:
            print(f"  [anchor fail {tag}] x{n} (ky vong 1)"); bad = True
    if bad: return False
    bak = path + "." + bak_tag
    if not os.path.exists(bak):
        shutil.copy2(path, bak); print(f"  backup: {bak}")
    for _, old, new in repls:
        src = src.replace(old, new)
    open(path, "w", encoding="utf-8").write(src)
    print(f"+ sua {path}")
    return True

def main():
    ok = patch(T, [("T1 (import)", T1_OLD, T1_NEW), ("T2 (pill Asia)", T2_OLD, T2_NEW)],
               "metric-inline", "bak_minline")
    ok = patch(P, [("P1 (import)", P1_OLD, P1_NEW), ("P2 (bo MetricTiles)", P2_OLD, P2_NEW)],
               "MINLINE:", "bak_minline") and ok
    if not ok: sys.exit(2)

if __name__ == "__main__":
    main()
