#!/usr/bin/env python3
# patch_autopage.py — /auto gon het vao 1 man hinh (xl): grid rows co dinh
# [auto | <=42vh | rest], tat ca panel cuộn nội bộ. Idempotent, backup .bak_1pg.
import shutil, sys, pathlib

PG = pathlib.Path("src/app/auto/page.tsx")

def fail(msg):
    print(f"[1pg] FAIL: {msg}"); sys.exit(1)

def rep(p, old, new):
    txt = p.read_text()
    if old in txt:
        n = txt.count(old)
        if n != 1: fail(f"anchor x{n}: {old[:60]!r}")
        bak = p.with_name(p.name + ".bak_1pg")
        if not bak.exists(): shutil.copy2(p, bak)
        p.write_text(txt.replace(old, new))
        print(f"[1pg] OK: {old[:48]!r}..."); return
    if new in txt:
        print(f"[1pg] already — skip"); return
    fail(f"khong thay anchor: {old[:60]!r}")

if not PG.exists(): fail("missing page.tsx")

# 1. grid: them items-stretch + track hang giua coi 42vh
rep(PG,
    'grid items-start gap-2.5 xl:h-full xl:grid-cols-2 xl:grid-rows-[auto_auto_minmax(0,1fr)]',
    'grid items-start gap-2.5 xl:h-full xl:items-stretch xl:grid-cols-2 xl:grid-rows-[auto_minmax(0,42vh)_minmax(0,1fr)]')

# 2. hang Strategy+Level-2: bo max-h 62vh (track tu chan), them min-h-0
rep(PG,
    'xl:col-span-2 xl:max-h-[62vh] xl:overflow-y-auto desk-scroll',
    'xl:col-span-2 xl:min-h-0 xl:overflow-y-auto desk-scroll')

# 3. wrapper AutoPanel hang 3: them min-h-0 de cuon noi bu thay vi bi clip
rep(PG,
    'min-w-0 xl:col-start-1 xl:row-start-3 xl:overflow-y-auto desk-scroll',
    'min-w-0 xl:col-start-1 xl:row-start-3 xl:min-h-0 xl:overflow-y-auto desk-scroll')

print("[1pg] DONE")
