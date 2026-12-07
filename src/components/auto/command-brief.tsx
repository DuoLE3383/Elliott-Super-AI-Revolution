"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Activity, AlertTriangle, RefreshCw, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { buildCommandBrief } from "@/lib/command-brief";

interface EngineSnapshot {
  synced: boolean;
  syncedAt: number | null;
  cfg?: { on?: boolean };
  live?: { on?: boolean };
  cycle?: { lastAt: number; status: string; nextAt: number };
  llmLast?: {
    symbol: string;
    interval: string;
    side: string;
    verdict: string;
    reason: string;
    at: number;
  } | null;
  workers?: { pool: number; bundled: boolean };
  jobs?: Array<{ state: "queued" | "running" | "done" | "failed" }>;
  error?: string;
}

interface OpenResponse {
  open?: { symbol?: string; side?: string } | null;
  opens?: Array<{ symbol?: string; side?: string }>;
}

function relativeTime(at: number | null): string {
  if (!at) return "Waiting";
  const delta = at - Date.now();
  if (delta <= 0) return "Due now";
  const minutes = Math.ceil(delta / 60_000);
  if (minutes < 60) return `~${minutes}m`;
  return `~${Math.round(minutes / 60)}h`;
}

function ageLabel(at: number | null): string {
  if (!at) return "No recent result";
  const minutes = Math.max(0, Math.floor((Date.now() - at) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.floor(minutes / 60)}h ago`;
}

export function CommandBrief({ dryOn, liveOn }: { dryOn: boolean; liveOn: boolean }) {
  const [engine, setEngine] = useState<EngineSnapshot | null>(null);
  const [open, setOpen] = useState<OpenResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      const [engineRes, openRes] = await Promise.all([
        fetch("/api/engine", { cache: "no-store" }),
        fetch("/api/autotrade?part=open", { cache: "no-store" }),
      ]);
      if (engineRes.ok) setEngine((await engineRes.json()) as EngineSnapshot);
      if (openRes.ok) setOpen((await openRes.json()) as OpenResponse);
    } catch {
      setEngine((current) => current ?? { synced: false, syncedAt: null, error: "unavailable" });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const initial = window.setTimeout(() => void load(), 0);
    const id = window.setInterval(() => void load(), 15_000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(id);
    };
  }, [load]);

  const opens = useMemo(() => open?.opens ?? (open?.open ? [open.open] : []), [open]);
  const firstOpen = opens[0] ?? null;
  const brief = buildCommandBrief({
    synced: engine?.synced === true,
    engineOn: engine?.cfg?.on === true || dryOn,
    liveOn,
    openCount: opens.length,
    openSymbol: firstOpen?.symbol ?? null,
    openSide: firstOpen?.side ?? null,
    nextCycleAt: engine?.cycle?.nextAt ?? null,
    cycleStatus: engine?.cycle?.status ?? "",
    llmVerdict: engine?.llmLast?.verdict ?? null,
    llmReason: engine?.llmLast?.reason ?? null,
    llmAt: engine?.llmLast?.at ?? null,
    workerCount: engine?.workers?.pool ?? 0,
    activeJobs: engine?.jobs?.filter((job) => job.state === "queued" || job.state === "running").length ?? 0,
  });

  const stateStyle =
    brief.state === "running"
      ? "border-emerald-500/25 bg-black/70"
      : brief.state === "waiting"
        ? "border-amber-500/25 bg-black/70"
        : brief.state === "stopped"
          ? "border-white/10 bg-black/70"
          : "border-rose-500/30 bg-black/70";

  return (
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
  );
}
