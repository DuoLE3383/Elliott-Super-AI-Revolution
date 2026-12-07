#!/usr/bin/env python3
# patch_autoslim.py — /auto slim giong /desk: CommandBrief 1 dong, StrategyCards +
# Tune2Card nho lai. Idempotent (marker AUTOSLIM), backup .bak_slim.
import shutil, sys, pathlib

TAG = "slim"

def fail(msg):
    print(f"[slim] FAIL: {msg}"); sys.exit(1)

def rep(p, old, new, expect=1):
    txt = p.read_text()
    if old not in txt:
        if new in txt:
            print(f"[slim] {p.name}: already — skip"); return
        fail(f"{p.name}: khong thay anchor: {old[:70]!r}")
    n = txt.count(old)
    if n != expect:
        fail(f"{p.name}: anchor count={n} (expected {expect}): {old[:70]!r}")
    bak = p.with_name(p.name + f".bak_{TAG}")
    if not bak.exists(): shutil.copy2(p, bak)
    p.write_text(txt.replace(old, new))
    print(f"[slim] {p.name}: OK ({n} spot)")

CB = pathlib.Path("src/components/auto/command-brief.tsx")
SC = pathlib.Path("src/components/strategy-cards.tsx")
T2 = pathlib.Path("src/components/tune2-card.tsx")
for p in (CB, SC, T2):
    if not p.exists(): fail(f"missing {p}")

# ── A. CommandBrief → 1 dong ──────────────────────────────────────────────
OLD_CB = '''  return (
    <section className={`rounded-xl border px-4 py-3 ${stateStyle}`} aria-live="polite">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-black/20">
          {brief.state === "unavailable" ? <AlertTriangle className="h-4 w-4 text-rose-400" /> : brief.state === "stopped" ? <ShieldCheck className="h-4 w-4 text-zinc-400" /> : <Activity className="h-4 w-4 text-emerald-400" />}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[12px] font-bold uppercase tracking-[0.16em] text-zinc-200">Command Brief</h2>
            <span className="rounded-md border border-white/10 px-1.5 py-0.5 font-mono text-[9px] uppercase text-zinc-400">{liveOn ? "LIVE" : "DRY-RUN"}</span>
            <span className="rounded-md border border-white/10 px-1.5 py-0.5 font-mono text-[9px] uppercase text-zinc-400">{brief.state}</span>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-zinc-300">{loading ? "Loading the latest engine state..." : brief.attention}</p>
        </div>
        <Button type="button" size="sm" variant="ghost" onClick={() => void load()} disabled={refreshing} className="h-7 shrink-0 px-2 text-zinc-500 hover:text-zinc-200" aria-label="Refresh command brief">
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
        </Button>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2 border-t border-white/5 pt-2 sm:grid-cols-4">
        <div>
          <p className="text-[9px] uppercase tracking-wide text-zinc-600">Open risk</p>
          <p className="mt-0.5 text-[11px] font-semibold text-zinc-200">{opens.length > 0 ? `${opens.length} · ${firstOpen?.symbol ?? "position"} ${firstOpen?.side ?? ""}` : "Clear"}</p>
        </div>
        <div>
          <p className="text-[9px] uppercase tracking-wide text-zinc-600">Next cycle</p>
          <p className="mt-0.5 font-mono text-[11px] text-zinc-200">{relativeTime(engine?.cycle?.nextAt ?? null)}</p>
        </div>
        <div>
          <p className="text-[9px] uppercase tracking-wide text-zinc-600">Latest gate</p>
          <p className="mt-0.5 truncate text-[11px] text-zinc-300" title={engine?.llmLast?.reason}>{engine?.llmLast ? `${engine.llmLast.verdict} · ${ageLabel(engine.llmLast.at)}` : "No result"}</p>
        </div>
        <div>
          <p className="text-[9px] uppercase tracking-wide text-zinc-600">Workers</p>
          <p className="mt-0.5 font-mono text-[11px] text-zinc-200">{engine?.workers ? `${engine.workers.pool} · ${engine.workers.bundled ? "bundled" : "node"}` : "Unknown"}</p>
        </div>
      </div>
    </section>
  );'''

NEW_CB = '''  return (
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
rep(CB, OLD_CB, NEW_CB)

# ── B. StrategyCards ──────────────────────────────────────────────────────
rep(SC,
    '<section className="rounded-2xl border border-[#1e2d4d]/70 bg-[#0a0f1e]/80 p-4">',
    '<section className="rounded-lg border border-[#1e2d4d]/70 bg-[#0a0f1e]/80 p-2.5">\n      {/* AUTOSLIM: card nho giong /desk */}')
rep(SC,
    '<div className="mb-3 flex flex-wrap items-center justify-between gap-2">',
    '<div className="mb-2 flex flex-wrap items-center justify-between gap-2">')
rep(SC,
    '<span className="flex h-9 w-9 items-center justify-center rounded-xl border border-sky-700/50 bg-sky-950/40">',
    '<span className="flex h-6 w-6 items-center justify-center rounded-md border border-sky-700/50 bg-sky-950/40">')
rep(SC,
    '<h2 className="text-[15px] font-bold leading-tight text-white">',
    '<h2 className="text-[12px] font-bold leading-tight text-white">')
rep(SC,
    '<p className="text-[11px] leading-tight text-zinc-500">',
    '<p className="text-[10px] leading-tight text-zinc-500">')
rep(SC,
    '<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">',
    '<div className="grid grid-cols-2 gap-2 sm:grid-cols-4">')
rep(SC,
    'rounded-xl border bg-gradient-to-b from-[#101a30]/90 via-[#0c1424]/90 to-[#0a0f1e] p-3.5 transition-colors',
    'rounded-lg border bg-gradient-to-b from-[#101a30]/90 via-[#0c1424]/90 to-[#0a0f1e] p-2 transition-colors')
rep(SC,
    'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border font-mono text-[12px] font-black',
    'flex h-5 w-5 shrink-0 items-center justify-center rounded-md border font-mono text-[10px] font-black')
rep(SC,
    '<h3 className={`whitespace-normal leading-snug text-[13px] font-bold leading-tight ${spec.title}`}>',
    '<h3 className={`whitespace-normal leading-snug text-[11px] font-bold leading-tight ${spec.title}`}>')
rep(SC,
    'className="h-9 w-full"',
    'className="h-5 w-full"',
    expect=2)
rep(SC,
    'h-8 w-full rounded-lg text-[11px] font-bold',
    'h-7 w-full rounded-md text-[10px] font-bold',
    expect=2)
rep(SC,
    '<p className="mt-3 rounded-lg border border-emerald-800/60 bg-emerald-950/30 px-3 py-1.5 text-[11px] text-emerald-300">',
    '<p className="mt-2 rounded-lg border border-emerald-800/60 bg-emerald-950/30 px-3 py-1 text-[11px] text-emerald-300">')

# ── C. Tune2Card ──────────────────────────────────────────────────────────
rep(T2,
    '<section className="rounded-2xl border border-violet-900/50 bg-gradient-to-b from-[#120f22]/80 to-[#0a0f1e]/90 p-4">',
    '<section className="rounded-lg border border-violet-900/50 bg-gradient-to-b from-[#120f22]/80 to-[#0a0f1e]/90 p-2.5">\n      {/* AUTOSLIM */}')
rep(T2,
    '<span className="flex h-9 w-9 items-center justify-center rounded-xl border border-violet-700/50 bg-violet-950/40">',
    '<span className="flex h-6 w-6 items-center justify-center rounded-md border border-violet-700/50 bg-violet-950/40">')

print("[slim] DONE — 3 file slim xong")
