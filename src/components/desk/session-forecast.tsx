"use client";

import { useEffect, useState } from "react";
import type { SessionVerdict } from "@/lib/session-forecast";

type LoadState = "loading" | "live" | "empty" | "error" | "stale";

const CALL_TONE: Record<SessionVerdict["call"], string> = {
  BULL: "border-emerald-400/40 bg-emerald-400/10 text-emerald-300",
  BEAR: "border-red-400/40 bg-red-400/10 text-red-300",
  NEUTRAL: "border-amber-400/40 bg-amber-400/10 text-amber-300",
};

export function SessionForecast() {
  const [verdict, setVerdict] = useState<SessionVerdict | null>(null);
  const [loadState, setLoadState] = useState<LoadState>("loading");

  useEffect(() => {
    let active = true;

    const refresh = async () => {
      try {
        const response = await fetch("/api/view?forecastOnly=1", { cache: "no-store" });
        if (!response.ok) throw new Error(`Session forecast request failed (${response.status})`);
        const payload = (await response.json()) as { forecast: SessionVerdict | null };
        if (!active) return;
        setVerdict(payload.forecast);
        setLoadState(payload.forecast ? "live" : "empty");
      } catch {
        if (active) setLoadState((current) => current === "live" || current === "stale" ? "stale" : "error");
      }
    };

    void refresh();
    const timer = setInterval(() => void refresh(), 60_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  const factors = verdict
    ? [...verdict.factors]
      .sort((a, b) => Math.abs((b.lean ?? 0) * b.weight) - Math.abs((a.lean ?? 0) * a.weight))
      .slice(0, 8)
    : [];

  return (
    <section
      aria-label="Session forecast"
      className="flex min-h-[150px] min-w-0 flex-1 flex-col overflow-hidden rounded-md border border-white/10 bg-black/40"
    >
      <header className="flex shrink-0 items-center justify-between border-b border-white/10 px-2.5 py-1.5">
        <span className="text-[10px] tracking-[0.14em] text-zinc-300">SESSION FORECAST</span>
        <span className={`flex items-center gap-1 text-[8px] tracking-[0.12em] ${
          loadState === "live" ? "text-emerald-400" : loadState === "error" ? "text-red-400" : loadState === "stale" ? "text-amber-400" : "text-zinc-500"
        }`}>
          {loadState === "live" ? <span className="h-1 w-1 rounded-full bg-emerald-400" /> : null}
          {loadState === "live" ? "SERVER" : loadState === "loading" ? "LOADING" : loadState === "empty" ? "NO DATA" : loadState === "stale" ? "STALE" : "ERROR"}
        </span>
      </header>

      <div className="desk-scroll min-h-0 flex-1 overflow-y-auto px-2.5 py-2">
        {verdict ? (
          <>
            <div className="flex items-center justify-between gap-2">
              <span className={`rounded border px-2 py-1 text-[10px] font-bold tracking-wider ${CALL_TONE[verdict.call]}`}>
                {verdict.call}
              </span>
              <span className="text-right text-[10px] tabular-nums text-zinc-300">
                score {verdict.score.toFixed(1)} / 100
                <span className="ml-1.5 text-zinc-500">conf. {verdict.confidence.toFixed(0)}%</span>
              </span>
            </div>

            <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10px] text-zinc-400">
              <span>Band ±{verdict.band}</span>
              <span>
                {verdict.targetSession
                  ? `${verdict.targetSession} ${verdict.opensInMin == null ? "" : `· ${verdict.opensInMin}m`}`
                  : "No upcoming session"}
              </span>
            </div>

            <div className="mt-2 border-t border-white/10 pt-1">
              <div className="mb-1 text-[9px] tracking-[0.14em] text-zinc-600">TOP FACTORS</div>
              {factors.map((factor) => (
                <div key={factor.key} className="flex items-start justify-between gap-2 border-t border-white/[0.04] py-1">
                  <div className="min-w-0">
                    <div className="truncate text-[10px] text-zinc-300" title={factor.text}>
                      {factor.key} · {factor.text}
                    </div>
                    <div className="text-[9px] text-zinc-600">weight {factor.weight.toFixed(1)}</div>
                  </div>
                  <span className={`shrink-0 text-[10px] font-bold tabular-nums ${
                    factor.lean == null ? "text-zinc-600" : factor.lean >= 0 ? "text-emerald-400" : "text-red-400"
                  }`}>
                    {factor.lean == null ? "—" : `${factor.lean >= 0 ? "+" : ""}${factor.lean.toFixed(2)}`}
                  </span>
                </div>
              ))}
            </div>

            <div className="mt-1 border-t border-white/10 pt-1 text-[9px] text-zinc-600">
              Context only · not an entry signal
            </div>
          </>
        ) : (
          <p role="status" className="text-[10px] leading-relaxed text-zinc-400">
            {loadState === "loading"
              ? "Loading server session verdict…"
              : loadState === "error"
                ? "Could not load the server forecast. It will retry automatically."
                : "No server verdict is available yet."}
          </p>
        )}
      </div>
    </section>
  );
}
