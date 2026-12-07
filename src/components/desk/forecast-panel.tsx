"use client";

import type { ForecastStats, SessionWindow } from "@/lib/desk/engine";

const SESSION_COLOR: Record<string, string> = {
  SYDNEY: "#38bdf8",
  TOKYO: "#a78bfa",
  LONDON: "#fbbf24",
  "NEW YORK": "#34d399",
};

function FCell({
  label,
  value,
  sub,
  valueClass = "text-zinc-100",
}: {
  label: string;
  value: string;
  sub?: string;
  valueClass?: string;
}) {
  return (
    <div className="min-w-0 rounded-sm border border-white/10 bg-white/[0.02] px-2.5 py-2">
      <div className="truncate text-[8.5px] tracking-[0.18em] text-zinc-600">{label}</div>
      <div className={`truncate text-[11px] font-bold leading-6 ${valueClass}`}>{value}</div>
      {sub ? (
        <div className="truncate text-[9.5px] leading-4 text-zinc-500" title={sub}>
          {sub}
        </div>
      ) : null}
    </div>
  );
}

function SessionGantt({ sessions, t }: { sessions: SessionWindow[]; t: number }) {
  const d = new Date(t);
  const nowPct = ((d.getUTCHours() * 60 + d.getUTCMinutes()) / 1440) * 100;
  return (
    <div className="mt-2">
      <div className="relative h-[30px] overflow-hidden rounded-sm border border-white/10 bg-black/60">
        {sessions.flatMap((s) =>
          s.segments.map((seg, i) => {
            const color = SESSION_COLOR[s.name] ?? "#71717a";
            return (
              <div
                key={`${s.name}-${i}`}
                className="absolute top-0 flex h-full items-center justify-center overflow-hidden text-[8.5px] font-bold tracking-[0.18em]"
                style={{
                  left: `${seg.left}%`,
                  width: `${seg.width}%`,
                  color,
                  background: `linear-gradient(180deg, ${color}2b, ${color}12)`,
                  boxShadow: s.active ? `inset 0 2px 0 0 ${color}` : undefined,
                  opacity: s.active ? 1 : 0.35,
                }}
              >
                {s.active ? (
                  <div
                    className="absolute inset-y-0 left-0 bg-white/[0.07]"
                    style={{ width: `${s.progressPct}%` }}
                  />
                ) : null}
                {i === 0 ? (
                  <span className="relative z-10 truncate px-1">{s.name}</span>
                ) : null}
              </div>
            );
          }),
        )}
        {/* now marker */}
        <div
          className="absolute top-0 h-full w-px bg-zinc-100/90"
          style={{ left: `${nowPct}%` }}
          aria-hidden="true"
        >
          <div className="absolute -top-px left-1/2 h-1.5 w-1.5 -translate-x-1/2 rotate-45 bg-zinc-100" />
        </div>
      </div>
      <div className="mt-1 flex justify-between text-[8.5px] text-zinc-600" aria-hidden="true">
        {["00", "04", "08", "12", "16", "20", "24"].map((h) => (
          <span key={h}>{h}</span>
        ))}
      </div>
    </div>
  );
}

export function ForecastPanel({
  forecast,
  sessions,
  t,
}: {
  forecast: ForecastStats;
  sessions: SessionWindow[];
  t: number;
}) {
  const dirCls = forecast.dir === "LONG" ? "text-emerald-300" : "text-red-300";
  const fmtNext = (m: number) =>
    m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m` : `${m}m`;

  return (
    <section aria-label="Forecast and sessions" className="mx-auto w-full max-w-[1600px] px-4 pt-3">
      <article className="overflow-hidden rounded-md border border-white/10 bg-black/75 shadow-[inset_0_0_28px_rgba(0,0,0,0.65)]">
        {/* window title bar */}
        <div className="flex items-center gap-1.5 border-b border-white/10 bg-white/[0.04] px-2.5 py-1.5">
          <span className="h-[9px] w-[9px] rounded-full bg-red-500/80" aria-hidden="true" />
          <span className="h-[9px] w-[9px] rounded-full bg-amber-400/80" aria-hidden="true" />
          <span className="h-[9px] w-[9px] rounded-full bg-emerald-500/80" aria-hidden="true" />
          <span className="ml-1.5 min-w-0 truncate text-[10px] tracking-wider text-zinc-400">
            forecast · trend lean · session model · utc
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-1.5 text-[9px] tracking-[0.18em] text-zinc-500">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 pulse-dot" />
            CONFIDENCE {forecast.confidence.toFixed(2)}% · CONSISTENT
          </span>
        </div>

        <div className="p-2">
          {/* forecast cards */}
          <div className="grid grid-cols-2 gap-1.5 md:grid-cols-4 xl:grid-cols-7">
            <FCell
              label="FORECAST"
              value={forecast.dir}
              sub={`${forecast.lean.toFixed(2)}% lean`}
              valueClass={dirCls}
            />
            <FCell
              label="DIRECTIONAL COVERAGE"
              value={`${forecast.coveragePct.toFixed(2)}%`}
              sub={`${forecast.coverageN}/${forecast.coverageTotal} directional`}
            />
            <FCell
              label="STRONGEST SIGNAL"
              value={`${forecast.signalCoin} ${forecast.signalTf}`}
              sub={`${forecast.signalDir} · prob ${forecast.signalProb.toFixed(2)}% · score ${forecast.signalScore.toFixed(2)}`}
              valueClass={forecast.signalDir === "LONG" ? "text-emerald-300" : "text-red-300"}
            />
            <FCell
              label="TREND REGIME"
              value={`${forecast.uptrend}/${forecast.published} up`}
              sub="ema20/89 + donchian"
            />
            <FCell
              label="SESSION INPUT"
              value={`[${forecast.sessionInput.join("·")}]`}
              sub="one-hot [syd·tok·lon·ny]"
            />
            <FCell
              label="OPEN NOW"
              value={forecast.openNow.length ? forecast.openNow.join(" + ").toLowerCase() : "—"}
              sub={`${forecast.openNow.length}/4 sessions`}
              valueClass="text-emerald-300"
            />
            <FCell
              label="NEXT SESSION"
              value={forecast.nextName.toLowerCase()}
              sub={`opens in ${fmtNext(forecast.nextInMin)}`}
              valueClass="text-amber-300"
            />
          </div>

          {/* 24h session gantt */}
          <SessionGantt sessions={sessions} t={t} />

          {/* notes */}
          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] leading-4 text-zinc-500">
            <span className="text-zinc-600">NOTES</span>
            <span>london + new york overlap 12–16h utc · deepest liquidity</span>
            <span>asia hours → tighter gates · session one-hot into the model</span>
          </div>
        </div>
      </article>
    </section>
  );
}
