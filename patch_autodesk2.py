#!/usr/bin/env python3
# patch_autodesk2.py — /auto dung palette /desk (black/70 + border-white/10, bo
# gradient navy) + CommandBrief gop 1 thanh khong wrap, du noi dung.
# Idempotent (marker DESK2), backup .bak_desk2.
import shutil, sys, pathlib

TAG = "desk2"

def fail(msg):
    print(f"[desk2] FAIL: {msg}"); sys.exit(1)

def rep(p, old, new, expect=1):
    txt = p.read_text()
    if old not in txt:
        if new in txt:
            print(f"[desk2] {p.name}: already — skip"); return
        fail(f"{p.name}: khong thay anchor: {old[:70]!r}")
    n = txt.count(old)
    if n != expect:
        fail(f"{p.name}: anchor count={n} (expected {expect}): {old[:70]!r}")
    bak = p.with_name(p.name + f".bak_{TAG}")
    if not bak.exists(): shutil.copy2(p, bak)
    p.write_text(txt.replace(old, new))
    print(f"[desk2] {p.name}: OK ({n} spot)")

def rep_all(p, old, new, min_count=1):
    txt = p.read_text()
    if old not in txt:
        if new in txt:
            print(f"[desk2] {p.name}: already — skip"); return
        fail(f"{p.name}: khong thay anchor: {old[:70]!r}")
    n = txt.count(old)
    bak = p.with_name(p.name + f".bak_{TAG}")
    if not bak.exists(): shutil.copy2(p, bak)
    p.write_text(txt.replace(old, new))
    print(f"[desk2] {p.name}: OK ({n} spots)")

CB = pathlib.Path("src/components/auto/command-brief.tsx")
SC = pathlib.Path("src/components/strategy-cards.tsx")
T2 = pathlib.Path("src/components/tune2-card.tsx")
TB = pathlib.Path("src/components/auto/topbar.tsx")
for p in (CB, SC, T2, TB):
    if not p.exists(): fail(f"missing {p}")

# ── A. CommandBrief: stateStyle ve中性 /desk + 1 thanh khong wrap ──────────
rep(CB,
'''  const stateStyle =
    brief.state === "running"
      ? "border-emerald-800/60 bg-emerald-950/20"
      : brief.state === "waiting"
        ? "border-amber-800/60 bg-amber-950/15"
        : brief.state === "stopped"
          ? "border-zinc-700/60 bg-zinc-950/40"
          : "border-rose-800/60 bg-rose-950/15";''',
'''  const stateStyle =
    brief.state === "running"
      ? "border-emerald-500/25 bg-black/70"
      : brief.state === "waiting"
        ? "border-amber-500/25 bg-black/70"
        : brief.state === "stopped"
          ? "border-white/10 bg-black/70"
          : "border-rose-500/30 bg-black/70";''')

OLD_CB = '''  return (
    <section className={`rounded-lg border px-3 py-1.5 ${stateStyle}`} aria-live="polite">
      {/* AUTOSLIM: 1 dong giong /desk */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {brief.state === "unavailable" ? <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" /> : brief.state === "stopped" ? <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-zinc-400" /> : <Activity className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
        <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-zinc-300">CMD</span>
        <span className="rounded border border-white/10 px-1 py-px font-mono text-[9px] uppercase text-zinc-500">{liveOn ? "LIVE" : "DRY-RUN"} · {brief.state}</span>
        <span className="min-w-0 flex-1 truncate text-[11px] text-zinc-400" title={brief.attention}>{loading ? "Loading engine state..." : brief.attention}</span>
        <span className="font-mono text-[10px] text-zinc-500">RISK {opens.length > 0 ? `${opens.length}·${firstOpen?.symbol ?? ""} ${firstOpen?.side ?? ""}` : "clear"}</span>
        <span className="font-mono text-[10px] text-zinc-500">NEXT {relativeTime(engine?.cycle?.nextAt ?? null)}</span>
        <span className="hidden font-mono text-[10px] text-zinc-500 lg:inline" title={engine?.llmLast?.reason}>GATE {engine?.llmLast ? `${engine.llmLast.verdict}·${ageLabel(engine.llmLast.at)}` : "—"}</span>
        <span className="hidden font-mono text-[10px] text-zinc-500 xl:inline">W {engine?.workers ? `${engine.workers.pool}${engine.workers.bundled ? "b" : ""}` : "—"}</span>
        <Button type="button" size="sm" variant="ghost" onClick={() => void load()} disabled={refreshing} className="h-5 shrink-0 px-1.5 text-zinc-500 hover:text-zinc-200" aria-label="Refresh command brief">
          <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
        </Button>
      </div>
    </section>
  );'''

NEW_CB = '''  return (
    <section className={`rounded-md border px-3 py-1.5 ${stateStyle}`} aria-live="polite">
      {/* DESK2: 1 thanh duy nhat, khong wrap, palette /desk */}
      <div className="flex items-center gap-x-3 overflow-hidden">
        {brief.state === "unavailable" ? <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" /> : brief.state === "stopped" ? <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-zinc-400" /> : <Activity className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
        <span className="shrink-0 text-[10px] font-bold uppercase tracking-[0.14em] text-zinc-300">CMD</span>
        <span className="shrink-0 rounded border border-white/10 px-1 py-px font-mono text-[9px] uppercase text-zinc-400">{liveOn ? "LIVE" : "DRY-RUN"} · {brief.state}</span>
        <span className="min-w-0 flex-1 truncate text-[11px] text-zinc-300" title={brief.attention}>{loading ? "Loading engine state..." : brief.attention}</span>
        <span className="shrink-0 font-mono text-[10px] text-zinc-400">RISK {opens.length > 0 ? `${opens.length}·${firstOpen?.symbol ?? ""} ${firstOpen?.side ?? ""}` : "clear"}</span>
        <span className="shrink-0 font-mono text-[10px] text-zinc-400">NEXT {relativeTime(engine?.cycle?.nextAt ?? null)}</span>
        <span className="hidden shrink-0 font-mono text-[10px] text-zinc-400 sm:inline" title={engine?.llmLast?.reason}>GATE {engine?.llmLast ? `${engine.llmLast.verdict}·${ageLabel(engine.llmLast.at)}` : "—"}</span>
        <span className="hidden shrink-0 font-mono text-[10px] text-zinc-400 sm:inline">W {engine?.workers ? `${engine.workers.pool}${engine.workers.bundled ? "b" : ""}` : "—"}</span>
        <Button type="button" size="sm" variant="ghost" onClick={() => void load()} disabled={refreshing} className="h-5 shrink-0 px-1.5 text-zinc-500 hover:text-zinc-200" aria-label="Refresh command brief">
          <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
        </Button>
      </div>
    </section>
  );'''
rep(CB, OLD_CB, NEW_CB)

# ── B. StrategyCards → palette /desk ──────────────────────────────────────
rep(SC,
    '<section className="rounded-lg border border-[#1e2d4d]/70 bg-[#0a0f1e]/80 p-2.5">',
    '<section className="rounded-md border border-white/10 bg-black/70 p-2.5">\n      {/* DESK2 */}')
rep(SC,
    'rounded-lg border bg-gradient-to-b from-[#101a30]/90 via-[#0c1424]/90 to-[#0a0f1e] p-2 transition-colors',
    'rounded-md border border-white/10 bg-black/60 p-2 transition-colors')
rep(SC,
    '<div className="flex items-center gap-1.5 rounded-full border border-[#24365c] bg-[#0b1424] pl-2 pr-1 py-1">',
    '<div className="flex items-center gap-1.5 rounded-full border border-white/10 bg-black/60 pl-2 pr-1 py-1">')
rep(SC,
    'border border-[#2c4270] text-[9px] font-bold text-zinc-500',
    'border border-white/15 text-[9px] font-bold text-zinc-500')

# ── C. Tune2Card → palette /desk ──────────────────────────────────────────
rep(T2,
    '<section className="rounded-lg border border-violet-900/50 bg-gradient-to-b from-[#120f22]/80 to-[#0a0f1e]/90 p-2.5">',
    '<section className="rounded-md border border-white/10 bg-black/70 p-2.5">\n      {/* DESK2 */}')
rep(T2,
    'rounded-xl border border-violet-800/50 bg-gradient-to-b from-violet-950/50 to-[#0d1526] p-3.5',
    'rounded-md border border-white/10 bg-black/60 p-2.5')
rep(T2,
    'rounded-xl border border-amber-800/40 bg-gradient-to-b from-[#171207]/70 to-[#0d1526] p-3.5',
    'rounded-md border border-white/10 bg-black/60 p-2.5')
rep(T2,
    'rounded-xl border border-[#1e2d4d]/80 bg-[#0b1222]/80',
    'rounded-md border border-white/10 bg-black/60')

# ── D. AutoTopbar → header /desk ──────────────────────────────────────────
rep(TB,
    '<header className="sticky top-9 z-30 border-b border-[#1e2d4d]/70 bg-[#060a14]/90 backdrop-blur">',
    '<header className="sticky top-9 z-30 border-b border-white/10 bg-black/70 backdrop-blur">')
rep_all(TB,
    'border-[#24365c] bg-[#0b1424]',
    'border-white/10 bg-black/60')

print("[desk2] DONE")
