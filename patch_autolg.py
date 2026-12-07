#!/usr/bin/env python3
# patch_autolg.py — ha breakpoint layout /auto tu xl (1280) xuong lg (1024)
# de khoa 1 man hinh kich hoat tren man hinh thuong. Idempotent, backup .bak_lg1.
import shutil, sys, pathlib

PG = pathlib.Path("src/app/auto/page.tsx")

def fail(msg):
    print(f"[lg1] FAIL: {msg}"); sys.exit(1)

def rep(p, old, new):
    txt = p.read_text()
    if old in txt:
        n = txt.count(old)
        if n != 1: fail(f"anchor x{n}: {old[:60]!r}")
        bak = p.with_name(p.name + ".bak_lg1")
        if not bak.exists(): shutil.copy2(p, bak)
        p.write_text(txt.replace(old, new))
        print(f"[lg1] OK"); return
    if new in txt:
        print("[lg1] already — skip"); return
    fail(f"khong thay anchor: {old[:70]!r}")

if not PG.exists(): fail("missing page.tsx")

rep(PG,
    'relative flex min-h-screen flex-col bg-[#05070d] font-mono text-zinc-200 xl:h-screen xl:overflow-hidden',
    'relative flex min-h-screen flex-col bg-[#05070d] font-mono text-zinc-200 lg:h-screen lg:overflow-hidden')
rep(PG,
    'w-full flex-1 px-2 py-2.5 sm:px-3 xl:min-h-0 xl:overflow-hidden',
    'w-full flex-1 px-2 py-2.5 sm:px-3 lg:min-h-0 lg:overflow-hidden')
rep(PG,
    'grid items-start gap-2.5 xl:h-full xl:items-stretch xl:grid-cols-2 xl:grid-rows-[auto_minmax(0,42vh)_minmax(0,1fr)]',
    'grid items-start gap-2.5 lg:h-full lg:items-stretch lg:grid-cols-2 lg:grid-rows-[auto_minmax(0,42vh)_minmax(0,1fr)]')
rep(PG,
    'p-2.5 xl:col-span-2 xl:min-h-0 xl:overflow-y-auto desk-scroll',
    'p-2.5 lg:col-span-2 lg:min-h-0 lg:overflow-y-auto desk-scroll')
rep(PG,
    'flex min-h-0 flex-col gap-2.5 xl:col-start-2 xl:row-start-3 xl:overflow-y-auto desk-scroll',
    'flex min-h-0 flex-col gap-2.5 lg:col-start-2 lg:row-start-3 lg:min-h-0 lg:overflow-y-auto desk-scroll')
rep(PG,
    'min-w-0 xl:col-start-1 xl:row-start-3 xl:min-h-0 xl:overflow-y-auto desk-scroll',
    'min-w-0 lg:col-start-1 lg:row-start-3 lg:min-h-0 lg:overflow-y-auto desk-scroll')

print("[lg1] DONE")
