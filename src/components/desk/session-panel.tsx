"use client";

import type { LogLine, SessionInfo } from "@/lib/desk/engine";
import { fmtCountdown, fmtUptime, fmtUsd } from "@/lib/desk/engine";

function Cell({
  label,
  value,
  valueClass = "text-zinc-100",
  sub,
}: {
  label: string;
  value: string;
  valueClass?: string;
  sub?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col">
      <span className="whitespace-nowrap text-[9.5px] tracking-[0.2em] text-zinc-600">{label}</span>
      <span className="flex items-baseline gap-1.5 whitespace-nowrap">
        <span className={`text-[10px] font-bold leading-5 ${valueClass}`}>{value}</span>
        {sub ? <span className="text-[9px] leading-4 text-zinc-600">{sub}</span> : null}
      </span>
    </div>
  );
}

function logColor(line: LogLine): string {
  if (line.kind === "think") return "text-violet-300/80";
  if (line.kind === "warn") return "text-orange-300/90";
  return "text-zinc-500";
}

export function SessionPanel({ session, log }: { session: SessionInfo; log: LogLine[] }) {
  const regimeClass =
    session.regime === "TREND_UP"
      ? "text-emerald-400"
      : session.regime === "TREND_DOWN"
        ? "text-red-400"
        : "text-amber-400";
  const tail = log.slice(-3);

  return (
    <section aria-label="Session panel" className="mx-auto w-full max-w-[1600px] px-4 pt-4">
      <article className="overflow-hidden rounded-md border border-white/10 bg-black/75 shadow-[inset_0_0_28px_rgba(0,0,0,0.65)]">
        {/* window title bar */}
        <div className="flex items-center gap-1.5 border-b border-white/10 bg-white/[0.04] px-2.5 py-1.5">
          <span className="h-[9px] w-[9px] rounded-full bg-red-500/80" aria-hidden="true" />
          <span className="h-[9px] w-[9px] rounded-full bg-amber-400/80" aria-hidden="true" />
          <span className="h-[9px] w-[9px] rounded-full bg-emerald-500/80" aria-hidden="true" />
          <span className="ml-1.5 min-w-0 truncate text-[10px] tracking-wider text-zinc-400">
            session · cycle coordinator · ~/elliot/desk
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-1.5 text-[9px] tracking-[0.18em] text-zinc-500">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 pulse-dot" />
            COORDINATOR LIVE
          </span>
        </div>

        <div className="px-3 py-2.5">
          {/* row 1 — session timeline */}
          <div className="flex flex-wrap items-start gap-x-6 gap-y-2">
            <Cell label="SESSION START" value={session.startClock} />
            <Cell label="UPTIME" value={fmtUptime(session.uptimeMs)} />
            <Cell label="CYCLE" value={`#${session.cycle}`} sub="coordinator" />
            <Cell
              label="NEXT UNIVERSE RESCAN"
              value={fmtCountdown(session.nextRescanMs)}
              sub="8h cadence"
              valueClass="text-amber-400"
            />
            <Cell
              label="BTC REGIME"
              value={session.regime.replace("_", " ")}
              sub={`since ${session.regimeMin}m`}
              valueClass={regimeClass}
            />
          </div>

          {/* row 2 — session economics */}
          <div className="mt-2 flex flex-wrap items-start gap-x-6 gap-y-2 border-t border-dashed border-white/10 pt-2">
            <Cell label="FILLS" value={String(session.fills)} sub="session" />
            <Cell label="FEES PAID" value={fmtUsd(session.feesUsd, false)} sub="taker 5bps" valueClass="text-zinc-300" />
            <Cell label="BEST TRADE" value={fmtUsd(session.bestUsd)} valueClass="text-emerald-400" />
            <Cell label="WORST TRADE" value={fmtUsd(session.worstUsd)} valueClass="text-red-400" />
            <Cell
              label="LEAD BOOK"
              value={`${session.leadName} ${fmtUsd(session.leadPnl)}`}
              valueClass={session.leadPnl >= 0 ? "text-emerald-400" : "text-red-400"}
              sub="top pnl"
            />
          </div>

          {/* row 3 — system log */}
          <div className="mt-2 space-y-0.5 border-t border-dashed border-white/10 pt-2">
            {tail.map((line, i) => (
              <div
                key={`${line.t}-${i}-${line.text.slice(0, 20)}`}
                className={`flex gap-1.5 whitespace-nowrap text-[10.5px] leading-[15px] ${logColor(line)}`}
              >
                <span className="shrink-0 text-zinc-700">[{line.t}]</span>
                <span className="truncate">{line.text}</span>
              </div>
            ))}
            <div className="flex gap-1.5 text-[10.5px] leading-[15px] text-emerald-400">
              <span className="text-zinc-700">[coordinator]</span>
              <span className="cursor-blink">▌</span>
            </div>
          </div>
        </div>
      </article>
    </section>
  );
}
