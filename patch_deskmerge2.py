#!/usr/bin/env python3
# patch_deskmerge2.py — buoc E con thieu: dua Level-2 vao hang Strategy + go
# khung chung 1 vien. Idempotent (DESKMERGE), backup .bak_dskm2.
import re, shutil, sys, pathlib

PG = pathlib.Path("src/app/auto/page.tsx")

def fail(msg):
    print(f"[dskm2] FAIL: {msg}"); sys.exit(1)

txt = PG.read_text()
if "DESKMERGE" in txt:
    print("[dskm2] already — skip"); sys.exit(0)

moved = False
if re.search(r"\{/\* Level-2 Upgrade", txt):
    m = re.search(r"\n[ \t]*\{/\* Level-2 Upgrade[^\n]*\*/\}\n[ \t]*<Tune2Card\b.*?/\s*>\n", txt, re.S)
    if not m: fail("khong khop block Tune2Card o hang 3 — dan context cho toi")
    block = m.group(0)
    txt = txt.replace(block, "\n", 1)
    m2 = re.search(r"([ \t]*<StrategyCards\b.*?/\s*>\n)", txt, re.S)
    if not m2: fail("khong tim thay dong dong <StrategyCards ... />")
    txt = txt.replace(m2.group(1), m2.group(1) + block, 1)
    moved = True

new_wrap = '<div className="rounded-md border border-white/10 bg-black/70 p-2.5 xl:col-span-2 xl:max-h-[62vh] xl:overflow-y-auto desk-scroll">{/* DESKMERGE: Strategy + Level-2 chung 1 o */}'
pat = re.compile(r'<div className="space-y-2\.5 xl:col-span-2">(\s*\n\s*\{/\* Strategy Control Center)')
txt, n = pat.subn(new_wrap + r"\1", txt, count=1)
if n != 1:
    idx = txt.find("Strategy Control Center")
    print("--- context xung quanh ---"); print(txt[max(0, idx - 400):idx + 120]); fail(f"wrapper match={n} (expected 1)")

shutil.copy2(PG, PG.with_name(PG.name + ".bak_dskm2"))
PG.write_text(txt)
print(f"[dskm2] OK — moved Level-2={moved}, khung chung da ap dung")
