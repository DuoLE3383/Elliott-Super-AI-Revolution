#!/usr/bin/env python3
# patch_deskmerge.py — gop Strategy Status + Level-2 thanh 1 panel, palette /desk.
# Chap nhan ca trang thai da/chua desk2. Idempotent (marker DESKMERGE), backup .bak_dskm.
import re, shutil, sys, pathlib

TAG = "dskm"

def fail(msg):
    print(f"[dskm] FAIL: {msg}"); sys.exit(1)

def backup(p):
    bak = p.with_name(p.name + f".bak_{TAG}")
    if not bak.exists(): shutil.copy2(p, bak)

def to(p, olds, new):
    txt = p.read_text()
    for old in olds:
        if old in txt:
            n = txt.count(old)
            if n != 1: fail(f"{p.name}: anchor x{n}: {old[:60]!r}")
            backup(p); p.write_text(txt.replace(old, new))
            print(f"[dskm] {p.name}: OK"); return
    if new in txt:
        print(f"[dskm] {p.name}: already — skip"); return
    fail(f"{p.name}: khong thay anchor nao trong {olds[0][:60]!r}...")

def to_all(p, old, new, minn=1):
    txt = p.read_text()
    if old in txt:
        backup(p); p.write_text(txt.replace(old, new))
        print(f"[dskm] {p.name}: OK ({txt.count(old)} spots)"); return
    if new in txt:
        print(f"[dskm] {p.name}: already — skip"); return
    fail(f"{p.name}: khong thay anchor: {old[:60]!r}")

CB = pathlib.Path("src/components/auto/command-brief.tsx")
SC = pathlib.Path("src/components/strategy-cards.tsx")
T2 = pathlib.Path("src/components/tune2-card.tsx")
TB = pathlib.Path("src/components/auto/topbar.tsx")
PG = pathlib.Path("src/app/auto/page.tsx")
for p in (CB, SC, T2, TB, PG):
    if not p.exists(): fail(f"missing {p}")

# ── A. StrategyCards: phang khung + palette /desk ─────────────────────────
to(SC, [
  '<section className="rounded-2xl border border-[#1e2d4d]/70 bg-[#0a0f1e]/80 p-4">',
  '<section className="rounded-lg border border-[#1e2d4d]/70 bg-[#0a0f1e]/80 p-2.5">',
  '<section className="rounded-md border border-white/10 bg-black/70 p-2.5">',
], '<section className="min-w-0">\n      {/* DESKMERGE */}')
to(SC, ['<div className="mb-3 flex flex-wrap items-center justify-between gap-2">'],
      '<div className="mb-2 flex flex-wrap items-center justify-between gap-2">')
to(SC, ['<span className="flex h-9 w-9 items-center justify-center rounded-xl border border-sky-700/50 bg-sky-950/40">'],
      '<span className="flex h-6 w-6 items-center justify-center rounded-md border border-sky-700/50 bg-sky-950/40">')
to(SC, ['<h2 className="text-[15px] font-bold leading-tight text-white">'],
      '<h2 className="text-[12px] font-bold leading-tight text-white">')
to(SC, ['<p className="text-[11px] leading-tight text-zinc-500">'],
      '<p className="text-[10px] leading-tight text-zinc-500">')
to(SC, ['<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">'],
      '<div className="grid grid-cols-2 gap-2 sm:grid-cols-4">')
to(SC, [
  'rounded-xl border bg-gradient-to-b from-[#101a30]/90 via-[#0c1424]/90 to-[#0a0f1e] p-3.5 transition-colors',
  'rounded-lg border bg-gradient-to-b from-[#101a30]/90 via-[#0c1424]/90 to-[#0a0f1e] p-2 transition-colors',
], 'rounded-md border border-white/10 bg-black/60 p-2 transition-colors')
to(SC, ['flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border font-mono text-[12px] font-black'],
      'flex h-5 w-5 shrink-0 items-center justify-center rounded-md border font-mono text-[10px] font-black')
to(SC, ['<h3 className={`whitespace-normal leading-snug text-[13px] font-bold leading-tight ${spec.title}`}>'],
      '<h3 className={`whitespace-normal leading-snug text-[11px] font-bold leading-tight ${spec.title}`}>')
to_all(SC, 'className="h-9 w-full"', 'className="h-5 w-full"')
to_all(SC, 'h-8 w-full rounded-lg text-[11px] font-bold', 'h-7 w-full rounded-md text-[10px] font-bold')
to(SC, ['<p className="mt-3 rounded-lg border border-emerald-800/60 bg-emerald-950/30 px-3 py-1.5 text-[11px] text-emerald-300">'],
      '<p className="mt-2 rounded-lg border border-emerald-800/60 bg-emerald-950/30 px-3 py-1 text-[11px] text-emerald-300">')
to(SC, ['<div className="flex items-center gap-1.5 rounded-full border border-[#24365c] bg-[#0b1424] pl-2 pr-1 py-1">'],
      '<div className="flex items-center gap-1.5 rounded-full border border-white/10 bg-black/60 pl-2 pr-1 py-1">')
to(SC, ['border border-[#2c4270] text-[9px] font-bold text-zinc-500'],
      'border border-white/15 text-[9px] font-bold text-zinc-500')

# ── B. Tune2Card: phang khung (nam trong panel chung) + palette /desk ─────
to(T2, [
  '<section className="rounded-2xl border border-violet-900/50 bg-gradient-to-b from-[#120f22]/80 to-[#0a0f1e]/90 p-4">',
  '<section className="rounded-lg border border-violet-900/50 bg-gradient-to-b from-[#120f22]/80 to-[#0a0f1e]/90 p-2.5">',
  '<section className="rounded-md border border-white/10 bg-black/70 p-2.5">',
], '<section className="mt-2 min-w-0">')
to(T2, ['<span className="flex h-9 w-9 items-center justify-center rounded-xl border border-violet-700/50 bg-violet-950/40">'],
      '<span className="flex h-6 w-6 items-center justify-center rounded-md border border-violet-700/50 bg-violet-950/40">')
to(T2, ['flex flex-col justify-center rounded-xl border border-violet-800/50 bg-gradient-to-b from-violet-950/50 to-[#0d1526] p-3.5'],
      'flex flex-col justify-center rounded-md border border-white/10 bg-black/60 p-2.5')
to(T2, ['rounded-xl border border-[#1e2d4d]/80 bg-[#0b1222]/80'],
      'rounded-md border border-white/10 bg-black/60')
to(T2, ['flex flex-col justify-center rounded-xl border border-amber-800/40 bg-gradient-to-b from-[#171207]/70 to-[#0d1526] p-3.5'],
      'flex flex-col justify-center rounded-md border border-white/10 bg-black/60 p-2.5')

# ── C. CommandBrief: stateStyle /desk + 1 thanh khong wrap ────────────────
to(CB, ['''  const stateStyle =
    brief.state === "running"
      ? "border-emerald-800/60 bg-emerald-950/20"
      : brief.state === "waiting"
        ? "border-amber-800/60 bg-amber-950/15"
        : brief.state === "stopped"
          ? "border-zinc-700/60 bg-zinc-950/40"
          : "border-rose-800/60 bg-rose-950/15";'''],
'''  const stateStyle =
    brief.state === "running"
      ? "border-emerald-500/25 bg-black/70"
      : brief.state === "waiting"
        ? "border-amber-500/25 bg-black/70"
        : brief.state === "stopped"
          ? "border-white/10 bg-black/70"
          : "border-rose-500/30 bg-black/70";''')

OLD_CB = '''      {/* AUTOSLIM: 1 dong giong /desk */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">'''
NEW_CB = '''      {/* DESKMERGE: 1 thanh, khong wrap */}
      <div className="flex items-center gap-x-3 overflow-hidden">'''
to(CB, [OLD_CB], NEW_CB)
to_all(CB, '<section className={`rounded-lg border px-3 py-1.5 ${stateStyle}`}',
            '<section className={`rounded-md border px-3 py-1.5 ${stateStyle}`}')
to_all(CB, 'className="text-[10px] font-bold uppercase tracking-[0.14em] text-zinc-300"',
            'className="shrink-0 text-[10px] font-bold uppercase tracking-[0.14em] text-zinc-300"')
to_all(CB, '<span className="rounded border border-white/10 px-1 py-px font-mono text-[9px] uppercase text-zinc-500">',
            '<span className="shrink-0 rounded border border-white/10 px-1 py-px font-mono text-[9px] uppercase text-zinc-500">')
to_all(CB, '<span className="font-mono text-[10px] text-zinc-500">RISK',
            '<span className="shrink-0 font-mono text-[10px] text-zinc-400">RISK')
to_all(CB, '<span className="font-mono text-[10px] text-zinc-500">NEXT',
            '<span className="shrink-0 font-mono text-[10px] text-zinc-400">NEXT')
to_all(CB, '<span className="hidden font-mono text-[10px] text-zinc-500 lg:inline"',
            '<span className="hidden shrink-0 font-mono text-[10px] text-zinc-400 sm:inline"')
to_all(CB, '<span className="hidden font-mono text-[10px] text-zinc-500 xl:inline">W',
            '<span className="hidden shrink-0 font-mono text-[10px] text-zinc-400 sm:inline">W')

# ── D. Topbar /auto: header + pill ve palette /desk ───────────────────────
to(TB, ['<header className="sticky top-9 z-30 border-b border-[#1e2d4d]/70 bg-[#060a14]/90 backdrop-blur">'],
      '<header className="sticky top-9 z-30 border-b border-white/10 bg-black/70 backdrop-blur">')
to_all(TB, 'border-[#24365c] bg-[#0b1424]', 'border-white/10 bg-black/60')

# ── E. page.tsx: dua Level-2 vao hang Strategy, go khung chung ────────────
txt = PG.read_text()
if "DESKMERGE" in txt:
    print("[dskm] page.tsx: already — skip")
else:
    m = re.search(r"\n[ \t]*\{/\* Level-2 Upgrade[^\n]*\*/\}\n[ \t]*<Tune2Card\b.*?/\s*>\n", txt, re.S)
    if not m: fail("page.tsx: khong tim thay block Tune2Card o hang 3")
    block = m.group(0)
    txt = txt.replace(block, "\n", 1)
    m2 = re.search(r"([ \t]*<StrategyCards\b.*?/\s*>\n)", txt, re.S)
    if not m2: fail("page.tsx: khong tim thay dong dong <StrategyCards />")
    txt = txt.replace(m2.group(1), m2.group(1) + block, 1)
    new_wrap = '<div className="rounded-md border border-white/10 bg-black/70 p-2.5 xl:col-span-2 xl:max-h-[62vh] xl:overflow-y-auto desk-scroll">{/* DESKMERGE: Strategy + Level-2 chung 1 o */}'
    txt, n = re.subn(r'<div className="space-y-2\.5 xl:col-span-2">(\s*\n\s*\{/\* Strategy Control Center)',
                     new_wrap.replace("\\", "\\\\") + r"\1", txt, count=1)
    if n != 1: fail("page.tsx: khong tim thay wrapper hang 2")
    backup(PG); PG.write_text(txt)
    print("[dskm] page.tsx: OK — Level-2 da chuyen vao panel Strategy")

print("[dskm] DONE")
